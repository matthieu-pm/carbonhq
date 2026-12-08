//! Vercel Board, connected per Carbon server: the connection, the listener that
//! follows each Board-triggered automation's channel, the worker that claims
//! tasks, and the settler that answers on Board once a run ends. See
//! docs/board.md.
#[path = "cli.rs"]
pub(crate) mod cli;
#[path = "trigger.rs"]
pub(crate) mod trigger;

use crate::{automations, sink::Sink, store, Fail};
use anyhow::{anyhow, bail, Context, Result};
use cli::{Board, Cli, Filters, Target};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, OnceLock},
    time::Duration,
};
use tokio::{sync::Notify, task::JoinHandle};
use trigger::{Mode, Trigger};
use zeroize::Zeroizing;

/// Where the Vercel access token lives in `credentials.json`.
const CREDENTIAL: &str = "board.vercel";
/// The pseudo-session a Settings sign-in card is filed under.
pub const SETTINGS_SESSION: &str = "board-settings";
pub const CHANGED: &str = "board_changed";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Connection {
    target: Target,
    /// For the page: the team's and the board's names, as the user picked them.
    #[serde(default)]
    team_name: Option<String>,
    #[serde(default)]
    board_name: Option<String>,
    /// The connected principal (`vercel:user:u_…`), what Carbon's own posts are told apart by.
    actor: String,
    #[serde(default)]
    handle: Option<String>,
    #[serde(default)]
    email: Option<String>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    #[serde(default)]
    connection: Option<Connection>,
    /// Channels others can read that the user let Carbon post in anyway.
    #[serde(default)]
    allowed: Vec<String>,
}

struct Service {
    home: PathBuf,
    saved: tokio::sync::Mutex<Saved>,
    sink: Sink,
}
static SERVICE: OnceLock<Service> = OnceLock::new();
static RECONCILE: LazyLock<Notify> = LazyLock::new(Notify::new);
static SETTLE: LazyLock<Notify> = LazyLock::new(Notify::new);

/// What runs on Board's behalf, so a disconnect can stop all of it.
#[derive(Default)]
struct Runtime {
    /// Per automation: the key it was started for, and its task.
    tasks: HashMap<String, (String, JoinHandle<()>)>,
    /// Lease renewals, by session.
    renewals: HashMap<String, JoinHandle<()>>,
    /// The listener's word per automation, for the page.
    live: HashMap<String, Value>,
}
static RUNTIME: LazyLock<Mutex<Runtime>> = LazyLock::new(Mutex::default);

fn runtime() -> std::sync::MutexGuard<'static, Runtime> {
    RUNTIME.lock().unwrap_or_else(|e| e.into_inner())
}

fn service() -> Result<&'static Service> {
    SERVICE.get().context("Board could not start. Check the Carbon server log.")
}

fn path(home: &Path) -> PathBuf {
    home.join("board.json")
}

/// Carbon's own `HOME` for Board's CLI on a team board. Its token cache and its
/// claims live here, and no `vercel login` on this machine is ever read.
fn cli_home(home: &Path) -> PathBuf {
    home.join("board")
}

impl Service {
    async fn save(&self, edit: impl FnOnce(&mut Saved)) -> Result<()> {
        let mut saved = self.saved.lock().await;
        let mut next = saved.clone();
        edit(&mut next);
        store::write_private_atomic(&path(&self.home), &serde_json::to_vec_pretty(&next)?)?;
        *saved = next;
        Ok(())
    }

    fn changed(&self) {
        let _ = self.sink.emit(CHANGED, json!({}));
    }
}

async fn token() -> Option<Zeroizing<String>> {
    crate::issues::credential(CREDENTIAL).await.map(Zeroizing::new)
}

