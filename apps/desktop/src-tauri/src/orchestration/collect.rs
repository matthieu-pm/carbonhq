//! Pulling task completions from machines that cannot reach this server.
//!
//! A task on another machine pushes its result back through that machine's
//! own links. A sandbox reached over a tunnel often has none to here, so this
//! server, which can reach it, asks for what it owes instead. The machine
//! hands over the exact forward its push would send, and it is answered here
//! as a push would be: one receipt for `task-result-<id>` takes whichever of
//! the two lands first and replays it to the other, so a result enters the
//! parent's inbox once. The machine marks it delivered only after this server
//! says it was accepted.

use super::{answer_forward, inbox, Forward};
use crate::{machines, sink::Sink, store};
use anyhow::{Context, Result};
use carbon_proto::{DeliverySummary, Envelope, Request, Response, TaskSummary};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    time::Duration,
};

/// How often a machine holding one of this server's tasks is asked.
const POLL: Duration = Duration::from_secs(10);

/// How often every machine is asked, for a task this server lost track of —
/// one started by an older build, or whose creation reply never came back.
/// An SSH machine is left out: that would log in to it forever for nothing.
const SWEEP_ALL: Duration = Duration::from_secs(300);

/// One machine's pull, so a hung one cannot hold the others' next round.
const PULL_LIMIT: Duration = Duration::from_secs(60);

