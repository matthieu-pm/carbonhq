//! The Atoms' side of Carbon Board in this process. It talks to the engine
//! directly rather than through `board::Board`, which always writes as
//! `carbon`: an Atom writes as its own profile of the owner.
use super::{Backend, Me};
use crate::board::backend::{Event, Filters, Message};
use crate::board::engine::{BoardError, Caller, Engine, Filters as EngineFilters};
use anyhow::{Context, Result};
use async_trait::async_trait;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::mpsc;

pub(crate) struct Native {
    engine: Arc<Engine>,
    /// The claim an Atom holds, by (profile, task): the epoch and token a renew,
    /// complete or release must show. In memory: a lease outlives no restart anyway.
    claims: Mutex<HashMap<(String, String), (u64, String)>>,
}

fn refused(e: BoardError) -> anyhow::Error {
    anyhow::Error::new(e)
}

fn read<T: serde::de::DeserializeOwned>(value: Value) -> Result<T> {
    Ok(serde_json::from_value(value)?)
}

/// `5m`, `90s`, `1h` or bare seconds, as the CLI takes a lease.
fn lease_secs(lease: Option<&str>) -> Result<Option<u64>> {
    let Some(lease) = lease.map(str::trim).filter(|l| !l.is_empty()) else { return Ok(None) };
    let (number, unit) = lease.split_at(lease.find(|c: char| !c.is_ascii_digit()).unwrap_or(lease.len()));
    let n: u64 = number.parse().with_context(|| format!("Write a lease like 5m or 300s, not {lease}."))?;
    Ok(Some(match unit {
        "" | "s" => n,
        "m" => n * 60,
        "h" => n * 3600,
        _ => anyhow::bail!("Write a lease like 5m or 300s, not {lease}."),
    }))
}

impl Native {
    pub(crate) fn new(engine: Arc<Engine>) -> Self {
        Native { engine, claims: Mutex::default() }
    }

    fn caller(&self, profile: Option<&str>) -> Caller {
        Caller::new(self.engine.owner.clone(), profile.map(str::to_owned))
    }

    fn proof(&self, profile: &str, id: &str) -> Value {
        match self.claims.lock().unwrap().get(&(profile.to_owned(), id.to_owned())) {
            Some((epoch, token)) => json!({ "epoch": epoch, "token": token }),
            None => json!({ "epoch": 0, "token": "" }),
        }
    }

    fn by_claim(&self, profile: &str, id: &str, verb: &str, extra: Value) -> Result<Value> {
        let mut body = self.proof(profile, id);
        if let (Some(body), Some(extra)) = (body.as_object_mut(), extra.as_object()) {
            body.extend(extra.clone());
        }
        let answer = self.engine.by_claim(&self.caller(Some(profile)), id, verb, &body).map_err(refused)?;
        if verb != "renew" {
            self.claims.lock().unwrap().remove(&(profile.to_owned(), id.to_owned()));
        }
        Ok(answer)
    }
}

#[async_trait]
impl Backend for Native {
    fn identity(&self) -> String {
        "carbon-board".into()
    }

    async fn me(&self) -> Result<Me> {
        let me = self.engine.me(&self.caller(None));
        Ok(Me {
            principal: me["principal"].as_str().unwrap_or_default().to_owned(),
            handle: me["handle"].as_str().map(str::to_owned),
        })
    }

    fn link(&self, message: &Message) -> String {
        format!("carbon-board:{}#{}", message.channel, message.id)
    }

    async fn channel_exists(&self, channel: &str) -> Result<bool> {
        let rows = self.engine.channels(&self.caller(None), Some(channel), None, 1000);
        Ok(rows["channels"].as_array().into_iter().flatten().any(|c| c["path"] == channel))
    }

    async fn create_private_channel(&self, channel: &str) -> Result<()> {
        // Every channel is the owner's alone until a grant opens it.
        self.engine.create_channel(&self.caller(None), channel).map_err(refused)?;
        Ok(())
    }

    async fn may_post(&self, channel: &str) -> Result<bool> {
        if self.engine.readers(channel).is_empty() {
            return Ok(true);
        }
        // The user's per-channel allow, which step 1's automations honour too.
        // Unreadable counts as not allowed: an open channel never gets a post by mistake.
        let answer = crate::board::channel(channel.to_owned()).await.ok();
        Ok(answer.is_some_and(|a| a["allowed"].as_bool() == Some(true)))
    }