/// A client for `target`, with the stored token where the target needs one.
async fn client_for(target: &Target) -> Result<Cli> {
    let service = service()?;
    let (token, home) = match target {
        Target::Team { .. } => {
            let token = token().await.context("Sign in to Vercel first.")?;
            let home = cli_home(&service.home);
            std::fs::create_dir_all(&home)?;
            restrict(&home);
            (Some(token), Some(home))
        }
        // A board at a URL is reached as this machine's user, which is how `vb serve` signs its token.
        Target::Url { .. } => (None, None),
    };
    Ok(Cli { program: cli::program().await?, target: target.clone(), token, home, xdg: None })
}

fn restrict(dir: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
}

async fn connection() -> Option<Connection> {
    SERVICE.get()?.saved.lock().await.connection.clone()
}

async fn client() -> Result<(Arc<dyn Board>, Connection)> {
    let connection = connection().await.context("Board is not connected on this server.")?;
    Ok((Arc::new(client_for(&connection.target).await?), connection))
}

/// Loads the connection and starts the supervisor and the settler. Runs after
/// automations, whose runs and cursors it reads.
pub(crate) async fn start(home: &Path, sink: Sink) -> Result<()> {
    let saved: Saved = store::read_json(&path(home)).await?;
    SERVICE
        .set(Service { home: home.to_owned(), saved: tokio::sync::Mutex::new(saved), sink })
        .map_err(|_| anyhow!("Board already started"))?;
    tokio::spawn(async {
        loop {
            supervise().await;
            tokio::select! {
                _ = RECONCILE.notified() => {}
                _ = tokio::time::sleep(Duration::from_secs(60)) => {}
            }
        }
    });
    tokio::spawn(async {
        loop {
            settle_all().await;
            tokio::select! {
                _ = SETTLE.notified() => {}
                _ = tokio::time::sleep(Duration::from_secs(60)) => {}
            }
        }
    });
    Ok(())
}

/// Asks the supervisor to match what runs to the automations and the connection.
pub(crate) fn reconcile() {
    RECONCILE.notify_one();
}

/// Asks the settler to answer on Board for runs that just ended.
pub(crate) fn settle_soon() {
    SETTLE.notify_one();
}

/// The listener's state for one automation, for the Automations page.
pub(crate) fn live(id: &str) -> Value {
    runtime().live.get(id).cloned().unwrap_or_else(|| json!({ "state": "starting" }))
}

fn set_live(id: &str, state: &str, detail: Option<String>) {
    runtime().live.insert(id.to_owned(), json!({ "state": state, "detail": detail }));
}

async fn supervise() {
    let connection = connection().await;
    let subs = automations::subscriptions().await;
    let mut rt = runtime();
    let wanted: HashMap<String, String> = subs
        .iter()
        .map(|s| (s.id.clone(), serde_json::to_string(&(&s.trigger, &connection)).unwrap_or_default()))
        .collect();
    rt.tasks.retain(|id, (key, handle)| {
        let keep = wanted.get(id) == Some(key) && !handle.is_finished();
        if !keep {
            handle.abort();
        }
        keep
    });
    rt.live.retain(|id, _| wanted.contains_key(id));
    for sub in subs {
        if rt.tasks.contains_key(&sub.id) {
            continue;
        }
        let Some(connection) = connection.clone() else {
            rt.live.insert(sub.id.clone(), json!({ "state": "disconnected", "detail": "Connect Board in Settings → Integrations." }));
            continue;
        };
        let key = wanted[&sub.id].clone();
        let id = sub.id.clone();
        let handle = match sub.trigger.mode {
            Mode::Events => tokio::spawn(listen(sub.id.clone(), sub.trigger, connection)),
            Mode::Worker => tokio::spawn(work(sub.id.clone(), sub.trigger, connection)),
        };
        rt.tasks.insert(id, (key, handle));
    }
}

/// Where a reader finds a message again. A board at a URL serves its inspector
/// beside it; Vercel's documents no page for a message, so the read command is the way back.
fn link(connection: &Connection, message: &cli::Message) -> String {
    match &connection.target {
        Target::Url { url } => {
            let origin = url.split("/api/").next().unwrap_or(url);
            format!("{origin}/c/{}?thread={}", message.channel, message.root())
        }
        Target::Team { team, board } => {
            let named = board.as_deref().map(|b| format!(" --name {b}")).unwrap_or_default();
            format!("vercel board read {} --scope {team}{named}", message.id)
        }
    }
}

