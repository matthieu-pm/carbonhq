//! Board behind one interface. Today it runs Board's own CLI (`vercel board`,
//! or `vb` in tests); [`Board`] is what moves to the HTTP API later, so nothing
//! outside this file knows a child process is involved.
use anyhow::{anyhow, bail, Context, Result};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, path::PathBuf, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    process::{Child, Command},
    sync::mpsc,
};
use zeroize::Zeroizing;

/// The profile Carbon writes as, so its messages read "carbon via <user>" and
/// its claims never collide with ones the user holds in their own terminal.
pub(crate) const PROFILE: &str = "carbon";
/// Vercel's board gives a lease of 5 minutes at most.
pub(crate) const LEASE: &str = "5m";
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

/// A message as Board's `--json` prints it, read field by field: every field
/// the CLI may drop or change is optional, so a new shape costs that field and
/// never the event.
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
    pub blocks: Vec<Block>,
    #[serde(default)]
    pub task: Option<Value>,
}

impl Message {
    /// The thread's root: itself for a root, else what it replied in.
    pub fn root(&self) -> &str {
        self.re.as_deref().unwrap_or(&self.id)
    }

    /// Who wrote it, as Board shows them: "claude via julian", or a handle.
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

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Grant {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub principals: Vec<Value>,
    #[serde(default)]
    pub can: BTreeMap<String, Value>,
}

/// What a claim answers: the task's root.
#[derive(Clone, Debug)]
pub(crate) struct Claimed {
    pub task: Message,
}

/// Board's own failure, by its `reason`, which is what a caller branches on.
#[derive(Debug)]
pub(crate) struct Refused {
    pub reason: String,
    pub message: String,
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for Refused {}

/// The `reason` of a Board refusal anywhere in an error's chain.
pub(crate) fn reason(error: &anyhow::Error) -> Option<&str> {
    error.downcast_ref::<Refused>().map(|r| r.reason.as_str())
}

/// A followed channel's events, ended by dropping it.
pub(crate) struct Follow {
    pub events: mpsc::Receiver<Result<Event>>,
    _child: Child,
}


/// Filters Board applies on its side of a follow, as `tail` takes them.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Filters {
    pub labels: Vec<(String, String)>,
    pub mention: Option<String>,
}

/// What Carbon asks of a board. Writes go out as [`PROFILE`].
#[async_trait]
pub(crate) trait Board: Send + Sync {
    /// Who the credential is, as `whoami --json` says.
    async fn whoami(&self) -> Result<Value>;
    /// The team's boards, `{ boards, defaultBoardId }`.
    async fn boards(&self) -> Result<Value>;
    /// Whether a channel exists already.
    async fn channel_exists(&self, path: &str) -> Result<bool>;
    /// Makes a channel only the caller can read: a grant for them and a lock on everyone else.
    async fn create_private_channel(&self, path: &str) -> Result<()>;
    async fn grants(&self) -> Result<Vec<Grant>>;
    /// Where the board itself mirrors a channel. A board that runs no syncs answers none.
    async fn syncs(&self, path: &str) -> Result<Vec<String>>;
    /// The channel's newest cursor, where a new follow starts.
    async fn head(&self, path: &str) -> Result<String>;
    /// Every event after `after`, then live ones, until dropped.
    async fn follow(&self, path: &str, filters: &Filters, after: &str) -> Result<Follow>;
    /// A reply in the thread of `id`. The key makes a retried reply post once.
    async fn reply(&self, id: &str, text: &str, key: &str) -> Result<Message>;
    /// The oldest ready task in `path` carrying every label, waiting up to `wait` for one.
    async fn claim_ready(&self, path: &str, labels: &[(String, String)], wait: Duration) -> Result<Option<Claimed>>;
    async fn renew(&self, id: &str) -> Result<()>;
    async fn complete(&self, id: &str, result: &str) -> Result<()>;
    async fn release(&self, id: &str) -> Result<()>;
}

/// Which board a command talks to.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum Target {
    /// A team's board in Vercel's API, by team ID and board name (`None` is the default board).
    Team { team: String, board: Option<String> },
    /// A board at a URL: `vb serve`'s, or one a deployment serves.
    Url { url: String },
}

