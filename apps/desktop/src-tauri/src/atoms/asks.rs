//! An Atom's asks on its private Board channel (#367). Every card an Atom, or a
//! task it started, holds open — a permission, a plan, a question, a secret —
//! is also posted in the Atom's own channel, where the user can answer it. One
//! answer resolves both copies, and the channel's copy is edited to say what
//! became of it. See docs/atoms.md.
//!
//! The card is posted only where nobody but the user reads, and only the user,
//! as Board verifies them, can answer it there. A secret is never answered by
//! a message: the channel's card opens Carbon's own secret card, and Carbon
//! writes nothing of the value to Board.
use super::{
    board::{by_user, channel_on, profile, Me},
    Subject,
};
use crate::board::backend::{Board, Message, PROFILE};
use anyhow::{bail, Result};
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::PathBuf,
    sync::{LazyLock, Mutex, OnceLock},
};
use tokio::sync::mpsc;

/// What a card asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    Permission,
    Plan,
    Question,
    Secret,
}

impl Kind {
    fn label(self) -> &'static str {
        match self {
            Kind::Permission => "permission",
            Kind::Plan => "plan",
            Kind::Question => "question",
            Kind::Secret => "secret",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", tag = "state")]
enum State {
    Open,
    /// An answer is on its way, from either side; a second one is refused.
    Answering,
    Done { outcome: String },
}

/// One ask posted on Board.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Card {
    /// The root message on Board.
    message: String,
    /// The Atom's profile, which posted the card and is the only one that may edit it.
    profile: String,
    session: String,
    /// The ask's request id, or the secret request's id.
    request: String,
    kind: Kind,
    /// The task's title, or `None` for the Atom's own chat.
    #[serde(default)]
    task: Option<String>,
    /// The text as first posted; the outcome goes under it.
    text: String,
    /// The ask's own event payload, or a secret request's metadata. Never a value.
    ask: Value,
    state: State,
    /// The answer came from the channel, so the outcome says it was given here.
    on_board: bool,
    /// What a question was answered with on Board. Carbon's own card answers
    /// with no record of the text, so its outcome names none.
    #[serde(default)]
    given: Option<String>,
}

static CARDS: LazyLock<Mutex<Vec<Card>>> = LazyLock::new(Mutex::default);
static SAVED: OnceLock<PathBuf> = OnceLock::new();
static QUEUE: OnceLock<mpsc::UnboundedSender<(String, Value)>> = OnceLock::new();

fn cards() -> std::sync::MutexGuard<'static, Vec<Card>> {
    CARDS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Keeps the open cards on disk, so a restart can say on Board they are gone.
fn save(cards: &[Card]) {
    let Some(path) = SAVED.get() else { return };
    let open: Vec<&Card> = cards.iter().filter(|c| !matches!(c.state, State::Done { .. })).collect();
    if let Ok(bytes) = serde_json::to_vec(&open) {
        let _ = crate::store::write_private_atomic(path, &bytes);
    }
}

/// Hands every event that opens or closes an ask to the worker. Called from
/// `Sink::emit` for every event, so it filters before it copies anything.
pub(crate) fn observe(event: &str, value: &Value) {
    let Some(queue) = QUEUE.get() else { return };
    let wanted = match event {
        "agent_event" => matches!(
            value["payload"]["type"].as_str(),
            Some("permission_requested" | "questions_asked" | "permission_decided" | "background_tasks_changed")
        ),
        "session_status" | "secret_requests_changed" => true,
        _ => false,
    };
    if wanted {
        let _ = queue.send((event.to_owned(), value.clone()));
    }
}

/// Starts the worker that posts and closes cards, after closing on Board any
/// card the previous server left open: no child survives a restart.
pub(super) fn start(home: PathBuf) {
    let path = home.join("atoms-board-asks.json");
    let left: Vec<Card> = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let _ = SAVED.set(path);
    let (tx, mut rx) = mpsc::unbounded_channel::<(String, Value)>();
    if QUEUE.set(tx).is_err() {
        return;
    }
    tokio::spawn(async move {
        let mut left = left;
        let mut live = Liveness::default();
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(5));
        loop {
            let next = tokio::select! {
                next = rx.recv() => next,
                _ = tick.tick(), if !left.is_empty() => {
                    if let Some(board) = super::board::backend() {
                        for card in left.drain(..) {
                            let _ = close(board.as_ref(), card, "No longer waiting: Carbon restarted".into()).await;
                        }
                        save(&cards());
                    }
                    continue;
                }
            };
            let Some((event, value)) = next else { return };
            let Some(board) = super::board::backend() else { continue };
            let Ok(service) = super::service() else { continue };
            let subjects = super::subjects(service).await;
            let ctx = Ctx { board: board.as_ref(), subjects: &subjects, on: super::board::ON };
            let origin = match value["sessionId"].as_str() {
                Some(session) if opens(&event, &value) => origin(session).await,
                _ => None,
            };
            if let Err(e) = note(&ctx, &mut live, &event, &value, origin).await {
                eprintln!("[atom asks] {e:#}");
            }
        }
    });
}

fn opens(event: &str, value: &Value) -> bool {
    event == "secret_requests_changed"
        || matches!(value["payload"]["type"].as_str(), Some("permission_requested" | "questions_asked"))
}

/// Where an ask came from: the session's parent, and its title.
#[derive(Clone, Debug, Default)]
struct Origin {
    parent: Option<String>,
    title: String,
    archived: bool,
}

async fn origin(session: &str) -> Option<Origin> {
    let item = crate::store::get_session_index_item(session).await.ok()??;
    Some(Origin { parent: item.parent_session_id, title: item.title, archived: item.archived })
}

/// What the worker needs to know of the world, so the rules are tested on a scratch board.
struct Ctx<'a> {
    board: &'a dyn Board,
    subjects: &'a [Subject],
    on: &'a str,
}

/// Sessions with a turn running or a background task, which keep an ask answerable.
#[derive(Default)]
struct Liveness {
    running: HashSet<String>,
    tasks: HashSet<String>,
}

