use anyhow::{anyhow, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use carbon_proto::canvas::{
    CanvasCommand as Cmd, CanvasRequest, CommentAction, EffectAction, LayerAction, TokenAction,
};
use rquickjs::{CatchResultExt, Function};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{Arc, LazyLock, Weak},
    time::{Duration, Instant},
};
use tokio::sync::{watch, Mutex, OwnedMutexGuard};

use crate::{
    canvas_library::{self as library, revision, Action},
    sink::Sink,
};

#[path = "canvas_fonts.rs"]
mod fonts;

type CanvasKey = (String, String, String);

struct Edit {
    key: CanvasKey,
    before: String,
    after: String,
    undone: bool,
}

static HISTORY: Mutex<VecDeque<Edit>> = Mutex::const_new(VecDeque::new());

/// Serialize commands on one document while other canvases render or decode media.
async fn lock_document(key: &CanvasKey) -> OwnedMutexGuard<()> {
    static WRITERS: LazyLock<Mutex<HashMap<CanvasKey, Weak<Mutex<()>>>>> =
        LazyLock::new(Default::default);
    let writer = {
        let mut writers = WRITERS.lock().await;
        writers.retain(|_, writer| writer.strong_count() > 0);
        writers.get(key).and_then(Weak::upgrade).unwrap_or_else(|| {
            let writer = Arc::new(Mutex::new(()));
            writers.insert(key.clone(), Arc::downgrade(&writer));
            writer
        })
    };
    writer.lock_owned().await
}

#[derive(Deserialize)]
struct Outcome {
    data: Value,
    content: Option<String>,
}

const AGENT: &str = include_str!("canvas_agent.generated.js");

fn needs_renderer(command: &Cmd) -> bool {
    match command {
        Cmd::Screenshot { .. }
        | Cmd::Export { .. }
        | Cmd::ExportSvg(_)
        | Cmd::Styles { .. }
        | Cmd::ExportJsx { .. }
        | Cmd::Effect(EffectAction::Opacity { .. }) => true,
        Cmd::Layer(a) => {
            matches!(
                a,
                LayerAction::Html { .. }
                    | LayerAction::Measure { .. }
                    | LayerAction::Gap { .. }
                    | LayerAction::Padding { .. }
                    | LayerAction::Radius { .. }
                    | LayerAction::Media { .. }
                    | LayerAction::Align { .. }
                    | LayerAction::ReplaceColor { .. }
                    | LayerAction::Colors { .. }
                    | LayerAction::ColorOpacity { .. }
            ) || matches!(a, LayerAction::Sizing { mode, .. } if mode == "fixed")
                || matches!(a, LayerAction::Flow { mode, .. } if mode == "free")
        }
        _ => false,
    }
}

async fn execute(mut raw: String, req: &CanvasRequest, mut input: String) -> Result<(String, Outcome)> {
    let duplicate = match &req.command {
        Cmd::Layer(LayerAction::Duplicate { count, .. }) => Some(*count as usize),
        _ => None,
    };
    if !needs_renderer(&req.command)
        && duplicate.is_none_or(|n| raw.len().saturating_mul(n + 1) < 1 << 20)
    {
        let command = req.command.clone();
        let source = std::mem::take(&mut input);
        let (original, output) = tokio::task::spawn_blocking(move || -> Result<_> {
            let output = evaluate(&raw, &command, &source)?;
            Ok((raw, output))
        })
        .await??;
        // Below 1 MiB even the escaped two-copy save fits a frame. Larger copies need the editor’s size check.
        if duplicate.is_none() || output.content.as_ref().is_some_and(|s| s.len() < 1 << 20) {
            return Ok((original, output));
        }
        raw = original;
    }
    #[cfg(any(feature = "serve", feature = "desktop"))]
    {
        let size = req.viewport.unwrap_or([1440, 900]);
        let board = req.board_size.unwrap_or(size);
        ensure!(
            size.iter()
                .chain(board.iter())
                .all(|n| (1..=16384).contains(n)),
            "Invalid board dimensions"
        );
        let location = json!({"projectPath": req.project, "folder": req.folder, "name": req.canvas, "archived": false});
        let args = json!([
            raw,
            serde_json::to_string(&req.command)?,
            input,
            board,
            location,
            req.board_font
        ]);
        let capture = match &req.command {
            Cmd::Screenshot { scale, .. } => {
                ensure!((1..=2).contains(scale), "Choose screenshot scale 1 or 2");
                Some("png")
            }
            Cmd::Export { format, scale, layers, page, .. } => {
                ensure!(matches!(format.as_str(), "png" | "pdf"), "Choose PNG or PDF");
                ensure!(scale.is_finite() && *scale > 0.0, "Invalid scale");
                ensure!(page.is_some() == layers.is_empty(), "Choose layers or a page");
                Some(format.as_str())
            }
            _ => None,
        };
        let output = crate::headless::render_canvas(AGENT, args, size, capture)
            .await
            .map_err(anyhow::Error::msg)?;
        Ok((raw, serde_json::from_str(&output)?))
    }
    #[cfg(not(any(feature = "serve", feature = "desktop")))]
    anyhow::bail!("Canvas command requires a server with headless rendering")
}

/// Sucrase recurses once per JSX and expression nesting level, and each JS call costs QuickJS
/// kilobytes of native stack, so a modest React layer overflowed a pool thread's default.
const EVAL_STACK: usize = 64 << 20;

/// Run the same document validator, layer defaults and token resolver as the editor.
fn evaluate(raw: &str, command: &Cmd, input: &str) -> Result<Outcome> {
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .name("canvas-quickjs".into())
            .stack_size(EVAL_STACK)
            .spawn_scoped(scope, || evaluate_here(raw, command, input))?
            .join()
            .map_err(|_| anyhow!("Canvas command crashed"))?
    })
}

