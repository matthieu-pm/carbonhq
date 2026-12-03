//! OpenMotion Studio (nexu-io/openmotion, pinned) on the server that owns the
//! video, behind a small adapter: Carbon installs the pinned source once,
//! seeds each video's own OpenMotion workspace with the original as one clip,
//! starts OpenMotion's editor daemon for it, and proxies the Studio to the
//! webview through `GET|POST… /studio/<video>/…` with the server's token.
//!
//! Nothing here forks the editor. OpenMotion owns the timeline, its saves,
//! history and the render; Carbon owns where the files live and who may reach
//! them. Every daemon runs with telemetry off and listens on loopback alone.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, LazyLock},
    time::{Duration, Instant},
};

use http_body_util::{combinators::BoxBody, BodyExt, Full};
use hyper::{
    body::{Bytes, Incoming},
    header::{HeaderValue, AUTHORIZATION, CONTENT_TYPE, COOKIE, HOST, ORIGIN, REFERER},
    Request, Response, StatusCode,
};
use hyper_util::rt::TokioIo;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::{net::TcpStream, process::Command, sync::Mutex};
use ts_rs::TS;

use super::{read_space_video, video_dir, SpaceVideo, ORIGINAL};
use crate::{sink::Sink, store};

/// v0.2.1, the last OpenMotion release whose service is local and file
/// backed; later ones need Postgres, Redis and S3. Fetched by commit, which
/// is what pins its content — GitHub's archive bytes are not promised stable.
pub const OPENMOTION_REPO: &str = "https://github.com/nexu-io/openmotion.git";
pub const OPENMOTION_REV: &str = "34df9b1aeae201c127ce2f7a1db3f42deed486aa";
pub const OPENMOTION_VERSION: &str = "0.2.1";
/// Its `package.json` engines field; `--experimental-strip-types` runs its
/// TypeScript sources directly.
const MIN_NODE: (u32, u32) = (22, 18);
pub const SETUP_EVENT: &str = "video_editor_setup";
/// A daemon nobody has asked anything of for this long is asked to stop. It
/// refuses while an export runs, and is asked again next sweep.
const IDLE: Duration = Duration::from_secs(30 * 60);

#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export, export_to = "events.ts")]
pub enum EditorState {
    Missing,
    Installing,
    Ready,
    Failed,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "events.ts")]
pub struct VideoEditorStatus {
    pub state: EditorState,
    /// What setup is doing now, in words the reader sees.
    pub stage: Option<String>,
    pub error: Option<String>,
    pub version: String,
}

static SETUP: std::sync::Mutex<Option<VideoEditorStatus>> = std::sync::Mutex::new(None);

fn status(state: EditorState, stage: Option<&str>, error: Option<String>) -> VideoEditorStatus {
    VideoEditorStatus { state, stage: stage.map(str::to_string), error, version: OPENMOTION_VERSION.into() }
}

/// The runtime, shared by every home on this machine that shares a config
/// directory: it is ~1GB with its pinned FFmpeg and Chrome, and nothing in it
/// is per user data.
async fn runtime_root() -> Result<PathBuf, String> {
    let dir = store::config_dir().await.map_err(|e| e.to_string())?.join("openmotion").join(&OPENMOTION_REV[..12]);
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    Ok(dir)
}

async fn installed() -> Option<PathBuf> {
    let root = runtime_root().await.ok()?;
    let marker = tokio::fs::read_to_string(root.join("ready")).await.ok()?;
    (marker.trim() == OPENMOTION_REV).then(|| root.join("src"))
}

/// Whether the editor can open here, and if not, how far setup got.
pub async fn video_editor_status() -> Result<VideoEditorStatus, String> {
    if installed().await.is_some() {
        return Ok(status(EditorState::Ready, None, None));
    }
    Ok(SETUP.lock().unwrap().clone().unwrap_or_else(|| status(EditorState::Missing, None, None)))
}

/// Starts the one-time install on this server, answering at once; progress
/// arrives as `video_editor_setup`. Asked again while it runs, it answers the
/// install already under way.
pub async fn setup_video_editor(sink: Sink) -> Result<VideoEditorStatus, String> {
    let current = video_editor_status().await?;
    if matches!(current.state, EditorState::Ready | EditorState::Installing) {
        return Ok(current);
    }
    let started = status(EditorState::Installing, Some("Starting"), None);
    *SETUP.lock().unwrap() = Some(started.clone());
    tokio::spawn(async move {
        let report = |s: VideoEditorStatus| {
            *SETUP.lock().unwrap() = Some(s.clone());
            let _ = sink.emit(SETUP_EVENT, &s);
        };
        let finished = match install(&report).await {
            Ok(()) => status(EditorState::Ready, None, None),
            Err(e) => status(EditorState::Failed, None, Some(e)),
        };
        report(finished);
    });
    Ok(started)
}

struct Node {
    bin: PathBuf,
    dir: PathBuf,
}

/// The `node` this server's agents would find, at the version OpenMotion
/// needs, or the sentence telling the reader what to install.
async fn node() -> Result<Node, String> {
    let missing = format!(
        "The video editor needs Node.js {}.{} or later on this server. Install it from nodejs.org, then set up again.",
        MIN_NODE.0, MIN_NODE.1
    );
    let bin = crate::binpath::resolve_acp_agent("node", None).await.ok_or_else(|| missing.clone())?;
    let out = Command::new(&bin).arg("-v").output().await.map_err(|_| missing.clone())?;
    let version = String::from_utf8_lossy(&out.stdout).trim().trim_start_matches('v').to_string();
    let mut parts = version.split('.').filter_map(|p| p.parse::<u32>().ok());
    let (major, minor) = (parts.next().unwrap_or(0), parts.next().unwrap_or(0));
    if (major, minor) < MIN_NODE {
        return Err(format!("{missing} This server has Node.js {version}."));
    }
    let dir = bin.parent().map(Path::to_path_buf).unwrap_or_default();
    Ok(Node { bin, dir })
}