/// The Atom whose channel shows `session`'s asks: the Atom's own chat, or a
/// session it started itself. A session a task started stays with the task (#273).
fn asker<'a>(ctx: &Ctx<'a>, session: &str, origin: Option<&Origin>) -> Option<(&'a Subject, Option<String>)> {
    let subjects: &'a [Subject] = ctx.subjects;
    let atom = subjects.iter().filter(|s| s.board.enabled && channel_on(s, ctx.on).is_some()).find(|s| {
        s.session_id == session || origin.is_some_and(|o| !o.archived && o.parent.as_deref() == Some(s.session_id.as_str()))
    })?;
    let task = (atom.session_id != session).then(|| origin.map(|o| o.title.clone()).filter(|t| !t.trim().is_empty()).unwrap_or_else(|| "Untitled task".into()));
    Some((atom, task))
}

async fn note(ctx: &Ctx<'_>, live: &mut Liveness, event: &str, value: &Value, origin: Option<Origin>) -> Result<()> {
    let session = value["sessionId"].as_str().unwrap_or_default();
    let payload = &value["payload"];
    match (event, payload["type"].as_str()) {
        ("agent_event", Some("permission_requested")) => {
            let plan = matches!(payload["toolName"].as_str(), Some("ExitPlanMode" | "exit_plan_mode"));
            let kind = if plan { Kind::Plan } else { Kind::Permission };
            open(ctx, session, origin.as_ref(), kind, str_of(payload, "requestId"), payload.clone()).await?;
        }
        ("agent_event", Some("questions_asked")) => {
            open(ctx, session, origin.as_ref(), Kind::Question, str_of(payload, "requestId"), payload.clone()).await?;
        }
        ("agent_event", Some("permission_decided")) => {
            let outcome = decided_outcome(payload);
            settle(ctx.board, session, str_of(payload, "requestId"), outcome).await?;
        }
        ("agent_event", Some("background_tasks_changed")) => {
            if payload["tasks"].as_array().is_some_and(|t| !t.is_empty()) {
                live.tasks.insert(session.to_owned());
            } else {
                live.tasks.remove(session);
                strand(ctx.board, live, session).await?;
            }
        }
        ("session_status", _) => {
            if value["status"] == "in_progress" {
                live.running.insert(session.to_owned());
            } else {
                live.running.remove(session);
                strand(ctx.board, live, session).await?;
            }
        }
        ("secret_requests_changed", _) => {
            for request in value["requests"].as_array().into_iter().flatten() {
                let id = str_of(request, "id");
                match request["state"].as_str() {
                    Some("pending") => open(ctx, session, origin.as_ref(), Kind::Secret, id, secret_view(request)).await?,
                    Some(state) => settle(ctx.board, session, id, secret_outcome(state)).await?,
                    None => {}
                }
            }
            let listed: HashSet<&str> = value["requests"].as_array().into_iter().flatten().filter_map(|r| r["id"].as_str()).collect();
            let gone: Vec<String> = cards()
                .iter()
                .filter(|c| c.kind == Kind::Secret && c.session == session && !listed.contains(c.request.as_str()))
                .map(|c| c.request.clone())
                .collect();
            for id in gone {
                settle(ctx.board, session, &id, "No longer waiting".into()).await?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn str_of<'v>(value: &'v Value, key: &str) -> &'v str {
    value[key].as_str().unwrap_or_default()
}

/// A secret request as the channel may show it: what it is for, never a value.
fn secret_view(request: &Value) -> Value {
    json!({
        "id": request["id"],
        "purpose": request["purpose"],
        "fields": request["fields"],
        "target": request["target"],
        "expiresAt": request["expiresAt"],
    })
}

fn secret_outcome(state: &str) -> String {
    match state {
        "running" | "used" => "Provided",
        "failed" => "Provided, but it failed. Ask for a new one to retry",
        "denied" => "Denied",
        "cancelled" => "Withdrawn by the agent",
        "expired" => "Expired",
        _ => "No longer waiting",
    }
    .into()
}

fn decided_outcome(payload: &Value) -> String {
    if payload["automatic"] == true {
        return "No longer waiting".into();
    }
    let label = str_of(payload, "label");
    match (payload["behavior"].as_str(), label) {
        (Some("deny"), _) => "Denied".into(),
        // A question's decision is labelled by the session itself, not by an option.
        (_, "" | "Answered") => "Answered".into(),
        (_, "Skipped") => "Skipped".into(),
        (_, label) => format!("Answered: {label}"),
    }
}

/// Posts a card for an ask, when its session belongs to an Atom whose channel
/// only the user reads. Anything else posts nothing: a shared channel never
/// carries an ask, whatever the user allowed the Atom to post there.
async fn open(ctx: &Ctx<'_>, session: &str, origin: Option<&Origin>, kind: Kind, request: &str, ask: Value) -> Result<()> {
    if request.is_empty() || cards().iter().any(|c| c.session == session && c.request == request) {
        return Ok(());
    }
    let Some((atom, task)) = asker(ctx, session, origin) else { return Ok(()) };
    let Some(channel) = channel_on(atom, ctx.on) else { return Ok(()) };
    if !ctx.board.readers(channel).await?.is_empty() {
        return Ok(());
    }
    let profile = profile(atom, Some(ctx.on));
    let text = card_text(kind, task.as_deref(), &ask);
    let labels = BTreeMap::from([("carbon.ask".to_owned(), kind.label().to_owned())]);
    let posted = ctx.board.as_profile(&profile).post(channel, &text, &labels, &format!("carbon-ask-{session}-{request}")).await?;
    let mut cards = cards();
    if cards.iter().any(|c| c.message == posted.id) {
        return Ok(());
    }
    cards.push(Card { message: posted.id, profile, session: session.into(), request: request.into(), kind, task, text, ask, state: State::Open, on_board: false, given: None });
    save(&cards);
    Ok(())
}

/// Closes the card for `request` with `outcome`, once.
async fn settle(board: &dyn Board, session: &str, request: &str, outcome: String) -> Result<()> {
    let card = {
        let mut cards = cards();
        let Some(card) = cards.iter_mut().find(|c| c.session == session && c.request == request) else { return Ok(()) };
        if matches!(card.state, State::Done { .. }) {
            return Ok(());
        }
        let outcome = match (&card.given, outcome.as_str()) {
            (Some(given), "Answered") => format!("Answered: {given}"),
            _ => outcome,
        };
        // A secret is provided through the hand-off from either card, so where it came from is not known.
        let outcome = match (card.on_board, card.kind) {
            (true, _) => format!("{outcome}, on Board"),
            (false, Kind::Secret) => outcome,
            (false, _) => format!("{outcome}, in Carbon"),
        };
        card.state = State::Done { outcome: outcome.clone() };
        let card = card.clone();
        save(&cards);
        card
    };
    let State::Done { outcome } = card.state.clone() else { return Ok(()) };
    edit(board, &card, &outcome).await
}

/// A turn that ended with nothing left to answer an ask takes it away, the
/// rule the app's own cards follow (`Live::strand`). A question that can be
/// answered by a later message stays.
async fn strand(board: &dyn Board, live: &Liveness, session: &str) -> Result<()> {
    if live.running.contains(session) || live.tasks.contains(session) {
        return Ok(());
    }
    let stranded: Vec<String> = cards()
        .iter()
        .filter(|c| c.session == session && c.kind != Kind::Secret && c.state == State::Open && c.ask["replyAsMessage"] != true)
        .map(|c| c.request.clone())
        .collect();
    for request in stranded {
        settle(board, session, &request, "No longer waiting".into()).await?;
    }
    Ok(())
}

async fn edit(board: &dyn Board, card: &Card, outcome: &str) -> Result<()> {
    let text = format!("{}\n\n---\n**{outcome}.**", card.text);
    board.as_profile(&card.profile).edit(&card.message, &text).await
}

async fn close(board: &dyn Board, mut card: Card, outcome: String) -> Result<()> {
    card.state = State::Done { outcome: outcome.clone() };
    edit(board, &card, &outcome).await
}

const PLAN_SHOWN: usize = 6000;
const ARGUMENT_SHOWN: usize = 1500;

fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    format!("{}…", text.chars().take(max).collect::<String>())
}

/// A fence long enough that nothing inside `text` closes it.
fn fenced(text: &str) -> String {
    let run = text.split(|c| c != '`').map(str::len).max().unwrap_or(0).max(2) + 1;
    let fence = "`".repeat(run);
    format!("{fence}\n{text}\n{fence}")
}

/// What a held call would act on, in a line the reader can judge it by.
fn argument(input: &Value) -> Option<String> {
    ["command", "file_path", "path", "url", "pattern", "query"]
        .iter()
        .find_map(|key| input[*key].as_str().filter(|s| !s.trim().is_empty()))
        .map(|s| cut(s, ARGUMENT_SHOWN))
}

fn options(ask: &Value) -> Vec<&Value> {
    ask["options"].as_array().map(|o| o.iter().collect()).unwrap_or_default()
}

/// The card's text as Board shows it, to anyone reading the channel without Carbon.
fn card_text(kind: Kind, task: Option<&str>, ask: &Value) -> String {
    let from = match task {
        Some(title) => format!("From the task “{title}”"),
        None => "In my chat".to_owned(),
    };
    let numbered = |ask: &Value| options(ask).iter().enumerate().map(|(i, o)| format!("{}. {}", i + 1, str_of(o, "label"))).collect::<Vec<_>>().join("\n");
    match kind {
        Kind::Permission => {
            let what = ["description", "title", "displayName", "toolName"].iter().find_map(|k| ask[*k].as_str().filter(|s| !s.is_empty())).unwrap_or("A tool call");
            let mut text = format!("I need your OK · {from}\n\n{what}");
            if let Some(arg) = argument(&ask["input"]) {
                text.push_str(&format!("\n\n{}", fenced(&arg)));
            }
            text.push_str(&format!("\n\n{}\n\nReply **allow**, **deny**, or an option's number.", numbered(ask)));
            text
        }
        Kind::Plan => {
            let plan = cut(ask["input"]["plan"].as_str().unwrap_or_default().trim(), PLAN_SHOWN);
            format!("Plan to approve · {from}\n\n{plan}\n\n{}\n\nReply **approve**, **deny**, or an option's number.", numbered(ask))
        }
        Kind::Question => {
            let questions = ask["questions"].as_array().cloned().unwrap_or_default();
            let mut text = format!("I have a question · {from}");
            for (i, q) in questions.iter().enumerate() {
                let head = q["header"].as_str().map(|h| format!("**{h}** · ")).unwrap_or_default();
                let number = if questions.len() > 1 { format!("{}. ", i + 1) } else { String::new() };
                text.push_str(&format!("\n\n{number}{head}{}", str_of(q, "question")));
                for o in q["options"].as_array().into_iter().flatten() {
                    let detail = o["description"].as_str().map(|d| format!(" — {d}")).unwrap_or_default();
                    text.push_str(&format!("\n- {}{detail}", str_of(o, "label")));
                }
                if q["multiSelect"] == true {
                    text.push_str("\n_Pick any, separated by commas._");
                }
            }
            text.push_str(if questions.len() > 1 { "\n\nReply with one line per question, like `1. your answer`." } else { "\n\nReply with your answer." });
            text
        }
        Kind::Secret => {
            let fields = ask["fields"].as_array().into_iter().flatten().map(|f| str_of(f, "label")).collect::<Vec<_>>().join(", ");
            let target = &ask["target"];
            let to = match target["kind"].as_str() {
                Some("command") => format!("It goes to a command:\n\n{}", fenced(&cut(&json_words(&target["command"]), ARGUMENT_SHOWN))),
                Some("file") => format!("It goes into the file `{}`.", str_of(target, "path")),
                Some("browser") => format!("It goes into a form on {}.", str_of(target, "origin")),
                Some("figma_credential") => "It is saved as your Figma token.".into(),
                _ => String::new(),
            };
            format!(
                "I need a secret · {from}\n\n{}\n\nFields: {fields}\n\n{to}\n\nProvide it in Carbon, on this card. Never paste a secret here: Carbon won't use it. Reply **deny** to refuse.",
                str_of(ask, "purpose")
            )
        }
    }
}

fn json_words(command: &Value) -> String {
    let quoted = |word: &str| {
        let plain = !word.is_empty() && word.chars().all(|c| c.is_ascii_alphanumeric() || "-_./=:,@%+".contains(c));
        if plain { word.to_owned() } else { format!("'{}'", word.replace('\'', r"'\''")) }
    };
    command.as_array().into_iter().flatten().filter_map(Value::as_str).map(quoted).collect::<Vec<_>>().join(" ")
}

/// An answer to a card.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Answer {
    /// One of a permission's or a plan's options, by id.
    Option(String),
    /// A question card's answers, keyed by each question's text.
    Questions(HashMap<String, String>),
    /// Refuse a secret request.
    DenySecret,
}