fn evaluate_here(raw: &str, command: &Cmd, input: &str) -> Result<Outcome> {
    let runtime = rquickjs::Runtime::new()?;
    runtime.set_memory_limit(256 << 20);
    // Headroom below the thread's real stack, so QuickJS reports the overflow before the OS does.
    runtime.set_max_stack_size(EVAL_STACK - (8 << 20));
    let deadline = Instant::now() + Duration::from_secs(10);
    runtime.set_interrupt_handler(Some(Box::new(move || Instant::now() > deadline)));
    let context = rquickjs::Context::full(&runtime)?;
    let command = serde_json::to_string(command)?;
    let output = context.with(|ctx| {
        let run = || -> rquickjs::Result<String> {
            let crypto = rquickjs::Object::new(ctx.clone())?;
            crypto.set(
                "randomUUID",
                Function::new(ctx.clone(), || uuid::Uuid::new_v4().to_string())?,
            )?;
            ctx.globals().set("crypto", crypto)?;
            ctx.globals().set(
                "parseCanvasYaml",
                Function::new(ctx.clone(), |source: String| {
                    serde_yaml_ng::from_str::<Value>(&source)
                        .map(|v| v.to_string())
                        .map_err(|e| {
                            rquickjs::Error::new_from_js_message("YAML", "tokens", e.to_string())
                        })
                })?,
            )?;
            ctx.eval::<(), _>(AGENT.as_bytes())?;
            ctx.globals()
                .get::<_, rquickjs::Object>("CanvasAgent")?
                .get::<_, Function>("run")?
                .call((raw, command.as_str(), input))
        };
        run().catch(&ctx).map_err(|e| anyhow!("{e}"))
    })?;
    Ok(serde_json::from_str(&output)?)
}

async fn asset(project: String, path: &str) -> Result<PathBuf> {
    let root = library::document_root(project).await?;
    let resolved = tokio::fs::canonicalize(root.join(path)).await?;
    ensure!(
        resolved.starts_with(&root) && resolved.is_file(),
        "Choose a file in the attached project"
    );
    Ok(resolved)
}

#[path = "canvas_figma.rs"]
mod figma;

async fn source(req: &CanvasRequest) -> Result<String> {
    #[cfg(any(feature = "desktop", feature = "serve"))]
    if needs_renderer(&req.command) {
        crate::headless::prepare_canvas_renderer()
            .await
            .map_err(anyhow::Error::msg)?;
    }
    match &req.command {
        Cmd::Comment(_) => Ok(req.session_id.clone().unwrap_or_else(|| "user".into())),
        Cmd::ImportFigma { url, .. } => figma::source(url).await,
        Cmd::Token(TokenAction::Import {
            path,
            source_project,
        }) => {
            let path = asset(
                source_project.as_ref().unwrap_or(&req.project).clone(),
                path,
            )
            .await?;
            ensure!(
                path.metadata()?.len() <= 4 << 20,
                "Token file exceeds 4 MiB"
            );
            Ok(tokio::fs::read_to_string(path).await?)
        }
        Cmd::Layer(LayerAction::Media { path, .. }) => {
            let path = asset(req.project.clone(), path).await?;
            ensure!(
                path.metadata()?.len() <= 192 << 20,
                "Media exceeds the canvas document limit"
            );
            Ok(STANDARD.encode(tokio::fs::read(path).await?))
        }
        Cmd::Effect(EffectAction::Image { path, .. }) => {
            let path = asset(req.project.clone(), path).await?;
            let mime = crate::attachments::image_mime(&path)
                .context("Choose a PNG, JPEG, GIF or WebP image")?;
            ensure!(
                path.metadata()?.len() <= crate::attachments::MAX_IMAGE_BYTES,
                "Image exceeds 5 MiB"
            );
            Ok(format!(
                "data:{mime};base64,{}",
                STANDARD.encode(tokio::fs::read(path).await?)
            ))
        }
        _ => Ok(String::new()),
    }
}

fn name(req: &CanvasRequest) -> Result<String> {
    req.canvas
        .clone()
        .context("Specify the canvas with --canvas NAME")
}

fn changed(sink: &Sink, req: &CanvasRequest) -> Result<()> {
    sink.emit("canvas_changed", req)
}

async fn commit(
    history: &mut VecDeque<Edit>,
    key: &CanvasKey,
    raw: String,
    content: String,
) -> Result<()> {
    library::save(
        key.0.clone(),
        key.1.clone(),
        key.2.clone(),
        raw.clone(),
        content.clone(),
        false,
    )
    .await?;
    history.retain(|e| &e.key != key || !e.undone);
    history.push_back(Edit {
        key: key.clone(),
        before: raw,
        after: content,
        undone: false,
    });
    trim_history(history, 64 << 20);
    Ok(())
}

fn trim_history(history: &mut VecDeque<Edit>, budget: usize) {
    let mut bytes = history
        .iter()
        .map(|e| e.before.len() + e.after.len())
        .sum::<usize>();
    while history.len() > 1 && (history.len() > 80 || bytes > budget) {
        if let Some(e) = history.pop_front() {
            bytes -= e.before.len() + e.after.len();
        }
    }
}

