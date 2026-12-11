use std::{collections::BTreeMap, io::ErrorKind};

use anyhow::Context;
use serde::Serialize;
use ts_rs::TS;

use crate::{events::usage::for_each_completed_turn, store, token_ledger, Fail};

#[derive(Default, Serialize, TS)]
#[ts(export, export_to = "ProfileUsage.ts")]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileUsage {
    lifetime_tokens: u64,
    undated_tokens: u64,
    longest_turn_ms: Option<u64>,
    daily_tokens: Vec<(String, u64)>,
}

/// Tokens come from the machine-wide ledger (see [`token_ledger`]); the
/// longest turn from Carbon's own logs, the only place a turn's length is kept.
pub(crate) async fn profile_usage() -> Result<ProfileUsage, Fail> {
    let activity = token_ledger::token_activity().await?;
    let items = store::cached_index().await?;
    let dir = store::get_sessions_dir().await?;
    let longest_turn_ms = tokio::task::spawn_blocking(move || -> anyhow::Result<Option<u64>> {
        let mut longest = None;
        for item in items.iter() {
            match std::fs::read_to_string(dir.join(format!("{}.jsonl", item.session_id))) {
                Ok(log) => for_each_completed_turn(&log, &item.created, |turn| longest = longest.max(turn.duration_ms)),
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(error) => return Err(error).context("could not read recorded turns"),
            }
        }
        Ok(longest)
    })
    .await
    .context("could not summarize recorded turns")??;

    let mut daily = BTreeMap::new();
    for (hour, tokens) in activity.by_cwd.iter().flat_map(|c| c.hours.iter()) {
        if let Some(day) = chrono::DateTime::from_timestamp(hour * 3600, 0) {
            *daily.entry(day.date_naive()).or_insert(0) += tokens;
        }
    }
    Ok(ProfileUsage {
        lifetime_tokens: daily.values().sum::<u64>() + activity.undated,
        undated_tokens: activity.undated,
        longest_turn_ms,
        daily_tokens: daily.into_iter().map(|(day, tokens)| (day.to_string(), tokens)).collect(),
    })
}
