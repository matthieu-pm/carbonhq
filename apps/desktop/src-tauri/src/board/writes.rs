//! Carbon Board's writes. Each one checks against the folded state, then
//! appends its events in one write while holding the lock, so two writes never
//! decide on the same state. Tasks follow Vercel Board's rules (Apache-2.0, see
//! THIRD-PARTY-LICENSES.md): a claim carries an epoch and a secret, and only
//! that claim, while its lease runs, renews, releases, completes or fails it.
use super::access::{self, Grant, Principal, Token};
use super::blocks;
use super::engine::{checked_text, index_of, map_of, new_labels, now, valid_channel, Answer, BoardError, Caller, Engine, Message, State, NOTE_MAX};
use serde_json::{json, Value};
use std::time::Duration;

pub const LEASE_DEFAULT: u64 = 900;
pub const LEASE_MIN: u64 = 30;
pub const LEASE_MAX: u64 = 3600;
const NEEDS_MAX: usize = 20;

type Events = Vec<(String, Value, Option<String>)>;

fn ev(kind: &str, payload: Value) -> (String, Value, Option<String>) {
    (kind.to_owned(), payload, None)
}

fn note(value: &Value, what: &str, required: bool) -> Answer<Option<String>> {
    match value.as_str() {
        None if required => Err(BoardError::bad(format!("{what}: say why"))),
        None => Ok(None),
        Some(text) if text.trim().is_empty() => Err(BoardError::bad(format!("{what}: it is empty"))),
        Some(text) if super::engine::length(text) > NOTE_MAX => Err(BoardError::bad(format!("{what}: a task's {what} is at most 1,000 characters"))),
        Some(text) => Ok(Some(text.to_owned())),
    }
}

fn lease_of(value: &Value) -> Answer<u64> {
    match value.as_f64() {
        None => Ok(LEASE_DEFAULT),
        Some(s) if s >= LEASE_MIN as f64 && s <= LEASE_MAX as f64 => Ok(s as u64),
        Some(_) => Err(BoardError::bad(format!("lease: a lease is {LEASE_MIN} to {LEASE_MAX} seconds"))),
    }
}