/// Preserve compare-and-save semantics across CLI, desktop and other servers.
async fn document(req: CanvasRequest, sink: &Sink) -> Result<Value> {
    let key = (req.project.clone(), req.folder.clone(), name(&req)?);
    let input = source(&req).await?;
    let _writer = lock_document(&key).await;
    let raw = library::read(key.0.clone(), key.1.clone(), key.2.clone(), false).await?;
    let current = revision(&raw);
    ensure!(
        req.revision.as_ref().is_none_or(|r| r == &current),
        "Canvas revision changed. Read it again."
    );
    let redo = matches!(req.command, Cmd::Redo);
    if redo || matches!(req.command, Cmd::Undo) {
        let mut history = HISTORY.lock().await;
        let entry = if redo {
            history.iter_mut().find(|e| e.key == key && e.undone)
        } else {
            history.iter_mut().rev().find(|e| e.key == key && !e.undone)
        }
        .context("No matching CLI edit in this server's undo history")?;
        let (expected, content) = if redo {
            (&entry.before, &entry.after)
        } else {
            (&entry.after, &entry.before)
        };
        ensure!(expected == &raw, "Canvas has changed since this edit");
        let revision = revision(content);
        library::save(key.0, key.1, key.2, raw, content.clone(), false).await?;
        entry.undone = !redo;
        changed(sink, &req)?;
        return Ok(json!({"revision": revision}));
    }

    let (raw, result) = execute(raw, &req, input).await?;
    let mut next = current;
    if let Some(content) = result.content.filter(|content| content != &raw) {
        next = revision(&content);
        let mut history = HISTORY.lock().await;
        commit(&mut history, &key, raw, content).await?;
        sink.emit(
            "canvas_changed",
            json!({"project": key.0, "folder": key.1, "canvas": key.2}),
        )?;
    }
    Ok(json!({"revision": next, "data": result.data}))
}

struct Draft {
    base: String,
    content: String,
}

struct PreviewSlot {
    owner: String,
    sink: Sink,
    writer: Mutex<()>,
    draft: watch::Sender<Option<Arc<Draft>>>,
}

static DRAFTS: LazyLock<Mutex<HashMap<CanvasKey, Arc<PreviewSlot>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

async fn remove_slot(key: &CanvasKey, slot: &Arc<PreviewSlot>) {
    let mut drafts = DRAFTS.lock().await;
    if drafts
        .get(key)
        .is_some_and(|current| Arc::ptr_eq(current, slot))
    {
        drafts.remove(key);
    }
}

fn preview_changed(key: &CanvasKey, sink: &Sink) -> Result<()> {
    sink.emit(
        "canvas_preview_changed",
        json!({"project": key.0, "folder": key.1, "canvas": key.2}),
    )
}

/// Return a matching saved revision and preview together, including on reconnect.
#[cfg(any(feature = "desktop", feature = "serve"))]
pub(crate) async fn editor_document(
    project: String,
    folder: String,
    name: String,
    archived: bool,
    include_preview: bool,
    gzip: bool,
) -> Result<Value, crate::Fail> {
    let key = (project, folder, name);
    let raw = library::read(key.0.clone(), key.1.clone(), key.2.clone(), archived).await?;
    let preview = if include_preview && !archived {
        let slot = DRAFTS.lock().await.get(&key).cloned();
        match slot {
            Some(slot) => slot
                .draft
                .borrow()
                .as_ref()
                .filter(|draft| draft.base == raw)
                .map(|draft| draft.content.clone()),
            None => None,
        }
    } else {
        None
    };
    let content = library::encode_wire(raw, gzip).await?;
    if let Some(preview) = preview {
        return Ok(
            json!({"content": content, "preview": library::encode_wire(preview, gzip).await?}),
        );
    }
    Ok(Value::String(content))
}

/// A stopped or finished turn can no longer save its outstanding preview.
pub(crate) async fn retire_previews(owner: &str) {
    let owned: Vec<_> = DRAFTS
        .lock()
        .await
        .iter()
        .filter(|(_, slot)| slot.owner == owner)
        .map(|(key, slot)| (key.clone(), slot.clone()))
        .collect();
    for (key, slot) in owned {
        let _writer = slot.writer.lock().await;
        remove_slot(&key, &slot).await;
        if slot.draft.send_replace(None).is_some() {
            let _ = preview_changed(&key, &slot.sink);
        }
    }
}

async fn preview(
    mut req: CanvasRequest,
    owner: &str,
    action: carbon_proto::canvas::PreviewAction,
    sink: &Sink,
) -> Result<Value> {
    use carbon_proto::canvas::PreviewAction::*;
    let key = (req.project.clone(), req.folder.clone(), name(&req)?);
    let slot = DRAFTS
        .lock()
        .await
        .entry(key.clone())
        .or_insert_with(|| {
            Arc::new(PreviewSlot {
                owner: owner.to_owned(),
                sink: sink.clone(),
                writer: Mutex::new(()),
                draft: watch::Sender::new(None),
            })
        })
        .clone();
    ensure!(
        slot.owner == owner,
        "Another agent is previewing this canvas"
    );
    let _writer = slot.writer.lock().await;
    ensure!(
        DRAFTS
            .lock()
            .await
            .get(&key)
            .is_some_and(|current| Arc::ptr_eq(current, &slot)),
        "Canvas preview ended. Read it again."
    );
    let result = async {
        if matches!(action, Cancel) {
            if slot.draft.send_replace(None).is_some() {
                preview_changed(&key, sink)?;
            }
            return Ok(json!({"cancelled": true}));
        }

        let current_draft = slot.draft.borrow().clone();
        let draft = current_draft.as_deref();
        let saved = library::read(key.0.clone(), key.1.clone(), key.2.clone(), false).await?;
        ensure!(
            draft.is_none_or(|d| d.base == saved),
            "Canvas changed during preview. Cancel the preview and read it again."
        );
        let raw = draft.map_or(&saved, |d| &d.content);
        let current = revision(raw);
        ensure!(
            req.revision.as_ref().is_none_or(|r| r == &current),
            "Canvas revision changed. Read it again."
        );
        req.command = match action {
            Save => {
                let draft = draft.context("No pending preview to save")?;
                let mut history = HISTORY.lock().await;
                ensure!(
                    DRAFTS
                        .lock()
                        .await
                        .get(&key)
                        .is_some_and(|current| Arc::ptr_eq(current, &slot)),
                    "Canvas preview ended. Read it again."
                );
                commit(&mut history, &key, saved, draft.content.clone()).await?;
                slot.draft.send_replace(None);
                sink.emit(
                    "canvas_changed",
                    json!({"project": key.0, "folder": key.1, "canvas": key.2}),
                )?;
                return Ok(json!({"revision": current}));
            }
            ImportSvg(a) => Cmd::ImportSvg(a),
            Screenshot { id, scale, out } => Cmd::Screenshot { id, scale, out },
            ExportSvg(a) => Cmd::ExportSvg(a),
            Read => Cmd::Read,
            Layer(action) => Cmd::Layer(action),
            Effect(action) => Cmd::Effect(action),
            Cancel => unreachable!(),
        };
        let input = source(&req).await?;
        let (_, result) = execute(raw.clone(), &req, input).await?;
        let mut next = current;
        if let Some(content) = result.content {
            next = revision(&content);
            let slots = DRAFTS.lock().await;
            ensure!(
                slots
                    .get(&key)
                    .is_some_and(|current| Arc::ptr_eq(current, &slot)),
                "Canvas preview ended. Read it again."
            );
            slot.draft.send_replace(Some(Arc::new(Draft {
                base: saved,
                content,
            })));
            drop(slots);
            preview_changed(&key, sink)?;
        }
        Ok(json!({"revision": next, "data": result.data}))
    }
    .await;
    if slot.draft.borrow().is_none() {
        remove_slot(&key, &slot).await;
    }
    result
}