/// What became of an answer.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", tag = "outcome")]
pub(crate) enum Answered {
    Sent,
    /// Answered before, here or in Carbon.
    Already { how: String },
    /// The ask closed before the answer reached it.
    Closed,
}

/// Where an answer is delivered. The real one is the session manager; tests record.
#[async_trait]
pub(crate) trait Resolve: Send + Sync {
    async fn permission(&self, session: &str, request: &str, option: &str) -> Result<()>;
    async fn questions(&self, session: &str, request: &str, answers: HashMap<String, String>) -> Result<()>;
    async fn deny_secret(&self, session: &str, id: &str) -> Result<()>;
}

/// The answer reaches the session the way the app's own card sends it.
pub(crate) struct Sessions;

#[async_trait]
impl Resolve for Sessions {
    async fn permission(&self, session: &str, request: &str, option: &str) -> Result<()> {
        crate::session::manager().respond_permission(session, request, option, &sink()?).await
    }
    async fn questions(&self, session: &str, request: &str, answers: HashMap<String, String>) -> Result<()> {
        crate::session::manager().answer_questions(session, request, answers, &sink()?).await
    }
    async fn deny_secret(&self, session: &str, id: &str) -> Result<()> {
        crate::secrets::deny(session, id, &sink()?).map_err(anyhow::Error::msg)
    }
}