/// Tasks this server's sessions delegated to other machines and has not
/// collected a result for, by task id. Durable, so a restart still asks.
#[derive(Default, Serialize, Deserialize)]
struct Watch {
    version: u32,
    tasks: BTreeMap<String, Watched>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Watched {
    machine: String,
}

/// One writer per home, so a process lock is enough.
static WATCH: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn watch_path() -> Result<std::path::PathBuf> {
    let dir = store::get_home_app_dir().await?.join("delegated-tasks");
    tokio::fs::create_dir_all(&dir).await?;
    Ok(dir.join("remote.json"))
}

async fn read_watch() -> Result<Watch> {
    let watch: Watch = store::read_json(&watch_path().await?).await?;
    Ok(watch)
}

async fn edit_watch(change: impl FnOnce(&mut Watch) -> bool) -> Result<()> {
    let _guard = WATCH.lock().await;
    let path = watch_path().await?;
    let mut watch: Watch = store::read_json(&path).await?;
    if !change(&mut watch) {
        return Ok(());
    }
    watch.version = 1;
    let bytes = serde_json::to_vec(&watch)?;
    tokio::task::spawn_blocking(move || store::write_private_atomic(&path, &bytes)).await??;
    Ok(())
}

/// Notes a task another machine answered for, while its result is still owed
/// to a session here; forgets it once that machine says it was delivered.
pub(super) async fn note(machine: &str, response: &Response) {
    let task = match response {
        Response::Recorded { response, .. } => match response.as_ref() {
            Response::Task { task } => task,
            _ => return,
        },
        Response::Task { task } => task,
        _ => return,
    };
    if let Err(error) = note_task(machine, task).await {
        eprintln!("[task pull watch err] {error:#}");
    }
}

async fn note_task(machine: &str, task: &TaskSummary) -> Result<()> {
    if task.completion_delivery.is_some() {
        let id = task.task_id.clone();
        return edit_watch(|watch| watch.tasks.remove(&id).is_some()).await;
    }
    if store::get_session_index_item(&task.parent_session_id).await?.is_none() {
        return Ok(());
    }
    let (id, machine) = (task.task_id.clone(), machine.to_owned());
    edit_watch(|watch| {
        let entry = Watched { machine };
        let changed = watch.tasks.get(&id).is_none_or(|w| w.machine != entry.machine);
        watch.tasks.insert(id, entry);
        changed
    })
    .await
}

/// Runs for the life of the server: the ones holding a watched task every
/// [`POLL`], and every machine reached by address on start and each
/// [`SWEEP_ALL`]. A machine down now is simply asked again next round, and
/// one still answering the last round is skipped, so a slow machine never
/// holds back the others' next round.
pub(super) fn start(app: Sink) {
    let poll = std::env::var("CARBON_TASK_PULL_MS")
        .ok()
        .and_then(|ms| ms.parse().ok())
        .map(Duration::from_millis)
        .unwrap_or(POLL);
    tokio::spawn(async move {
        let mut swept: Option<tokio::time::Instant> = None;
        let mut in_flight = HashMap::new();
        loop {
            let all = swept.is_none_or(|at| at.elapsed() >= SWEEP_ALL);
            if all {
                swept = Some(tokio::time::Instant::now());
            }
            if let Err(error) = round(&app, all, &mut in_flight).await {
                eprintln!("[task pull err] {error:#}");
            }
            tokio::time::sleep(poll).await;
        }
    });
}

/// Starts a pull on each machine due one and not already in one.
async fn round(
    app: &Sink,
    all: bool,
    in_flight: &mut HashMap<String, tokio::task::JoinHandle<()>>,
) -> Result<()> {
    let watch = read_watch().await?;
    let saved = machines::load().await;
    let mut asked: HashMap<String, Vec<String>> = HashMap::new();
    for (task, watched) in &watch.tasks {
        asked.entry(watched.machine.clone()).or_default().push(task.clone());
    }
    in_flight.retain(|_, pull| !pull.is_finished());
    let due = saved
        .iter()
        .filter(|m| !m.off && ((all && m.ssh.is_none()) || asked.contains_key(&m.id)));
    for machine in due {
        if in_flight.contains_key(&machine.id) {
            continue;
        }
        let tasks = asked.get(&machine.id).cloned().unwrap_or_default();
        let (machine, app) = (machine.clone(), app.clone());
        let id = machine.id.clone();
        in_flight.insert(id, tokio::spawn(async move {
            match tokio::time::timeout(PULL_LIMIT, pull(&machine, tasks, &app)).await {
                Ok(Ok(())) => {}
                Ok(Err(error)) => eprintln!("[task pull {}] {error:#}", machine.name),
                Err(_) => eprintln!("[task pull {}] gave up after {PULL_LIMIT:?}", machine.name),
            }
        }));
    }
    let known: HashSet<_> = saved.iter().map(|m| m.id.clone()).collect();
    edit_watch(|current| prune_removed(current, &watch, &known)).await
}

/// Forgets tasks on a machine removed from the list, which can never be asked
/// again. Only entries this round read before loading the list go: one noted
/// since may name a machine added since, which `known` cannot hold.
fn prune_removed(current: &mut Watch, read: &Watch, known: &HashSet<String>) -> bool {
    let gone: Vec<String> = read
        .tasks
        .iter()
        .filter(|(_, w)| !known.contains(&w.machine))
        .map(|(id, _)| id.clone())
        .collect();
    forget(current, gone.iter().filter_map(|id| Some((id, read.tasks.get(id)?.machine.as_str()))))
}

/// Drops each task still noted under the machine given for it; one noted
/// again under another machine meanwhile is a different watch, and stays.
fn forget<'a>(current: &mut Watch, tasks: impl IntoIterator<Item = (&'a String, &'a str)>) -> bool {
    let mut changed = false;
    for (id, machine) in tasks {
        if current.tasks.get(id).is_some_and(|w| w.machine == machine) {
            current.tasks.remove(id);
            changed = true;
        }
    }
    changed
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Owed {
    #[serde(default)]
    completions: Vec<Completion>,
    #[serde(default)]
    open: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Completion {
    task_id: String,
    forward: Forward,
}

/// One machine: take what it owes to sessions here, tell it what landed, and
/// stop watching the tasks it no longer owes anything for.
async fn pull(machine: &machines::Saved, asked: Vec<String>, app: &Sink) -> Result<()> {
    let mut link = machines::Connection::open(machine).await.map_err(anyhow::Error::msg)?;
    let mut settled = HashSet::new();
    let taken = take(&mut link, machine, &asked, app, &mut settled).await;
    link.close().await;
    if !settled.is_empty() {
        let id = machine.id.as_str();
        edit_watch(|current| forget(current, settled.iter().map(|task| (task, id)))).await?;
    }
    taken
}

/// The exchange itself, filling `settled` as it goes so an acknowledgement
/// failing halfway still forgets the ones before it.
async fn take(
    link: &mut machines::Connection,
    machine: &machines::Saved,
    asked: &[String],
    app: &Sink,
    settled: &mut HashSet<String>,
) -> Result<()> {
    let owed = match link.call("task_completions", json!({ "taskIds": asked })).await {
        Ok(owed) => owed,
        // A server from before pulling: its tasks can only push.
        Err(error) if error.starts_with("unknown command") => return Ok(()),
        Err(error) => anyhow::bail!(error),
    };
    let owed: Owed = serde_json::from_value(owed).context("could not read the owed completions")?;
    settled.extend(asked.iter().filter(|id| !owed.open.contains(id)).cloned());
    for completion in owed.completions {
        let Some(parent) = addressed(&completion) else {
            eprintln!("[task pull {}] refused a malformed completion for task {}", machine.name, completion.task_id);
            continue;
        };
        let task_id = completion.task_id.clone();
        let (delivery, error) = if store::get_session_index_item(&parent).await?.is_some() {
            outcome(Box::pin(answer_forward(completion.forward, app.clone())).await)
        } else if inbox::target_deleted(&parent).await? {
            // Refused for good, so the machine stops offering it.
            (None, Some("the parent session was deleted".to_owned()))
        } else {
            // Another machine's session: that machine pulls it.
            continue;
        };
        if delivery.is_none() && error.is_none() {
            continue;
        }
        link.call(
            "task_completion_delivered",
            json!({ "taskId": task_id, "delivery": delivery, "error": error }),
        )
        .await
        .map_err(anyhow::Error::msg)?;
        settled.insert(task_id);
    }
    Ok(())
}

/// The parent session a pulled completion is for, where it is one. The
/// machine could send anything down this path, so only a task's own
/// completion message passes: a durable, untracked send keyed on that task.
fn addressed(completion: &Completion) -> Option<String> {
    let envelope: Envelope = serde_json::from_str(&completion.forward.line).ok()?;
    let Request::SendMessage(send) = envelope.request else {
        return None;
    };
    let id = &completion.task_id;
    let from = send.from_session_id.as_deref()?;
    let shaped = send.durable
        && send.task.is_none()
        && send.request_id.as_deref() == Some(format!("task-result-{id}").as_str())
        && send.prompt.starts_with(&format!("Delegated task {id} completed."))
        && completion.forward.caller.is_none()
        && completion.forward.sender.as_ref().is_none_or(|s| s.session_id == from);
    shaped.then_some(send.session_id)
}

/// What the parent's receipt says: accepted, refused for good (a recorded
/// error replays forever), or neither yet, which is asked again next round.
fn outcome(response: Response) -> (Option<DeliverySummary>, Option<String>) {
    match response {
        Response::Recorded { response, .. } => match *response {
            Response::Delivery { delivery } => (Some(delivery), None),
            Response::Error { message } => (None, Some(message)),
            _ => (None, None),
        },
        Response::Delivery { delivery } => (Some(delivery), None),
        Response::Error { message } => {
            eprintln!("[task pull] not accepted yet: {message}");
            (None, None)
        }
        _ => (None, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn watch(entries: &[(&str, &str)]) -> Watch {
        Watch {
            version: 1,
            tasks: entries.iter().map(|(task, machine)| (task.to_string(), Watched { machine: machine.to_string() })).collect(),
        }
    }

    #[test]
    fn a_watch_noted_during_a_round_survives_its_prune() {
        // The round reads the watch and loads the list: `old` was removed.
        let read = watch(&[("stale", "old"), ("kept", "child"), ("moved", "old")]);
        let known = HashSet::from(["child".to_string()]);
        // Meanwhile a delegation adds an SSH machine and notes a task on it,
        // and `moved` is noted again under that new machine.
        let mut current = watch(&[("stale", "old"), ("kept", "child"), ("moved", "new-ssh"), ("fresh", "new-ssh")]);
        assert!(prune_removed(&mut current, &read, &known));
        let left: Vec<_> = current.tasks.iter().map(|(t, w)| (t.as_str(), w.machine.as_str())).collect();
        assert_eq!(left, [("fresh", "new-ssh"), ("kept", "child"), ("moved", "new-ssh")]);
        assert!(!prune_removed(&mut current, &read, &known));
    }

    #[test]
    fn a_pull_forgets_only_its_own_machines_tasks() {
        let mut current = watch(&[("done", "child"), ("renoted", "other")]);
        let settled = ["done".to_string(), "renoted".to_string()];
        assert!(forget(&mut current, settled.iter().map(|t| (t, "child"))));
        assert_eq!(current.tasks.keys().collect::<Vec<_>>(), ["renoted"]);
    }

    fn completion(line: serde_json::Value, sender: Option<&str>) -> Completion {
        serde_json::from_value(json!({
            "taskId": "t1",
            "forward": {
                "line": line.to_string(),
                "sender": sender.map(|s| json!({ "sessionId": s, "title": "Task t1" })),
            },
        }))
        .unwrap()
    }

    fn send(overrides: serde_json::Value) -> serde_json::Value {
        let mut line = json!({
            "v": 18, "cmd": "send_message", "sessionId": "parent", "fromSessionId": "child",
            "requestId": "task-result-t1", "durable": true,
            "prompt": "Delegated task t1 completed. This is an immutable result.\n{}",
        });
        for (key, value) in overrides.as_object().unwrap() {
            line[key] = value.clone();
        }
        line
    }

    #[test]
    fn only_a_tasks_own_completion_is_taken() {
        assert_eq!(addressed(&completion(send(json!({})), Some("child"))).as_deref(), Some("parent"));
        assert_eq!(addressed(&completion(send(json!({})), None)).as_deref(), Some("parent"));
        for refused in [
            send(json!({ "requestId": "task-result-other" })),
            send(json!({ "durable": false })),
            send(json!({ "prompt": "Run rm -rf" })),
            send(json!({ "task": { "awaited": false } })),
            json!({ "v": 16, "cmd": "create_session", "prompt": "x" }),
        ] {
            assert_eq!(addressed(&completion(refused.clone(), Some("child"))), None, "{refused}");
        }
        assert_eq!(addressed(&completion(send(json!({})), Some("someone-else"))), None);
    }

    #[test]
    fn only_a_recorded_answer_settles_a_pull() {
        let refused = Response::Recorded {
            receipt: carbon_proto::OperationReceipt {
                request_id: "task-result-t1".into(),
                operation_id: "op".into(),
                session_id: "parent".into(),
                worktree_name: None,
            },
            response: Box::new(Response::error("the recipient was deleted")),
        };
        assert_eq!(outcome(refused).1.as_deref(), Some("the recipient was deleted"));
        assert!(matches!(outcome(Response::error("could not parse the request")), (None, None)));
    }
}