/// Retire a draft when its backing file moves, even if a new canvas later reuses that name.
pub(crate) async fn change_library(
    project: String,
    action: Action,
    sink: &Sink,
) -> Result<String, crate::Fail> {
    let key = match &action {
        Action::Move {
            folder,
            name,
            destination,
        } if folder != destination => Some((project.clone(), folder.clone(), name.clone())),
        Action::Archive { folder, name } | Action::Restore { folder, name } => {
            Some((project.clone(), folder.clone(), name.clone()))
        }
        _ => None,
    };
    let Some(key) = key else {
        return library::change(project, action).await;
    };
    let _writer = lock_document(&key).await;
    let mut history = HISTORY.lock().await;
    let old = crate::session_canvases::CanvasLink {
        project: key.0.clone(),
        folder: key.1.clone(),
        name: key.2.clone(),
        archived: matches!(action, Action::Restore { .. }),
    };
    let mut new = old.clone();
    match &action {
        Action::Move { destination, .. } => new.folder.clone_from(destination),
        Action::Archive { .. } => new.archived = true,
        Action::Restore { .. } => new.archived = false,
        _ => unreachable!(),
    }
    let result = library::change(project, action).await?;
    match crate::store::relocate_linked_canvas(&old, &new).await {
        Ok(items) => {
            for item in items {
                let _ = sink.emit(crate::orchestration::SESSION_CHANGED, &item);
            }
        }
        Err(err) => eprintln!("[move session canvas link] {err}"),
    }
    history.retain(|edit| edit.key != key);
    let slot = DRAFTS.lock().await.remove(&key);
    drop(history);
    if let Some(slot) = slot {
        if slot.draft.send_replace(None).is_some() {
            preview_changed(&key, &slot.sink)?;
        }
    }
    Ok(result)
}

/// Dispatch library and document work on the machine that owns the attached checkout.
pub(crate) async fn request(req: CanvasRequest, sink: &Sink) -> Result<Value> {
    let owner = req.session_id.clone();
    let project = req.project.clone();
    let folder = req.folder.clone();
    let target = match &req.command {
        Cmd::Fonts { used: false, .. }
        | Cmd::Projects
        | Cmd::ConnectFigma
        | Cmd::Attach
        | Cmd::List { .. }
        | Cmd::Search { .. }
        | Cmd::Folder { .. }
        | Cmd::Archive
        | Cmd::Move { .. }
        | Cmd::Chat(_)
        | Cmd::View(_)
        | Cmd::Comment(CommentAction::Send { .. }) => None,
        _ => req.canvas.clone(),
    };
    let create = matches!(req.command, Cmd::Create);
    let value = dispatch(req, sink).await?;
    if let Some(owner) = owner {
        let name = if create {
            value["name"].as_str()
        } else {
            target.as_deref()
        };
        if let Some(name) = name {
            let link = crate::session_canvases::CanvasLink {
                project,
                folder,
                name: name.to_owned(),
                archived: false,
            };
            crate::session_canvases::record(&owner, link.clone(), sink).await;
            // A new board opens beside the conversation that made it, never in Design.
            if create {
                let _ = sink.emit(
                    "session_canvas_created",
                    &json!({"sessionId": owner, "canvas": link}),
                );
            }
        }
    }
    Ok(value)
}