fn sink() -> Result<crate::sink::Sink> {
    Ok(super::service()?.sink.clone())
}

/// Every error a session gives once its ask has closed: answered elsewhere, or
/// its child gone. The frontend's `CLOSED` in askClaims.ts lists the same.
fn closed(error: &anyhow::Error) -> bool {
    let text = format!("{error:#}");
    [
        "no running session ",
        "no pending permission request ",
        "no pending Codex question ",
        "This question was dismissed.",
        "session no longer exists",
        "that pi session is no longer running",
        "pi's stdin is closed",
        "pi's stdin writer has stopped",
        "the agent connection is closed",
        "the agent's input pipe is closed",
        "Broken pipe (os error 32)",
        "This hand-off is unavailable.",
        "This hand-off has already been answered.",
    ]
    .iter()
    .any(|p| text.starts_with(p))
}

/// Answers the card posted as `message`, once, whichever side answers first.
/// The claim is taken before the session is told, so a second answer — a
/// reply racing a click — sends nothing. A real failure gives the claim back.
pub(crate) async fn answer(board: &dyn Board, message: &str, answer: Answer, resolve: &dyn Resolve) -> Result<Answered> {
    let card = {
        let mut cards = cards();
        let Some(card) = cards.iter_mut().find(|c| c.message == message) else { bail!("This card is no longer open.") };
        match &card.state {
            State::Done { outcome } => return Ok(Answered::Already { how: outcome.clone() }),
            State::Answering => return Ok(Answered::Already { how: "An answer is on its way".into() }),
            State::Open => {}
        }
        match (&answer, card.kind) {
            (Answer::Option(id), Kind::Permission | Kind::Plan) if options(&card.ask).iter().any(|o| o["id"] == id.as_str()) => {}
            (Answer::Questions(_), Kind::Question) | (Answer::DenySecret, Kind::Secret) => {}
            _ => bail!("That answer doesn't fit this card."),
        }
        card.state = State::Answering;
        card.on_board = true;
        if let Answer::Questions(answers) = &answer {
            let asked = card.ask["questions"].as_array().cloned().unwrap_or_default();
            let given: Vec<&str> = asked.iter().filter_map(|q| answers.get(str_of(q, "question")).map(String::as_str)).collect();
            card.given = (!given.is_empty()).then(|| given.join(" · "));
        }
        card.clone()
    };
    let sent = match answer {
        Answer::Option(id) => resolve.permission(&card.session, &card.request, &id).await,
        Answer::Questions(answers) => resolve.questions(&card.session, &card.request, answers).await,
        Answer::DenySecret => resolve.deny_secret(&card.session, &card.request).await,
    };
    match sent {
        Ok(()) => Ok(Answered::Sent),
        Err(e) if closed(&e) => {
            if let Some(c) = cards().iter_mut().find(|c| c.message == message) {
                c.state = State::Open;
            }
            settle(board, &card.session, &card.request, "No longer waiting".into()).await?;
            Ok(Answered::Closed)
        }
        Err(e) => {
            if let Some(c) = cards().iter_mut().find(|c| c.message == message) {
                c.state = State::Open;
                c.on_board = false;
                c.given = None;
            }
            Err(e)
        }
    }
}

/// Whether `id` is a card's root, so its thread's replies are answers, never prompts.
pub(super) fn is_card(id: &str) -> bool {
    cards().iter().any(|c| c.message == id)
}