fn until(lease: u64) -> String {
    (chrono::Utc::now() + chrono::Duration::seconds(lease as i64)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn require(state: &State, caller: &Caller, permission: &str, channel: &str) -> Answer<()> {
    if state.access(&caller.principal).can(permission, channel) {
        Ok(())
    } else {
        Err(BoardError::forbidden(format!("you can't {permission} in {channel}")))
    }
}

/// What a message's blocks say, checked against their schemas, or the first problem.
fn checked_blocks(engine: &Engine, state: &State, text: &str) -> Answer<()> {
    for block in blocks::find(text) {
        let data = block.data.map_err(|p| BoardError::new(400, "invalid_block", p))?;
        let schema = engine
            .schema_definition(state, &block.name, block.version)
            .ok_or_else(|| BoardError::new(400, "unknown_schema", format!("{}@{} isn't a schema on this board", block.name, block.version)))?;
        blocks::check(&schema, &Value::Object(data), "").map_err(|p| BoardError::new(400, "invalid_block", format!("{}@{}: {p}", block.name, block.version)))?;
    }
    Ok(())
}

impl Engine {
    fn attachments(&self, ids: &Value) -> Answer<Vec<Value>> {
        let ids = ids.as_array().cloned().unwrap_or_default();
        if ids.len() > 10 {
            return Err(BoardError::bad("attachments: at most 10"));
        }
        ids.iter()
            .map(|id| {
                let id = id.as_str().unwrap_or_default();
                self.attachment_meta(id).ok_or_else(|| BoardError::not_found("attachment_not_found", format!("no attachment {id}")))
            })
            .collect()
    }

    /// The `message.posted` a new thread or reply appends, checked.
    fn posting(&self, state: &State, caller: &Caller, body: &Value) -> Answer<(String, Value)> {
        let text = body["text"].as_str().unwrap_or_default();
        let attachments = self.attachments(&body["attachments"])?;
        checked_text(text, attachments.len())?;
        let labels = new_labels(&body["labels"])?;
        let (channel, re, reply_to, thread) = match (body["channel"].as_str(), body["re"].as_str()) {
            (Some(channel), None) => {
                if !valid_channel(channel) {
                    return Err(BoardError::bad("channel: invalid channel path"));
                }
                if body.get("after").is_some_and(|a| !a.is_null()) {
                    return Err(BoardError::new(400, "invalid_after", "`after` is for replies"));
                }
                (channel.to_owned(), None, None, None)
            }
            (None, Some(re)) => {
                let named = self.readable(state, caller, re)?;
                let root = state.messages.get(&named.root()).unwrap_or(named);
                if let Some(after) = body["after"].as_str() {
                    let after = index_of(after).filter(|a| state.messages.get(a).is_some_and(|m| m.root() == root.id));
                    let after = after.ok_or_else(|| BoardError::new(400, "invalid_after", format!("after names no message in #{}'s thread", root.id)))?;
                    if let Some(newer) = state.replies_of(root.id).into_iter().find(|m| m.id > after) {
                        return Err(BoardError::conflict("newer_message", format!("#{} came after #{after}", newer.id)));
                    }
                }
                let reply_to = (named.id != root.id).then_some(named.id);
                (root.channel.clone(), Some(root.id), reply_to, Some(root.thread.clone()))
            }
            _ => return Err(BoardError::bad("a post needs `channel`; a reply needs `re`")),
        };
        require(state, caller, "post", &channel)?;
        if !labels.is_empty() {
            require(state, caller, "label", &channel)?;
        }
        checked_blocks(self, state, text)?;
        let payload = json!({
            "channel": channel,
            "text": text,
            "re": re,
            "replyTo": reply_to,
            // A root's thread key is its own index, filled in once it has one.
            "thread": thread,
            "labels": labels,
            "noSync": body["noSync"].as_bool().unwrap_or(false),
            "by": caller.author(),
            "origin": null,
            "from": null,
            "attachments": attachments,
        });
        Ok((channel, payload))
    }

    /// A new thread or a reply. A client ID makes a retry answer the post that landed.
    pub fn post(&self, caller: &Caller, body: &Value) -> Answer {
        let mut state = self.lock();
        let key = body["id"].as_str().map(|id| format!("{}\n{id}", caller.actor_id()));
        if let Some(index) = key.as_ref().and_then(|k| state.keys.get(k)) {
            return Ok(json!({ "message": state.view(&state.messages[index]) }));
        }
        let (_, mut payload) = self.posting(&state, caller, body)?;
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        let index = state.head() + events.len() as u64 + 1;
        if payload["thread"].is_null() {
            payload["thread"] = json!(index.to_string());
        }
        events.push(("message.posted".into(), payload, key));
        self.append(&mut state, events)?;
        Ok(json!({ "message": state.view(&state.messages[&index]) }))
    }

    /// A message `caller` may change: their own, or any where they manage.
    fn own<'s>(&self, state: &'s State, caller: &Caller, id: &str) -> Answer<&'s Message> {
        let m = self.readable(state, caller, id)?;
        if m.actor() != caller.actor_id() && !state.access(&caller.principal).can("manage", &m.channel) {
            return Err(BoardError::forbidden(format!("#{} is someone else's", m.id)));
        }
        if m.deleted {
            return Err(BoardError::new(400, "message_deleted", "message was deleted"));
        }
        Ok(m)
    }

    fn at_revision(m: &Message, revision: &Value) -> Answer<()> {
        match revision.as_u64() {
            Some(r) if r != m.revision => Err(BoardError::conflict("revision_conflict", format!("#{} changed since revision {r}", m.id))),
            _ => Ok(()),
        }
    }

    pub fn edit(&self, caller: &Caller, id: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        let m = self.own(&state, caller, id)?;
        Self::at_revision(m, &body["revision"])?;
        let text = body["text"].as_str().unwrap_or_default();
        checked_text(text, m.attachments.len())?;
        checked_blocks(self, &state, text)?;
        let payload = json!({ "id": m.id, "thread": m.thread, "text": text, "by": caller.author(), "from": null });
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        events.push(ev("message.edited", payload));
        self.append(&mut state, events)?;
        Ok(json!({ "ok": true }))
    }

    pub fn delete(&self, caller: &Caller, id: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        let m = self.own(&state, caller, id)?;
        Self::at_revision(m, &body["revision"])?;
        let payload = json!({ "id": m.id, "thread": m.thread, "by": caller.author(), "from": null });
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        events.push(ev("message.deleted", payload));
        self.append(&mut state, events)?;
        Ok(json!({ "ok": true }))
    }

    pub fn react(&self, caller: &Caller, id: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        let m = self.readable(&state, caller, id)?;
        require(&state, caller, "react", &m.channel)?;
        let emoji = body["emoji"].as_str().unwrap_or_default().trim_matches(':').to_lowercase();
        if emoji.is_empty() || emoji.len() > 64 || !emoji.chars().all(|c| c.is_ascii_alphanumeric() || "_+-".contains(c)) {
            return Err(BoardError::bad("emoji: invalid emoji name"));
        }
        let kind = if body["remove"].as_bool() == Some(true) { "reaction.removed" } else { "reaction.added" };
        let payload = json!({ "id": m.id, "thread": m.thread, "emoji": emoji, "by": caller.author(), "from": null });
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        events.push(ev(kind, payload));
        self.append(&mut state, events)?;
        Ok(json!({ "ok": true }))
    }

    pub fn label(&self, caller: &Caller, id: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        let m = self.readable(&state, caller, id)?;
        require(&state, caller, "label", &m.channel)?;
        if m.deleted {
            return Err(BoardError::new(400, "message_deleted", "message was deleted"));
        }
        let set = new_labels(&body["set"])?;
        let unset: Vec<String> = body["unset"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect();
        if let Some(bad) = unset.iter().find(|k| k.starts_with("board.")) {
            return Err(BoardError::new(400, "reserved_label", format!("{bad}: labels under board. are the board's own")));
        }
        for (key, want) in map_of(&body["if"]) {
            let now = m.labels.get(key);
            if now.map(String::as_str) != want.as_str() {
                return Err(BoardError::conflict("label_conflict", format!("{key} isn't what the write expected")));
            }
        }
        let payload = json!({ "id": m.id, "thread": m.thread, "set": set, "unset": unset, "by": caller.author() });
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        events.push(ev("labels.changed", payload));
        self.append(&mut state, events)?;
        Ok(json!({ "ok": true }))
    }

    fn task_root<'s>(&self, state: &'s State, caller: &Caller, id: &str) -> Answer<&'s Message> {
        let m = self.readable(state, caller, id)?;
        if m.task.is_none() {
            return Err(BoardError::new(400, "not_a_task", format!("#{} isn't a task", m.id)));
        }
        Ok(m)
    }

    fn owns(state: &State, caller: &Caller, m: &Message) -> Answer<()> {
        let task = m.task.as_ref().unwrap();
        let access = state.access(&caller.principal);
        if access.can("manage", &m.channel) || (task.owner == caller.principal.id && (access.can("post", &m.channel) || access.can("label", &m.channel))) {
            return Ok(());
        }
        Err(BoardError::new(403, "task_not_owned", format!("#{} is someone else's task", m.id)))
    }

    /// Refuses a write by a claim that is over: released, settled, held, taken over, or past its lease.
    fn fenced(m: &Message, body: &Value) -> Answer<u64> {
        let task = m.task.as_ref().unwrap();
        let epoch = body["epoch"].as_u64().unwrap_or(0);
        let token = body["token"].as_str().unwrap_or_default();
        let live = task.state == "claimed"
            && task.epoch == epoch
            && task.claim.as_ref().is_some_and(|c| c.until.as_str() > now().as_str() && crate::serve::same_token(&access::hash(token), &c.token));
        if !live {
            return Err(BoardError::conflict("claim_lost", format!("this claim on #{} is over: claim it again", m.id)));
        }
        Ok(epoch)
    }

    fn claimable(m: &Message, caller: &Caller) -> Answer<()> {
        let task = m.task.as_ref().unwrap();
        let id = m.id;
        match task.state.as_str() {
            "waiting" => Err(BoardError::conflict("task_waiting", format!("#{id} waits for {}", task.needs.iter().map(|n| format!("#{n}")).collect::<Vec<_>>().join(", ")))),
            "blocked" => Err(BoardError::conflict("task_blocked", format!("#{id} is held for a person: {}", task.blocked.as_ref().map(|b| b.1.as_str()).unwrap_or("")))),
            _ if task.finished() => Err(BoardError::conflict("task_finished", format!("#{id} is {}", task.state))),
            _ if task.for_.as_ref().is_some_and(|f| *f != caller.actor_id() || task.owner != caller.principal.id) => {
                Err(BoardError::conflict("task_assigned", format!("#{id} is assigned to {}", task.for_.as_ref().unwrap())))
            }
            "claimed" if !task.lapsed() => Err(BoardError::conflict("task_claimed", format!("#{id} is claimed until {}", task.claim.as_ref().unwrap().until))),
            _ => Ok(()),
        }
    }

    /// A claim's events: an expiry first where the last lease ran out, then the claim.
    fn claiming(m: &Message, caller: &Caller, lease: u64, token: &str) -> (Events, Value) {
        let task = m.task.as_ref().unwrap();
        let epoch = task.epoch + 1;
        let until = until(lease);
        let mut events = vec![];
        if task.state == "claimed" {
            events.push(ev("task.expired", json!({ "id": m.id, "thread": m.thread, "epoch": task.epoch })));
        }
        events.push(ev("task.claimed", json!({ "id": m.id, "thread": m.thread, "epoch": epoch, "until": until, "token": access::hash(token), "by": caller.author() })));
        (events, json!({ "epoch": epoch, "token": token, "until": until }))
    }

    fn token_of(body: &Value) -> Answer<String> {
        match body["token"].as_str() {
            None => Ok(access::secret()),
            Some(t) if t.len() == 43 && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') => Ok(t.to_owned()),
            Some(_) => Err(BoardError::bad("token: a claim token is 32 bytes in base64url: 43 characters")),
        }
    }

    /// The tasks `refs` name, and whether all have completed.
    fn needs_of(&self, state: &State, caller: &Caller, refs: &Value, own: Option<u64>) -> Answer<(Vec<u64>, bool)> {
        let refs: Vec<&str> = refs.as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        if refs.len() > NEEDS_MAX {
            return Err(BoardError::bad("needs: a task waits for at most 20 tasks"));
        }
        let mut ids = vec![];
        let mut done = true;
        for r in refs {
            let invalid = |why: &str| BoardError::new(400, "invalid_needs", format!("{r} {why}"));
            let id = index_of(r).ok_or_else(|| invalid("isn't a task"))?;
            if Some(id) == own {
                return Err(invalid("is the task itself: it can't wait for itself"));
            }
            let need = self.readable(state, caller, r).map_err(|_| invalid("isn't a task"))?;
            let task = need.task.as_ref().ok_or_else(|| invalid("isn't a task"))?;
            if task.state == "canceled" {
                return Err(invalid("was canceled: it can never complete"));
            }
            done &= task.state == "completed";
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
        Ok((ids, done))
    }

    /// `POST /tasks`: a new thread as a task, or the thread `re` roots made one.
    pub fn create_task(&self, caller: &Caller, body: &Value) -> Answer {
        let mut state = self.lock();
        let key = body["id"].as_str().map(|id| format!("{}\n{id}", caller.actor_id()));
        if let Some(index) = key.as_ref().and_then(|k| state.keys.get(k)) {
            return Ok(json!({ "task": state.view(&state.messages[index]) }));
        }
        let lease = if body["claim"].as_bool() == Some(true) { Some(lease_of(&body["lease"])?) } else { None };
        let token = Self::token_of(body)?;
        let for_ = body["for"].as_str().map(str::to_owned);
        if let Some(f) = &for_ {
            if *f != caller.principal.id && !f.starts_with(&format!("{}+", caller.principal.id)) {
                return Err(BoardError::bad(format!("for: a task is assigned to one of its owner's profiles, {}+<profile>", caller.principal.id)));
            }
        }
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        let (root, thread, channel) = if let Some(re) = body["re"].as_str() {
            let m = self.readable(&state, caller, re)?;
            if m.re.is_some() {
                return Err(BoardError::bad(format!("#{} is a reply: a task is a thread, so name its root", m.id)));
            }
            if m.deleted {
                return Err(BoardError::new(400, "message_deleted", "message was deleted"));
            }
            if m.task.is_some() {
                return Err(BoardError::conflict("already_a_task", format!("#{} is a task already", m.id)));
            }
            require(&state, caller, "label", &m.channel)?;
            (m.id, m.thread.clone(), m.channel.clone())
        } else {
            let (channel, mut payload) = self.posting(&state, caller, body)?;
            let index = state.head() + events.len() as u64 + 1;
            payload["thread"] = json!(index.to_string());
            events.push(("message.posted".into(), payload, key));
            (index, index.to_string(), channel)
        };
        require(&state, caller, "label", &channel)?;
        let (needs, done) = self.needs_of(&state, caller, &body["needs"], Some(root))?;
        if lease.is_some() && !needs.is_empty() && !done {
            return Err(BoardError::conflict("task_waiting", "the task would wait for its needs: nothing was made"));
        }
        events.push(ev("task.created", json!({ "id": root, "thread": thread, "needs": needs, "for": for_, "by": caller.author() })));
        if !needs.is_empty() && done {
            events.push(ev("task.ready", json!({ "id": root, "thread": thread })));
        }
        let mut claim = None;
        if let Some(lease) = lease {
            let until = until(lease);
            events.push(ev("task.claimed", json!({ "id": root, "thread": thread, "epoch": 1, "until": until, "token": access::hash(&token), "by": caller.author() })));
            claim = Some(json!({ "epoch": 1, "token": token, "until": until }));
        }
        self.append(&mut state, events)?;
        let mut out = json!({ "task": state.view(&state.messages[&root]) });
        if let Some(c) = claim {
            out["claim"] = c;
        }
        Ok(out)
    }

    pub fn claim(&self, caller: &Caller, id: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        let m = self.task_root(&state, caller, id)?;
        require(&state, caller, "label", &m.channel)?;
        Self::claimable(m, caller)?;
        let (mut events, claim) = Self::claiming(m, caller, lease_of(&body["lease"])?, &Self::token_of(body)?);
        let root = m.id;
        events.splice(0..0, self.seen(&state, caller));
        self.append(&mut state, events)?;
        Ok(json!({ "task": state.view(&state.messages[&root]), "claim": claim }))
    }

    /// The oldest ready task in a channel or subtree carrying `label`, claimed: one assigned
    /// to the caller first, then the oldest unassigned one of an owner it takes tasks from.
    /// Waits up to `wait` seconds for one, answering `{ task: null }` when none comes.
    pub async fn claim_ready(&self, caller: &Caller, body: &Value) -> Answer {
        let pattern = body["channel"].as_str().unwrap_or_default().to_owned();
        let (path, subtree) = match pattern.strip_suffix('/') {
            Some(p) => (p.to_owned(), true),
            None => (pattern.clone(), false),
        };
        if !valid_channel(&path) {
            return Err(BoardError::bad("channel: name a channel, or a channel and its subtree (work/)"));
        }
        let lease = lease_of(&body["lease"])?;
        let token = Self::token_of(body)?;
        let wait = body["wait"].as_f64().unwrap_or(0.0).clamp(0.0, 300.0);
        let deadline = tokio::time::Instant::now() + Duration::from_secs_f64(wait);
        let labels: Vec<(String, String)> = map_of(&body["label"]).iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_owned())).collect();
        let mut owners = vec![caller.principal.id.clone()];
        owners.extend(body["from"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned));
        loop {
            let seen_at = {
                let mut state = self.lock();
                let access = state.access(&caller.principal);
                let within = |c: &str| if subtree { c == path || c.starts_with(&format!("{path}/")) } else { c == path };
                let mut roots: Vec<&Message> = state
                    .messages
                    .values()
                    .filter(|m| m.task.is_some() && !m.deleted && within(&m.channel) && access.can("label", &m.channel))
                    .filter(|m| {
                        let t = m.task.as_ref().unwrap();
                        (t.state == "ready" || t.lapsed()) && labels.iter().all(|(k, v)| m.labels.get(k) == Some(v))
                    })
                    .collect();
                roots.sort_by_key(|m| m.id);
                let mine = roots.iter().find(|m| m.task.as_ref().unwrap().for_.as_deref() == Some(&caller.actor_id()) && m.task.as_ref().unwrap().owner == caller.principal.id);
                let pool = roots.iter().find(|m| {
                    let t = m.task.as_ref().unwrap();
                    t.for_.is_none() && owners.contains(&t.owner)
                });
                if let Some(m) = mine.or(pool).copied() {
                    let (mut events, claim) = Self::claiming(m, caller, lease, &token);
                    let root = m.id;
                    events.splice(0..0, self.seen(&state, caller));
                    self.append(&mut state, events)?;
                    return Ok(json!({ "task": state.view(&state.messages[&root]), "claim": claim }));
                }
                state.head()
            };
            if !self.moved_past(seen_at, deadline).await {
                return Ok(json!({ "task": null }));
            }
        }
    }

    /// A write by the claim that holds a task: renew, release, complete or fail.
    pub fn by_claim(&self, caller: &Caller, id: &str, verb: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        let m = self.task_root(&state, caller, id)?;
        let epoch = Self::fenced(m, body)?;
        let about = json!({ "id": m.id, "thread": m.thread, "epoch": epoch, "by": caller.author() });
        let with = |extra: Value| {
            let mut p = about.clone();
            p.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            p
        };
        let root = m.id;
        let mut until_out = None;
        let mut events: Events = match verb {
            "renew" => {
                let until = until(lease_of(&body["lease"])?);
                until_out = Some(until.clone());
                vec![ev("task.renewed", with(json!({ "until": until })))]
            }
            "release" => vec![ev("task.released", about.clone())],
            "complete" => vec![ev("task.completed", with(json!({ "result": note(&body["result"], "result", false)? })))],
            "fail" => vec![ev("task.failed", with(json!({ "reason": note(&body["reason"], "reason", true)? })))],
            _ => return Err(BoardError::not_found("not_found", format!("no route: {verb}"))),
        };
        if verb == "complete" {
            events.extend(self.readied(&state, root));
        }
        events.splice(0..0, self.seen(&state, caller));
        self.append(&mut state, events)?;
        let mut out = json!({ "task": state.view(&state.messages[&root]) });
        if let Some(u) = until_out {
            out["until"] = json!(u);
        }
        Ok(out)
    }

    /// `task.ready` for each waiting task whose needs all complete once `done` does.
    fn readied(&self, state: &State, done: u64) -> Events {
        state
            .messages
            .values()
            .filter_map(|m| m.task.as_ref().map(|t| (m, t)))
            .filter(|(_, t)| t.state == "waiting" && t.needs.contains(&done))
            .filter(|(_, t)| t.needs.iter().all(|n| *n == done || state.messages.get(n).and_then(|m| m.task.as_ref()).is_some_and(|t| t.state == "completed")))
            .map(|(m, _)| ev("task.ready", json!({ "id": m.id, "thread": m.thread })))
            .collect()
    }

    /// What a task's owner does, or `manage` in its channel: block, unblock, reopen, assign, needs, cancel.
    pub fn by_owner(&self, caller: &Caller, id: &str, verb: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        let m = self.task_root(&state, caller, id)?;
        let task = m.task.clone().unwrap();
        let about = json!({ "id": m.id, "thread": m.thread, "by": caller.author() });
        let with = |extra: Value| {
            let mut p = about.clone();
            p.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            p
        };
        let finished = || BoardError::conflict("task_finished", format!("#{} is {}", m.id, task.state));
        let event = match verb {
            "block" => {
                if body.get("epoch").is_some() {
                    Self::fenced(m, body)?;
                } else {
                    Self::owns(&state, caller, m)?;
                    if task.state == "claimed" && !task.lapsed() {
                        return Err(BoardError::conflict("task_claimed", format!("#{} is claimed: only its claim holds it", m.id)));
                    }
                }
                if task.state == "blocked" {
                    return Err(BoardError::conflict("task_blocked", format!("#{} is held already", m.id)));
                }
                if task.finished() {
                    return Err(finished());
                }
                let kind = body["kind"].as_str();
                if kind == Some("edited") {
                    return Err(BoardError::bad("kind: `edited` is the board's own"));
                }
                Some(ev("task.blocked", with(json!({ "kind": kind, "reason": note(&body["reason"], "reason", true)? }))))
            }
            "unblock" => {
                Self::owns(&state, caller, m)?;
                (task.state == "blocked").then(|| ev("task.unblocked", about.clone()))
            }
            "reopen" => {
                Self::owns(&state, caller, m)?;
                (task.state == "failed").then(|| ev("task.reopened", about.clone()))
            }
            "assign" => {
                Self::owns(&state, caller, m)?;
                if task.finished() {
                    return Err(finished());
                }
                Some(ev("task.assigned", with(json!({ "for": body["for"] }))))
            }
            "needs" => {
                Self::owns(&state, caller, m)?;
                if task.finished() {
                    return Err(finished());
                }
                if task.state == "claimed" && !task.lapsed() {
                    return Err(BoardError::conflict("task_claimed", format!("#{} is claimed: what it needs changes once no one holds it", m.id)));
                }
                let (needs, _) = self.needs_of(&state, caller, &body["needs"], Some(m.id))?;
                Some(ev("task.needs_changed", with(json!({ "needs": needs }))))
            }
            "cancel" => {
                Self::owns(&state, caller, m)?;
                if task.state == "completed" || task.state == "canceled" {
                    return Err(finished());
                }
                Some(ev("task.canceled", with(json!({ "reason": note(&body["reason"], "reason", true)? }))))
            }
            _ => return Err(BoardError::not_found("not_found", format!("no route: {verb}"))),
        };
        let root = m.id;
        if let Some(event) = event {
            let mut events: Events = self.seen(&state, caller).into_iter().collect();
            events.push(event);
            if verb == "needs" {
                // Needs that have all completed make it ready at once.
                let (ids, done) = self.needs_of(&state, caller, &body["needs"], Some(root))?;
                if !ids.is_empty() && done && task.state != "blocked" {
                    events.push(ev("task.ready", json!({ "id": root, "thread": state.messages[&root].thread })));
                }
            }
            self.append(&mut state, events)?;
        }
        Ok(json!({ "task": state.view(&state.messages[&root]) }))
    }

    /// `GET /tasks`: tasks oldest first, each as its thread's summary. Open ones unless `state` says otherwise.
    pub fn tasks(&self, caller: &Caller, query: &Value, labels: &[String]) -> Answer {
        let state = self.lock();
        let access = state.access(&caller.principal);
        let wanted: Vec<&str> = match query["state"].as_str() {
            None | Some("open") => vec!["waiting", "ready", "claimed", "blocked"],
            Some("all") => vec!["waiting", "ready", "claimed", "blocked", "completed", "failed", "canceled"],
            Some(one) => vec![one],
        };
        let filters = super::engine::Filters { channel: query["channel"].as_str().map(str::to_owned), label: labels.to_vec(), ..Default::default() };
        let matcher = super::engine::Matcher::new(&filters, caller, &state);
        let after = query["after"].as_str().and_then(index_of).unwrap_or(0);
        let limit = query["limit"].as_str().and_then(|l| l.parse().ok()).unwrap_or(100usize).min(500);
        let needs = query["needs"].as_str().and_then(index_of);
        let mut roots: Vec<&Message> = state
            .messages
            .values()
            .filter(|m| m.id > after && access.can("read", &m.channel))
            .filter(|m| m.task.as_ref().is_some_and(|t| wanted.contains(&t.state.as_str())))
            .filter(|m| matcher.matches(m, &state))
            .filter(|m| {
                let t = m.task.as_ref().unwrap();
                query["owner"].as_str().is_none_or(|o| t.owner == o)
                    && query["for"].as_str().is_none_or(|f| t.for_.as_deref() == Some(f))
                    && query["by"].as_str().is_none_or(|b| t.by == b)
                    && needs.is_none_or(|n| t.needs.contains(&n))
            })
            .collect();
        roots.sort_by_key(|m| m.id);
        roots.truncate(limit);
        let cursor = roots.last().map(|m| m.id).unwrap_or(after);
        Ok(json!({ "tasks": roots.iter().map(|m| state.summary(m)).collect::<Vec<_>>(), "cursor": cursor.to_string() }))
    }

    fn manage_all(state: &State, caller: &Caller) -> Answer<()> {
        if state.access(&caller.principal).can("manage", "*") || caller.principal.owner {
            Ok(())
        } else {
            Err(BoardError::forbidden("only the board's owner lists and changes grants"))
        }
    }

    pub fn grants(&self, caller: &Caller) -> Answer {
        let state = self.lock();
        Self::manage_all(&state, caller)?;
        Ok(json!({ "grants": state.config.grants.iter().map(Grant::view).collect::<Vec<_>>() }))
    }

    fn grant_of(state: &mut State, caller: &Caller, spec: &Value) -> Answer<Grant> {
        let principals = spec["principals"].as_array().filter(|p| !p.is_empty()).ok_or_else(|| BoardError::bad("principals: name at least one"))?;
        let principals = principals.iter().map(access::who_from).collect::<Answer<Vec<_>>>()?;
        let can = access::parse_can(&spec["can"])?;
        state.config.next_grant += 1;
        Ok(Grant { id: format!("g{}", state.config.next_grant), principals, can, by: Some(caller.actor_id()), at: Some(now()) })
    }

    pub fn create_grants(&self, caller: &Caller, specs: &[Value]) -> Answer<Vec<Value>> {
        let mut state = self.lock();
        Self::manage_all(&state, caller)?;
        let before = state.config.clone();
        let mut made = vec![];
        for spec in specs {
            match Self::grant_of(&mut state, caller, spec) {
                Ok(g) => made.push(g),
                Err(e) => {
                    state.config = before;
                    return Err(e);
                }
            }
        }
        state.config.grants.extend(made.iter().cloned());
        if let Err(e) = self.save_config(&state) {
            state.config = before;
            return Err(e);
        }
        Ok(made.iter().map(Grant::view).collect())
    }

    pub fn update_grant(&self, caller: &Caller, id: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        Self::manage_all(&state, caller)?;
        let before = state.config.clone();
        let grant = state.config.grants.iter_mut().find(|g| g.id == id).ok_or_else(|| BoardError::not_found("grant_not_found", format!("no grant {id}")))?;
        for who in body["add"].as_array().into_iter().flatten() {
            let who = access::who_from(who)?;
            if !grant.principals.contains(&who) {
                grant.principals.push(who);
            }
        }
        for who in body["remove"].as_array().into_iter().flatten() {
            let who = access::who_from(who)?;
            grant.principals.retain(|p| *p != who);
        }
        if !body["can"].is_null() {
            grant.can = access::parse_can(&body["can"])?;
        }
        grant.by = Some(caller.actor_id());
        grant.at = Some(now());
        let view = grant.view();
        if let Err(e) = self.save_config(&state) {
            state.config = before;
            return Err(e);
        }
        Ok(json!({ "grant": view }))
    }

    pub fn revoke_grant(&self, caller: &Caller, id: &str) -> Answer {
        let mut state = self.lock();
        Self::manage_all(&state, caller)?;
        let had = state.config.grants.len();
        state.config.grants.retain(|g| g.id != id);
        let revoked = state.config.grants.len() != had;
        if revoked {
            self.save_config(&state)?;
            }
        Ok(json!({ "revoked": revoked }))
    }

    pub fn explain(&self, caller: &Caller, channel: &str, user: Option<&str>) -> Answer {
        let state = self.lock();
        let who = match user {
            None => caller.principal.clone(),
            Some(u) => {
                Self::manage_all(&state, caller)?;
                let id = if u.contains(':') { u.to_owned() } else { format!("local:user:{u}") };
                if id == self.owner.id {
                    self.owner.clone()
                } else {
                    Principal { id, handle: u.to_owned(), name: u.to_owned(), owner: false }
                }
            }
        };
        Ok(state.access(&who).explain(channel, &state.config.grants))
    }

    pub(super) fn schema_definition(&self, state: &State, name: &str, version: u64) -> Option<Value> {
        blocks::built_ins()
            .into_iter()
            .find(|(n, v, _, _)| n == name && *v == version)
            .map(|(_, _, _, s)| s)
            .or_else(|| state.config.schemas.iter().find(|s| s["name"] == name && s["version"] == version).map(|s| s["schema"].clone()))
    }

    pub fn schemas(&self) -> Value {
        let state = self.lock();
        let mut out: Vec<Value> = blocks::built_ins()
            .into_iter()
            .map(|(name, version, description, schema)| {
                json!({ "id": format!("{name}@{version}"), "name": name, "version": version, "description": description, "schema": schema, "builtIn": true, "by": null, "at": null })
            })
            .collect();
        out.extend(state.config.schemas.iter().cloned());
        json!({ "schemas": out })
    }

    pub fn schema(&self, id: &str) -> Answer {
        let (name, version) = blocks::parse_id(id).ok_or_else(|| BoardError::new(400, "invalid_schema_id", format!("{id} isn't name@version")))?;
        let all = self.schemas();
        all["schemas"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|s| s["name"] == name.as_str() && s["version"] == version)
            .map(|s| json!({ "schema": s }))
            .ok_or_else(|| BoardError::not_found("schema_not_found", format!("no schema {id}")))
    }

    pub fn create_schema(&self, caller: &Caller, body: &Value) -> Answer<(Value, bool)> {
        let mut state = self.lock();
        Self::manage_all(&state, caller)?;
        let name = body["name"].as_str().unwrap_or_default();
        let version = body["version"].as_u64().filter(|v| *v >= 1).ok_or_else(|| BoardError::bad("version: a whole number from 1"))?;
        blocks::parse_id(&format!("{name}@{version}")).ok_or_else(|| BoardError::bad("name: lowercase letters, numbers, and ._-, starting with a letter"))?;
        if blocks::built_ins().iter().any(|(n, ..)| n == name) {
            return Err(BoardError::conflict("reserved_schema", format!("{name} is a built-in schema")));
        }
        let schema = body["schema"].clone();
        blocks::supported(&schema).map_err(|p| BoardError::new(400, "invalid_schema", p))?;
        if let Some(there) = state.config.schemas.iter().find(|s| s["name"] == name && s["version"] == version) {
            if there["schema"] != schema {
                return Err(BoardError::conflict("schema_immutable", format!("{name}@{version} is registered with another definition")));
            }
            return Ok((there.clone(), false));
        }
        let view = json!({
            "id": format!("{name}@{version}"), "name": name, "version": version, "description": body["description"],
            "schema": schema, "builtIn": false, "by": caller.actor_id(), "at": now(),
        });
        state.config.schemas.push(view.clone());
        self.save_config(&state)?;
        Ok((view, true))
    }

    pub fn upload(&self, caller: &Caller, data: &[u8], name: Option<&str>, kind: Option<&str>) -> Answer {
        let state = self.lock();
        let access = state.access(&caller.principal);
        drop(state);
        if !access.anywhere("post") {
            return Err(BoardError::forbidden("you can't post anywhere, so you can't attach a file"));
        }
        if data.len() > super::engine::ATTACHMENT_MAX {
            return Err(BoardError::new(413, "too_large", "an attachment is at most 4 MB"));
        }
        let id = access::secret()[..22].to_owned();
        let meta = json!({ "id": id, "name": name.filter(|n| !n.is_empty()).unwrap_or("file").chars().take(255).collect::<String>(), "type": kind.unwrap_or("application/octet-stream"), "size": data.len() });
        let dir = self.dir.join("attachments");
        std::fs::write(dir.join(&id), data).map_err(|e| BoardError::new(503, "unavailable", e.to_string()))?;
        crate::store::write_private_atomic(&dir.join(format!("{id}.json")), meta.to_string().as_bytes()).map_err(|e| BoardError::new(503, "unavailable", e.to_string()))?;
        Ok(json!({ "attachment": meta }))
    }

    pub(super) fn attachment_meta(&self, id: &str) -> Option<Value> {
        if id.len() != 22 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return None;
        }
        std::fs::read(self.dir.join("attachments").join(format!("{id}.json"))).ok().and_then(|b| serde_json::from_slice(&b).ok())
    }

    /// An attachment's bytes, for a caller who reads a message carrying it, or the owner.
    pub fn attachment(&self, caller: &Caller, id: &str) -> Answer<(Value, Vec<u8>)> {
        let missing = || BoardError::not_found("attachment_not_found", format!("no attachment {id}"));
        let meta = self.attachment_meta(id).ok_or_else(missing)?;
        let state = self.lock();
        let access = state.access(&caller.principal);
        let readable = access.reads_all() || state.messages.values().any(|m| access.can("read", &m.channel) && m.attachments.iter().any(|a| a["id"] == id));
        drop(state);
        if !readable {
            return Err(missing());
        }
        let bytes = std::fs::read(self.dir.join("attachments").join(id)).map_err(|_| missing())?;
        Ok((meta, bytes))
    }

    /// The principal a bearer token names, if the board issued it.
    pub fn principal_for(&self, secret: &str) -> Option<Principal> {
        let hash = access::hash(secret);
        let state = self.lock();
        state.config.tokens.iter().find(|t| crate::serve::same_token(&t.hash, &hash)).map(|t| t.principal.clone())
    }

    /// A new token for `principal`, answered once: the board keeps only its hash.
    pub fn issue(&self, principal: Principal, label: &str) -> Answer<(Token, String)> {
        let secret = format!("cb_{}", access::secret());
        let token = Token { id: format!("t{}", uuid::Uuid::now_v7().simple()), label: label.to_owned(), principal, hash: access::hash(&secret), created: now() };
        let mut state = self.lock();
        state.config.tokens.push(token.clone());
        self.save_config(&state)?;
        Ok((token, secret))
    }

    pub fn tokens(&self) -> Vec<Token> {
        self.lock().config.tokens.clone()
    }

    pub fn revoke_token(&self, id: &str) -> Answer<bool> {
        let mut state = self.lock();
        let had = state.config.tokens.len();
        state.config.tokens.retain(|t| t.id != id);
        let gone = had != state.config.tokens.len();
        if gone {
            self.save_config(&state)?;
        }
        Ok(gone)
    }
}