async fn dispatch(req: CanvasRequest, sink: &Sink) -> Result<Value> {
    use Cmd::*;
    if let Preview { session, action } = &req.command {
        let owner = session
            .clone()
            .context("Run preview from a Carbon session or pass preview --session ID")?;
        ensure!(!owner.is_empty(), "A preview needs a session");
        let action = action.clone();
        return preview(req, &owner, action, sink).await;
    }
    if req.revision.is_some() {
        ensure!(
            matches!(
                &req.command,
                Read | Fonts { used: true, .. } | ImportFigma { .. } | ImportSvg(_)
                    | Screenshot { .. }
                    | Export { .. }
                    | ExportSvg(_)
                    | Styles { .. }
                    | ExportJsx { .. }
                    | FillImage { .. }
                    | Page(_)
                    | Layer(_)
                    | Effect(_)
                    | Token(_)
                    | Stroke(_)
                    | Undo
                    | Redo
                    | Comment(
                        CommentAction::List { .. }
                            | CommentAction::Show { .. }
                            | CommentAction::Reply { .. }
                            | CommentAction::Resolve { .. }
                            | CommentAction::Reopen { .. }
                            | CommentAction::Add { .. }
                            | CommentAction::Edit { .. }
                            | CommentAction::Remove { .. }
                    )
            ),
            "--revision applies to document commands"
        );
    }
    match &req.command {
        Fonts { families, used } => {
            ensure!(*used == families.is_empty(), "Choose font families or --used");
            if !used {
                return fonts::lookup(families).await;
            }
        }
        ConnectFigma => {
            use carbon_proto::{SecretField, SecretRequest, SecretTarget};
            return crate::secrets::request(
                SecretRequest::Create {
                    session_id: req
                        .session_id
                        .context("Run connect-figma in a Carbon session")?,
                    purpose:
                        "Save a Figma personal access token for importing frames on this server."
                            .into(),
                    fields: vec![SecretField {
                        name: "FIGMA_TOKEN".into(),
                        label: "Figma personal access token".into(),
                    }],
                    target: SecretTarget::FigmaCredential,
                },
                sink,
            )
            .await
            .map_err(anyhow::Error::msg);
        }
        Projects => {
            return Ok(serde_json::to_value(
                crate::projects::list_projects().await?,
            )?)
        }
        Attach => {
            let result = crate::projects::add_project(&req.project).await?;
            sink.emit("projects_changed", ())?;
            return Ok(serde_json::to_value(result)?);
        }
        Generate {
            prompt,
            accept_plan_usage,
            ..
        } => {
            ensure!(*accept_plan_usage, "Generation uses the selected agent's existing plan allowance. Retry with --accept-plan-usage after disclosing this to the user. Generate only when the user explicitly asks.");
            ensure!(!prompt.trim().is_empty(), "Enter an image prompt");
            #[cfg(any(feature = "desktop", feature = "serve"))]
            return crate::serve::host_call("canvas_view", serde_json::to_value(&req)?).await
                .context("Open the canvas in Carbon and select an installed agent with verified image generation")?
                .map_err(|e| anyhow!("{e}"));
            #[cfg(not(any(feature = "desktop", feature = "serve")))]
            anyhow::bail!("Open the canvas in Carbon for generation");
        }
        View(_) | Chat(_) | Comment(CommentAction::Send { .. }) => {
            #[cfg(any(feature = "desktop", feature = "serve"))]
            {
                let reply = crate::serve::host_call("canvas_view", serde_json::to_value(&req)?)
                    .await
                    .context(
                        "Open the Carbon desktop window on the target machine for this action",
                    )?
                    .map_err(|err| {
                        anyhow!("{}", err.as_str().unwrap_or("Canvas window request failed"))
                    })?;
                if let (Some(id), Some(file), Some(result)) = (
                    &req.session_id,
                    reply.get("usedCanvas"),
                    reply.get("canvasResult"),
                ) {
                    crate::session_canvases::record(
                        id,
                        serde_json::from_value(file.clone())?,
                        sink,
                    )
                    .await;
                    return Ok(result.clone());
                }
                return Ok(reply);
            }
            #[cfg(not(any(feature = "desktop", feature = "serve")))]
            anyhow::bail!("Open the Carbon desktop window for this action");
        }
        List { archived } | Search { archived, .. } => {
            let query = match &req.command {
                Search { query, .. } => query.as_str(),
                _ => "",
            };
            let library = library::list(req.project.clone()).await?;
            return Ok(serde_json::to_value(library.matching(
                *archived,
                &req.folder,
                query,
            ))?);
        }
        _ => {}
    }
    let folder = req.folder.clone();
    let action = match &req.command {
        Create => Action::Create { folder },
        Folder { name } => Action::Folder {
            folder,
            name: name.clone(),
        },
        Move { destination } => Action::Move {
            folder,
            name: name(&req)?,
            destination: destination.clone(),
        },
        Archive => Action::Archive {
            folder,
            name: name(&req)?,
        },
        Restore => Action::Restore {
            folder,
            name: name(&req)?,
        },
        _ => return document(req, sink).await,
    };
    let name = change_library(req.project.clone(), action, sink).await?;
    changed(sink, &req)?;
    Ok(json!({"name": name}))
}

/// Acknowledge view commands after the main webview has handled them.
#[cfg(feature = "desktop")]
pub(crate) async fn window_request(request: Value) -> Result<Value, String> {
    use tauri::{Emitter, Listener};
    let app = crate::transcription::app().ok_or("The Carbon window is unavailable")?;
    let reply = format!("canvas-reply-{}", uuid::Uuid::new_v4());
    // The local server can connect before React has mounted the command listener.
    // Probe readiness without replaying a mutation or sending a chat message twice.
    let ready = format!("{reply}-ready");
    let (tx, mut rx) = tokio::sync::oneshot::channel();
    let probe = app.once(ready.clone(), move |_| {
        let _ = tx.send(());
    });
    let waiting = async {
        loop {
            app.emit_to("main", "canvas-command", json!({ "ready": ready }))
                .map_err(|e| e.to_string())?;
            match tokio::time::timeout(Duration::from_millis(150), &mut rx).await {
                Ok(answer) => return answer.map_err(|_| "Canvas window closed".to_owned()),
                Err(_) => continue,
            }
        }
    };
    let connected = tokio::time::timeout(Duration::from_secs(8), waiting).await;
    app.unlisten(probe);
    connected.map_err(|_| "Canvas window is not ready for commands")??;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let listener = app.once(reply.clone(), move |event| {
        let _ = tx.send(serde_json::from_str::<Value>(event.payload()));
    });
    let answer = async {
        app.emit_to(
            "main",
            "canvas-command",
            json!({"reply": reply, "request": request}),
        )
        .map_err(|e| e.to_string())?;
        let result = tokio::time::timeout(Duration::from_secs(60), rx)
            .await
            .map_err(|_| {
                "Canvas did not acknowledge the command. Inspect its state before retrying."
            })?
            .map_err(|_| "Canvas closed before replying")?
            .map_err(|e| e.to_string())?;
        match result.get("error").and_then(Value::as_str) {
            Some(error) => Err(error.to_string()),
            None => Ok(result["data"].clone()),
        }
    }
    .await;
    app.unlisten(listener);
    answer
}

#[cfg(test)]
mod preview_tests {
    use super::*;
    use std::sync::{Arc, Mutex as StdMutex};

