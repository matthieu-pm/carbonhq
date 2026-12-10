//! A task on a machine that cannot reach its parent's server: the parent's
//! server pulls the result instead, once, across restarts and races (#418).
//!
//! Two real `carbon-serve` processes. The parent's server lists the child's
//! in `servers.json`; the child's lists nothing, so its push fails, except in
//! the race, where it lists the parent too.

#![cfg(all(feature = "serve", unix))]

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::{
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::UnixStream,
    process::{Child, Command},
    time::timeout,
};

const PARENT: &str = "0193a8f0-0000-7000-8000-00000000000a";
const CHILD: &str = "0193a8f0-0000-7000-8000-00000000000b";

/// One server's home, its fixed port and its running process.
struct Server {
    root: PathBuf,
    port: u16,
    process: Option<Child>,
}

impl Server {
    fn new(label: &str, session: &str) -> Self {
        let root = PathBuf::from("/tmp").join(format!("carbon-pull-{label}-{}", uuid::Uuid::now_v7()));
        for dir in ["data/claude/projects/fixture", "data/sessions", "bin", "repo"] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        let repo = root.join("repo");
        for args in [
            vec!["init", "-q", "-b", "main"],
            vec!["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-q", "--allow-empty", "-m", "fixture"],
        ] {
            assert!(std::process::Command::new("git").args(args).current_dir(&repo).status().unwrap().success());
        }
        let row = json!([{
            "sessionId": session, "harness": "claude_code", "cwd": repo, "projectPath": repo,
            "branch": "main", "worktreeName": null, "title": label, "titleLocked": true,
            "model": "sonnet", "effort": "high", "permissionMode": "plan", "fast": false,
            "status": "idle", "created": "2026-12-10T12:00:00Z", "modified": "2026-12-10T12:00:00Z",
            "archived": false, "pinned": false,
        }]);
        std::fs::write(root.join("data/sessions/index.json"), row.to_string()).unwrap();
        let claude = root.join("bin/claude");
        std::fs::write(
            &claude,
            format!("#!/usr/bin/env python3\n{}", include_str!("../../scripts/fixtures/task-claude.py")),
        )
        .unwrap();
        std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        Self { root, port, process: None }
    }

    fn data(&self) -> PathBuf {
        self.root.join("data")
    }

    /// Lists `other` as a machine this server reaches, under `name`.
    fn reaches(&self, name: &str, other: &Server) {
        let token = std::fs::read_to_string(other.data().join("serve-token")).unwrap();
        self.lists(&[(name, other.port, token.trim())]);
    }

    /// Writes this server's machine list whole: name, port and token each.
    fn lists(&self, machines: &[(&str, u16, &str)]) {
        let servers: Vec<Value> = machines
            .iter()
            .map(|(name, port, _)| json!({ "id": format!("machine-{name}"), "name": name, "url": format!("ws://127.0.0.1:{port}") }))
            .collect();
        std::fs::write(self.data().join("servers.json"), Value::from(servers).to_string()).unwrap();
        let credentials: serde_json::Map<String, Value> = machines
            .iter()
            .map(|(name, _, token)| (format!("server:machine-{name}"), json!(token)))
            .collect();
        std::fs::write(self.data().join("credentials.json"), Value::from(credentials).to_string()).unwrap();
    }

    /// The task registry, read or rewritten whole while the server is stopped.
    fn registry_path(&self) -> PathBuf {
        std::fs::read_dir(self.data().join("delegated-tasks"))
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .find(|path| {
                path.extension().is_some_and(|e| e == "json")
                    && std::fs::read_to_string(path).unwrap().contains("wake_operation")
            })
            .expect("no task registry")
    }

