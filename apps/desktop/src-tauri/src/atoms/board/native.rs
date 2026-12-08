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
        Caller { principal: self.engine.owner.clone(), profile: profile.map(str::to_owned) }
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
        let answer = crate::board::channel(channel.to_owned()).await.map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok(answer["allowed"].as_bool().unwrap_or(false))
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
    use super::*;

    #[test]
    fn leases_read_like_the_cli_writes_them() {
        assert_eq!(lease_secs(Some("5m")).unwrap(), Some(300));
        assert_eq!(lease_secs(Some("90")).unwrap(), Some(90));
        assert_eq!(lease_secs(Some("1h")).unwrap(), Some(3600));
        assert_eq!(lease_secs(None).unwrap(), None);
        assert!(lease_secs(Some("soon")).is_err());
    }
}
