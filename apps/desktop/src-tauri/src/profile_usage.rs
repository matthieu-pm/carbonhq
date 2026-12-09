use std::{collections::BTreeMap, io::ErrorKind};

use anyhow::Context;
use serde::Serialize;
use ts_rs::TS;

use crate::{events::usage::for_each_completed_turn, store, Fail};

#[derive(Default, Serialize, TS)]
#[ts(export, export_to = "ProfileUsage.ts")]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileUsage {
    lifetime_tokens: u64,
    undated_tokens: u64,
    longest_turn_ms: Option<u64>,
    daily_tokens: Vec<(String, u64)>,
}

/// Summarizes the server's session logs without loading transcripts into the client.
pub(crate) async fn profile_usage() -> Result<ProfileUsage, Fail> {
    let items = store::cached_index().await?;
    let dir = store::get_sessions_dir().await?;
    let usage = tokio::task::spawn_blocking(move || {
        let mut usage = ProfileUsage::default();
        let mut daily = BTreeMap::new();
        for item in items.iter() {
            let path = dir.join(format!("{}.jsonl", item.session_id));
            let count_before = usage.lifetime_tokens;
            match std::fs::read_to_string(path) {
                Ok(log) => {
                    for_each_completed_turn(&log, &item.created, |day, tokens, duration| {
                        usage.longest_turn_ms = usage.longest_turn_ms.max(duration);
                        usage.lifetime_tokens += tokens;
                        if tokens > 0 {
                            if let Some(day) = day {
                                *daily.entry(day).or_insert(0) += tokens;
                            } else {
                                usage.undated_tokens += tokens;
                            }
                        }
                    });
                }
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(error) => return Err(error).context("could not read recorded token usage"),
            }
            // Older Codex sessions can have a rollout total without dated counts in Carbon's log.
            if usage.lifetime_tokens == count_before {
                let tokens = item.tokens.unwrap_or(0);
                usage.lifetime_tokens += tokens;
                usage.undated_tokens += tokens;
            }
        }
        usage.daily_tokens = daily
            .into_iter()
            .map(|(day, tokens)| (day.to_string(), tokens))
            .collect();
        Ok(usage)
    })
    .await
    .context("could not summarize recorded token usage")??;
    Ok(usage)
}