    #[test]
    fn used_fonts_resolve_tokens_and_skip_non_text_defaults() {
        let layer = |id, kind, family, parent: Option<&str>| json!({
            "id":id, "page":"page-1", "parent":parent, "name":id, "kind":kind,
            "text":"", "x":0, "y":0, "effects":[], "style":{"fontFamily":family}
        });
        let raw = json!({"version":1,
            "tokens":[{"id":"body","name":"Body","kind":"Font family","value":"'Family, One', serif"}],
            "elements":[layer("title","Text","inherit",Some("frame")),layer("body","Text","serif",None),layer("box","Rectangle","system-ui",None),layer("frame","Frame","@body",None)]
        });
        let command = Cmd::Fonts { families: vec![], used: true };
        let result = evaluate(&raw.to_string(), &command, "").unwrap();
        assert_eq!(result.data["families"], json!(["Family, One", "serif"]));
        assert!(result.content.is_none());
    }

    #[tokio::test]
    async fn rendering_one_canvas_allows_edits_on_another() {
        let key = (String::new(), String::new(), "First".to_owned());
        let _writer = lock_document(&key).await;
        let other = (String::new(), String::new(), "Second".to_owned());
        let _other = tokio::time::timeout(Duration::from_secs(1), lock_document(&other))
            .await
            .unwrap();
        assert!(
            tokio::time::timeout(Duration::from_millis(10), lock_document(&key))
                .await
                .is_err()
        );
    }