fn filters(trigger: &Trigger) -> Filters {
    Filters {
        labels: trigger.label_pairs(),
        mention: trigger.mention.as_ref().map(|m| if m.eq_ignore_ascii_case("me") { "me".into() } else { m.clone() }),
    }
}

async fn backoff(id: &str, attempt: &mut u32, error: &anyhow::Error) {
    set_live(id, "error", Some(format!("{error:#}")));
    let wait = 2u64.saturating_pow((*attempt).min(5)).min(60);
    *attempt += 1;
    tokio::time::sleep(Duration::from_secs(wait)).await;
}

/// Follows one automation's channel from its saved cursor, for as long as it is wanted.
async fn listen(id: String, trigger: Trigger, connection: Connection) {
    let mut attempt = 0;
    loop {
        let result: Result<()> = async {
            let board = client_for(&connection.target).await?;
            follow(&board, &id, &trigger, &connection).await
        }
        .await;
        if let Err(error) = result {
            backoff(&id, &mut attempt, &error).await;
        }
    }
}

/// One follow, until the stream ends. A new trigger starts at the channel's head.
async fn follow(board: &dyn Board, id: &str, trigger: &Trigger, connection: &Connection) -> Result<()> {
    let saved = automations::subscriptions().await.into_iter().find(|s| s.id == id).and_then(|s| s.cursor);
    let cursor = match saved {
        Some(cursor) => cursor,
        None => {
            let head = board.head(&trigger.channel).await?;
            automations::advance(id, &head).await?;
            head
        }
    };
    let mut follow = board.follow(&trigger.channel, &filters(trigger), &cursor).await?;
    set_live(id, "following", None);
    while let Some(event) = follow.events.recv().await {
        let event = event?;
        let link = event.message.as_ref().map(|m| link(connection, m)).unwrap_or_default();
        automations::deliver(id, &event, &connection.actor, &link).await?;
    }
    bail!("Board stopped sending events.")
}

/// Claims ready tasks one at a time while the automation is free.
async fn work(id: String, trigger: Trigger, connection: Connection) {
    let mut attempt = 0;
    loop {
        if automations::is_busy(&id).await {
            set_live(&id, "working", None);
            tokio::time::sleep(Duration::from_secs(3)).await;
            continue;
        }
        set_live(&id, "waiting", None);
        let result: Result<()> = async {
            let board: Arc<dyn Board> = Arc::new(client_for(&connection.target).await?);
            let Some(claimed) = board.claim_ready(&trigger.channel, &trigger.label_pairs(), Duration::from_secs(cli::LEASE_SECS)).await? else {
                return Ok(());
            };
            let task_id = claimed.task.id.clone();
            match automations::start_task(&id, &claimed, &link(&connection, &claimed.task)).await {
                Ok(Some(session)) => {
                    let renewal = tokio::spawn(renew(board.clone(), task_id, session.clone()));
                    runtime().renewals.insert(session, renewal);
                    Ok(())
                }
                Ok(None) => board.release(&task_id).await,
                Err(error) => {
                    let _ = board.release(&task_id).await;
                    Err(error)
                }
            }
        }
        .await;
        match result {
            Ok(()) => attempt = 0,
            Err(error) => backoff(&id, &mut attempt, &error).await,
        }
    }
}

/// Keeps a claimed task's lease while its run goes on, renewing at a third of the lease.
async fn renew(board: Arc<dyn Board>, task: String, session: String) {
    loop {
        tokio::time::sleep(Duration::from_secs(cli::LEASE_SECS / 3)).await;
        if !automations::running(&session).await {
            break;
        }
        if let Err(error) = board.renew(&task).await {
            eprintln!("[board renew] task {task}: {error:#}");
            if cli::reason(&error) == Some("claim_lost") {
                break;
            }
        }
    }
    runtime().renewals.remove(&session);
}