/// Takes a reply in a card's thread as an answer. Only the user, as Board
/// verified them, answers: anyone else's reply is refused with a note, and the
/// card's own Atom or Carbon's notes are let be. Never delivered to the Atom.
pub(super) async fn reply(board: &dyn Board, me: &Me, message: &Message, resolve: &dyn Resolve) -> Result<()> {
    let Some(card) = message.re.as_deref().and_then(|root| cards().iter().find(|c| c.message == root).cloned()) else { return Ok(()) };
    let ours = message.by.principal == me.principal && message.by.profile.as_deref().is_some_and(|p| p == PROFILE || p == card.profile);
    if ours {
        return Ok(());
    }
    let note = if !by_user(message, me) {
        let who = me.handle.as_deref().map(|h| format!("@{h}")).unwrap_or_else(|| "the user".into());
        format!("Only {who} can answer this card. Carbon sent nothing.")
    } else {
        match parse(&card, &message.text) {
            Err(hint) => hint,
            Ok(a) => match answer(board, &card.message, a, resolve).await {
                Ok(Answered::Sent) => return Ok(()),
                Ok(Answered::Already { how }) => format!("This card was already answered ({how}). Carbon sent nothing."),
                Ok(Answered::Closed) => "This card is no longer waiting. Carbon sent nothing.".into(),
                Err(e) => format!("Carbon couldn't send that answer: {e:#}"),
            },
        }
    };
    board.reply(&message.id, &note, &format!("carbon-ask-note-{}", message.id)).await?;
    Ok(())
}

const ALLOW: [&str; 9] = ["allow", "yes", "y", "ok", "okay", "approve", "approved", "lgtm", "go"];
const DENY: [&str; 6] = ["deny", "no", "n", "reject", "refuse", "cancel"];

/// A reply as typed, without the decoration Markdown or a chat adds.
fn plain(text: &str) -> String {
    text.trim().trim_matches(|c: char| matches!(c, '*' | '`' | '_' | '"' | '“' | '”' | '.' | '!' | ' ')).to_lowercase()
}

/// Reads a reply as an answer to `card`, or says how to answer it.
fn parse(card: &Card, text: &str) -> std::result::Result<Answer, String> {
    let said = plain(text);
    match card.kind {
        Kind::Permission | Kind::Plan => {
            let opts = options(&card.ask);
            let by_behavior = |b: &str| opts.iter().find(|o| o["behavior"] == b).map(|o| str_of(o, "id").to_owned());
            let picked = if let Ok(n) = said.parse::<usize>() {
                n.checked_sub(1).and_then(|i| opts.get(i)).map(|o| str_of(o, "id").to_owned())
            } else if let Some(o) = opts.iter().find(|o| plain(str_of(o, "label")) == said) {
                Some(str_of(o, "id").to_owned())
            } else if ALLOW.contains(&said.as_str()) {
                by_behavior("allow")
            } else if DENY.contains(&said.as_str()) {
                by_behavior("deny")
            } else {
                None
            };
            picked.map(Answer::Option).ok_or_else(|| {
                "Carbon couldn't read that as an answer. Reply **allow**, **deny**, or an option's number.".into()
            })
        }
        Kind::Question => parse_questions(&card.ask, text).map(Answer::Questions),
        Kind::Secret if DENY.contains(&said.as_str()) => Ok(Answer::DenySecret),
        Kind::Secret => Err("Carbon didn't use this reply. A secret is provided only in Carbon, on this card; reply **deny** to refuse.".into()),
    }
}

fn parse_questions(ask: &Value, text: &str) -> std::result::Result<HashMap<String, String>, String> {
    let questions = ask["questions"].as_array().cloned().unwrap_or_default();
    let mut given: Vec<(usize, String)> = vec![];
    if questions.len() == 1 {
        given.push((0, text.trim().to_owned()));
    } else {
        for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
            let digits: String = line.chars().take_while(char::is_ascii_digit).collect();
            let rest = line[digits.len()..].trim_start_matches(['.', ')', ':']).trim();
            match digits.parse::<usize>().ok().and_then(|n| n.checked_sub(1)).filter(|i| *i < questions.len()) {
                Some(i) if !rest.is_empty() => given.push((i, rest.to_owned())),
                _ => return Err("Carbon couldn't read that as answers. Reply with one line per question, like `1. your answer`.".into()),
            }
        }
    }
    let mut answers = HashMap::new();
    for (i, said) in given {
        let q = &questions[i];
        let labels: Vec<&str> = q["options"].as_array().into_iter().flatten().filter_map(|o| o["label"].as_str()).collect();
        let pick = |part: &str| labels.iter().find(|l| plain(l) == plain(part)).map(|l| l.to_string());
        let free = q["freeText"] != false;
        let answer = if q["multiSelect"] == true {
            let parts: Vec<String> = said.split(',').map(str::trim).filter(|p| !p.is_empty()).map(|p| pick(p).or_else(|| free.then(|| p.to_owned()))).collect::<Option<_>>().unwrap_or_default();
            (!parts.is_empty()).then(|| parts.join(", "))
        } else {
            pick(&said).or_else(|| free.then_some(said.clone()))
        };
        let Some(answer) = answer.filter(|a| !a.is_empty()) else {
            return Err(format!("Carbon couldn't read that as an answer. Pick one of: {}.", labels.join(", ")));
        };
        answers.insert(str_of(q, "question").to_owned(), answer);
    }
    Ok(answers)
}

/// What the app draws for a card in a Board post: enough to answer it with
/// the same controls the session's own card uses. Nothing once it is done.
pub(crate) fn view(message: &str) -> Option<Value> {
    let cards = cards();
    let card = cards.iter().find(|c| c.message == message)?;
    let state = match &card.state {
        State::Open => json!({ "state": "open" }),
        State::Answering => json!({ "state": "answering" }),
        State::Done { outcome } => json!({ "state": "done", "outcome": outcome }),
    };
    Some(json!({
        "kind": card.kind,
        "sessionId": card.session,
        "requestId": card.request,
        "task": card.task,
        "ask": card.ask,
        "status": state,
    }))
}

