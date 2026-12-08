//! What Carbon asks of a board, behind one trait. Today the only backend is
//! Carbon Board in this process ([`Native`]); a Vercel Board backend would be
//! a second implementation, and nothing above this file would change.
use super::engine::{BoardError, Caller, Engine, Filters as EngineFilters};
use anyhow::Result;
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{sync::mpsc, task::JoinHandle};

/// The profile Carbon writes as, so its messages read "carbon via <user>" and
/// a reply it posts never starts another run.
pub(crate) const PROFILE: &str = "carbon";
/// How long Carbon's own claims hold before they need renewing.
pub(crate) const LEASE_SECS: u64 = 300;

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct By {
    #[serde(default)]
    pub actor: String,
    #[serde(default)]
    pub principal: String,
    #[serde(default)]
    pub profile: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Author {
    #[serde(default)]
    pub handle: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub(crate) struct Block {
    #[serde(default)]
    pub schema: String,
    #[serde(default)]
    pub version: Option<u32>,
}

/// A message as Board's wire has it, read field by field: a field a backend
/// leaves out costs that field and never the event.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Message {
    pub id: String,
    #[serde(default)]
    pub channel: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub re: Option<String>,
    #[serde(default)]
    pub labels: BTreeMap<String, String>,
    #[serde(default)]
    pub by: By,
    #[serde(default)]
    pub author: Option<Author>,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub deleted: bool,
    #[serde(default)]
    pub blocks: Vec<Block>,
    #[serde(default)]
    pub task: Option<Value>,
}

impl Message {
    /// The thread's root: itself for a root, else what it replied in.
    pub fn root(&self) -> &str {
        self.re.as_deref().unwrap_or(&self.id)
    }

    /// Who wrote it, as Board shows them: "Ada (@ada)", or a handle.
    pub fn author_label(&self) -> String {
        let author = self.author.clone().unwrap_or_default();
        match (author.name, author.handle) {
            (Some(name), Some(handle)) if name != handle => format!("{name} (@{handle})"),
            (_, Some(handle)) => format!("@{handle}"),
            (Some(name), None) => name,
            (None, None) => self.by.actor.clone(),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Event {
    pub cursor: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub message: Option<Message>,
}

/// A thread: its root and replies, oldest first.
#[allow(dead_code)]
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub(crate) struct Thread {
    pub message: Message,
    #[serde(default)]
    pub replies: Vec<Message>,
}

/// What a claim answers: the task's root.
#[derive(Clone, Debug)]
pub(crate) struct Claimed {
    pub task: Message,
}

/// The `code` of a board's refusal anywhere in an error's chain, which is what a caller branches on.
pub(crate) fn reason(error: &anyhow::Error) -> Option<&str> {
    error.downcast_ref::<BoardError>().map(|r| r.code.as_str())
}

/// A followed channel's events, ended by dropping it.
pub(crate) struct Follow {
    pub events: mpsc::Receiver<Result<Event>>,
    _task: Aborts,
}

struct Aborts(JoinHandle<()>);
impl Drop for Aborts {
    fn drop(&mut self) {
        self.0.abort();
    }
}

/// Filters a board applies on its side of a follow.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Filters {
    pub labels: Vec<(String, String)>,
    pub mention: Option<String>,
}

/// What Carbon asks of a board. Writes go out as [`PROFILE`] unless
/// [`Board::as_profile`] names another, the way each Atom writes as its own.
#[async_trait]
pub(crate) trait Board: Send + Sync {
    /// The principal Carbon writes for, what its own posts are told apart by.
    fn principal(&self) -> String;
    /// That principal's handle, as `@<handle>/<profile>` mentions spell it.
    #[allow(dead_code)]
    fn handle(&self) -> String;
    /// The same board, writing as `profile` by the same principal.
    #[allow(dead_code)]
    fn as_profile(&self, profile: &str) -> Box<dyn Board>;
    async fn channel_exists(&self, path: &str) -> Result<bool>;
    /// Makes a channel only the owner reads, whatever grants its parents carry, or takes
    /// one that already is. Refuses `channel_not_private` for one anyone else made, wrote
    /// in or reads.
    async fn create_private_channel(&self, path: &str) -> Result<()>;
    /// Who besides the owner reads `path`, by name. Empty means private.
    async fn readers(&self, path: &str) -> Result<Vec<String>>;
    /// The board's newest cursor, where a new follow starts.
    async fn head(&self) -> Result<String>;
    /// Every matching event after `after`, then live ones, until dropped.
    async fn follow(&self, path: &str, filters: &Filters, after: &str) -> Result<Follow>;
    /// A new thread. The key makes a retried post land once. Atoms post and read through this and [`Board::thread`].
    #[allow(dead_code)]
    async fn post(&self, channel: &str, text: &str, labels: &BTreeMap<String, String>, key: &str) -> Result<Message>;
    /// A reply in the thread of `id`. The key makes a retried reply post once.
    async fn reply(&self, id: &str, text: &str, key: &str) -> Result<Message>;
    /// The whole thread of any message in it, root first.
    #[allow(dead_code)]
    async fn thread(&self, id: &str) -> Result<Thread>;
    /// A channel's newest `limit` threads, as Board's `GET /threads` answers them.
    #[allow(dead_code)]
    async fn threads(&self, channel: &str, limit: usize) -> Result<Value>;
    /// A new thread that is a task. The key makes a retried create land once.
    #[allow(dead_code)]
    async fn create_task(&self, channel: &str, text: &str, labels: &BTreeMap<String, String>, key: &str) -> Result<Message>;
    /// Claims the task `id` for [`LEASE_SECS`].
    #[allow(dead_code)]
    async fn claim(&self, id: &str) -> Result<Claimed>;
    /// The oldest ready task in `path` carrying every label, waiting up to `wait` for one.
    async fn claim_ready(&self, path: &str, labels: &[(String, String)], wait: Duration) -> Result<Option<Claimed>>;
    async fn renew(&self, id: &str) -> Result<()>;
    async fn complete(&self, id: &str, result: &str) -> Result<()>;
    async fn release(&self, id: &str) -> Result<()>;
}

/// Carbon Board in this process, written to as the owner's `carbon` profile.
pub(crate) struct Native {
    engine: Arc<Engine>,
    caller: Caller,
    /// The claims Carbon holds, by task, kept on disk so a restarted server
    /// can still complete or release what it claimed before.
    claims: Arc<Mutex<HashMap<String, (u64, String)>>>,
    claims_path: PathBuf,
}

fn refused(e: BoardError) -> anyhow::Error {
    anyhow::Error::new(e)
}

fn read<T: serde::de::DeserializeOwned>(value: Value) -> Result<T> {
    Ok(serde_json::from_value(value)?)
}

impl Native {
    pub fn new(engine: Arc<Engine>) -> Self {
        let claims_path = engine.dir.join("carbon-claims.json");
        let claims = std::fs::read(&claims_path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let caller = Caller::new(engine.owner.clone(), Some(PROFILE.into()));
        Native { engine, caller, claims: Arc::new(Mutex::new(claims)), claims_path }
    }

    fn keep_claim(&self, task: &Message, claim: &Value) {
        let epoch = claim["epoch"].as_u64().unwrap_or(0);
        let token = claim["token"].as_str().unwrap_or_default().to_owned();
        self.keep(&task.id, Some((epoch, token)));
    }

    fn keep(&self, id: &str, claim: Option<(u64, String)>) {
        let mut claims = self.claims.lock().unwrap_or_else(|e| e.into_inner());
        match claim {
            Some(c) => claims.insert(id.to_owned(), c),
            None => claims.remove(id),
        };
        if let Ok(bytes) = serde_json::to_vec(&*claims) {
            let _ = crate::store::write_private_atomic(&self.claims_path, &bytes);
        }
    }

    fn proof(&self, id: &str) -> Value {
        let claims = self.claims.lock().unwrap_or_else(|e| e.into_inner());
        match claims.get(id) {
            Some((epoch, token)) => json!({ "epoch": epoch, "token": token }),
            None => json!({ "epoch": 0, "token": "" }),
        }
    }
}

#[async_trait]
impl Board for Native {
    fn principal(&self) -> String {
        self.engine.owner.id.clone()
    }

    fn handle(&self) -> String {
        self.engine.owner.handle.clone()
    }

    fn as_profile(&self, profile: &str) -> Box<dyn Board> {
        Box::new(Native {
            engine: self.engine.clone(),
            caller: Caller::new(self.engine.owner.clone(), Some(profile.into())),
            claims: self.claims.clone(),
            claims_path: self.claims_path.clone(),
        })
    }

    async fn channel_exists(&self, path: &str) -> Result<bool> {
        Ok(self.engine.lock().channels.contains_key(path))
    }

    async fn create_private_channel(&self, path: &str) -> Result<()> {
        self.engine.create_private_channel(&self.caller, path).map_err(refused)?;
        Ok(())
    }

    async fn readers(&self, path: &str) -> Result<Vec<String>> {
        Ok(self.engine.readers(path))
    }

    async fn head(&self) -> Result<String> {
        Ok(self.engine.head().to_string())
    }

    async fn follow(&self, path: &str, filters: &Filters, after: &str) -> Result<Follow> {
        let engine = self.engine.clone();
        let caller = Caller::new(self.engine.owner.clone(), None);
        let f = EngineFilters {
            channel: Some(path.to_owned()),
            label: filters.labels.iter().map(|(k, v)| format!("{k}={v}")).collect(),
            mentions: filters.mention.clone(),
            ..Default::default()
        };
        let (tx, rx) = mpsc::channel(64);
        let mut cursor = after.to_owned();
        let task = tokio::spawn(async move {
            loop {
                let page = match engine.events(&caller, &f, Some(&cursor), Duration::from_secs(60), false, None).await {
                    Ok(page) => page,
                    Err(e) => {
                        let _ = tx.send(Err(refused(e))).await;
                        return;
                    }
                };
                for event in page["events"].as_array().into_iter().flatten() {
                    if tx.send(read::<Event>(event.clone())).await.is_err() {
                        return;
                    }
                }
                cursor = page["cursor"].as_str().unwrap_or(&cursor).to_owned();
            }
        });
        Ok(Follow { events: rx, _task: Aborts(task) })
    }

    async fn post(&self, channel: &str, text: &str, labels: &BTreeMap<String, String>, key: &str) -> Result<Message> {
        let body = json!({ "channel": channel, "text": text, "labels": labels, "id": key });
        read(self.engine.post(&self.caller, &body).map_err(refused)?["message"].take())
    }

    async fn reply(&self, id: &str, text: &str, key: &str) -> Result<Message> {
        let body = json!({ "re": id, "text": text, "id": key });
        read(self.engine.post(&self.caller, &body).map_err(refused)?["message"].take())
    }

    async fn thread(&self, id: &str) -> Result<Thread> {
        read(self.engine.thread(&self.caller, id, None, None).map_err(refused)?)
    }

    async fn threads(&self, channel: &str, limit: usize) -> Result<Value> {
        let f = EngineFilters { channel: Some(channel.to_owned()), ..Default::default() };
        self.engine.threads(&self.caller, &f, None, None, limit).map_err(refused)
    }

    async fn create_task(&self, channel: &str, text: &str, labels: &BTreeMap<String, String>, key: &str) -> Result<Message> {
        let body = json!({ "channel": channel, "text": text, "labels": labels, "id": key });
        read(self.engine.create_task(&self.caller, &body).map_err(refused)?["task"].take())
    }

    async fn claim(&self, id: &str) -> Result<Claimed> {
        let mut answer = self.engine.claim(&self.caller, id, &json!({ "lease": LEASE_SECS })).map_err(refused)?;
        let task: Message = read(answer["task"].take())?;
        self.keep_claim(&task, &answer["claim"]);
        Ok(Claimed { task })
    }

    async fn claim_ready(&self, path: &str, labels: &[(String, String)], wait: Duration) -> Result<Option<Claimed>> {
        let label: serde_json::Map<String, Value> = labels.iter().map(|(k, v)| (k.clone(), json!(v))).collect();
        let body = json!({ "channel": path, "label": label, "lease": LEASE_SECS, "wait": wait.as_secs_f64().min(300.0) });
        let mut answer = self.engine.claim_ready(&self.caller, &body).await.map_err(refused)?;
        if answer["task"].is_null() {
            return Ok(None);
        }
        let task: Message = read(answer["task"].take())?;
        self.keep_claim(&task, &answer["claim"]);
        Ok(Some(Claimed { task }))
    }

    async fn renew(&self, id: &str) -> Result<()> {
        let mut body = self.proof(id);
        body["lease"] = json!(LEASE_SECS);
        self.engine.by_claim(&self.caller, id, "renew", &body).map_err(refused)?;
        Ok(())
    }

    async fn complete(&self, id: &str, result: &str) -> Result<()> {
        let mut body = self.proof(id);
        body["result"] = json!(result);
        self.engine.by_claim(&self.caller, id, "complete", &body).map_err(refused)?;
        self.keep(id, None);
        Ok(())
    }

    async fn release(&self, id: &str) -> Result<()> {
        self.engine.by_claim(&self.caller, id, "release", &self.proof(id)).map_err(refused)?;
        self.keep(id, None);
        Ok(())
    }
}