/// What every OpenMotion process Carbon starts runs under: its own `node` on
/// `PATH`, and its telemetry switched off by the variables it honours.
fn openmotion_env(command: &mut Command, node: &Node) {
    command
        .env("PATH", crate::binpath::child_path(vec![node.dir.clone()]))
        .env("OPENMOTION_TELEMETRY", "0")
        .env("DO_NOT_TRACK", "1")
        .env("npm_config_update_notifier", "false")
        .env("npm_config_fund", "false")
        .env("npm_config_audit", "false");
}

async fn run(log: &Path, dir: &Path, node: &Node, program: &Path, args: &[&str], limit: Duration) -> Result<(), String> {
    let file = std::fs::OpenOptions::new().create(true).append(true).open(log).map_err(|e| e.to_string())?;
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(file.try_clone().map_err(|e| e.to_string())?)
        .stderr(file)
        .kill_on_drop(true);
    openmotion_env(&mut command, node);
    let name = format!("{} {}", program.file_name().and_then(|n| n.to_str()).unwrap_or("?"), args.join(" "));
    let status = tokio::time::timeout(limit, command.status())
        .await
        .map_err(|_| format!("`{name}` took too long"))?
        .map_err(|e| format!("could not run `{name}`: {e}"))?;
    if status.success() {
        return Ok(());
    }
    let tail = tokio::fs::read_to_string(log).await.unwrap_or_default();
    let tail: String = tail.lines().rev().take(12).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
    Err(format!("`{name}` failed:\n{tail}"))
}