/// Whether Carbon may post in `channel`: only the user reads it, as its grants
/// and syncs say now rather than when Carbon made it, or the user let Carbon
/// post there after being told who does.
async fn may_post(board: &dyn Board, connection: &Connection, channel: &str) -> Result<bool> {
    if service()?.saved.lock().await.allowed.iter().any(|c| c == channel) {
        return Ok(true);
    }
    let grants = board.grants().await?;
    let syncs = board.syncs(channel).await?;
    Ok(trigger::readers(&grants, channel, &connection.actor, connection.email.as_deref(), &syncs).private)
}

async fn settle_all() {
    for run in automations::unsettled().await {
        if let Err(error) = settle(&run).await {
            eprintln!("[board settle] run {}: {error:#}", run.run_id);
        }
    }
}

/// Answers on Board for one finished run: completes or releases its task, and
/// replies in its thread where the automation asks. Refusals are recorded and
/// the run settled; anything else is retried on the next pass.
async fn settle(run: &automations::Unsettled) -> Result<()> {
    let Some(connection) = connection().await else {
        return automations::settled(&run.run_id, None, Some("Nothing posted: Board was disconnected.".into())).await;
    };
    let board = client_for(&connection.target).await?;
    let b = &run.board;
    let rest_at = match &run.session_id {
        Some(id) => format!("Carbon session “{}” ({id})", run.title),
        None => "Carbon".into(),
    };
    let result = match (&run.session_id, run.succeeded) {
        (Some(session), true) => automations::result_text(session).await.unwrap_or_else(|| "Done.".into()),
        _ => format!("The run did not finish: {}", run.detail.as_deref().unwrap_or("it failed")),
    };
    let allowed = may_post(&board, &connection, &b.channel).await?;
    let wants_reply = run.trigger.as_ref().is_some_and(|t| t.reply);
    let mut notes = Vec::new();
    let mut reply_id = None;

    if wants_reply && (run.succeeded || run.detail.is_some()) {
        if !allowed {
            notes.push(format!("Did not reply: others can read {}. Allow posting there in the automation.", b.channel));
        } else {
            let key = format!("carbon-run-{}", run.run_id);
            match board.reply(&b.message_id, &trigger::reply_text(&result, &rest_at), &key).await {
                Ok(message) => {
                    notes.push(format!("Replied in the thread (#{}).", message.id));
                    reply_id = Some(message.id);
                }
                Err(e) if cli::reason(&e).is_some() => notes.push(format!("Reply refused: {e}")),
                Err(e) => return Err(e),
            }
        }
    }

    if b.task {
        let outcome = if run.succeeded {
            let note = if allowed {
                trigger::fit(&result, trigger::TASK_NOTE_LIMIT, if reply_id.is_some() { "the reply in this thread" } else { &rest_at })
            } else {
                "Completed in Carbon. The result stays there: others can read this channel.".into()
            };
            board.complete(&b.message_id, &note).await.map(|()| format!("Completed task #{}.", b.message_id))
        } else {
            board.release(&b.message_id).await.map(|()| format!("Released task #{}.", b.message_id))
        };
        match outcome {
            Ok(text) => notes.push(text),
            Err(e) if cli::reason(&e) == Some("claim_lost") => {
                notes.push(format!("The claim on task #{} ended before the run did, so Carbon left it as it is.", b.message_id))
            }
            Err(e) if cli::reason(&e).is_some() => notes.push(format!("Task #{}: {e}", b.message_id)),
            Err(e) => return Err(e),
        }
    }
    automations::settled(&run.run_id, reply_id, (!notes.is_empty()).then(|| notes.join(" "))).await
}

