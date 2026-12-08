//! An in-memory board for the Atom tests, following Board's model where the
//! Atoms read it: profiles write as `<principal>+<profile>`, a typed
//! `@<handle>/<profile>` is settled to `@[actor]`, and every post is an event
//! with a cursor. Live checks against Carbon Board itself sit beside step 1's.
use super::{Backend, Me};
use crate::board::backend::{Author, By, Event, Filters, Message};
use anyhow::{bail, Context, Result};
use async_trait::async_trait;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
    time::Duration,
};
use tokio::sync::mpsc;

#[derive(Default)]
struct State {
    messages: Vec<Message>,
    channels: HashSet<String>,
    /// Channels someone besides the user reads.
    open: HashSet<String>,
    /// Task ID to the profile holding it.
    held: HashMap<String, String>,
    /// Task ID to its state.
    tasks: HashMap<String, &'static str>,
    keys: HashMap<String, String>,
}

pub(crate) struct Fake {
    pub me: Me,
    state: Mutex<State>,
}

impl Fake {
    pub(crate) fn new() -> Self {
        Self { me: Me { principal: "local:user:ada".into(), handle: Some("ada".into()) }, state: Mutex::default() }
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap()
    }

    pub(crate) fn open(&self, channel: &str) {
        self.state().open.insert(channel.to_owned());
    }

    pub(crate) fn channels(&self) -> HashSet<String> {
        self.state().channels.clone()
    }

    pub(crate) fn messages(&self) -> Vec<Message> {
        self.state().messages.clone()
    }

    pub(crate) fn task_state(&self, id: &str) -> Option<&'static str> {
        self.state().tasks.get(id).copied()
    }

    /// The user, or someone else, posting as Board would store it.
    pub(crate) fn write(&self, principal: &str, profile: Option<&str>, channel: &str, re: Option<&str>, text: &str) -> Message {
        let mut state = self.state();
        state.channels.insert(channel.to_owned());
        let id = (state.messages.len() + 1).to_string();
        let mut text = text.to_owned();
        // Board settles `@<handle>/<profile>` of an actor it knows into `@[actor]`.
        if let Some(handle) = &self.me.handle {
            for m in state.messages.clone() {
                if let Some(p) = &m.by.profile {
                    text = text.replace(&format!("@{handle}/{p}"), &format!("@[{}+{p}]", m.by.principal));
                }
            }
        }
        let message = Message {
            id: id.clone(),
            channel: channel.to_owned(),
            text,
            re: re.map(|r| state.messages.iter().find(|m| m.id == r).map_or(r.to_owned(), |m| m.root().to_owned())),
            by: By {
                actor: profile.map_or(principal.to_owned(), |p| format!("{principal}+{p}")),
                principal: principal.to_owned(),
                profile: profile.map(str::to_owned),
            },
            author: Some(Author { handle: Some(profile.map_or("ada".into(), |p| format!("ada/{p}"))), name: None, kind: None }),
            ..Message::default()
        };
        state.messages.push(message.clone());
        message
    }

    fn keyed(&self, key: Option<&str>, make: impl FnOnce() -> Message) -> Message {
        if let Some(id) = key.and_then(|k| self.state().keys.get(k).cloned()) {
            return self.state().messages.iter().find(|m| m.id == id).cloned().unwrap();
        }
        let message = make();
        if let Some(k) = key {
            self.state().keys.insert(k.to_owned(), message.id.clone());
        }
        message
    }

    fn holder(&self, profile: &str, id: &str) -> Result<()> {
        if self.state().held.get(id).map(String::as_str) != Some(profile) {
            bail!("claim_not_held: {profile} holds no claim on #{id}");
        }
        Ok(())
    }
}

#[async_trait]
impl Backend for Fake {
    fn identity(&self) -> String {
        "fake".into()
    }

    async fn me(&self) -> Result<Me> {
        Ok(self.me.clone())
    }

    fn link(&self, message: &Message) -> String {
        format!("board://{}/{}", message.channel, message.id)
    }

    async fn channel_exists(&self, channel: &str) -> Result<bool> {
        Ok(self.state().channels.contains(channel))
    }

    async fn create_private_channel(&self, channel: &str) -> Result<()> {
        self.state().channels.insert(channel.to_owned());
        Ok(())
    }

    async fn may_post(&self, channel: &str) -> Result<bool> {
        Ok(!self.state().open.contains(channel))
    }