/// Board's CLI, run once per call.
#[derive(Clone)]
pub(crate) struct Cli {
    /// The executable and the words before a command: `vercel board`, or `vb`.
    pub program: Vec<String>,
    pub target: Target,
    pub token: Option<Zeroizing<String>>,
    /// `HOME` and working directory for every run. A team board gets Carbon's own,
    /// so no `vercel login`, `.vercel/project.json` or claim of the user's is read.
    pub home: Option<PathBuf>,
    /// `XDG_CONFIG_HOME` for tests, where `vb serve` keeps its token.
    pub xdg: Option<PathBuf>,
}

const CALL_LIMIT: Duration = Duration::from_secs(60);

/// The first JSON document in `text`. Board's CLI can lead with a blank line, and
/// the Vercel CLI with a hint tag, before the document it was asked for.
fn document(text: &str) -> Option<Value> {
    let start = text.find('{')?;
    serde_json::Deserializer::from_str(&text[start..])
        .into_iter::<Value>()
        .next()?
        .ok()
}

impl Cli {
    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(&self.program[0]);
        command.args(&self.program[1..]).args(args);
        match &self.target {
            Target::Url { url } => {
                command.args(["--url", url]);
            }
            Target::Team { team, board } => {
                command.args(["--scope", team]);
                if let Some(board) = board {
                    command.args(["--name", board]);
                }
            }
        }
        command.arg("--json");
        // Nothing the server inherited may pick another board or another login.
        for name in [
            "BOARD_URL", "BOARD_NAME", "BOARD_TOKEN", "BOARD_PROFILE", "BOARD_AVATAR", "VERCEL_TOKEN",
            "VERCEL_AUTH_TOKEN", "VERCEL_ORG_ID", "VERCEL_PROJECT_ID", "VERCEL_OIDC_TOKEN", "VERCEL",
            "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT",
        ] {
            command.env_remove(name);
        }
        if let Some(token) = &self.token {
            command.env("VERCEL_TOKEN", token.as_str());
        }
        if let Some(home) = &self.home {
            command.env("HOME", home).current_dir(home);
        }
        if let Some(xdg) = &self.xdg {
            command.env("XDG_CONFIG_HOME", xdg);
        }
        let node = crate::binpath::resolved_bin_dirs();
        command
            .env("PATH", crate::binpath::child_path(node))
            .env("NO_COLOR", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        command
    }

    async fn run(&self, args: &[&str], limit: Duration) -> Result<Value> {
        let child = self
            .command(args)
            .spawn()
            .with_context(|| format!("Could not start {}.", self.program.join(" ")))?;
        let output = tokio::time::timeout(limit, child.wait_with_output())
            .await
            .map_err(|_| anyhow!("Board did not answer `{}` in time.", args.first().unwrap_or(&"")))??;
        let stdout = String::from_utf8_lossy(&output.stdout);
        if output.status.success() {
            return document(&stdout).context("Board answered with no JSON.");
        }
        Err(refusal(&String::from_utf8_lossy(&output.stderr), &stdout).into())
    }

    fn write_args<'a>(&self, args: &[&'a str]) -> Vec<&'a str> {
        let mut all = args.to_vec();
        all.extend(["--as", PROFILE]);
        all
    }
}

/// A failed run's error document, or what it printed when there is none.
fn refusal(stderr: &str, stdout: &str) -> anyhow::Error {
    if let Some(doc) = document(stderr).or_else(|| document(stdout)) {
        let message = doc["message"].as_str().unwrap_or("Board refused the request.").to_owned();
        let reason = doc["reason"].as_str().unwrap_or("error").to_owned();
        return Refused { reason, message }.into();
    }
    let text = stderr.trim();
    if text.is_empty() {
        anyhow!("Board's CLI exited with no answer.")
    } else {
        anyhow!("{}", text.lines().last().unwrap_or(text))
    }
}