/// Readies a trigger's channel before an automation is saved: a channel that
/// does not exist yet is made private, which is the only kind Carbon makes.
pub(crate) async fn prepare(trigger: &Trigger) -> Result<()> {
    let trigger = trigger.clone().normalized()?;
    let (board, _) = client().await?;
    if !board.channel_exists(&trigger.channel).await? {
        board.create_private_channel(&trigger.channel).await?;
    }
    Ok(())
}


#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    /// A Vercel token is stored on this server.
    signed_in: bool,
    connection: Option<Value>,
    /// Whether the board answered just now, and what it said if not.
    healthy: Option<bool>,
    error: Option<String>,
    following: usize,
    working: usize,
}

/// What Settings → Integrations draws: signed in or not, the board, and whether it answers.
pub(crate) async fn status(check: bool) -> Result<Status, Fail> {
    let signed_in = token().await.is_some();
    let connection = connection().await;
    let (healthy, error) = match (&connection, check) {
        (Some(c), true) => match async { client_for(&c.target).await?.whoami().await }.await {
            Ok(_) => (Some(true), None),
            Err(e) => (Some(false), Some(format!("{e:#}"))),
        },
        _ => (None, None),
    };
    let rt = runtime();
    let count = |state: &str| rt.live.values().filter(|v| v["state"] == state).count();
    Ok(Status {
        signed_in,
        connection: connection.map(|c| json!({
            "target": c.target, "teamName": c.team_name, "boardName": c.board_name, "handle": c.handle,
        })),
        healthy,
        error,
        following: count("following"),
        working: count("working") + count("waiting"),
    })
}

/// Opens the sign-in card in Settings. The token travels only in the card's answer.
pub(crate) async fn sign_in(sink: Sink) -> Result<Value, Fail> {
    crate::secrets::request_settings(
        SETTINGS_SESSION,
        "Connect Vercel Board. Create a token at vercel.com/account/tokens, scoped to the team that holds your board. Carbon keeps it on this server.",
        "VERCEL_TOKEN",
        "Vercel access token",
        carbon_proto::SecretTarget::BoardCredential,
        &sink,
    )
    .map_err(|e| Fail::from(anyhow!(e)))
}

/// Checks a token against Vercel before it is kept: the secret card's last step.
pub(crate) async fn save_token(token: &str) -> Result<(), String> {
    let user = vercel_get("/v2/user", token).await.map_err(|e| format!("{e:#}"))?;
    if user["user"].is_null() {
        return Err("Vercel did not accept this token.".into());
    }
    crate::issues::set_credential(CREDENTIAL, Some(token)).await?;
    if let Some(service) = SERVICE.get() {
        service.changed();
    }
    Ok(())
}

async fn vercel_get(path: &str, token: &str) -> Result<Value> {
    let response = crate::http()
        .get(format!("https://api.vercel.com{path}"))
        .bearer_auth(token)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .context("Could not reach Vercel.")?;
    let status = response.status();
    let body: Value = response.json().await.unwrap_or_default();
    if !status.is_success() {
        bail!("Vercel answered {status}: {}", body["error"]["message"].as_str().unwrap_or("refused the token"));
    }
    Ok(body)
}

/// The teams the stored token can see, for the picker.
pub(crate) async fn teams() -> Result<Value, Fail> {
    let token = token().await.context("Sign in to Vercel first.")?;
    let body = vercel_get("/v2/teams?limit=100", &token).await?;
    let teams: Vec<Value> = body["teams"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| json!({ "id": t["id"], "slug": t["slug"], "name": t["name"] }))
        .collect();
    Ok(json!(teams))
}

/// A team's boards, for the picker.
pub(crate) async fn boards(team: String) -> Result<Value, Fail> {
    let cli = client_for(&Target::Team { team, board: None }).await?;
    Ok(cli.boards().await?)
}