/// Fetches the pinned commit, installs its locked dependencies, builds the
/// Studio and has OpenMotion's own fetcher download its pinned FFmpeg,
/// FFprobe and Chrome, each checked against the SHA-256 its lock names.
/// Built in `src.partial` and renamed, so a failed install is never "ready".
async fn install(report: &(dyn Fn(VideoEditorStatus) + Send + Sync)) -> Result<(), String> {
    let _held = store::lock_across_processes("openmotion-setup").await;
    if installed().await.is_some() {
        return Ok(());
    }
    let step = |stage: &str| report(status(EditorState::Installing, Some(stage), None));
    let node = node().await?;
    let root = runtime_root().await?;
    let partial = root.join("src.partial");
    let _ = tokio::fs::remove_dir_all(&partial).await;
    tokio::fs::create_dir_all(&partial).await.map_err(|e| e.to_string())?;
    let log = root.join("setup.log");
    let _ = tokio::fs::write(&log, format!("OpenMotion {OPENMOTION_VERSION} ({OPENMOTION_REV})\n")).await;
    let git = PathBuf::from("git");
    let minutes = |m: u64| Duration::from_secs(m * 60);

    step("Downloading OpenMotion");
    run(&log, &partial, &node, &git, &["init", "-q"], minutes(1)).await?;
    run(&log, &partial, &node, &git, &["fetch", "-q", "--depth", "1", OPENMOTION_REPO, OPENMOTION_REV], minutes(10)).await?;
    run(&log, &partial, &node, &git, &["-c", "advice.detachedHead=false", "checkout", "-q", "FETCH_HEAD"], minutes(2)).await?;
    let head = Command::new(&git).args(["rev-parse", "HEAD"]).current_dir(&partial).output().await.map_err(|e| e.to_string())?;
    if String::from_utf8_lossy(&head.stdout).trim() != OPENMOTION_REV {
        return Err("The OpenMotion download is not the pinned commit.".into());
    }

    // Checked before the gigabyte: OpenMotion pins its FFmpeg, FFprobe and
    // Chrome per platform, and asserts at start where it has no pin.
    let lock: Value = serde_json::from_slice(
        &tokio::fs::read(partial.join("scripts/runtime-lock.json")).await.map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    if !pinned_here(&lock) {
        return Err(format!(
            "OpenMotion {OPENMOTION_VERSION} ships its render tools for Apple Silicon Macs and Windows only, so the video editor cannot be set up on this server ({}-{}).",
            std::env::consts::OS,
            std::env::consts::ARCH
        ));
    }

    let npm = node.dir.join("npm");
    step("Installing its dependencies");
    run(&log, &partial, &node, &npm, &["ci", "--no-audit", "--no-fund"], minutes(20)).await?;
    step("Building the editor");
    run(&log, &partial, &node, &npm, &["run", "build:studio"], minutes(15)).await?;

    // OpenMotion's own npm-install manifest: it names the pinned native
    // runtime and where to keep it, and OpenMotion reads it back at start.
    let manifest = json!({ "schemaVersion": 1, "runtime": lock, "cacheDirectory": root.join("native") });
    tokio::fs::write(partial.join(".npm-install.json"), manifest.to_string()).await.map_err(|e| e.to_string())?;
    write_adapters(&partial).await?;

    step("Downloading FFmpeg and Chrome for export");
    let fetcher = partial.join("scripts/npm-runtime.mjs");
    let partial_arg = partial.to_string_lossy().into_owned();
    run(&log, &partial, &node, &node.bin, &[&fetcher.to_string_lossy(), &partial_arg, "browser", "ffmpeg", "ffprobe"], minutes(20)).await?;

    step("Finishing");
    let src = root.join("src");
    let _ = tokio::fs::remove_dir_all(&src).await;
    tokio::fs::rename(&partial, &src).await.map_err(|e| e.to_string())?;
    tokio::fs::write(root.join("ready"), OPENMOTION_REV).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// Whether OpenMotion's runtime lock names a target for this machine, in
/// Node's spelling of platform and arch.
fn pinned_here(lock: &Value) -> bool {
    let platform = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        other => other,
    };
    lock["targets"].as_object().is_some_and(|targets| {
        targets.values().any(|t| t["platform"] == platform && t["arch"] == arch)
    })
}

/// The adapter's one line of JavaScript: OpenMotion's own `ensureEditor`,
/// which starts its daemon for a workspace (or finds the one running) and
/// answers where it listens and the token its private API wants.
const LAUNCHER: &str = "carbon-launch.mjs";
const LAUNCHER_SOURCE: &str = r#"// Written by Carbon. Starts OpenMotion's editor daemon for one workspace.
process.env.MOTION_DATA_DIR = process.argv[2];
process.env.OPENMOTION_TELEMETRY = '0';
process.env.DO_NOT_TRACK = '1';
const { ensureEditor } = await import(new URL('./editor-runtime.ts', import.meta.url));
const editor = await ensureEditor(process.argv[2]);
process.stdout.write(JSON.stringify({ endpoint: editor.endpoint, token: editor.token }));
"#;

/// What an agent on the owning server runs to edit a video: one of
/// OpenMotion's own project tools, through the same daemon, revision checks
/// and history the Studio uses. Limited to reading and writing the project,
/// so it reaches no file outside it and no cloud.
const TOOL: &str = "carbon-tool.mjs";
const TOOL_SOURCE: &str = r#"// Written by Carbon. Runs one OpenMotion project tool on one video's workspace:
//   node --experimental-strip-types carbon-tool.mjs <workspace> <tool> '<json arguments>'
const [workspace, name, raw = '{}'] = process.argv.slice(2);
const allowed = ['openmotion_get_project', 'openmotion_read_file', 'openmotion_write_files', 'openmotion_inspect_project'];
if (!workspace || !allowed.includes(name)) {
  console.error('usage: carbon-tool.mjs <workspace> <' + allowed.join('|') + '> [json arguments]');
  process.exit(2);
}
process.env.MOTION_DATA_DIR = workspace;
process.env.OPENMOTION_TELEMETRY = '0';
process.env.DO_NOT_TRACK = '1';
const { ensureEditor, editorRequest } = await import(new URL('./editor-runtime.ts', import.meta.url));
const editor = await ensureEditor(workspace);
try {
  const reply = await editorRequest(editor, '/editor-api/tools/call', { name, arguments: JSON.parse(raw) });
  process.stdout.write(JSON.stringify(reply.result, null, 2) + '\n');
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
"#;

/// Puts Carbon's two adapter scripts in the checkout, refreshed whenever this
/// build's copy differs, so an install made by an older Carbon gets them too.
async fn write_adapters(src: &Path) -> Result<(), String> {
    for (name, body) in [(LAUNCHER, LAUNCHER_SOURCE), (TOOL, TOOL_SOURCE)] {
        let path = src.join(name);
        if tokio::fs::read_to_string(&path).await.ok().as_deref() != Some(body) {
            tokio::fs::write(&path, body).await.map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}


fn studio_dir(video_dir: &Path) -> PathBuf {
    video_dir.join("studio")
}

fn project_dir(video_dir: &Path, id: &str) -> PathBuf {
    studio_dir(video_dir).join("projects").join(id)
}

const SEEDED: &str = ".carbon-seeded.html";
const CLIP: &str = "assets/recording.mp4";

/// The first timeline: the original as one muted clip filling a composition
/// of its own size. OpenMotion stamps `data-hf-id`s in on first load.
fn seed_html(video: &SpaceVideo) -> String {
    let seconds = video.duration_ms as f64 / 1000.0;
    let title = video.title.replace('&', "&amp;").replace('<', "&lt;");
    format!(
        r#"<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>{title}</title>
<script src="assets/gsap.min.js"></script>
<style>body{{margin:0}}#main{{position:relative;width:{w}px;height:{h}px;overflow:hidden;background:#000}}#recording{{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}}</style></head>
<body><div id="main" data-composition-id="main" data-start="0" data-duration="{seconds}" data-width="{w}" data-height="{h}" data-fps="30">
<video id="recording" class="clip" src="{CLIP}" muted playsinline data-start="0" data-duration="{seconds}" data-track-index="0" data-media-start="0"></video>
</div>
<script>window.__timelines = {{main: gsap.timeline({{paused:true}})}};</script></body></html>
"#,
        w = video.width,
        h = video.height,
    )
}

/// The workspace OpenMotion opens for a video, created on first open: its
/// catalog naming this one project, and the project itself. The clip is a
/// copy of the original, so nothing OpenMotion does can reach the original.
async fn ensure_project(dir: &Path, video: &SpaceVideo, src: &Path) -> Result<PathBuf, String> {
    let studio = studio_dir(dir);
    if tokio::fs::try_exists(studio.join("projects.json")).await.unwrap_or(false) {
        return Ok(studio);
    }
    let staging = dir.join(format!(".studio-{}", uuid::Uuid::new_v4()));
    let made = async {
        let project = staging.join("projects").join(&video.id);
        tokio::fs::create_dir_all(project.join("assets")).await?;
        tokio::fs::copy(src.join("node_modules/gsap/dist/gsap.min.js"), project.join("assets/gsap.min.js")).await?;
        let clip = project.join(CLIP);
        tokio::fs::copy(dir.join(ORIGINAL), &clip).await?;
        super::set_mode(&clip, 0o644).await;
        let config = json!({
            "$schema": "https://hyperframes.heygen.com/schema/hyperframes.json",
            "paths": { "blocks": "compositions", "components": "compositions/components", "assets": "assets" },
        });
        tokio::fs::write(project.join("hyperframes.json"), serde_json::to_vec_pretty(&config)?).await?;
        let html = seed_html(video);
        tokio::fs::write(project.join("index.html"), &html).await?;
        tokio::fs::write(staging.join(SEEDED), &html).await?;
        let now = unix_millis();
        let entry = json!({ "id": video.id, "title": video.title, "createdAt": now });
        let catalog = json!({
            "activeId": video.id,
            "projects": [entry],
            "sessions": [{ "id": video.id, "title": video.title, "mode": "motion", "createdAt": now,
                "artifacts": [{ "id": video.id, "kind": "motion-project", "projectId": video.id, "title": video.title }] }],
            "activeSessionId": video.id,
        });
        tokio::fs::write(staging.join("projects.json"), catalog.to_string()).await?;
        Ok::<_, std::io::Error>(())
    }
    .await;
    if let Err(e) = made {
        let _ = tokio::fs::remove_dir_all(&staging).await;
        return Err(format!("Could not prepare the video for editing: {e}"));
    }
    if let Err(e) = tokio::fs::rename(&staging, &studio).await {
        let _ = tokio::fs::remove_dir_all(&staging).await;
        if !tokio::fs::try_exists(studio.join("projects.json")).await.unwrap_or(false) {
            return Err(format!("Could not prepare the video for editing: {e}"));
        }
    }
    Ok(studio)
}

fn stamp(time: std::time::SystemTime) -> String {
    chrono::DateTime::<chrono::Utc>::from(time).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn unix_millis() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// The seeded markup with OpenMotion's element ids taken out, which is what
/// tells a timeline someone edited from one OpenMotion only opened.
fn without_ids(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(at) = rest.find(" data-hf-id=\"") {
        out.push_str(&rest[..at]);
        let after = &rest[at + 13..];
        rest = after.find('"').map_or("", |end| &after[end + 1..]);
    }
    out.push_str(rest);
    out
}

/// When the timeline was last saved, if it differs from the seeded one.
pub(crate) async fn edited_at(dir: &Path, id: &str) -> Option<String> {
    let index = project_dir(dir, id).join("index.html");
    let current = tokio::fs::read_to_string(&index).await.ok()?;
    let seeded = tokio::fs::read_to_string(studio_dir(dir).join(SEEDED)).await.ok()?;
    if without_ids(&current) == without_ids(&seeded) {
        return None;
    }
    let modified = tokio::fs::metadata(&index).await.ok()?.modified().ok()?;
    Some(stamp(modified))
}


#[derive(Clone)]
struct Editor {
    port: u16,
    endpoint: String,
    token: String,
}

/// One slot per video, so two tabs opening one video start one daemon.
static EDITORS: LazyLock<std::sync::Mutex<HashMap<String, Arc<Mutex<Option<Editor>>>>>> = LazyLock::new(Default::default);
static LAST_USED: LazyLock<std::sync::Mutex<HashMap<String, Instant>>> = LazyLock::new(Default::default);
static SWEEPER: std::sync::Once = std::sync::Once::new();

const NOT_SET_UP: &str = "The video editor is not set up on this server yet.";
/// Where OpenMotion's daemon names its port and token, inside a workspace.
const REGISTRY: &str = ".editor-runtime/runtime.json";

async fn healthy(editor: &Editor) -> bool {
    crate::http()
        .get(format!("{}editor-api/health", editor.endpoint))
        .bearer_auth(&editor.token)
        .timeout(Duration::from_secs(3))
        .send()
        .await
        .is_ok_and(|r| r.status().is_success())
}

fn parse_editor(raw: &[u8]) -> Option<Editor> {
    let value: Value = serde_json::from_slice(raw).ok()?;
    let endpoint = value["endpoint"].as_str()?.to_string();
    let url = reqwest::Url::parse(&endpoint).ok()?;
    // OpenMotion's own discovery refuses anything but loopback; so does this.
    if url.host_str() != Some("127.0.0.1") || url.scheme() != "http" {
        return None;
    }
    Some(Editor { port: url.port()?, endpoint, token: value["token"].as_str()?.to_string() })
}

/// The running daemon for a video, started (and its project opened) if none
/// is. Seeds the workspace on the first open.
async fn ensure_editor(id: &str) -> Result<Editor, String> {
    let src = installed().await.ok_or(NOT_SET_UP)?;
    write_adapters(&src).await?;
    let dir = video_dir(id).await?;
    let video = read_space_video(id.to_string()).await?;
    let studio = ensure_project(&dir, &video, &src).await?;
    let slot = EDITORS.lock().unwrap().entry(id.to_string()).or_default().clone();
    let mut slot = slot.lock().await;
    LAST_USED.lock().unwrap().insert(id.to_string(), Instant::now());
    SWEEPER.call_once(|| {
        tokio::spawn(sweep());
    });
    if let Some(editor) = slot.as_ref() {
        if healthy(editor).await {
            return Ok(editor.clone());
        }
    }
    let registry = studio.join(REGISTRY);
    if let Some(editor) = tokio::fs::read(&registry).await.ok().as_deref().and_then(parse_editor) {
        if healthy(&editor).await {
            *slot = Some(editor.clone());
            return Ok(editor);
        }
    }
    let node = node().await?;
    let mut command = Command::new(&node.bin);
    command
        .arg("--experimental-strip-types")
        .arg(src.join(LAUNCHER))
        .arg(&studio)
        .current_dir(&src)
        .env("MOTION_DATA_DIR", &studio)
        .stdin(Stdio::null())
        .kill_on_drop(true);
    openmotion_env(&mut command, &node);
    let out = tokio::time::timeout(Duration::from_secs(120), command.output())
        .await
        .map_err(|_| "The video editor took too long to start.".to_string())?
        .map_err(|e| format!("Could not start the video editor: {e}"))?;
    let editor = parse_editor(&out.stdout).ok_or_else(|| {
        let err = String::from_utf8_lossy(&out.stderr);
        format!("The video editor did not start: {}", err.lines().last().unwrap_or("no output"))
    })?;
    // Opens the native Studio on this project before the page asks for it.
    daemon_call(&editor, "/editor-api/preview", json!({ "projectId": id }), Duration::from_secs(120)).await?;
    *slot = Some(editor.clone());
    Ok(editor)
}

/// A call on the daemon's private API, which wants its token and no `Origin`.
async fn daemon_call(editor: &Editor, route: &str, body: Value, limit: Duration) -> Result<Value, String> {
    let response = crate::http()
        .post(format!("{}{}", editor.endpoint, route.trim_start_matches('/')))
        .bearer_auth(&editor.token)
        .json(&body)
        .timeout(limit)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let ok = response.status().is_success();
    let value: Value = response.json().await.map_err(|e| e.to_string())?;
    if ok {
        Ok(value)
    } else {
        Err(value["error"].as_str().unwrap_or("the video editor refused").to_string())
    }
}

/// One of OpenMotion's own project tools, run by its daemon under the same
/// revision checks and history the Studio's saves go through.
async fn tool(editor: &Editor, name: &str, arguments: Value) -> Result<Value, String> {
    let reply = daemon_call(editor, "/editor-api/tools/call", json!({ "name": name, "arguments": arguments }), Duration::from_secs(300)).await?;
    Ok(reply["result"].clone())
}

/// Asks a video's daemon to stop, answering whether it agreed. It refuses
/// while it has work; deleting waits for nothing, and a sweep asks again.
pub(crate) async fn stop_editor(id: &str) -> bool {
    let slot = EDITORS.lock().unwrap().remove(id);
    let editor = match slot {
        Some(slot) => slot.lock().await.take(),
        None => None,
    };
    let editor = match editor {
        Some(editor) => Some(editor),
        None => match video_dir(id).await {
            Ok(dir) => tokio::fs::read(studio_dir(&dir).join(REGISTRY)).await.ok().as_deref().and_then(parse_editor),
            Err(_) => None,
        },
    };
    let Some(editor) = editor else { return true };
    daemon_call(&editor, "/editor-api/shutdown", json!({}), Duration::from_secs(10)).await.is_ok_and(|v| v["stopping"] == true)
}

async fn sweep() {
    loop {
        tokio::time::sleep(Duration::from_secs(5 * 60)).await;
        let idle: Vec<String> = LAST_USED
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, at)| at.elapsed() > IDLE)
            .map(|(id, _)| id.clone())
            .collect();
        for id in idle {
            if stop_editor(&id).await {
                LAST_USED.lock().unwrap().remove(&id);
            }
        }
    }
}

/// A brief an agent on this server can act on: where the video's timeline
/// lives, the commands that read and change it through OpenMotion's own
/// tools, and what the clip's attributes mean. Optional — the editor needs
/// no agent — and it never touches the original.
pub async fn video_agent_brief(id: String) -> Result<String, String> {
    let src = installed().await.ok_or(NOT_SET_UP)?;
    write_adapters(&src).await?;
    let video = read_space_video(id.clone()).await?;
    let dir = video_dir(&id).await?;
    let studio = ensure_project(&dir, &video, &src).await?;
    let node = node().await?;
    let quote = |p: &Path| format!("'{}'", p.to_string_lossy().replace('\'', "'\\''"));
    let run = format!("{} --experimental-strip-types {} {}", quote(&node.bin), quote(&src.join(TOOL)), quote(&studio));
    Ok(format!(
        "Edit the Spaces video \"{title}\" (video id {id}). Its timeline is an OpenMotion (Hyperframes) project on this server; \
the original recording is never edited, so change only the project.\n\n\
- Read it, including the current `revision`: `{run} openmotion_get_project '{{}}'`\n\
- Change it: `{run} openmotion_write_files '{{\"expectedRevision\":\"<revision>\",\"files\":[{{\"path\":\"index.html\",\"content\":\"<whole new file>\"}}]}}'`\n\
- Check it: `{run} openmotion_inspect_project '{{\"view\":\"lint\"}}'`\n\n\
The recording is the `<video class=\"clip\">` in index.html. `data-start` is where it sits on the timeline, `data-media-start` where it starts \
in the recording, `data-duration` how long it plays; the composition's `data-duration` is the whole video, all in seconds. To trim the first N \
seconds, add N to `data-media-start`, take N off both durations and keep `data-start` at 0. A write against an old revision is refused: read again \
and retry. The editor open in Spaces shows the change as it lands, and its Undo or Version history can take it back.",
        title = video.title,
    ))
}


/// Whether a request line is for the Studio route.
pub fn is_route(line: &str) -> bool {
    line.split(' ').nth(1).is_some_and(|target| target.starts_with("/studio/"))
}

/// Paths a Studio page never needs, refused here whatever OpenMotion would
/// do with them: its private API, account and MCP connection setup, its
/// local browser and its telemetry. Checked on the [`canonical`] path.
const REFUSED: &[&str] = &[
    "/editor-api/",
    "/motion-api/integration",
    "/motion-api/connections",
    "/motion-api/account",
    "/motion-api/browser",
    "/motion-api/tracking",
];

/// The Studio's own bridge to OpenMotion's project tools. The page uses it for
/// files, assets, captions and comments, so it stays open, minus the calls
/// that reach outside the video: reading a file from any path on the server,
/// and opening the server's file manager.
const BRIDGE: &str = "/motion-api/phase1/call";

/// Argument keys that name a file on the server in some OpenMotion tool.
const PATH_KEYS: &[&str] = &["path", "sourcePath", "filePath", "licensePath", "archivePath", "outputPath", "directory", "candidate", "reference"];

fn bridge_call_allowed(body: &[u8]) -> bool {
    let Ok(call) = serde_json::from_slice::<Value>(body) else { return false };
    // Upstream answers `openmotion_x`, `motion_x` and `design_x` as one tool.
    let name = call["name"].as_str().unwrap_or_default();
    let tool = ["openmotion_", "motion_", "design_"].iter().find_map(|p| name.strip_prefix(p)).unwrap_or(name);
    let arguments = &call["arguments"];
    let refused = match tool {
        "" | "import_assets" | "import_asset" | "compare_video" => true,
        "manage_project" => arguments["action"] == "reveal",
        "project_archive" => arguments["action"] == "import" || !arguments["sourcePath"].is_null(),
        _ => false,
    };
    !refused && !names_a_server_path(arguments)
}

/// Whether any path-like argument, however deep, is absolute: a tool unknown
/// to the list above still cannot be pointed outside the project.
fn names_a_server_path(value: &Value) -> bool {
    match value {
        Value::Object(fields) => fields.iter().any(|(key, value)| {
            let absolute = value.as_str().is_some_and(|v| v.starts_with('/') || v.starts_with('~') || v.starts_with('\\') || v.get(1..3) == Some(":\\") || v.get(1..3) == Some(":/"));
            (PATH_KEYS.contains(&key.as_str()) && absolute) || names_a_server_path(value)
        }),
        Value::Array(items) => items.iter().any(names_a_server_path),
        _ => false,
    }
}

/// The path as OpenMotion will route it: percent-decoded once, with
/// `/design-api/` read as the `/motion-api/` it is upstream. `None` for any
/// path that could mean two things to two parsers — an encoded dot, slash or
/// backslash, an empty, `.` or `..` segment — which no Studio page sends.
fn canonical(path: &str) -> Option<String> {
    let lower = path.to_ascii_lowercase();
    if ["%2e", "%2f", "%5c", "\\"].iter().any(|bad| lower.contains(bad)) || path.contains("//") {
        return None;
    }
    let decoded = percent_decode(path)?;
    if decoded.split('/').skip(1).any(|segment| segment == "." || segment == "..") {
        return None;
    }
    Some(match decoded.strip_prefix("/design-api/") {
        Some(rest) => format!("/motion-api/{rest}"),
        None => decoded,
    })
}

fn percent_decode(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The [`canonical`] path of a stream the page asks the relay to follow.
pub(super) fn canonical_stream(stream: &str) -> Option<String> {
    canonical(stream.split('?').next().unwrap_or_default())
}

/// Whether the route forwards `path` (a canonical one) at all.
pub(super) fn allowed(path: &str) -> bool {
    !REFUSED.iter().any(|prefix| path.starts_with(prefix))
}

/// What a Studio document may reach: its own origin and nothing else, so
/// nothing in it can send a recording anywhere Carbon did not put it.
const CSP: &str = "default-src 'self' blob: data:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; \
style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; \
font-src 'self' data:; connect-src 'self'; frame-src 'self' blob:; worker-src 'self' blob:; \
object-src 'none'; form-action 'self'; base-uri 'self'";

pub(super) type Body = BoxBody<Bytes, hyper::Error>;

/// A body held whole, in the type the route answers with.
pub(super) fn full(bytes: impl Into<Bytes>) -> Body {
    Full::new(bytes.into()).map_err(|never| match never {}).boxed()
}

pub(super) fn plain(status: StatusCode, text: &str) -> Response<Body> {
    let mut res = Response::new(full(text.to_string()));
    *res.status_mut() = status;
    res.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    res
}

/// Serves one connection of the Studio route: `<METHOD> /studio/<video>/<path>`
/// with `Authorization: Bearer <token>`, forwarded to that video's daemon with
/// its own loopback `Host` and `Origin` and the body streamed both ways.
/// One request per connection, so a pooled client never sends another route
/// down a connection this handler holds.
pub async fn serve_route(stream: TcpStream, token: Arc<str>) {
    let service = hyper::service::service_fn(move |req: Request<Incoming>| {
        let token = token.clone();
        async move { Ok::<_, hyper::Error>(route(req, &token).await) }
    });
    let _ = hyper::server::conn::http1::Builder::new()
        .keep_alive(false)
        .serve_connection(TokioIo::new(stream), service)
        .await;
}

async fn route(mut req: Request<Incoming>, token: &str) -> Response<Body> {
    let bearer = req
        .headers()
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or_default();
    if !crate::serve::same_token(bearer, token) {
        return plain(StatusCode::UNAUTHORIZED, "");
    }
    let target = req.uri().path_and_query().map(|p| p.as_str().to_string()).unwrap_or_default();
    let Some(rest) = target.strip_prefix("/studio/") else { return plain(StatusCode::NOT_FOUND, "") };
    let (id, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
    let path = if path.is_empty() { "/" } else { path };
    if super::valid_id(id).is_err() {
        return plain(StatusCode::NOT_FOUND, "");
    }
    let Some(checked) = canonical(path.split('?').next().unwrap_or_default()) else {
        return plain(StatusCode::BAD_REQUEST, "");
    };
    if !allowed(&checked) {
        return plain(StatusCode::FORBIDDEN, "Carbon keeps this part of OpenMotion switched off.");
    }
    let editor = match ensure_editor(id).await {
        Ok(editor) => editor,
        Err(e) => return plain(StatusCode::SERVICE_UNAVAILABLE, &e),
    };
    let query = path.split_once('?').map_or("", |(_, q)| q);
    if checked == super::page::EVENTS {
        return super::page::poll(id, editor.port, query).await;
    }
    let index = checked == "/";
    let Ok(uri) = path.parse() else { return plain(StatusCode::BAD_REQUEST, "") };
    *req.uri_mut() = uri;
    let bridged = checked == BRIDGE;
    let loopback = format!("127.0.0.1:{}", editor.port);
    let writes = !matches!(*req.method(), hyper::Method::GET | hyper::Method::HEAD);
    let headers = req.headers_mut();
    for name in [AUTHORIZATION, COOKIE, ORIGIN, REFERER] {
        headers.remove(name);
    }
    let fetch_meta: Vec<_> = headers.keys().filter(|k| k.as_str().starts_with("sec-fetch-")).cloned().collect();
    for name in fetch_meta {
        headers.remove(name);
    }
    headers.insert(HOST, HeaderValue::from_str(&loopback).expect("ascii"));
    // The index is always read whole and given Carbon's script; a cached copy
    // would be one from before it.
    if index {
        headers.remove(hyper::header::IF_NONE_MATCH);
        headers.remove(hyper::header::IF_MODIFIED_SINCE);
    }
    // OpenMotion accepts a write only from its own page's origin, which is
    // what this request is once Carbon has checked the token.
    if writes {
        headers.insert(ORIGIN, HeaderValue::from_str(&format!("http://{loopback}")).expect("ascii"));
    }
    // Bridge calls are small JSON and read whole to be checked; everything
    // else, uploads and media included, streams.
    let req: Request<Body> = if bridged {
        let (parts, body) = req.into_parts();
        let Ok(bytes) = http_body_util::Limited::new(body, 9 << 20).collect().await.map(|c| c.to_bytes()) else {
            return plain(StatusCode::PAYLOAD_TOO_LARGE, "");
        };
        if !bridge_call_allowed(&bytes) {
            return plain(StatusCode::FORBIDDEN, "Carbon keeps this OpenMotion tool switched off.");
        }
        Request::from_parts(parts, full(bytes))
    } else {
        req.map(|body| body.boxed())
    };
    let upstream = match TcpStream::connect(("127.0.0.1", editor.port)).await {
        Ok(upstream) => upstream,
        Err(e) => return plain(StatusCode::BAD_GATEWAY, &e.to_string()),
    };
    let Ok((mut sender, conn)) = hyper::client::conn::http1::handshake(TokioIo::new(upstream)).await else {
        return plain(StatusCode::BAD_GATEWAY, "");
    };
    tokio::spawn(conn);
    let res = match sender.send_request(req).await {
        Ok(res) => res,
        Err(e) => return plain(StatusCode::BAD_GATEWAY, &e.to_string()),
    };
    let html = res.headers().get(CONTENT_TYPE).and_then(|v| v.to_str().ok()).is_some_and(|t| t.starts_with("text/html"));
    let mut res = if index && html && res.status().is_success() {
        let (mut parts, body) = res.into_parts();
        let Ok(bytes) = http_body_util::Limited::new(body, 4 << 20).collect().await.map(|c| c.to_bytes()) else {
            return plain(StatusCode::BAD_GATEWAY, "");
        };
        let page = super::page::inject(&String::from_utf8_lossy(&bytes));
        for name in [hyper::header::CONTENT_LENGTH, hyper::header::ETAG, hyper::header::LAST_MODIFIED] {
            parts.headers.remove(name);
        }
        parts.headers.insert(hyper::header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        Response::from_parts(parts, full(page))
    } else {
        res.map(|body| body.boxed())
    };
    res.headers_mut().insert("content-security-policy", HeaderValue::from_static(CSP));
    res.headers_mut().insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    res
}


#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "events.ts")]
pub struct VideoExport {
    pub job_id: String,
    /// OpenMotion's own: pending, running, cancelling, cancelled, completed, failed.
    pub state: String,
    pub stage: Option<String>,
    pub error: Option<String>,
    /// The finished MP4, kept beside the video and never in place of the original.
    pub path: Option<String>,
    pub created: Option<String>,
}

fn export_of(job: &Value) -> VideoExport {
    let text = |key: &str| job[key].as_str().map(str::to_string);
    VideoExport {
        job_id: text("id").unwrap_or_default(),
        state: text("state").unwrap_or_else(|| "pending".into()),
        stage: text("stage"),
        error: text("error"),
        path: None,
        created: None,
    }
}

/// Renders the saved timeline to a new MP4 with OpenMotion's own renderer.
/// Answers once the render is queued; `video_export_status` follows it.
pub async fn export_space_video(id: String) -> Result<VideoExport, String> {
    let editor = ensure_editor(&id).await?;
    let project = tool(&editor, "openmotion_get_project", json!({})).await?;
    let revision = project["revision"].as_str().ok_or("OpenMotion did not report the project's revision")?;
    let queued = tool(&editor, "openmotion_request_export", json!({ "expectedRevision": revision })).await?;
    Ok(export_of(&queued["job"]))
}

/// How a render is going; a finished one is copied into the video's
/// `exports/`, named for the video, once.
pub async fn video_export_status(id: String, job_id: String) -> Result<VideoExport, String> {
    uuid::Uuid::parse_str(&job_id).map_err(|_| "not an export id")?;
    let dir = video_dir(&id).await?;
    if let Some(done) = kept_export(&dir, &job_id).await {
        return Ok(done);
    }
    let editor = ensure_editor(&id).await?;
    let latest = tool(&editor, "openmotion_get_export", json!({})).await?;
    let mut export = export_of(&latest["job"]);
    if export.job_id != job_id {
        return Err("That export is no longer the latest one.".into());
    }
    if export.state == "completed" {
        let rendered = latest["path"].as_str().ok_or("OpenMotion finished without a file")?;
        let video = read_space_video(id).await?;
        let kept = dir.join("exports").join(&job_id);
        tokio::fs::create_dir_all(&kept).await.map_err(|e| e.to_string())?;
        let name = format!("{}.mp4", export_name(&video.title));
        let partial = kept.join(format!(".{}.partial", uuid::Uuid::new_v4()));
        tokio::fs::copy(rendered, &partial).await.map_err(|e| e.to_string())?;
        tokio::fs::rename(&partial, kept.join(&name)).await.map_err(|e| e.to_string())?;
        return kept_export(&dir, &job_id).await.ok_or_else(|| "The export could not be kept.".into());
    }
    export.path = None;
    Ok(export)
}

fn export_name(title: &str) -> String {
    let clean: String = title.chars().map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { '-' }).collect();
    let clean = clean.trim();
    if clean.is_empty() { "Video".into() } else { clean.chars().take(80).collect() }
}

async fn kept_export(dir: &Path, job_id: &str) -> Option<VideoExport> {
    let kept = dir.join("exports").join(job_id);
    let mut entries = tokio::fs::read_dir(&kept).await.ok()?;
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if path.extension().is_some_and(|e| e == "mp4") && !entry.file_name().to_string_lossy().starts_with('.') {
            let created = entry.metadata().await.ok()?.modified().ok().map(stamp);
            return Some(VideoExport {
                job_id: job_id.to_string(),
                state: "completed".into(),
                stage: None,
                error: None,
                path: Some(path.to_string_lossy().into_owned()),
                created,
            });
        }
    }
    None
}

/// Every finished export of a video, newest first.
pub async fn list_video_exports(id: String) -> Result<Vec<VideoExport>, String> {
    let dir = video_dir(&id).await?;
    let mut found = Vec::new();
    if let Ok(mut entries) = tokio::fs::read_dir(dir.join("exports")).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            if let Some(export) = kept_export(&dir, &entry.file_name().to_string_lossy()).await {
                found.push(export);
            }
        }
    }
    found.sort_by(|a, b| b.created.cmp(&a.created));
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_what_a_studio_page_never_needs() {
        let ok = |p: &str| canonical(p).is_some_and(|c| allowed(&c));
        assert!(ok("/"));
        assert!(ok("/editor-assets/index-abc.js"));
        assert!(ok("/api/projects/x/preview/assets/recording.mp4"));
        assert!(ok("/motion-api/project/status"));
        assert!(ok("/motion-api/phase1/call"));
        assert!(!ok("/editor-api/tools/call"));
        assert!(!ok("/motion-api/integration"));
        // The same routes by upstream's other prefix, and by spellings two
        // parsers could read differently.
        assert!(!ok("/design-api/integration"));
        assert!(!ok("/design-api/account/login"));
        assert_eq!(canonical("/design-api/phase1/call").as_deref(), Some(BRIDGE));
        assert!(!ok("/%65ditor-api/tools/call"));
        assert!(!ok("//editor-api/tools/call"));
        assert!(!ok("/api/projects/x/../../etc/passwd"));
        assert!(!ok("/api/projects/x/%2E%2E/secret"));
        assert!(!ok("/api/projects/x/.%2e/secret"));
        assert!(!ok("/api/projects/x/%2e./secret"));
        assert!(!ok("/api/projects/x/./y"));
        assert!(!ok("/api/x%2fy"));
    }

    #[test]
    fn the_bridge_refuses_tools_that_reach_outside_the_video() {
        let call = |v: Value| bridge_call_allowed(v.to_string().as_bytes());
        assert!(call(json!({ "name": "openmotion_get_project", "arguments": {} })));
        assert!(call(json!({ "name": "openmotion_edit_project", "arguments": {} })));
        assert!(call(json!({ "name": "openmotion_manage_project", "arguments": { "action": "rename" } })));
        assert!(!call(json!({ "name": "openmotion_manage_project", "arguments": { "action": "reveal" } })));
        assert!(!call(json!({ "name": "openmotion_import_assets", "arguments": { "items": [{ "path": "/etc/passwd" }] } })));
        // Upstream's legacy spellings of the same tools.
        assert!(!call(json!({ "name": "motion_import_assets", "arguments": { "items": [] } })));
        assert!(!call(json!({ "name": "design_manage_project", "arguments": { "action": "reveal" } })));
        assert!(!call(json!({ "name": "openmotion_project_archive", "arguments": { "action": "import", "sourcePath": "/tmp/a.zip" } })));
        assert!(call(json!({ "name": "openmotion_project_archive", "arguments": { "action": "export", "all": true } })));
        // Any tool, however unknown, pointed at an absolute path.
        assert!(!call(json!({ "name": "openmotion_future_tool", "arguments": { "nested": [{ "sourcePath": "/Users/me/secret.mov" }] } })));
        assert!(call(json!({ "name": "openmotion_edit_project", "arguments": { "files": [{ "path": "index.html" }] } })));
        assert!(!bridge_call_allowed(b"not json"));
    }

    #[test]
    fn setup_refuses_a_machine_openmotion_has_no_tools_for() {
        let mac = json!({ "targets": { "mac-arm64": { "platform": "darwin", "arch": "arm64" } } });
        let none = json!({ "targets": { "linux-riscv": { "platform": "linux", "arch": "riscv64" } } });
        assert_eq!(pinned_here(&mac), cfg!(all(target_os = "macos", target_arch = "aarch64")));
        assert!(!pinned_here(&none));
        assert!(!pinned_here(&json!({})));
    }

    #[test]
    fn the_route_is_recognised_by_its_target_alone() {
        assert!(is_route("GET /studio/abc/ HTTP/1.1"));
        assert!(is_route("POST /studio/abc/api/x HTTP/1.1"));
        assert!(!is_route("GET /file?path=/studio/ HTTP/1.1"));
        assert!(!is_route("GET / HTTP/1.1"));
    }

    #[test]
    fn opening_alone_is_not_an_edit() {
        let seeded = r#"<div id="main" data-start="0"><video id="recording" data-start="0"></video></div>"#;
        let opened = r#"<div data-hf-id="hf-1" id="main" data-start="0"><video data-hf-id="hf-2" id="recording" data-start="0"></video></div>"#;
        let trimmed = r#"<div data-hf-id="hf-1" id="main" data-start="0"><video data-hf-id="hf-2" id="recording" data-start="2"></video></div>"#;
        assert_eq!(without_ids(opened), without_ids(seeded));
        assert_ne!(without_ids(trimmed), without_ids(seeded));
    }

    #[test]
    fn the_seed_is_one_clip_the_size_of_the_recording() {
        let video = SpaceVideo {
            id: uuid::Uuid::new_v4().to_string(),
            title: "Flow <one>".into(),
            created: String::new(),
            duration_ms: 11_712,
            width: 2880,
            height: 1800,
            size: 1,
            sha256: String::new(),
            source_session_id: None,
            source_title: String::new(),
            recording: String::new(),
            original: String::new(),
            edited: None,
        };
        let html = seed_html(&video);
        assert_eq!(html.matches("class=\"clip\"").count(), 1);
        assert!(html.contains(r#"data-duration="11.712" data-width="2880" data-height="1800""#));
        assert!(html.contains("<title>Flow &lt;one></title>"));
    }

    #[test]
    fn a_registry_must_name_loopback() {
        assert!(parse_editor(br#"{"endpoint":"http://127.0.0.1:4100/","token":"t"}"#).is_some());
        assert!(parse_editor(br#"{"endpoint":"http://example.com:4100/","token":"t"}"#).is_none());
        assert!(parse_editor(br#"{"endpoint":"http://127.0.0.1/","token":"t"}"#).is_none());
    }
}