fn labels_args(labels: &[(String, String)]) -> Vec<String> {
    labels.iter().flat_map(|(k, v)| ["--label".to_owned(), format!("{k}={v}")]).collect()
}

#[async_trait]
impl Board for Cli {
    async fn whoami(&self) -> Result<Value> {
        self.run(&["whoami"], CALL_LIMIT).await
    }

    async fn boards(&self) -> Result<Value> {
        // `list` takes a team, never a board's name.
        let mut cli = self.clone();
        if let Target::Team { board, .. } = &mut cli.target {
            *board = None;
        }
        cli.run(&["list"], CALL_LIMIT).await
    }

    async fn channel_exists(&self, path: &str) -> Result<bool> {
        let doc = self.run(&["channels", path, "--limit", "500"], CALL_LIMIT).await?;
        Ok(doc["channels"].as_array().is_some_and(|rows| rows.iter().any(|c| c["path"] == path || c.as_str() == Some(path))))
    }

    async fn create_private_channel(&self, path: &str) -> Result<()> {
        self.run(&["channels", "create", path, "--private"], CALL_LIMIT).await.map(drop)
    }

    async fn grants(&self) -> Result<Vec<Grant>> {
        let doc = self.run(&["grants"], CALL_LIMIT).await?;
        Ok(serde_json::from_value(doc["grants"].clone()).unwrap_or_default())
    }

    async fn syncs(&self, path: &str) -> Result<Vec<String>> {
        match self.run(&["syncs", path], CALL_LIMIT).await {
            Ok(doc) => Ok(doc["syncs"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|s| s["source"].as_str().or(s["key"].as_str()).unwrap_or("a platform").to_owned())
                .collect()),
            Err(e) if reason(&e) == Some("no_managed_sync") => Ok(vec![]),
            Err(e) => Err(e),
        }
    }

    async fn head(&self, path: &str) -> Result<String> {
        let doc = self.run(&["read", path, "--limit", "1"], CALL_LIMIT).await?;
        doc["cursor"]
            .as_str()
            .map(str::to_owned)
            .or_else(|| doc["cursor"].as_u64().map(|n| n.to_string()))
            .context("Board gave no cursor for the channel.")
    }

    async fn follow(&self, path: &str, filters: &Filters, after: &str) -> Result<Follow> {
        let mut args: Vec<String> = vec!["tail".into(), path.into(), "--after".into(), after.into()];
        args.extend(labels_args(&filters.labels));
        match filters.mention.as_deref() {
            // Bare, `--mentions` is the caller: a handle would miss mentions by email.
            Some("me") => args.push("--mentions".into()),
            Some(handle) => args.push(format!("--mentions=@{handle}")),
            None => {}
        }
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let mut child = self.command(&refs).spawn().context("Could not start Board's tail.")?;
        let stdout = child.stdout.take().context("tail has no stdout")?;
        let mut stderr = child.stderr.take().context("tail has no stderr")?;
        let (tx, rx) = mpsc::channel(64);
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            loop {
                match lines.next_line().await {
                    Ok(Some(line)) if line.trim_start().starts_with('{') => {
                        let event = serde_json::from_str::<Event>(&line).context("Board sent an event Carbon could not read.");
                        if tx.send(event).await.is_err() {
                            return;
                        }
                    }
                    Ok(Some(_)) => {}
                    Ok(None) | Err(_) => break,
                }
            }
            let mut text = String::new();
            let _ = stderr.read_to_string(&mut text).await;
            let _ = tx.send(Err(refusal(&text, ""))).await;
        });
        Ok(Follow { events: rx, _child: child })
    }

    async fn reply(&self, id: &str, text: &str, key: &str) -> Result<Message> {
        let args = self.write_args(&["reply", id, text, "--idempotency-key", key]);
        let doc = self.run(&args, CALL_LIMIT).await?;
        serde_json::from_value(doc["message"].clone()).context("Board's reply had no message.")
    }

    async fn claim_ready(&self, path: &str, labels: &[(String, String)], wait: Duration) -> Result<Option<Claimed>> {
        let wait_arg = format!("{}s", wait.as_secs().max(1));
        let mut args: Vec<String> = ["tasks", "claim", "--ready", path, "--lease", LEASE, "--wait", &wait_arg]
            .into_iter()
            .map(str::to_owned)
            .collect();
        args.extend(labels_args(labels));
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let args = self.write_args(&refs);
        match self.run(&args, wait + CALL_LIMIT).await {
            Ok(doc) => Ok(Some(Claimed {
                task: serde_json::from_value(doc["task"].clone()).context("Board's claim had no task.")?,
            })),
            Err(e) if matches!(reason(&e), Some("timeout" | "nothing_ready")) => Ok(None),
            Err(e) => Err(e),
        }
    }

    async fn renew(&self, id: &str) -> Result<()> {
        self.run(&self.write_args(&["tasks", "renew", id, "--lease", LEASE]), CALL_LIMIT).await.map(drop)
    }

    async fn complete(&self, id: &str, result: &str) -> Result<()> {
        self.run(&self.write_args(&["tasks", "complete", id, result]), CALL_LIMIT).await.map(drop)
    }

    async fn release(&self, id: &str) -> Result<()> {
        self.run(&self.write_args(&["tasks", "release", id]), CALL_LIMIT).await.map(drop)
    }
}