/// Connects this server to a board, once it answers as someone.
pub(crate) async fn connect(target: Target, team_name: Option<String>, board_name: Option<String>) -> Result<Value, Fail> {
    if let Target::Url { url } = &target {
        let parsed = reqwest::Url::parse(url).ok().filter(|u| matches!(u.scheme(), "http" | "https"));
        parsed.context("Enter the board's URL, like http://127.0.0.1:4100/api/board.")?;
    }
    let me = client_for(&target).await?.whoami().await?;
    let actor = me["principal"].as_str().or(me["actor"].as_str()).context("Board did not say who you are.")?.to_owned();
    let connection = Connection {
        target,
        team_name,
        board_name,
        actor,
        handle: me["handle"].as_str().map(str::to_owned),
        email: me["email"].as_str().map(str::to_owned),
    };
    let service = service()?;
    service
        .save(|s| {
            if s.connection.as_ref().map(|c| &c.target) != Some(&connection.target) {
                s.allowed.clear();
            }
            s.connection = Some(connection);
        })
        .await?;
    service.changed();
    reconcile();
    settle_soon();
    Ok(serde_json::to_value(status(false).await?).unwrap_or_default())
}

/// Stops every listener, worker and renewal, gives back the tasks Carbon holds,
/// and forgets the token, the connection and the CLI's private home.
pub(crate) async fn disconnect() -> Result<Value, Fail> {
    let service = service()?;
    let held: Vec<_> = {
        let mut rt = runtime();
        for (_, (_, task)) in rt.tasks.drain() {
            task.abort();
        }
        rt.live.clear();
        rt.renewals.drain().map(|(session, renewal)| {
            renewal.abort();
            session
        }).collect()
    };
    if let Some(connection) = connection().await {
        if let Ok(board) = client_for(&connection.target).await {
            for task in automations::held_tasks(&held).await {
                if let Err(e) = board.release(&task).await {
                    eprintln!("[board disconnect] release {task}: {e:#}");
                }
            }
        }
    }
    service.save(|s| *s = Saved::default()).await?;
    crate::issues::set_credential(CREDENTIAL, None).await.map_err(|e| anyhow!(e))?;
    let _ = std::fs::remove_dir_all(cli_home(&service.home));
    service.changed();
    reconcile();
    Ok(serde_json::to_value(status(false).await?).unwrap_or_default())
}

/// Who reads a channel, and whether Carbon may post there, for the editor's warning.
pub(crate) async fn channel(channel: String) -> Result<Value, Fail> {
    let channel = Trigger { channel, ..Trigger::default() }.normalized()?.channel;
    let (board, connection) = client().await?;
    let exists = board.channel_exists(&channel).await?;
    if !exists {
        return Ok(json!({ "channel": channel, "exists": false, "private": true, "others": [], "allowed": true }));
    }
    let grants = board.grants().await.unwrap_or_default();
    let syncs = board.syncs(&channel).await.unwrap_or_default();
    let readers = trigger::readers(&grants, &channel, &connection.actor, connection.email.as_deref(), &syncs);
    let allowed = service()?.saved.lock().await.allowed.contains(&channel);
    Ok(json!({
        "channel": channel,
        "exists": true,
        "private": readers.private,
        "others": readers.others,
        "allowed": allowed,
    }))
}

/// The per-channel opt-in to post where others read, or taking it back.
pub(crate) async fn allow(channel: String, allowed: bool) -> Result<(), Fail> {
    let channel = Trigger { channel, ..Trigger::default() }.normalized()?.channel;
    service()?
        .save(|s| {
            s.allowed.retain(|c| c != &channel);
            if allowed {
                s.allowed.push(channel);
            }
        })
        .await?;
    Ok(())
}

#[cfg(test)]
#[path = "local.rs"]
pub(crate) mod local;

/// Against a real `vb serve`, so each Board command and flag Carbon relies on is checked as Board answers it.
#[cfg(test)]
mod live {
    use super::cli::{reason, Board, Event, Filters, Follow, Message};
    use super::local;
    use super::trigger::{fit, readers, reply_text, Kinds, Readers, Trigger, TASK_NOTE_LIMIT};
    use std::time::Duration;