    async fn start(&mut self) {
        let data = self.data();
        let child = Command::new(env!("CARGO_BIN_EXE_carbon-serve"))
            .args(["--port", &self.port.to_string()])
            .env("CARBON_HOME", &data)
            .env("HOME", &data)
            .env("CLAUDE_CONFIG_DIR", data.join("claude"))
            .env("CARBON_NO_ANALYTICS", "1")
            .env("CARBON_TASK_PULL_MS", "200")
            .env(
                "PATH",
                std::env::join_paths(
                    std::iter::once(self.root.join("bin"))
                        .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())),
                )
                .unwrap(),
            )
            .stdout(Stdio::null())
            .stderr(Stdio::from(
                std::fs::OpenOptions::new().create(true).append(true).open(self.root.join("server.log")).unwrap(),
            ))
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let pid = child.id();
        self.process = Some(child);
        let ready = timeout(Duration::from_secs(20), async {
            loop {
                let owner = std::fs::read_to_string(data.join("serve-port"))
                    .ok()
                    .and_then(|s| s.lines().nth(2)?.parse::<u32>().ok());
                if owner.is_some()
                    && owner == pid
                    && data.join("serve-token").exists()
                    && UnixStream::connect(data.join("carbon.sock")).await.is_ok()
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        assert!(ready.is_ok(), "server never listened: {}", self.log());
    }

    async fn stop(&mut self) {
        if let Some(mut process) = self.process.take() {
            process.kill().await.unwrap();
            process.wait().await.unwrap();
        }
    }

    fn log(&self) -> String {
        std::fs::read_to_string(self.root.join("server.log")).unwrap_or_default()
    }

    async fn ask(&self, request: Value) -> Value {
        let ask = async {
            let mut stream = UnixStream::connect(self.data().join("carbon.sock")).await.unwrap();
            stream.write_all(format!("{request}\n").as_bytes()).await.unwrap();
            let mut response = String::new();
            BufReader::new(stream).read_line(&mut response).await.unwrap();
            serde_json::from_str::<Value>(&response).unwrap()
        };
        timeout(Duration::from_secs(30), ask).await.expect("socket request timed out")
    }

    /// A serve command over the WebSocket, as another machine sends one.
    async fn call(&self, command: &str, args: Value) -> Value {
        let token = std::fs::read_to_string(self.data().join("serve-token")).unwrap();
        let (mut socket, _) = tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{}", self.port)).await.unwrap();
        socket
            .send(tokio_tungstenite::tungstenite::Message::text(json!({"v":1,"token":token.trim()}).to_string()))
            .await
            .unwrap();
        socket
            .send(tokio_tungstenite::tungstenite::Message::text(
                json!({"id":1,"cmd":command,"args":args}).to_string(),
            ))
            .await
            .unwrap();
        timeout(Duration::from_secs(30), async {
            loop {
                let frame = socket.next().await.unwrap().unwrap();
                if !frame.is_text() {
                    continue;
                }
                let reply: Value = serde_json::from_str(frame.to_text().unwrap()).unwrap();
                if reply["id"] == 1 {
                    assert!(reply.get("err").is_none(), "{reply}");
                    return reply["ok"].clone();
                }
            }
        })
        .await
        .unwrap()
    }

    async fn task(&self, id: &str) -> Value {
        let answer = self.ask(json!({"v":19,"cmd":"task","action":"status","taskId":id})).await;
        assert_eq!(answer["status"], "task", "{answer}");
        answer["task"].clone()
    }

    /// The completion prompts this server's sessions received for `task`.
    fn wakes(&self, task: &str) -> usize {
        let needle = format!("Delegated task {task} completed.");
        std::fs::read_to_string(self.data().join("received.jsonl"))
            .unwrap_or_default()
            .lines()
            .filter(|line| line.contains(&needle))
            .count()
    }

    fn watched(&self) -> Value {
        std::fs::read(self.data().join("delegated-tasks/remote.json"))
            .map(|bytes| serde_json::from_slice(&bytes).unwrap())
            .unwrap_or(json!({}))
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// The parent's server delegates `text` to the child session on `child`.
async fn delegate(parent: &Server, key: &str, text: &str) -> String {
    let answer = parent
        .ask(json!({"v":19,"cmd":"on_machine","machine":"child","request":{
            "cmd":"send_message","sessionId":CHILD,"fromSessionId":PARENT,"prompt":text,
            "durable":true,"requestId":key,"task":{"awaited":false}}}))
        .await;
    assert_eq!(answer["status"], "recorded", "{answer}\n{}", parent.log());
    assert_eq!(answer["response"]["status"], "task", "{answer}");
    answer["response"]["task"]["taskId"].as_str().unwrap().to_owned()
}

async fn until<F, Fut>(what: &str, servers: [&Server; 2], mut check: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let done = timeout(Duration::from_secs(30), async {
        while !check().await {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await;
    assert!(done.is_ok(), "timed out waiting for {what}\nparent:\n{}\nchild:\n{}", servers[0].log(), servers[1].log());
}

/// Lets the child's held turn finish, as `task-claude.py` waits for.
fn release(child: &Server) {
    std::fs::write(child.data().join(format!("finish-{CHILD}")), "").unwrap();
}

/// Waits for the child's result, then for the pull to land it, and checks
/// it landed once with the child's state saying so.
async fn delivered_once(parent: &Server, child: &Server, task: &str) {
    until("the result to reach the parent", [parent, child], || async {
        child.task(task).await["completionDelivery"].is_object() && parent.wakes(task) > 0
    })
    .await;
    // Further pull rounds must not add a second wake.
    tokio::time::sleep(Duration::from_millis(1000)).await;
    assert_eq!(parent.wakes(task), 1, "{}", parent.log());
    let status = child.task(task).await;
    assert!(status["deliveryError"].is_null(), "{status}");
    assert!(status.get("completionPending").is_none(), "{status}");
    assert_eq!(status["completionDelivery"]["sessionId"], PARENT);
    until("the parent to stop watching the task", [parent, child], || async {
        parent.watched()["tasks"].get(task).is_none()
    })
    .await;
}

async fn pair() -> (Server, Server) {
    let mut parent = Server::new("parent", PARENT);
    let mut child = Server::new("child", CHILD);
    child.start().await;
    parent.reaches("child", &child);
    parent.start().await;
    (parent, child)
}

#[tokio::test]
async fn an_unreachable_parent_pulls_the_result() {
    let (mut parent, mut child) = pair().await;
    let task = delegate(&parent, "pull-1", "plain work").await;
    assert!(parent.watched()["tasks"].get(&task).is_some(), "{}", parent.watched());
    delivered_once(&parent, &child, &task).await;
    // The child has no route to the parent, so only a pull could have done it.
    assert!(!child.data().join("servers.json").exists());
    parent.stop().await;
    child.stop().await;
}

#[tokio::test]
async fn a_parent_restarted_before_the_pull_still_collects() {
    let (mut parent, mut child) = pair().await;
    let task = delegate(&parent, "restart-parent", "TASK_HOLD work").await;
    parent.stop().await;
    assert!(parent.watched()["tasks"].get(&task).is_some(), "the watch must survive the stop");
    release(&child);
    until("the child to wait for a pull", [&parent, &child], || async {
        let status = child.task(&task).await;
        status["result"].is_object() && status["completionPending"].is_string()
    })
    .await;
    let status = child.task(&task).await;
    assert!(status["deliveryError"].is_null(), "pending pull is not an error: {status}");
    assert_eq!(parent.wakes(&task), 0);
    parent.start().await;
    delivered_once(&parent, &child, &task).await;
    parent.stop().await;
    child.stop().await;
}

#[tokio::test]
async fn a_child_restarted_before_the_pull_still_delivers() {
    let (mut parent, mut child) = pair().await;
    let task = delegate(&parent, "restart-child", "TASK_HOLD work").await;
    parent.stop().await;
    release(&child);
    until("the child to wait for a pull", [&parent, &child], || async {
        child.task(&task).await["completionPending"].is_string()
    })
    .await;
    child.stop().await;
    child.start().await;
    let status = child.task(&task).await;
    assert!(status["completionPending"].is_string(), "pending survives a restart: {status}");
    assert!(status["completionDelivery"].is_null());
    parent.start().await;
    delivered_once(&parent, &child, &task).await;
    parent.stop().await;
    child.stop().await;
}

#[tokio::test]
async fn a_duplicate_pull_delivers_once() {
    let (mut parent, mut child) = pair().await;
    let task = delegate(&parent, "duplicate", "TASK_HOLD work").await;
    parent.stop().await;
    release(&child);
    until("the child to wait for a pull", [&parent, &child], || async {
        child.task(&task).await["completionPending"].is_string()
    })
    .await;
    // Pull by hand, as a parent whose acknowledgement was lost would: the
    // same completion answered twice at once, then once more.
    let owed = child.call("task_completions", json!({"taskIds":[task]})).await;
    assert_eq!(owed["open"], json!([task]), "{owed}");
    let forward = owed["completions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["taskId"] == task.as_str())
        .unwrap_or_else(|| panic!("{owed}"))["forward"]
        .clone();
    parent.start().await;
    let (one, two) = tokio::join!(parent.call("orchestrate", forward.clone()), parent.call("orchestrate", forward.clone()));
    let three = parent.call("orchestrate", forward.clone()).await;
    let delivery = one["response"]["delivery"].clone();
    assert_eq!(delivery["requestId"], format!("task-result-{task}"), "{one}");
    assert_eq!(two["response"]["delivery"]["messageId"], delivery["messageId"]);
    assert_eq!(three["response"]["delivery"]["messageId"], delivery["messageId"]);
    for _ in 0..2 {
        child.call("task_completion_delivered", json!({"taskId":task,"delivery":delivery})).await;
    }
    delivered_once(&parent, &child, &task).await;
    assert_eq!(child.task(&task).await["completionDelivery"]["messageId"], delivery["messageId"]);
    let owed = child.call("task_completions", json!({"taskIds":[task]})).await;
    assert_eq!(owed, json!({"completions":[],"open":[]}));
    parent.stop().await;
    child.stop().await;
}

#[tokio::test]
async fn a_push_racing_a_pull_delivers_once() {
    let (mut parent, mut child) = pair().await;
    // Both directions open: the child pushes while the parent pulls.
    child.stop().await;
    child.reaches("parent", &parent);
    child.start().await;
    let task = delegate(&parent, "race", "TASK_HOLD work").await;
    release(&child);
    // And a third party pulling by hand at the same moment.
    let manual = async {
        for _ in 0..40 {
            let owed = child.call("task_completions", json!({"taskIds":[task]})).await;
            for completion in owed["completions"].as_array().unwrap() {
                if completion["taskId"] != task.as_str() {
                    continue;
                }
                let answer = parent.call("orchestrate", completion["forward"].clone()).await;
                let delivery = answer["response"]["delivery"].clone();
                child.call("task_completion_delivered", json!({"taskId":task,"delivery":delivery})).await;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    };
    manual.await;
    delivered_once(&parent, &child, &task).await;
    let messages = std::fs::read_dir(parent.data().join("agent-inbox"))
        .unwrap()
        .filter_map(|entry| std::fs::read(entry.ok()?.path()).ok())
        .filter_map(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .filter(|record| record["summary"]["requestId"] == format!("task-result-{task}"))
        .count();
    assert_eq!(messages, 1, "one inbox message for the completion");
    parent.stop().await;
    child.stop().await;
}

/// Holds the child's result until the parent's server is stopped, so the
/// child is left waiting on a pull.
async fn pending_with_parent_down(parent: &mut Server, child: &Server, key: &str) -> String {
    let task = delegate(parent, key, "TASK_HOLD work").await;
    parent.stop().await;
    release(child);
    until("the child to wait for a pull", [&*parent, child], || async {
        child.task(&task).await["completionPending"].is_string()
    })
    .await;
    task
}

#[tokio::test]
async fn an_error_an_older_build_wrote_is_still_pulled() {
    let (mut parent, mut child) = pair().await;
    let task = pending_with_parent_down(&mut parent, &child, "old-error").await;
    child.stop().await;
    // Rewrite the record the way the build before pulling left it.
    let path = child.registry_path();
    let mut registry: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    let record = &mut registry["tasks"][&task];
    record.as_object_mut().unwrap().remove("delivery_refused");
    let summary = record["summary"].as_object_mut().unwrap();
    summary.remove("completionPending");
    summary.insert(
        "deliveryError".into(),
        json!("completion delivery was not accepted; the parent server must be reachable from this server"),
    );
    std::fs::write(&path, registry.to_string()).unwrap();
    child.start().await;
    let owed = child.call("task_completions", json!({"taskIds":[task]})).await;
    let offered = owed["completions"].as_array().unwrap().iter().filter(|c| c["taskId"] == task.as_str()).count();
    assert_eq!(offered, 1, "{owed}");
    assert_eq!(owed["open"], json!([task]));
    parent.start().await;
    delivered_once(&parent, &child, &task).await;
    parent.stop().await;
    child.stop().await;
}

#[tokio::test]
async fn a_deleted_parent_session_is_refused_for_good() {
    let (mut parent, mut child) = pair().await;
    let task = pending_with_parent_down(&mut parent, &child, "deleted-parent").await;
    // Delete the parent session with nothing pulling meanwhile.
    std::fs::remove_file(parent.data().join("servers.json")).unwrap();
    parent.start().await;
    parent.call("delete_session", json!({"sessionId":PARENT})).await;
    parent.stop().await;
    parent.reaches("child", &child);
    parent.start().await;
    until("the child to record the refusal", [&parent, &child], || async {
        child.task(&task).await["deliveryError"].is_string()
    })
    .await;
    let status = child.task(&task).await;
    assert!(status["deliveryError"].as_str().unwrap().contains("deleted"), "{status}");
    assert!(status.get("completionPending").is_none(), "{status}");
    assert!(status["completionDelivery"].is_null());
    let owed = child.call("task_completions", json!({"taskIds":[task]})).await;
    assert_eq!(owed, json!({"completions":[],"open":[]}));
    assert_eq!(parent.wakes(&task), 0);
    parent.stop().await;
    child.stop().await;
}

/// A machine that admits a connection and then never answers a command.
async fn silent_machine() -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else { return };
            tokio::spawn(async move {
                let Ok(mut socket) = tokio_tungstenite::accept_async(stream).await else { return };
                let _hello = socket.next().await;
                let _ = socket.send(tokio_tungstenite::tungstenite::Message::text("{}")).await;
                while let Some(Ok(_)) = socket.next().await {}
            });
        }
    });
    port
}

#[tokio::test]
async fn a_silent_machine_does_not_hold_back_the_others() {
    let silent = silent_machine().await;
    let mut parent = Server::new("parent", PARENT);
    let mut child = Server::new("child", CHILD);
    child.start().await;
    let token = std::fs::read_to_string(child.data().join("serve-token")).unwrap();
    parent.lists(&[("silent", silent, "any"), ("child", child.port, token.trim())]);
    // The silent machine holds a task too, so every round asks it.
    std::fs::create_dir_all(parent.data().join("delegated-tasks")).unwrap();
    std::fs::write(
        parent.data().join("delegated-tasks/remote.json"),
        json!({"version":1,"tasks":{"silent-task":{"machine":"machine-silent"}}}).to_string(),
    )
    .unwrap();
    parent.start().await;
    let started = std::time::Instant::now();
    let task = delegate(&parent, "beside-silent", "plain work").await;
    // One stuck round would hold the next for the whole minute a pull may take.
    delivered_once(&parent, &child, &task).await;
    assert!(started.elapsed() < Duration::from_secs(20), "took {:?}", started.elapsed());
    assert!(parent.watched()["tasks"].get("silent-task").is_some());
    parent.stop().await;
    child.stop().await;
}