/// `vercel board`, when the Vercel CLI here is new enough to have it.
/// `CARBON_BOARD_CLI` names another program (Board's own `vb`) for tests and dev.
pub(crate) async fn program() -> Result<Vec<String>> {
    if let Some(path) = std::env::var_os("CARBON_BOARD_CLI").filter(|p| !p.is_empty()) {
        let path = PathBuf::from(path);
        let is_vercel = path.file_name().is_some_and(|n| n == "vercel");
        let mut program = vec![path.to_string_lossy().into_owned()];
        if is_vercel {
            program.push("board".into());
        }
        return Ok(program);
    }
    let Some(vercel) = crate::binpath::vercel().await else {
        bail!("Install the Vercel CLI to use Board: npm i -g vercel@latest");
    };
    let probe = Command::new(&vercel)
        .args(["board", "--help"])
        .env("PATH", crate::binpath::child_path(crate::binpath::resolved_bin_dirs()))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .status();
    let supported = tokio::time::timeout(Duration::from_secs(30), probe).await.ok().and_then(|s| s.ok()).is_some_and(|s| s.success());
    if !supported {
        bail!("This Vercel CLI has no `board` command. Update it: npm i -g vercel@latest");
    }
    Ok(vec![vercel.to_string_lossy().into_owned(), "board".into()])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn documents_are_read_past_hints_and_blank_lines() {
        let hinted = "<claude-code-hint v=\"1\" />{\n  \"status\": \"error\",\n  \"reason\": \"login_required\",\n  \"message\": \"The token in VERCEL_TOKEN is not valid.\"\n}\n";
        let error = refusal(hinted, "");
        assert_eq!(reason(&error), Some("login_required"));
        assert_eq!(error.to_string(), "The token in VERCEL_TOKEN is not valid.");
        assert_eq!(document("\n{\"cursor\":\"9\"}\n").unwrap()["cursor"], "9");
        assert!(document("nothing").is_none());
    }

    #[test]
    fn a_captured_event_reads_and_names_its_author() {
        let line = r#"{"cursor":"4","type":"message.posted","createdAt":"2026-12-08T11:58:51.095Z","payload":{},"message":{"id":"4","channel":"carbon/test","text":"first","re":null,"labels":{"kind":"bug"},"by":{"actor":"local:user:ada+carbon","principal":"local:user:ada","profile":"carbon"},"author":{"kind":"agent","handle":"ada/carbon","name":"carbon","via":{"name":"ada"}},"blocks":[],"future":1}}"#;
        let event: Event = serde_json::from_str(line).unwrap();
        let message = event.message.unwrap();
        assert_eq!(message.root(), "4");
        assert_eq!(message.labels["kind"], "bug");
        assert_eq!(message.author_label(), "carbon (@ada/carbon)");
        assert_eq!(message.by.profile.as_deref(), Some("carbon"));
    }
}