    async fn next(follow: &mut Follow) -> Event {
        tokio::time::timeout(Duration::from_secs(20), follow.events.recv())
            .await
            .expect("an event in time")
            .expect("the tail still open")
            .expect("an event Carbon reads")
    }

    async fn me(b: &local::Local) -> (String, String) {
        let who = b.cli.whoami().await.unwrap();
        (who["principal"].as_str().unwrap().to_owned(), who["handle"].as_str().unwrap().to_owned())
    }

    #[tokio::test]
    async fn a_channel_carbon_makes_is_read_by_the_user_alone() {
        let Some(b) = local::start().await else { return };
        let (me, _) = me(&b).await;
        assert!(!b.cli.channel_exists("carbon/mine").await.unwrap());
        b.cli.create_private_channel("carbon/mine").await.unwrap();
        assert!(b.cli.channel_exists("carbon/mine").await.unwrap());
        let grants = b.cli.grants().await.unwrap();
        let syncs = b.cli.syncs("carbon/mine").await.unwrap();
        assert_eq!(readers(&grants, "carbon/mine", &me, None, &syncs), Readers { private: true, others: vec![] });
        // Board's own default still lets the whole team read every other channel.
        let open = readers(&grants, "team/dev", &me, None, &[]);
        assert!(!open.private);
        assert!(open.others.contains(&"everyone on the team".to_owned()), "{open:?}");
    }