/// Answers a card from the app's Board view, which writes as the user.
pub(crate) async fn board_answer_ask(id: String, option_id: Option<String>, answers: Option<HashMap<String, String>>, deny_secret: Option<bool>) -> Result<Answered> {
    let board = super::board::backend().ok_or_else(|| anyhow::anyhow!("Carbon Board is off."))?;
    let given = match (option_id, answers, deny_secret) {
        (Some(id), None, _) => Answer::Option(id),
        (None, Some(answers), _) => Answer::Questions(answers),
        (None, None, Some(true)) => Answer::DenySecret,
        _ => bail!("Give one answer."),
    };
    answer(board.as_ref(), &id, given, &Sessions).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use crate::board::{
        access::Principal,
        scratch::{self, Scratch},
        engine::Caller,
    };

    const ON: &str = super::super::board::ON;

    /// Records every answer the session would have been sent.
    #[derive(Default)]
    struct Recorder(Mutex<Vec<String>>);

    #[async_trait]
    impl Resolve for Recorder {
        async fn permission(&self, session: &str, request: &str, option: &str) -> Result<()> {
            self.0.lock().unwrap().push(format!("{session}/{request}: {option}"));
            Ok(())
        }
        async fn questions(&self, session: &str, request: &str, answers: HashMap<String, String>) -> Result<()> {
            let mut answers: Vec<_> = answers.into_iter().map(|(q, a)| format!("{q}={a}")).collect();
            answers.sort();
            self.0.lock().unwrap().push(format!("{session}/{request}: {}", answers.join("; ")));
            Ok(())
        }
        async fn deny_secret(&self, session: &str, id: &str) -> Result<()> {
            self.0.lock().unwrap().push(format!("{session}/{id}: deny"));
            Ok(())
        }
    }

    impl Recorder {
        fn sent(&self) -> Vec<String> {
            self.0.lock().unwrap().clone()
        }
    }

    fn me() -> Me {
        Me { principal: scratch::owner().id, handle: Some("ada".into()) }
    }

    /// Buildie, whose private channel exists on the scratch board, and a
    /// session id no other test shares, since the cards are process-wide.
    /// Every scratch board numbers its messages from 1, and the cards are
    /// process-wide, so these tests take turns and start from none.
    static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    async fn turn() -> tokio::sync::MutexGuard<'static, ()> {
        let guard = TURN.lock().await;
        cards().clear();
        guard
    }

    async fn buildie(s: &Scratch) -> (Vec<Subject>, String) {
        let mut atom = Subject::test(&uuid::Uuid::now_v7().to_string(), "Buildie");
        let channel = format!("atoms/buildie-{}", &atom.id[atom.id.len() - 8..]);
        s.board.create_private_channel(&channel).await.unwrap();
        atom.board.channel = Some(channel);
        atom.board.on = Some(ON.into());
        let session = atom.session_id.clone();
        (vec![atom], session)
    }

    fn task_of(atom: &str) -> Origin {
        Origin { parent: Some(atom.into()), title: "Fix login".into(), archived: false }
    }

    fn permission(session: &str, request: &str) -> Value {
        json!({ "sessionId": session, "payload": {
            "type": "permission_requested", "requestId": request, "toolUseId": "t1", "toolName": "Bash",
            "description": "Run the tests", "input": { "command": "npm test" },
            "options": [
                { "id": "once", "label": "Allow once", "kind": "once", "behavior": "allow" },
                { "id": "always", "label": "Always allow npm test", "kind": "always_rule", "behavior": "allow" },
                { "id": "deny", "label": "Deny", "kind": "deny", "behavior": "deny" },
            ],
        } })
    }

    fn decided(session: &str, request: &str, label: &str, behavior: &str) -> Value {
        json!({ "sessionId": session, "payload": {
            "type": "permission_decided", "requestId": request, "toolUseId": "t1", "behavior": behavior, "label": label,
        } })
    }

    async fn root(s: &Scratch, session: &str, request: &str) -> Option<Message> {
        let id = cards().iter().find(|c| c.session == session && c.request == request)?.message.clone();
        Some(s.board.thread(&id).await.unwrap().message)
    }

    /// The user replying in a thread, as Board verified them.
    fn reply_as(s: &Scratch, caller: &Caller, re: &str, text: &str) -> Message {
        let answer = s.engine.post(caller, &json!({ "re": re, "text": text })).unwrap();
        serde_json::from_value(answer["message"].clone()).unwrap()
    }

    async fn notes(s: &Scratch, root: &str) -> Vec<String> {
        s.board.thread(root).await.unwrap().replies.into_iter().filter(|m| m.by.profile.as_deref() == Some(PROFILE)).map(|m| m.text).collect()
    }

    #[tokio::test]
    async fn a_tasks_permission_card_answered_in_carbon_updates_the_channel() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let task = format!("task-{}", uuid::Uuid::now_v7());
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let mut live = Liveness::default();
        note(&ctx, &mut live, "agent_event", &permission(&task, "r1"), Some(task_of(&atom))).await.unwrap();
        let card = root(&s, &task, "r1").await.expect("the card was posted");
        assert_eq!(card.channel, subjects[0].board.channel.clone().unwrap());
        assert_eq!(card.by.profile.as_deref(), Some(profile(&subjects[0], Some(ON)).as_str()));
        assert!(card.text.contains("From the task “Fix login”") && card.text.contains("npm test") && card.text.contains("2. Always allow npm test"));
        assert_eq!(view(&card.id).unwrap()["status"]["state"], "open");

        // Answered in the app: the decision comes back as an event, and the channel's card says so.
        note(&ctx, &mut live, "agent_event", &decided(&task, "r1", "Allow once", "allow"), None).await.unwrap();
        let after = s.board.thread(&card.id).await.unwrap().message;
        assert!(after.text.ends_with("**Answered: Allow once, in Carbon.**"), "{}", after.text);
        assert_eq!(view(&card.id).unwrap()["status"]["state"], "done");

        // A late reply on Board sends nothing, and says why.
        let resolve = Recorder::default();
        let late = reply_as(&s, &s.user(), &card.id, "deny");
        reply(&s.board, &me(), &late, &resolve).await.unwrap();
        assert!(resolve.sent().is_empty());
        assert!(notes(&s, &card.id).await[0].contains("already answered"));
    }

    #[tokio::test]
    async fn a_reply_by_the_user_answers_once_and_the_card_says_where() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let mut live = Liveness::default();
        // The Atom's own chat asks.
        note(&ctx, &mut live, "agent_event", &permission(&atom, "r1"), None).await.unwrap();
        let card = root(&s, &atom, "r1").await.unwrap();
        assert!(card.text.contains("In my chat"));

        let resolve = Recorder::default();
        let yes = reply_as(&s, &s.user(), &card.id, "**Always allow npm test**");
        reply(&s.board, &me(), &yes, &resolve).await.unwrap();
        assert_eq!(resolve.sent(), vec![format!("{atom}/r1: always")]);
        // A second answer while the first travels, from either side, sends nothing.
        let again = reply_as(&s, &s.user(), &card.id, "1");
        reply(&s.board, &me(), &again, &resolve).await.unwrap();
        assert_eq!(answer(&s.board, &card.id, Answer::Option("deny".into()), &resolve).await.unwrap(), Answered::Already { how: "An answer is on its way".into() });
        assert_eq!(resolve.sent().len(), 1);

        // The session's decision retires the app's card and closes this one as answered here.
        note(&ctx, &mut live, "agent_event", &decided(&atom, "r1", "Always allow npm test", "allow"), None).await.unwrap();
        let after = s.board.thread(&card.id).await.unwrap().message;
        assert!(after.text.ends_with("**Answered: Always allow npm test, on Board.**"), "{}", after.text);
    }

    #[tokio::test]
    async fn a_reply_by_anyone_but_the_user_is_refused() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        note(&ctx, &mut Liveness::default(), "agent_event", &permission(&atom, "r1"), None).await.unwrap();
        let card = root(&s, &atom, "r1").await.unwrap();
        let resolve = Recorder::default();

        // Grace is let in after the card went up; her "allow" is not the user's.
        let grace = Principal::guest("Grace").unwrap();
        s.engine.issue(grace.clone(), "Grace").unwrap();
        let spec = json!({ "principals": [{ "kind": "user", "userId": "guest-grace" }], "can": { card.channel.clone(): ["read", "post"] } });
        s.engine.create_grants(&s.user(), &[spec]).unwrap();
        let hers = reply_as(&s, &Caller::new(grace, None), &card.id, "allow");
        reply(&s.board, &me(), &hers, &resolve).await.unwrap();
        // Nor is an agent writing as the user under a profile of its own.
        let agent = reply_as(&s, &Caller::new(scratch::owner(), Some("claude".into())), &card.id, "allow");
        reply(&s.board, &me(), &agent, &resolve).await.unwrap();
        assert!(resolve.sent().is_empty());
        let refused = notes(&s, &card.id).await;
        assert_eq!(refused.len(), 2);
        assert!(refused.iter().all(|n| n.starts_with("Only @ada can answer")));
        assert_eq!(view(&card.id).unwrap()["status"]["state"], "open");
        // Carbon's own notes and the Atom's own replies are let be.
        let own = reply_as(&s, &Caller::new(scratch::owner(), Some(card.by.profile.clone().unwrap())), &card.id, "on it");
        reply(&s.board, &me(), &own, &resolve).await.unwrap();
        assert_eq!(notes(&s, &card.id).await.len(), 2);
    }

    #[tokio::test]
    async fn a_shared_channel_gets_no_card() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let channel = subjects[0].board.channel.clone().unwrap();
        s.engine.issue(Principal::guest("Grace").unwrap(), "Grace").unwrap();
        let spec = json!({ "principals": [{ "kind": "user", "userId": "guest-grace" }], "can": { channel.clone(): ["read"] } });
        s.engine.create_grants(&s.user(), &[spec]).unwrap();
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let task = format!("task-{}", uuid::Uuid::now_v7());
        note(&ctx, &mut Liveness::default(), "agent_event", &permission(&task, "r1"), Some(task_of(&atom))).await.unwrap();
        assert!(root(&s, &task, "r1").await.is_none());
        assert!(s.board.threads(&channel, 10).await.unwrap()["threads"].as_array().is_none_or(|t| t.is_empty()));
        // A grandchild's ask stays with the task that started it, as in the app (#273).
        let grandchild = format!("grandchild-{}", uuid::Uuid::now_v7());
        note(&ctx, &mut Liveness::default(), "agent_event", &permission(&grandchild, "r1"), Some(task_of(&task))).await.unwrap();
        assert!(root(&s, &grandchild, "r1").await.is_none());
    }

    #[tokio::test]
    async fn questions_and_plans_are_answered_by_reply() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let mut live = Liveness::default();
        let questions = json!({ "sessionId": atom, "payload": { "type": "questions_asked", "requestId": "q1", "toolUseId": "t2", "questions": [
            { "question": "Which database?", "header": "Database", "multiSelect": false, "freeText": true,
              "options": [{ "label": "Postgres" }, { "label": "SQLite" }] },
            { "question": "Which checks?", "header": "Checks", "multiSelect": true, "freeText": false,
              "options": [{ "label": "Lint" }, { "label": "Types" }] },
        ] } });
        note(&ctx, &mut live, "agent_event", &questions, None).await.unwrap();
        let card = root(&s, &atom, "q1").await.unwrap();
        let resolve = Recorder::default();
        let bad = reply_as(&s, &s.user(), &card.id, "1. postgres\n2. Lint, Docs");
        reply(&s.board, &me(), &bad, &resolve).await.unwrap();
        assert!(resolve.sent().is_empty() && notes(&s, &card.id).await[0].contains("Pick one of: Lint, Types"));
        let good = reply_as(&s, &s.user(), &card.id, "1. postgres\n2) lint, TYPES");
        reply(&s.board, &me(), &good, &resolve).await.unwrap();
        assert_eq!(resolve.sent(), vec![format!("{atom}/q1: Which checks?=Lint, Types; Which database?=Postgres")]);
        let decided = json!({ "sessionId": atom, "payload": { "type": "permission_decided", "requestId": "q1", "label": "Answered", "automatic": false } });
        note(&ctx, &mut live, "agent_event", &decided, None).await.unwrap();
        let after = s.board.thread(&card.id).await.unwrap().message;
        assert!(after.text.ends_with("**Answered: Postgres · Lint, Types, on Board.**"), "{}", after.text);

        let plan = json!({ "sessionId": atom, "payload": { "type": "permission_requested", "requestId": "p1", "toolUseId": "t3",
            "toolName": "ExitPlanMode", "input": { "plan": "1. Add the table\n2. Migrate" },
            "options": [{ "id": "yes", "label": "Approve", "kind": "once", "behavior": "allow" }, { "id": "no", "label": "Keep planning", "kind": "deny", "behavior": "deny" }] } });
        note(&ctx, &mut live, "agent_event", &plan, None).await.unwrap();
        let card = root(&s, &atom, "p1").await.unwrap();
        assert!(card.text.starts_with("Plan to approve") && card.text.contains("2. Migrate"));
        assert_eq!(view(&card.id).unwrap()["kind"], "plan");
        let ok = reply_as(&s, &s.user(), &card.id, "Approve.");
        reply(&s.board, &me(), &ok, &resolve).await.unwrap();
        assert_eq!(resolve.sent().last().unwrap(), &format!("{atom}/p1: yes"));
    }

    #[tokio::test]
    async fn a_turn_that_ends_takes_its_card_away() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let mut live = Liveness::default();
        note(&ctx, &mut live, "session_status", &json!({ "sessionId": atom, "status": "in_progress" }), None).await.unwrap();
        note(&ctx, &mut live, "agent_event", &permission(&atom, "r1"), None).await.unwrap();
        note(&ctx, &mut live, "session_status", &json!({ "sessionId": atom, "status": "completed" }), None).await.unwrap();
        let card = root(&s, &atom, "r1").await.unwrap();
        assert!(card.text.ends_with("**No longer waiting, in Carbon.**"), "{}", card.text);
    }

    /// The whole secret flow behind a channel card: the value goes through
    /// Carbon's own hand-off, and nothing of it reaches Board's log, the card
    /// or what the app is sent to draw it.
    #[tokio::test]
    async fn a_secret_never_reaches_the_board() {
        let _turn = turn().await;
        let s = scratch::open();
        let (subjects, atom) = buildie(&s).await;
        let ctx = Ctx { board: &s.board, subjects: &subjects, on: ON };
        let mut live = Liveness::default();
        let events: Arc<Mutex<Vec<Value>>> = Arc::default();
        let seen = events.clone();
        let sink = crate::sink::Sink::new(move |event, value| {
            if event == "secret_requests_changed" {
                seen.lock().unwrap().push(value);
            }
        });
        let task = format!("task-{}", uuid::Uuid::now_v7());
        let id = crate::secrets::test_request(&task);
        let pending = json!({ "sessionId": task, "requests": crate::secrets::for_session(&task, true) });
        note(&ctx, &mut live, "secret_requests_changed", &pending, Some(task_of(&atom))).await.unwrap();
        let card = root(&s, &task, &id).await.unwrap();
        assert!(card.text.contains("I need a secret") && card.text.contains("Fields: Token"));
        assert!(card.text.contains("It goes to a command:\n\n```\n/usr/bin/true\n```"), "{}", card.text);

        // Pasted as a reply, a value is never used.
        let resolve = Recorder::default();
        let pasted = reply_as(&s, &s.user(), &card.id, "sk-pasted-not-used");
        reply(&s.board, &me(), &pasted, &resolve).await.unwrap();
        assert!(resolve.sent().is_empty() && notes(&s, &card.id).await[0].contains("only in Carbon"));

        // Provided through the hand-off, as the channel card's form sends it.
        let value = "synthetic-board-secret-4821";
        crate::secrets::answer(&task, &id, HashMap::from([("TOKEN".into(), value.into())]), false, true, &sink).await.unwrap();
        for _ in 0..100 {
            if crate::secrets::for_session(&task, true).iter().all(|r| r.state != "running") {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        let changes = events.lock().unwrap().clone();
        assert!(!changes.is_empty());
        for change in changes {
            note(&ctx, &mut live, "secret_requests_changed", &change, None).await.unwrap();
        }
        let after = s.board.thread(&card.id).await.unwrap().message;
        assert!(after.text.ends_with("**Provided.**"), "{}", after.text);
        let log = std::fs::read_to_string(s.dir.join("log.jsonl")).unwrap();
        assert!(log.contains("I need a secret") && !log.contains(value));
        assert!(!view(&card.id).unwrap().to_string().contains(value));
    }

    #[test]
    fn a_secret_cards_command_keeps_its_quoting() {
        let words = json!(["sh", "-c", "test -n \"$T\" && echo it's here"]);
        assert_eq!(json_words(&words), r#"sh -c 'test -n "$T" && echo it'\''s here'"#);
    }

    #[test]
    fn replies_read_as_the_answer_they_name() {
        let card = Card {
            message: "1".into(), profile: "buildie".into(), session: "s".into(), request: "r".into(), kind: Kind::Permission,
            task: None, text: String::new(), ask: permission("s", "r")["payload"].clone(), state: State::Open, on_board: false, given: None,
        };
        assert_eq!(parse(&card, "Allow!"), Ok(Answer::Option("once".into())));
        assert_eq!(parse(&card, "`no`"), Ok(Answer::Option("deny".into())));
        assert_eq!(parse(&card, "2"), Ok(Answer::Option("always".into())));
        assert_eq!(parse(&card, "always allow NPM TEST"), Ok(Answer::Option("always".into())));
        assert!(parse(&card, "4").is_err() && parse(&card, "maybe later").is_err());
        let secret = Card { kind: Kind::Secret, ..card };
        assert_eq!(parse(&secret, "Deny"), Ok(Answer::DenySecret));
        assert!(parse(&secret, "allow").is_err());
    }
}