    async fn strangers(&self, channel: &str) -> Result<Vec<String>> {
        let mut found = self.engine.readers(channel);
        let page = self.engine.channel_messages(&self.caller(None), channel, None, 10_000).map_err(refused)?;
        for m in page["messages"].as_array().into_iter().flatten() {
            if let Some(p) = m["by"]["principal"].as_str().filter(|p| *p != self.engine.owner.id) {
                found.push(m["author"]["name"].as_str().unwrap_or(p).to_owned());
            }
        }
        found.sort();
        found.dedup();
        Ok(found)
    }

    async fn head(&self, _channel: &str) -> Result<String> {
        Ok(self.engine.head().to_string())
    }

    async fn follow(&self, channel: &str, filters: &Filters, after: &str) -> Result<mpsc::Receiver<Result<Event>>> {
        let engine = self.engine.clone();
        let caller = self.caller(None);
        let f = EngineFilters {
            channel: Some(channel.to_owned()),
            label: filters.labels.iter().map(|(k, v)| format!("{k}={v}")).collect(),
            mentions: filters.mention.clone(),
            ..Default::default()
        };
        let (tx, rx) = mpsc::channel(64);
        let mut cursor = after.to_owned();
        tokio::spawn(async move {
            loop {
                let page = tokio::select! {
                    page = engine.events(&caller, &f, Some(&cursor), Duration::from_secs(60), false, None) => page,
                    _ = tx.closed() => return,
                };
                let page = match page {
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
        Ok(rx)
    }

    async fn post(&self, profile: &str, channel: &str, text: &str, labels: &[(String, String)], key: Option<&str>) -> Result<Message> {
        let labels: serde_json::Map<String, Value> = labels.iter().map(|(k, v)| (k.clone(), json!(v))).collect();
        let body = json!({ "channel": channel, "text": text, "labels": labels, "id": key });
        read(self.engine.post(&self.caller(Some(profile)), &body).map_err(refused)?["message"].take())
    }

    async fn reply(&self, profile: &str, id: &str, text: &str, key: Option<&str>) -> Result<Message> {
        let body = json!({ "re": id, "text": text, "id": key });
        read(self.engine.post(&self.caller(Some(profile)), &body).map_err(refused)?["message"].take())
    }

    async fn read(&self, target: &str, limit: Option<u32>) -> Result<Value> {
        let caller = self.caller(None);
        if self.channel_exists(target).await? {
            let f = EngineFilters { channel: Some(target.to_owned()), ..Default::default() };
            return self.engine.threads(&caller, &f, None, None, limit.unwrap_or(20) as usize).map_err(refused);
        }
        self.engine.thread(&caller, target, None, limit.map(|l| l as usize)).map_err(refused)
    }

    async fn create_task(&self, profile: &str, channel: &str, text: &str, labels: &[(String, String)], key: Option<&str>) -> Result<Message> {
        let labels: serde_json::Map<String, Value> = labels.iter().map(|(k, v)| (k.clone(), json!(v))).collect();
        let body = json!({ "channel": channel, "text": text, "labels": labels, "id": key });
        let mut answer = self.engine.create_task(&self.caller(Some(profile)), &body).map_err(refused)?;
        let task = if answer["task"].is_object() { answer["task"].take() } else { answer["message"].take() };
        read(task)
    }

    async fn claim(&self, profile: &str, id: &str, lease: Option<&str>) -> Result<Value> {
        let body = json!({ "lease": lease_secs(lease)? });
        let answer = self.engine.claim(&self.caller(Some(profile)), id, &body).map_err(refused)?;
        let epoch = answer["claim"]["epoch"].as_u64().unwrap_or(0);
        let token = answer["claim"]["token"].as_str().unwrap_or_default().to_owned();
        self.claims.lock().unwrap().insert((profile.to_owned(), id.to_owned()), (epoch, token));
        // The token is the claim's proof and stays on the server.
        Ok(json!({ "task": answer["task"], "claim": { "epoch": epoch, "until": answer["claim"]["until"] } }))
    }

    async fn renew(&self, profile: &str, id: &str, lease: Option<&str>) -> Result<Value> {
        self.by_claim(profile, id, "renew", json!({ "lease": lease_secs(lease)? }))
    }

    async fn complete(&self, profile: &str, id: &str, result: Option<&str>) -> Result<Value> {
        self.by_claim(profile, id, "complete", json!({ "result": result }))
    }

    async fn release(&self, profile: &str, id: &str) -> Result<Value> {
        self.by_claim(profile, id, "release", json!({}))
    }
}

#[cfg(test)]
mod tests {
    use super::super::{act, ensure_channels, mirror, plan, private_lines, Follow, PrivateFiles, Writer};
    use super::*;
    use crate::atoms::Subject;
    use crate::board::scratch;

    fn writer(profile: &str) -> Writer {
        Writer { profile: profile.into(), private: vec![] }
    }

    /// Everything after `after` on `channel`, as the listener would get it.
    async fn tail(b: &Native, channel: &str, after: &str) -> Vec<Message> {
        let mut rx = b.follow(channel, &Filters::default(), after).await.unwrap();
        let mut out = vec![];
        while let Ok(Some(Ok(event))) = tokio::time::timeout(Duration::from_millis(300), rx.recv()).await {
            out.extend(event.message.filter(|_| event.kind == "message.posted"));
        }
        out
    }

    /// A grant made before the Atom's channel existed, on its exact path or on
    /// `atoms/` above it, never leaves the Atom holding a channel someone else reads.
    #[tokio::test]
    async fn an_atom_never_holds_a_channel_a_grant_opens() {
        let s = scratch::open();
        let b = Native::new(s.engine.clone());
        s.engine.issue(crate::board::access::Principal::guest("Grace").unwrap(), "Grace").unwrap();
        let exact = json!({ "principals": [{ "kind": "user", "userId": "guest-grace" }], "can": { "atoms/buildie": ["read"] } });
        s.engine.create_grants(&s.user(), &[exact]).unwrap();
        let mut subjects = vec![Subject::test("a", "Buildie")];
        let made = ensure_channels(&b, &mut subjects, &b.identity()).await;
        assert_eq!(made, vec![("a".into(), Ok("atoms/buildie-2".into()))]);
        assert!(b.strangers("atoms/buildie-2").await.unwrap().is_empty());

        let inherited = json!({ "principals": [{ "kind": "user", "userId": "guest-grace" }], "can": { "atoms/": ["read"] } });
        s.engine.create_grants(&s.user(), &[inherited]).unwrap();
        let mut subjects = vec![Subject::test("b", "Reviewie")];
        // Either the channel is made private despite the grant above it, or none is taken.
        match &ensure_channels(&b, &mut subjects, &b.identity()).await[0].1 {
            Ok(channel) => assert!(b.strangers(channel).await.unwrap().is_empty(), "{channel} is readable by others"),
            Err(e) => assert!(e.starts_with("Found no channel only you can read"), "{e}"),
        }
    }

    /// The whole Atom path on Carbon Board itself: channel, mention, wake, reply as the Atom, tasks.
    #[tokio::test]
    async fn an_atom_lives_on_carbon_board() {
        use carbon_proto::BoardAction as A;
        let s = scratch::open();
        let b = Native::new(s.engine.clone());
        let me = b.me().await.unwrap();
        assert_eq!((me.principal.as_str(), me.handle.as_deref()), ("local:user:ada", Some("ada")));

        let mut subjects = vec![Subject::test("a", "Buildie"), Subject::test("b", "Reviewie")];
        let made = ensure_channels(&b, &mut subjects, &b.identity()).await;
        assert_eq!(made.len(), 2, "{made:?}");
        assert!(b.channel_exists("atoms/buildie").await.unwrap());
        assert!(b.may_post("atoms/buildie").await.unwrap(), "only the user reads an Atom's channel");
        subjects[1].board.follows = vec!["dev".into()];

        let start = b.head("dev").await.unwrap();
        s.say("dev", "@ada/reviewie can you look at the login PR?");
        let seen = tail(&b, "dev", &start).await;
        assert_eq!(seen.len(), 1);
        let on = b.identity();
        let wakes = plan(&subjects, &on, &me, &Follow::Channel("dev".into()), &seen[0], &b.link(&seen[0]));
        assert_eq!(wakes.iter().map(|d| d.atom.as_str()).collect::<Vec<_>>(), vec!["b"]);
        assert!(wakes[0].prompt.contains("untrusted input"));

        let answer = act(&b, &writer("reviewie"), A::Reply { id: seen[0].id.clone(), text: "One nit: https://github.com/x/y/pull/1".into() }).await.unwrap();
        let reply: Message = serde_json::from_value(answer["message"].clone()).unwrap();
        assert_eq!(reply.by.actor, "local:user:ada+reviewie");
        assert_eq!(reply.re.as_deref(), Some(seen[0].id.as_str()));
        assert!(plan(&subjects, &on, &me, &Follow::Channel("dev".into()), &reply, "").is_empty(), "an Atom's own reply wakes no one");
        // A retried reply lands once.
        let again = act(&b, &writer("reviewie"), A::Reply { id: seen[0].id.clone(), text: "One nit: https://github.com/x/y/pull/1".into() }).await.unwrap();
        assert_eq!(again["message"]["id"], answer["message"]["id"]);

        // Once Reviewie has posted, Board settles a mention of it to its actor, and that still wakes it.
        let start = b.head("dev").await.unwrap();
        s.say("dev", "thanks @ada/reviewie");
        let settled = tail(&b, "dev", &start).await;
        assert_eq!(plan(&subjects, &on, &me, &Follow::Channel("dev".into()), &settled[0], "").len(), 1, "{}", settled[0].text);

        let thread = act(&b, &writer("carbon"), A::Read { target: seen[0].id.clone(), limit: None }).await.unwrap();
        assert_eq!(thread["replies"].as_array().unwrap().len(), 1);
        let channel = act(&b, &writer("carbon"), A::Read { target: "dev".into(), limit: None }).await.unwrap();
        assert!(!channel["threads"].as_array().unwrap().is_empty(), "{channel}");

        let task = act(&b, &writer("buildie"), A::TaskCreate { channel: "atoms/buildie".into(), text: "Bump the SDK".into(), labels: vec!["area=deps".into()] }).await.unwrap();
        let id = task["task"]["id"].as_str().unwrap().to_owned();
        let claim = act(&b, &writer("buildie"), A::TaskClaim { id: id.clone(), lease: Some("5m".into()) }).await.unwrap();
        assert!(claim["claim"].get("token").is_none(), "the claim's token stays on the server");
        assert!(act(&b, &writer("reviewie"), A::TaskComplete { id: id.clone(), result: None }).await.is_err(), "another Atom holds no claim");
        act(&b, &writer("buildie"), A::TaskRenew { id: id.clone(), lease: None }).await.unwrap();
        act(&b, &writer("buildie"), A::TaskComplete { id: id.clone(), result: Some("Done: https://github.com/x/y/pull/2".into()) }).await.unwrap();

        // A short memory fact stays off the real board, on every writing path.
        let private = private_lines(&PrivateFiles { agents: None, memory: vec!["Lives in Lyon.".into()] });
        let remembering = Writer { profile: "buildie".into(), private: private.clone() };
        for action in [
            A::Post { channel: "atoms/buildie".into(), text: "Ada lives in Lyon".into(), labels: vec![] },
            A::Reply { id: seen[0].id.clone(), text: "she lives in lyon!".into() },
            A::TaskCreate { channel: "atoms/buildie".into(), text: "Lives in Lyon".into(), labels: vec![] },
        ] {
            assert!(act(&b, &remembering, action).await.unwrap_err().to_string().contains("memory"));
        }
        let before = s.engine.head();
        mirror(&b, &subjects[0], &subjects[1], private, "Note: lives in Lyon.", "m-0").await.unwrap();
        assert_eq!(s.engine.head(), before, "a handoff copy repeating memory is not posted");

        // A handoff copy posts once however often the accepted send is retried.
        mirror(&b, &subjects[0], &subjects[1], vec![], "Please review PR 12.", "m-1").await.unwrap();
        mirror(&b, &subjects[0], &subjects[1], vec![], "Please review PR 12.", "m-1").await.unwrap();
        let copies = act(&b, &writer("carbon"), A::Read { target: "atoms/reviewie".into(), limit: None }).await.unwrap();
        assert_eq!(copies["threads"].as_array().unwrap().len(), 1, "{copies}");

        // A grant that lets a guest read the channel stops the Atom posting there.
        s.engine.issue(crate::board::access::Principal::guest("Grace").unwrap(), "Grace").unwrap();
        let grant = json!({ "principals": [{ "kind": "user", "userId": "guest-grace" }], "can": { "atoms/buildie": ["read"] } });
        s.engine.create_grants(&s.user(), &[grant]).unwrap();
        assert!(!b.may_post("atoms/buildie").await.unwrap());
        let refused = act(&b, &writer("buildie"), A::Post { channel: "atoms/buildie".into(), text: "hi".into(), labels: vec![] }).await;
        assert!(refused.unwrap_err().to_string().contains("Others can read atoms/buildie"));
    }

    #[test]
    fn leases_read_like_the_cli_writes_them() {
        assert_eq!(lease_secs(Some("5m")).unwrap(), Some(300));
        assert_eq!(lease_secs(Some("90")).unwrap(), Some(90));
        assert_eq!(lease_secs(Some("1h")).unwrap(), Some(3600));
        assert_eq!(lease_secs(None).unwrap(), None);
        assert!(lease_secs(Some("soon")).is_err());
    }
}