    #[test]
    fn an_oversize_edit_can_still_be_undone() {
        let edit = |name: &str| Edit {
            key: Default::default(),
            before: String::new(),
            after: name.into(),
            undone: false,
        };
        let mut history = VecDeque::from([edit("previous"), edit("large import")]);
        trim_history(&mut history, 4);
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].after, "large import");
    }

    #[test]
    fn batch_style_resizes_vector_geometry_once() {
        let run = |doc: &str, args: Value| {
            let cmd = serde_json::from_value(json!({"group":"layer","args":args})).unwrap();
            evaluate(doc, &cmd, "")
        };
        let vector = run(
            r#"{"version":1,"elements":[]}"#,
            json!({"op":"add","kind":"Vector","page":"page-1","path":"M0 0L10 10"}),
        ).unwrap();
        let result = run(
            &vector.content.unwrap(),
            json!({"op":"style","id":vector.data["id"],"property":"width=20px","value":"height=30px","pairs":["opacity=50%"]}),
        ).unwrap();
        let doc: Value = serde_json::from_str(&result.content.unwrap()).unwrap();
        let layer = &doc["elements"][0];
        assert_eq!(layer["path"]["width"], 20);
        assert_eq!(layer["path"]["height"], 30);
        assert_eq!(layer["style"]["opacity"], "50%");
    }

    #[test]
    fn transfers_svg_in_quickjs() {
        let cmd = serde_json::from_value(json!({"group":"import-svg","args":{"page":"page-1","x":0,"y":0,"markup":"<svg><path d='M0 0h24'/></svg>"}})).unwrap();
        let imported = evaluate(r#"{"version":1,"elements":[]}"#, &cmd, "").unwrap();
        let export = serde_json::from_value(
            json!({"group":"export-svg","args":{"id":imported.data["root"]}}),
        )
        .unwrap();
        let result = evaluate(&imported.content.unwrap(), &export, "").unwrap();
        assert!(result.content.is_none());
        assert!(result.data["markup"]
            .as_str()
            .unwrap()
            .contains("M0 0 L24 0"));
    }

    #[test]
    fn edits_text_ranges_in_quickjs() {
        let run = |doc: &str, args: Value| {
            let cmd = serde_json::from_value(json!({"group":"layer","args":args})).unwrap();
            evaluate(doc, &cmd, "")
        };
        let layer = run(r#"{"version":1,"elements":[]}"#, json!({"op":"add","kind":"Text","page":"page-1"})).unwrap();
        let id = &layer.data["id"];
        let runs = json!([{"start":0,"end":2,"style":{"fontWeight":"700"}}]);
        let edit = run(&layer.content.unwrap(), json!({"op":"text","id":id,"text":"Hi!","runs":runs.to_string()})).unwrap();
        let changed = run(&edit.content.unwrap(), json!({"op":"text-range","id":id,"start":1,"end":3,"style":r##"{"color":"#abcdef"}"##})).unwrap();
        let info = run(&changed.content.unwrap(), json!({"op":"info","id":id})).unwrap();
        assert!(info.content.is_none());
        assert_eq!(info.data["text"], "Hi!");
        assert_eq!(info.data["runs"][1]["style"], json!({"color":"#abcdef","fontWeight":"700"}));
    }

    #[test]
    fn compiles_react_layers_in_quickjs() {
        let run = |doc: &str, args: Value| {
            let cmd = serde_json::from_value(json!({"group":"layer","args":args})).unwrap();
            evaluate(doc, &cmd, "")
        };
        let add = run(
            r#"{"version":1,"elements":[]}"#,
            json!({"op":"add","kind":"React","page":"page-1","name":"Card"}),
        )
        .unwrap();
        let id = add.data["id"].clone();
        let doc = add.content.unwrap();
        let code = "import { motion } from \"motion/react\";\nexport default () => <motion.div animate={{ x: 4 }} />;\n";
        let edit = run(&doc, json!({"op":"code","id":id,"code":code})).unwrap();
        assert_eq!(edit.data["packages"], json!(["motion/react"]));
        let saved: Value = serde_json::from_str(&edit.content.unwrap()).unwrap();
        assert_eq!(saved["elements"][0]["code"], code);
        let broken = run(
            &doc,
            json!({"op":"code","id":id,"code":"export default () => <div>;"}),
        );
        let error = broken.err().unwrap().to_string();
        assert!(error.contains("Line 1:"), "{error}");
        // Sucrase recurses per nesting level; a real component nests far deeper than one div.
        let deep = format!(
            "export default () => {{ const f = {}1{}; return {}x{}; }};\n",
            "() => ({ a: [".repeat(60),
            "] })".repeat(60),
            "<div>".repeat(200),
            "</div>".repeat(200),
        );
        run(&doc, json!({"op":"code","id":id,"code":deep})).unwrap();
        let styled = run(&doc, json!({"op":"css","id":id,"css":".a{color:red}"})).unwrap();
        let styled = styled.content.unwrap();
        assert!(styled.contains(".a{color:red}"));
        let cleared = run(&styled, json!({"op":"css","id":id,"clear":true})).unwrap();
        assert!(!cleared.content.unwrap().contains("\"css\""));
        assert!(run(&doc, json!({"op":"css","id":id,"css":"é".repeat(262145)})).is_err());
        assert!(run(&doc, json!({"op":"css","id":id,"css":"","clear":true})).is_err());
    }

    #[test]
    fn replaces_vector_geometry_in_quickjs() {
        let run = |doc: &str, args: Value| {
            let cmd = serde_json::from_value(json!({"group":"layer","args":args})).unwrap();
            evaluate(doc, &cmd, "").unwrap()
        };
        let add = run(
            r#"{"version":1,"elements":[]}"#,
            json!({"op":"add","kind":"Vector","page":"page-1","path":"m4 5h8","x":10}),
        );
        let replace = run(
            &add.content.unwrap(),
            json!({"op":"path","id":add.data["id"],"d":"m2 3v9"}),
        );
        let doc: Value = serde_json::from_str(&replace.content.unwrap()).unwrap();
        let l = &doc["elements"][0];
        let command = |group: &str, args: Value| {
            serde_json::from_value(json!({"group": group, "args": args})).unwrap()
        };
        let raw = doc.to_string();
        let resize = command(
            "layer",
            json!({"op":"resize","id":l["id"],"width":"4px","height":"18px"}),
        );
        let resized: Value =
            serde_json::from_str(&evaluate(&raw, &resize, "").unwrap().content.unwrap()).unwrap();
        assert_eq!(resized["elements"][0]["path"]["d"], "M0 0 L0 18");
        let set_color = |value: &str| {
            command(
                "effect",
                json!({"op":"set","layer":l["id"],"id":l["effects"][1]["id"],"field":"color","value":value}),
            )
        };
        assert!(evaluate(&raw, &set_color("oklch(55% 0.2 270)"), "").is_ok());
        assert!(evaluate(&raw, &set_color("url(external.svg)"), "").is_err());
        assert_eq!(l["x"], 16);
        assert_eq!(l["y"], 8);
        assert_eq!(
            l["path"],
            json!({"d":"M0 0 L0 9","width":1,"height":9,"fillRule":"nonzero"})
        );
    }

    #[tokio::test]
    async fn ending_a_turn_discards_only_its_owners_previews() {
        let events = Arc::new(StdMutex::new(Vec::new()));
        let seen = events.clone();
        let sink = Sink::new(move |event, payload| {
            assert_eq!(event, "canvas_preview_changed");
            seen.lock().unwrap().push(payload);
        });
        let key = |name: &str| ("preview-test".to_owned(), String::new(), name.to_owned());
        for (name, owner) in [("Checkout", "owner-a"), ("Receipt", "owner-b")] {
            DRAFTS.lock().await.insert(
                key(name),
                Arc::new(PreviewSlot {
                    sink: sink.clone(),
                    owner: owner.into(),
                    writer: Mutex::new(()),
                    draft: watch::Sender::new(Some(Arc::new(Draft {
                        base: String::new(),
                        content: String::new(),
                    }))),
                }),
            );
        }
        let other = DRAFTS.lock().await.get(&key("Receipt")).unwrap().clone();
        let busy = other.writer.lock().await;
        tokio::time::timeout(Duration::from_secs(2), retire_previews("owner-a"))
            .await
            .unwrap();
        drop(busy);
        assert!(!DRAFTS.lock().await.contains_key(&key("Checkout")));
        assert!(DRAFTS.lock().await.contains_key(&key("Receipt")));
        assert_eq!(events.lock().unwrap()[0]["canvas"], "Checkout");
        retire_previews("owner-b").await;
    }
}

/// Verify the selected session's actual tools before spending its existing plan allowance.
pub(crate) async fn generation_prompt(
    session_id: String,
    project: String,
    folder: String,
    canvas: String,
    prompt: String,
    layer: Option<String>,
    fill: Option<String>,
) -> Result<String> {
    ensure!(!prompt.trim().is_empty(), "Enter an image prompt");
    ensure!(
        layer.is_some() == fill.is_some(),
        "Choose both layer and fill, or neither"
    );
    let sessions = crate::store::read_index().await?;
    let selected = sessions
        .iter()
        .find(|s| s.session_id == session_id)
        .context("Start a canvas conversation with your installed image-capable agent first")?;
    ensure!(
        crate::binpath::agent_available(selected.harness).await,
        "The selected agent is not installed"
    );
    ensure!(
        selected.project_path == project,
        "Select a conversation in this attached project"
    );
    let verified = generation_verified(&crate::store::list_session_events(&session_id).await?)
        && (selected.harness != crate::harness::Harness::Codex
            || codex_subscription_generation(&selected.cwd).await);

    ensure!(verified, "Image generation is not verified. This conversation must advertise an image-generation tool or contain a successful image result. An installed feature flag or subscription login alone does not verify account access. Carbon installs nothing and requests no new keys.");
    let root = library::document_root(project.clone()).await?;
    let raw = library::read(project.clone(), folder.clone(), canvas.clone(), false).await?;
    validate_generation_target(&raw, layer.as_deref(), fill.as_deref())?;
    let media = root.join(".carbon/canvas-media");
    let target = media.join(format!("{}.png", uuid::Uuid::new_v4()));
    let location = json!({"project":project,"folder":folder,"canvas":canvas});
    let placement = match (layer, fill) {
        (Some(layer), Some(fill)) => format!("Use carbon canvas effect image with layer {} and fill {}.", json!(layer), json!(fill)),
        _ => "Read the canvas to find the active page, then use carbon canvas layer media to add a new image layer.".into(),
    };
    Ok(format!("The user explicitly requests image generation and acknowledged that it uses this agent's existing subscription/plan allowance. Use your verified image-generation tool and the currently selected model. Install nothing, request no keys, and do not use an API-key fallback. Generate this image: {}\nSave the actual generated image as canvas media at {} (create the directory as needed; use the real format extension). Canvas location: {}. {} Use the project-relative saved path for placement. Do not substitute SVG, placeholders or reference photos. Report failure if generation is unavailable. Do not generate additional images without another explicit request.", json!(prompt), json!(target), location, placement))
}

fn validate_generation_target(raw: &str, layer: Option<&str>, fill: Option<&str>) -> Result<()> {
    if let (Some(layer), Some(fill)) = (layer, fill) {
        let doc: Value = serde_json::from_str(raw)?;
        let target = doc["elements"]
            .as_array()
            .and_then(|layers| layers.iter().find(|v| v["id"] == layer))
            .context("Unknown target layer")?;
        ensure!(
            target["effects"].as_array().is_some_and(|effects| effects
                .iter()
                .any(|v| v["id"] == fill && v["kind"] == "Fill")),
            "Choose an existing fill on the target layer"
        );
    }
    Ok(())
}

/// Read the installed CLI's feature gate and auth mode without making a model call.
async fn codex_subscription_generation(project: &str) -> bool {
    async fn probe(project: &str, args: &[&str]) -> Option<String> {
        let bin = crate::binpath::codex().await;
        let mut command = tokio::process::Command::new(&bin);
        command
            .args(args)
            .current_dir(project)
            .env("PATH", crate::harness::agent_path(&bin))
            .stdin(std::process::Stdio::null())
            .kill_on_drop(true);
        let output = tokio::time::timeout(Duration::from_secs(10), command.output())
            .await
            .ok()?
            .ok()?;
        if !output.status.success() {
            return None;
        }
        Some(format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        ))
    }
    let Some(features) = probe(project, &["features", "list"]).await else {
        return false;
    };
    let enabled = features.lines().any(|line| {
        let fields: Vec<_> = line.split_whitespace().collect();
        fields.first() == Some(&"image_generation") && fields.last() == Some(&"true")
    });
    enabled
        && probe(project, &["login", "status"])
            .await
            .is_some_and(|auth| auth.trim() == "Logged in using ChatGPT")
}

/// Tool availability belongs to the session; native image tools do not use the text model ID.
fn generation_verified(events: &[crate::events::AgentEvent]) -> bool {
    use crate::events::AgentEventPayload::*;
    let mut advertised = false;
    let mut succeeded = false;
    let mut calls = std::collections::HashSet::new();
    for event in events {
        match &event.payload {
            TurnStarted(info) => {
                advertised = info
                    .tools
                    .iter()
                    .any(|t| crate::pages::images::generation_tool(t));
                calls.clear();
            }
            ToolCallStarted { call_id, name, .. }
                if crate::pages::images::generation_tool(name) =>
            {
                calls.insert(call_id);
            }
            ToolCallCompleted { call_id, result }
                if calls.contains(call_id) && !result.is_error && !result.images.is_empty() =>
            {
                succeeded = true
            }
            _ => {}
        }
    }
    advertised || succeeded
}

#[cfg(test)]
mod generation_tests {
    use super::*;
    use crate::events::{AgentEvent, AgentEventPayload, SessionInfo};

    fn event(payload: AgentEventPayload) -> AgentEvent {
        AgentEvent {
            id: "e".into(),
            session_id: "s".into(),
            harness: crate::harness::Harness::Codex,
            seq: 1,
            ts: "".into(),
            turn_id: None,
            subagent: None,
            payload,
        }
    }

    #[test]
    fn generation_requires_actual_tool_evidence_for_the_conversation() {
        let init = |model: &str, tools: Vec<String>| {
            event(AgentEventPayload::TurnStarted(SessionInfo {
                model: Some(model.into()),
                tools,
                ..Default::default()
            }))
        };
        assert!(!generation_verified(&[]));
        assert!(!generation_verified(&[init(
            "codex",
            vec!["view_image".into()]
        )]));
        assert!(generation_verified(&[init(
            "other",
            vec!["image_generation".into()]
        )]));
        assert!(generation_verified(&[init(
            "codex",
            vec!["mcp__image_gen__imagegen".into()]
        )]));
        assert!(!generation_verified(&[
            init("codex", vec!["imagegen".into()]),
            init("codex", vec![])
        ]));
    }

    #[test]
    fn codex_needs_real_image_evidence_even_without_a_turn_model() {
        let payload = |value| event(serde_json::from_value(value).unwrap());
        let init = event(AgentEventPayload::TurnStarted(SessionInfo::default()));
        let call = payload(
            json!({"type":"tool_call_started","callId":"image","name":"image_generation","toolType":"other","input":{}}),
        );
        let result = |error, images| {
            payload(
                json!({"type":"tool_call_completed","callId":"image","result":{"text":"","isError":error,"images":images}}),
            )
        };
        let image = json!([{"mimeType":"image/png","path":"/fixture/image.png"}]);
        assert!(!generation_verified(&[init.clone(), call.clone()]));
        assert!(!generation_verified(&[
            init.clone(),
            call.clone(),
            result(false, json!([]))
        ]));
        assert!(!generation_verified(&[
            init.clone(),
            call.clone(),
            result(true, image.clone())
        ]));
        assert!(generation_verified(&[init, call, result(false, image)]));
    }

    #[tokio::test]
    async fn empty_generation_never_reaches_an_agent() {
        assert!(generation_prompt(
            "".into(),
            "".into(),
            "".into(),
            "".into(),
            " ".into(),
            None,
            None
        )
        .await
        .unwrap_err()
        .to_string()
        .contains("prompt"));
    }
}