    async fn strangers(&self, channel: &str) -> Result<Vec<String>> {
        let state = self.state();
        let mut found: Vec<String> = state.open.contains(channel).then(|| "guest".to_owned()).into_iter().collect();
        found.extend(state.messages.iter().filter(|m| m.channel == channel && m.by.principal != self.me.principal).map(|m| m.by.principal.clone()));
        found.sort();
        found.dedup();
        Ok(found)
    }

    async fn head(&self, _channel: &str) -> Result<String> {
        Ok(self.state().messages.len().to_string())
    }

    async fn follow(&self, channel: &str, _filters: &Filters, after: &str) -> Result<mpsc::Receiver<Result<Event>>> {
        let (tx, rx) = mpsc::channel(64);
        let mut next: usize = after.parse().context("cursor")?;
        let channel = channel.to_owned();
        let messages = self.messages();
        tokio::spawn(async move {
            for m in messages.into_iter().skip(next) {
                next += 1;
                if m.channel == channel {
                    let event = Event { cursor: next.to_string(), kind: "message.posted".into(), created_at: None, message: Some(m) };
                    if tx.send(Ok(event)).await.is_err() {
                        return;
                    }
                }
            }
            // A test follows what was there when it asked; the live tests cover streaming.
            tokio::time::sleep(Duration::from_secs(3600)).await;
        });
        Ok(rx)
    }

    async fn post(&self, profile: &str, channel: &str, text: &str, _labels: &[(String, String)], key: Option<&str>) -> Result<Message> {
        let principal = self.me.principal.clone();
        Ok(self.keyed(key, || self.write(&principal, Some(profile), channel, None, text)))
    }

    async fn reply(&self, profile: &str, id: &str, text: &str, key: Option<&str>) -> Result<Message> {
        let channel = self.state().messages.iter().find(|m| m.id == id).map(|m| m.channel.clone()).context("message_not_found")?;
        let principal = self.me.principal.clone();
        Ok(self.keyed(key, || self.write(&principal, Some(profile), &channel, Some(id), text)))
    }

    async fn read(&self, target: &str, _limit: Option<u32>) -> Result<Value> {
        let messages = self.messages();
        if self.state().channels.contains(target) {
            let threads: Vec<Value> = messages
                .iter()
                .filter(|m| m.channel == target && m.re.is_none())
                .map(|m| json!({ "message": m, "replies": messages.iter().filter(|r| r.re.as_deref() == Some(&m.id)).count() }))
                .collect();
            return Ok(json!({ "threads": threads, "cursor": messages.len().to_string() }));
        }
        let message = messages.iter().find(|m| m.id == target).context("message_not_found")?;
        let root = messages.iter().find(|m| m.id == message.root()).unwrap_or(message);
        let replies: Vec<&Message> = messages.iter().filter(|r| r.re.as_deref() == Some(&root.id)).collect();
        Ok(json!({ "message": root, "replies": replies, "cursor": messages.len().to_string() }))
    }

    async fn create_task(&self, profile: &str, channel: &str, text: &str, labels: &[(String, String)], key: Option<&str>) -> Result<Message> {
        let message = self.post(profile, channel, text, labels, key).await?;
        self.state().tasks.entry(message.id.clone()).or_insert("ready");
        Ok(message)
    }

    async fn claim(&self, profile: &str, id: &str, _lease: Option<&str>) -> Result<Value> {
        let mut state = self.state();
        match state.tasks.get(id) {
            Some(&"ready") => {}
            Some(_) => bail!("task_claimed"),
            None => bail!("not_a_task"),
        }
        state.tasks.insert(id.to_owned(), "claimed");
        state.held.insert(id.to_owned(), profile.to_owned());
        Ok(json!({ "task": { "id": id }, "claim": { "epoch": 1 } }))
    }

    async fn renew(&self, profile: &str, id: &str, _lease: Option<&str>) -> Result<Value> {
        self.holder(profile, id)?;
        Ok(json!({ "task": { "id": id }, "claim": { "epoch": 1 } }))
    }

    async fn complete(&self, profile: &str, id: &str, result: Option<&str>) -> Result<Value> {
        self.holder(profile, id)?;
        let mut state = self.state();
        state.tasks.insert(id.to_owned(), "completed");
        state.held.remove(id);
        Ok(json!({ "task": { "id": id, "result": result }, "outcome": "completed" }))
    }

    async fn release(&self, profile: &str, id: &str) -> Result<Value> {
        self.holder(profile, id)?;
        let mut state = self.state();
        state.tasks.insert(id.to_owned(), "ready");
        state.held.remove(id);
        Ok(json!({ "task": { "id": id }, "outcome": "released" }))
    }
}