    #[tokio::test]
    async fn tail_filters_labels_by_thread_and_mentions_and_the_trigger_adds_kind_and_schema() {
        let Some(b) = local::start().await else { return };
        let (me, handle) = me(&b).await;
        b.cli.create_private_channel("t/f").await.unwrap();
        let head = b.cli.head("t/f").await.unwrap();
        let bugs = Filters { labels: vec![("kind".into(), "bug".into())], mention: None };
        let mut follow = b.cli.follow("t/f", &bugs, &head).await.unwrap();
        let bug = b.post(&["t/f", "checkout fails", "--label", "kind=bug"]).await;
        b.post(&["t/f", "dark mode", "--label", "kind=feature"]).await;
        let reply = b.post(&[&bug, "still failing"]).await;
        let root = next(&mut follow).await.message.unwrap();
        let answer = next(&mut follow).await.message.unwrap();
        assert_eq!((root.id.as_str(), answer.id.as_str()), (bug.as_str(), reply.as_str()));
        assert_eq!(answer.root(), bug);

        let mut trigger = Trigger { channel: "t/f".into(), labels: vec!["kind=bug".into()], ..Trigger::default() };
        assert!(trigger.matches(&root, &me) && trigger.matches(&answer, &me));
        trigger.messages = Kinds::Threads;
        assert!(trigger.matches(&root, &me) && !trigger.matches(&answer, &me));
        trigger.messages = Kinds::Replies;
        assert!(!trigger.matches(&root, &me) && trigger.matches(&answer, &me));
        drop(follow);

        let head = b.cli.head("t/f").await.unwrap();
        let mine = Filters { labels: vec![], mention: Some("me".into()) };
        let mut follow = b.cli.follow("t/f", &mine, &head).await.unwrap();
        b.post(&["t/f", "nobody in particular"]).await;
        let mentioned = b.post(&["t/f", &format!("look at this @{handle}")]).await;
        assert_eq!(next(&mut follow).await.message.unwrap().id, mentioned);

        let posted = b
            .vb(&["post", "t/f", "--schema", "git-commit@1", r#"{"sha":"0123456789abcdef0123456789abcdef01234567","title":"fix"}"#])
            .await;
        let data: Message = serde_json::from_value(posted["message"].clone()).unwrap();
        let commits = |schema: &str| Trigger { channel: "t/f".into(), schema: Some(schema.into()), ..Trigger::default() };
        assert!(commits("git-commit").matches(&data, &me));
        assert!(commits("git-commit@1").matches(&data, &me));
        assert!(!commits("git-commit@2").matches(&data, &me));
        assert!(!commits("git-commit").matches(&root, &me));
    }

    async fn task(b: &local::Local, text: &str, label: &str) -> String {
        b.vb(&["tasks", "create", "t/w", text, "--label", label]).await["task"]["id"].as_str().unwrap().to_owned()
    }

    async fn state(b: &local::Local, id: &str) -> String {
        let doc = b.vb(&["read", id]).await;
        let text = doc.to_string();
        ["completed", "claimed", "ready", "failed"]
            .into_iter()
            .find(|s| text.contains(&format!("\"board.task\":\"{s}\"")))
            .unwrap_or("unknown")
            .to_owned()
    }

    #[tokio::test]
    async fn a_worker_claims_renews_completes_releases_and_loses_an_expired_lease() {
        let Some(b) = local::start().await else { return };
        let fixes = vec![("step".to_owned(), "fix".to_owned())];
        let first = task(&b, "fix the login loop", "step=fix").await;
        task(&b, "write the docs", "step=docs").await;

        let claimed = b.cli.claim_ready("t/w", &fixes, Duration::from_secs(1)).await.unwrap().expect("a ready task");
        assert_eq!(claimed.task.id, first);
        assert!(b.cli.claim_ready("t/w", &fixes, Duration::from_secs(1)).await.unwrap().is_none(), "only one carries the label");
        b.cli.renew(&first).await.unwrap();
        let long = "The fix moves the redirect check before the session read. ".repeat(60);
        assert!(b.cli.complete(&first, &long).await.is_err(), "Board refuses a result past its limit");
        b.cli.complete(&first, &fit(&long, TASK_NOTE_LIMIT, "Carbon")).await.unwrap();
        assert_eq!(state(&b, &first).await, "completed");

        let second = task(&b, "fix the flaky test", "step=fix").await;
        assert_eq!(b.cli.claim_ready("t/w", &fixes, Duration::from_secs(1)).await.unwrap().unwrap().task.id, second);
        b.cli.release(&second).await.unwrap();
        assert_eq!(state(&b, &second).await, "ready");
        assert_eq!(b.cli.claim_ready("t/w", &fixes, Duration::from_secs(1)).await.unwrap().unwrap().task.id, second);
        b.cli.release(&second).await.unwrap();

        // Board's shortest lease, outlived.
        let third = task(&b, "fix the typo", "step=late").await;
        b.vb(&["tasks", "claim", &third, "--lease", "30s", "--as", "carbon"]).await;
        tokio::time::sleep(Duration::from_secs(32)).await;
        let lost = b.cli.renew(&third).await.unwrap_err();
        assert_eq!(reason(&lost), Some("claim_lost"), "{lost:#}");
        assert!(b.cli.complete(&third, "done").await.is_err());
    }

    #[tokio::test]
    async fn a_reply_past_boards_limit_is_cut_to_fit_and_posts_once() {
        let Some(b) = local::start().await else { return };
        b.cli.create_private_channel("t/r").await.unwrap();
        let root = b.post(&["t/r", "summarise the incident"]).await;
        let long = "The incident began when the cache filled. ".repeat(500);
        assert!(b.cli.reply(&root, &long, "carbon-run-raw").await.is_err(), "Board refuses a message past its limit");

        let text = reply_text(&long, "Carbon session “Triage”");
        let posted = b.cli.reply(&root, &text, "carbon-run-1").await.unwrap();
        assert!(posted.text.encode_utf16().count() <= 10_000);
        assert!(posted.text.contains("Cut to fit Board's 10,000-character limit"), "{}", &posted.text[posted.text.len() - 200..]);
        assert_eq!(posted.root(), root);
        assert_eq!(posted.by.profile.as_deref(), Some("carbon"));
        let again = b.cli.reply(&root, &text, "carbon-run-1").await.unwrap();
        assert_eq!(again.id, posted.id, "a retried reply posts once");
    }
}
