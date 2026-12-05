//! The server owns the clock. A cursor and its reserved session ID reach disk in one rename.
use crate::{
    events::{AgentEvent, AgentEventPayload, ApprovalPolicy, TurnStatus},
    harness::Harness,
    models::ModelId,
    orchestration, session,
    sink::Sink,
    store, Fail,
};
use anyhow::{anyhow, bail, ensure, Context, Result};
use chrono::{DateTime, Datelike, NaiveDate, NaiveTime, TimeZone, Timelike, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Duration,
};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::{mpsc, Mutex};
use uuid::Uuid;

type Instant = DateTime<Utc>;

/// Every run opens a session, so a tighter interval mostly fills the sidebar.
const MIN_INTERVAL: u32 = 5;
const MAX_INTERVAL: u32 = 12 * 60;
/// A 5-minute interval claims 288 runs a day, and every claim rewrites this
/// file whole and the page draws every run.
const KEPT_RUNS: usize = 100;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Frequency {
    Once,
    Daily,
    Weekdays,
    Weekly,
    Interval,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub(crate) struct Schedule {
    frequency: Frequency,
    timezone: String,
    time: NaiveTime,
    date: Option<NaiveDate>,
    weekday: Option<u32>,
    /// Minutes between runs for `Interval`. Slots restart from `time` each local
    /// day, so a step that does not divide a day never drifts across days.
    #[serde(default)]
    every: Option<u32>,
}

impl Schedule {
    pub(crate) fn next(&self, after: Instant) -> Result<Option<Instant>> {
        let tz: Tz = self
            .timezone
            .parse()
            .map_err(|_| anyhow!("Choose an IANA timezone."))?;
        let at_time = |date: NaiveDate, time: NaiveTime| {
            tz.from_local_datetime(&date.and_time(time))
                .earliest()
                .map(|t| t.to_utc())
        };
        let at = |date: NaiveDate| at_time(date, self.time);
        if self.frequency == Frequency::Interval {
            let every = self
                .every
                .filter(|m| (MIN_INTERVAL..=MAX_INTERVAL).contains(m))
                .context("Choose an interval from 5 minutes to 12 hours.")?;
            let step = every * 60;
            let first = self.time.num_seconds_from_midnight() % step;
            let mut date = after.with_timezone(&tz).date_naive();
            for _ in 0..3 {
                for second in (first..86_400).step_by(step as usize) {
                    let time = NaiveTime::from_num_seconds_from_midnight_opt(second, 0)
                        .context("Time is out of range.")?;
                    if let Some(time) = at_time(date, time).filter(|time| *time > after) {
                        return Ok(Some(time));
                    }
                }
                date = date.succ_opt().context("Date is out of range.")?;
            }
            bail!("Could not find the next occurrence.");
        }
        if self.frequency == Frequency::Once {
            let time = at(self.date.context("Choose a date.")?)
                .context("This time does not exist in this timezone on that date.")?;
            return Ok((time > after).then_some(time));
        }
        if self.frequency == Frequency::Weekly {
            ensure!(self.weekday.is_some_and(|d| d < 7), "Choose a weekday.");
        }
        let mut date = after.with_timezone(&tz).date_naive();
        // Two weeks include the next weekly occurrence even if this week's time is in a DST gap.
        for _ in 0..15 {
            let day = date.weekday().num_days_from_monday();
            let matches = match self.frequency {
                Frequency::Daily => true,
                Frequency::Weekdays => day < 5,
                Frequency::Weekly => Some(day) == self.weekday,
                Frequency::Once | Frequency::Interval => unreachable!(),
            };
            if matches {
                if let Some(time) = at(date).filter(|time| *time > after) {
                    return Ok(Some(time));
                }
            }
            date = date.succ_opt().context("Date is out of range.")?;
        }
        bail!("Could not find the next occurrence.")
    }

    /// The editor and the scheduler resolve local wall time with the same rules.
    pub(crate) fn preview(&self, after: Instant) -> Result<Instant> {
        self.next(after)?.context("Choose a time in the future.")
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Spec {
    name: String,
    prompt: String,
    project: String,
    harness: Harness,
    model: ModelId,
    schedule: Schedule,
    /// Saved before stances existed, an automation keeps asking for every action.
    #[serde(default = "manual")]
    stance: ApprovalPolicy,
}

fn manual() -> ApprovalPolicy {
    ApprovalPolicy::Manual
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Automation {
    id: String,
    spec: Spec,
    enabled: bool,
    next_run: Option<Instant>,
}

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Status {
    Running,
    NeedsApproval,
    Succeeded,
    Failed,
    Skipped,
    Interrupted,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    id: String,
    automation_id: String,
    at: Instant,
    scheduled_for: Option<Instant>,
    session_id: Option<String>,
    status: Status,
    detail: Option<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(crate) struct State {
    automations: Vec<Automation>,
    runs: Vec<Run>,
}

type Job = (Spec, String);

enum Trigger {
    Manual,
    ResumeExpired,
    Timer { available_since: Instant },
}

impl State {
    fn automation(&mut self, id: &str) -> Result<&mut Automation> {
        self.automations
            .iter_mut()
            .find(|a| a.id == id)
            .context("Automation no longer exists.")
    }

    fn save(&mut self, id: Option<String>, spec: Spec, now: Instant) -> Result<String> {
        ensure!(
            !spec.name.trim().is_empty() && !spec.prompt.trim().is_empty(),
            "Enter a name and a prompt."
        );
        ensure!(
            spec.harness.controls().modes.contains(&spec.stance),
            "This agent can't run under that stance."
        );
        if let Some(id) = id {
            let a = self.automation(&id)?;
            if a.spec.schedule != spec.schedule {
                a.next_run = Some(spec.schedule.preview(now)?);
            }
            a.spec = spec;
            return Ok(id);
        }
        let id = Uuid::now_v7().to_string();
        let next_run = Some(spec.schedule.preview(now)?);
        self.automations.push(Automation {
            id: id.clone(),
            spec,
            enabled: true,
            next_run,
        });
        Ok(id)
    }

    fn enable(&mut self, id: &str, enabled: bool, now: Instant) -> Result<()> {
        let a = self.automation(id)?;
        let resuming = enabled && !a.enabled;
        a.enabled = enabled;
        if resuming {
            if a.spec.schedule.frequency == Frequency::Once {
                if a.next_run.is_some_and(|due| due <= now) {
                    self.claim(id, now, Trigger::ResumeExpired)?;
                }
            } else {
                a.next_run = a.spec.schedule.next(now)?;
            }
        }
        Ok(())
    }

    fn claim(&mut self, id: &str, now: Instant, trigger: Trigger) -> Result<Option<Job>> {
        let busy = self
            .runs
            .iter()
            .any(|r| r.automation_id == id && r.status == Status::Running);
        let a = self
            .automations
            .iter_mut()
            .find(|a| a.id == id)
            .context("Automation no longer exists.")?;
        let mut reason = None;
        let mut occurrence = None;
        if !matches!(trigger, Trigger::Manual) {
            let Some(due) = a.next_run.filter(|d| a.enabled && *d <= now) else {
                return Ok(None);
            };
            occurrence = Some(due);
            a.next_run = a.spec.schedule.next(now)?;
            // A clock correction followed by resume or edit can point the cursor back at a consumed instant.
            if self
                .runs
                .iter()
                .any(|r| r.automation_id == id && r.scheduled_for == Some(due))
            {
                return Ok(None);
            }
            reason = match trigger {
                Trigger::ResumeExpired => Some("The schedule was paused at this time."),
                Trigger::Timer { available_since }
                    if due < available_since && a.spec.schedule.frequency != Frequency::Once =>
                {
                    Some("Missed while the scheduler was unavailable.")
                }
                _ if busy => Some("The previous run was still active."),
                _ => None,
            };
        } else {
            ensure!(!busy, "This automation already has an active run.");
        }
        let job = reason
            .is_none()
            .then(|| (a.spec.clone(), Uuid::now_v7().to_string()));
        self.runs.push(Run {
            id: Uuid::now_v7().to_string(),
            automation_id: id.into(),
            at: now,
            scheduled_for: occurrence,
            session_id: job.as_ref().map(|(_, session)| session.clone()),
            status: if reason.is_some() {
                Status::Skipped
            } else {
                Status::Running
            },
            detail: reason.map(str::to_owned),
        });
        self.prune(id);
        Ok(job)
    }

    /// Drops this automation's oldest finished runs past `KEPT_RUNS`. A running
    /// one is never dropped, since its completion still has to find it.
    fn prune(&mut self, id: &str) {
        let finished = self
            .runs
            .iter()
            .filter(|r| r.automation_id == id && r.status != Status::Running)
            .count();
        let mut excess = finished.saturating_sub(KEPT_RUNS);
        self.runs.retain(|r| {
            if excess == 0 || r.automation_id != id || r.status == Status::Running {
                return true;
            }
            excess -= 1;
            false
        });
    }

    fn active(&mut self, session: &str) -> Option<&mut Run> {
        self.runs
            .iter_mut()
            .rev()
            .find(|r| r.status == Status::Running && r.session_id.as_deref() == Some(session))
    }
}

struct Service {
    path: PathBuf,
    state: Mutex<State>,
    completions: mpsc::UnboundedSender<(String, Status, Option<String>)>,
}
static SERVICE: OnceLock<Service> = OnceLock::new();

fn service() -> Result<&'static Service> {
    SERVICE
        .get()
        .context("Automations could not start. Check the Carbon server log.")
}

impl Service {
    /// Failure leaves both the in-memory cursor and the caller's right to dispatch unchanged.
    async fn update<T>(&self, edit: impl FnOnce(&mut State) -> Result<T>) -> Result<T> {
        let mut state = self.state.lock().await;
        let mut changed = state.clone();
        let result = edit(&mut changed)?;
        persist(&self.path, &changed)?;
        *state = changed;
        Ok(result)
    }

    async fn finish(&self, session: &str, status: Status, detail: Option<String>) -> Result<()> {
        if self.state.lock().await.active(session).is_none() {
            return Ok(());
        }
        let detail = if status == Status::Succeeded && detail.is_none() {
            first_turn(session).await.ok().and_then(|(_, text)| text)
        } else {
            detail
        };
        self.update(|s| {
            if let Some(run) = s.active(session) {
                run.status = status;
                run.detail = detail;
            }
            Ok(())
        })
        .await
    }
}

fn persist(path: &Path, state: &State) -> Result<()> {
    store::write_private_atomic(path, &serde_json::to_vec(state)?)?;
    std::fs::File::open(path.parent().context("Missing automations directory")?)?.sync_all()?;
    Ok(())
}

fn outcome(event: &AgentEvent) -> Option<(Status, Option<String>)> {
    if event.subagent.is_some() {
        return None;
    }
    let AgentEventPayload::TurnCompleted {
        status,
        stop_reason,
        final_text,
        ..
    } = &event.payload
    else {
        return None;
    };
    let status = if stop_reason
        .as_deref()
        .is_some_and(orchestration::tasks::interrupted)
    {
        Status::Interrupted
    } else if *status == TurnStatus::Success {
        Status::Succeeded
    } else {
        Status::Failed
    };
    let detail = final_text
        .as_deref()
        .filter(|t| !t.trim().is_empty())
        .or(match status {
            Status::Failed => Some("Turn failed"),
            Status::Interrupted => Some("Turn interrupted"),
            _ => None,
        })
        .map(|text| text.chars().take(500).collect());
    Some((status, detail))
}

/// Capture terminal events even with every window closed.
pub(crate) fn observe(event: &str, payload: &serde_json::Value) {
    if event != "agent_event" || payload["payload"]["type"] != "turn_completed" {
        return;
    }
    let Some(service) = SERVICE.get() else { return };
    if let Ok(event) = serde_json::from_value::<AgentEvent>(payload.clone()) {
        if let Some((status, detail)) = outcome(&event) {
            let _ = service.completions.send((event.session_id, status, detail));
        }
    }
}

/// A later conversation in this session must never replace the scheduled prompt's result.
async fn first_turn(session: &str) -> Result<(Option<Status>, Option<String>)> {
    let path = store::get_session_path(session).await?;
    let file = match tokio::fs::File::open(path).await {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((None, None)),
        Err(e) => return Err(e.into()),
    };
    let mut lines = BufReader::new(file).lines();
    let mut last_text = None;
    while let Some(line) = lines.next_line().await? {
        let event: AgentEvent = serde_json::from_str(&line)?;
        if event.subagent.is_some() {
            continue;
        }
        if let Some((status, detail)) = outcome(&event) {
            return Ok((Some(status), detail.or(last_text)));
        }
        if let AgentEventPayload::AssistantText { text, .. } = event.payload {
            last_text = Some(text.chars().take(500).collect());
        }
    }
    Ok((None, last_text))
}

async fn recover(state: &mut State) -> Result<bool> {
    let mut dirty = false;
    for run in state
        .runs
        .iter_mut()
        .filter(|r| r.status == Status::Running)
    {
        let id = run
            .session_id
            .as_deref()
            .context("Run has no reserved session")?;
        (run.status, run.detail) = match first_turn(id).await {
            Ok((Some(status), detail)) => (status, detail),
            Ok((None, _)) => (
                Status::Interrupted,
                Some("Server stopped before the turn finished.".into()),
            ),
            Err(error) => (
                Status::Interrupted,
                Some(format!(
                    "Could not verify the turn after restart: {error:#}"
                )),
            ),
        };
        if store::get_session_index_item(id).await?.is_none() {
            run.session_id = None;
        }
        dirty = true;
    }
    Ok(dirty)
}

/// Recover claims before exposing commands or issuing a new scheduled run.
pub(crate) async fn start(home: &Path, sink: Sink) -> Result<()> {
    let path = home.join("automations.json");
    let mut state: State = store::read_json(&path).await?;
    if recover(&mut state).await? {
        persist(&path, &state)?;
    }
    let (completions, mut outcomes) = mpsc::unbounded_channel();
    SERVICE
        .set(Service {
            path,
            state: Mutex::new(state),
            completions,
        })
        .map_err(|_| anyhow!("Scheduler already started"))?;
    let service = service()?;
    tokio::spawn(async move {
        while let Some((session, status, detail)) = outcomes.recv().await {
            while let Err(e) = service.finish(&session, status, detail.clone()).await {
                eprintln!("[automation completion] {e:#}");
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    });
    let started = Utc::now();
    tokio::spawn(async move {
        let mut previous = started;
        let mut cutoff = started;
        loop {
            let now = Utc::now();
            if now.signed_duration_since(previous).num_seconds() > 5 {
                cutoff = now;
            }
            let due: Vec<_> = service
                .state
                .lock()
                .await
                .automations
                .iter()
                .filter(|a| a.enabled && a.next_run.is_some_and(|t| t <= now))
                .map(|a| a.id.clone())
                .collect();
            for id in due {
                let claim = service
                    .update(|s| {
                        s.claim(
                            &id,
                            now,
                            Trigger::Timer {
                                available_since: cutoff,
                            },
                        )
                    })
                    .await;
                match claim {
                    Ok(Some(job)) => launch(job, sink.clone()),
                    Ok(None) => {}
                    Err(e) => eprintln!("[automation claim] {e:#}"),
                }
            }
            previous = now;
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    });
    Ok(())
}

async fn attached(project: &str) -> Result<()> {
    ensure!(
        crate::projects::list_projects()
            .await?
            .iter()
            .any(|p| p.path == project),
        "Project is no longer attached."
    );
    ensure!(
        Path::new(project).is_dir(),
        "Project folder is unavailable."
    );
    Ok(())
}

async fn dispatch(spec: Spec, session_id: &str, sink: &Sink) -> Result<()> {
    attached(&spec.project).await?;
    ensure!(
        spec.harness.controls().modes.contains(&spec.stance),
        "Agent no longer supports this automation's stance."
    );
    let model = if spec.model.is_unset() {
        if spec.harness == Harness::Codex {
            crate::harness::codex::models::default_model().await
        } else {
            crate::models::default_model_for(spec.harness).unwrap_or_default()
        }
    } else {
        spec.model
    };
    let outcome = session::manager()
        .send_automation(
            session_id,
            &spec.prompt,
            &spec.project,
            &spec.name,
            spec.harness,
            model,
            spec.stance,
            sink,
        )
        .await?;
    if let Some(snapshot) = outcome.snapshot {
        sink.emit(orchestration::SESSION_CREATED, &snapshot.index_item)?;
    }
    Ok(())
}

fn launch((spec, session): Job, sink: Sink) {
    tokio::spawn(async move {
        if let Err(error) = dispatch(spec, &session, &sink).await {
            let service = SERVICE.get().unwrap();
            let item = store::get_session_index_item(&session).await;
            if let Ok(Some(item)) = &item {
                let _ = sink.emit(orchestration::SESSION_CREATED, item);
            }
            let missing = matches!(item, Ok(None));
            while let Err(e) = service
                .update(|s| {
                    if let Some(run) = s.active(&session) {
                        run.status = Status::Failed;
                        run.detail = Some(format!("{error:#}"));
                        if missing {
                            run.session_id = None;
                        }
                    }
                    Ok(())
                })
                .await
            {
                eprintln!("[automation dispatch record] {e:#}");
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    });
}

/// Join durable run outcomes with the same live approvals the session can answer.
pub(crate) async fn list() -> Result<State, Fail> {
    let mut view = service()?.state.lock().await.clone();
    if view.runs.is_empty() {
        return Ok(view);
    }
    let index = store::cached_index().await?;
    let sessions: std::collections::HashSet<_> =
        index.iter().map(|item| item.session_id.as_str()).collect();
    for run in &mut view.runs {
        if run
            .session_id
            .as_ref()
            .is_some_and(|id| !sessions.contains(id.as_str()))
        {
            run.session_id = None;
        }
        if run.status == Status::Running
            && run
                .session_id
                .as_deref()
                .is_some_and(|id| crate::serve::HUB.awaiting_input(id))
        {
            run.status = Status::NeedsApproval;
        }
    }
    Ok(view)
}

async fn ensure_agent_available(harness: Harness) -> Result<()> {
    ensure!(
        crate::binpath::agent_available(harness).await,
        "{} isn't installed on this machine.",
        harness.label()
    );
    Ok(())
}

/// Editing the prompt or agent preserves the schedule cursor.
pub(crate) async fn save(id: Option<String>, spec: Spec) -> Result<String, Fail> {
    attached(&spec.project).await?;
    ensure_agent_available(spec.harness).await?;
    Ok(service()?
        .update(|state| state.save(id, spec, Utc::now()))
        .await?)
}

/// Resuming a recurring schedule starts at its next future occurrence.
pub(crate) async fn enable(id: String, enabled: bool) -> Result<(), Fail> {
    Ok(service()?
        .update(|s| s.enable(&id, enabled, Utc::now()))
        .await?)
}

/// Session transcripts outlive their automation.
pub(crate) async fn delete(id: String) -> Result<(), Fail> {
    Ok(service()?
        .update(|s| {
            s.automation(&id)?;
            s.automations.retain(|a| a.id != id);
            s.runs.retain(|r| r.automation_id != id);
            Ok(())
        })
        .await?)
}

/// Manual triggers share the active-run lock while leaving the clock alone.
pub(crate) async fn run_now(id: String, sink: Sink) -> Result<(), Fail> {
    if let Some(job) = service()?
        .update(|s| s.claim(&id, Utc::now(), Trigger::Manual))
        .await?
    {
        launch(job, sink);
    }
    Ok(())
}

/// What `carbon automation new|edit` sets, already resolved against the caller.
/// `None` keeps the automation's own value on an edit.
#[derive(Default)]
pub(crate) struct Change {
    pub name: Option<String>,
    pub prompt: Option<String>,
    pub project: Option<String>,
    pub harness: Option<Harness>,
    pub model: Option<ModelId>,
    pub schedule: Option<String>,
    pub timezone: Option<String>,
    pub stance: Option<ApprovalPolicy>,
}

pub(crate) enum Verb {
    Run,
    Pause,
    Resume,
    Remove,
}

const WEEKDAYS: [&str; 7] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

fn parse_time(text: Option<&str>) -> Result<NaiveTime> {
    let text = text.context("Give a time as HH:MM.")?;
    NaiveTime::parse_from_str(text, "%H:%M")
        .or_else(|_| NaiveTime::parse_from_str(text, "%H:%M:%S"))
        .with_context(|| format!("{text:?} is not a time — write HH:MM."))
}

/// Minutes in `6h`, `30m`, `1.5h` or `90 minutes`.
fn parse_every(amount: &str, unit: Option<&str>) -> Result<(u32, bool)> {
    let split = amount
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(amount.len());
    let (number, suffix) = amount.split_at(split);
    let (suffix, took_unit) = match (suffix, unit) {
        ("", Some(unit)) => (unit, true),
        (suffix, _) => (suffix, false),
    };
    let scale = match suffix {
        "m" | "min" | "mins" | "minute" | "minutes" => 1.0,
        "h" | "hr" | "hrs" | "hour" | "hours" => 60.0,
        _ => bail!("Write the interval as minutes or hours, like `30m` or `6h`."),
    };
    let value: f64 = number
        .parse()
        .map_err(|_| anyhow!("{amount:?} is not a number of minutes or hours."))?;
    Ok(((value * scale).round() as u32, took_unit))
}

/// The schedule text `carbon automation` takes: `every 6h from 00:00`,
/// `every 30m`, `daily 09:00`, `weekdays 09:00`, `weekly mon 09:00` or
/// `once 2026-12-02 09:00`. [`describe`] writes the same shapes back.
pub(crate) fn parse_schedule(text: &str, timezone: String) -> Result<Schedule> {
    let lower = text.to_lowercase();
    let words: Vec<&str> = lower.split_whitespace().filter(|w| *w != "at").collect();
    let mut schedule = Schedule {
        frequency: Frequency::Daily,
        timezone,
        time: NaiveTime::MIN,
        date: None,
        weekday: None,
        every: None,
    };
    match words.as_slice() {
        ["every", amount, rest @ ..] => {
            let (minutes, took_unit) = parse_every(amount, rest.first().copied())?;
            let rest = if took_unit { &rest[1..] } else { rest };
            schedule.frequency = Frequency::Interval;
            schedule.every = Some(minutes);
            match rest {
                [] => {}
                ["from", time] => schedule.time = parse_time(Some(time))?,
                _ => bail!("After the interval, only `from HH:MM` is understood."),
            }
        }
        ["daily", time] => schedule.time = parse_time(Some(time))?,
        ["weekdays", time] => {
            schedule.frequency = Frequency::Weekdays;
            schedule.time = parse_time(Some(time))?;
        }
        ["weekly", day, time] => {
            let index = WEEKDAYS
                .iter()
                .position(|d| day.len() >= 3 && d.starts_with(&day[..3]))
                .with_context(|| format!("{day:?} is not a weekday."))?;
            schedule.frequency = Frequency::Weekly;
            schedule.weekday = Some(index as u32);
            schedule.time = parse_time(Some(time))?;
        }
        ["once", date, time] => {
            schedule.frequency = Frequency::Once;
            schedule.date = Some(
                date.parse()
                    .with_context(|| format!("{date:?} is not a date — write YYYY-MM-DD."))?,
            );
            schedule.time = parse_time(Some(time))?;
        }
        _ => bail!(
            "Write the schedule as `every 6h from 00:00`, `every 30m`, `daily 09:00`, \
             `weekdays 09:00`, `weekly mon 09:00` or `once 2026-12-02 09:00`."
        ),
    }
    Ok(schedule)
}

/// A schedule in the words [`parse_schedule`] reads.
pub(crate) fn describe(schedule: &Schedule) -> String {
    let time = schedule.time.format("%H:%M");
    match schedule.frequency {
        Frequency::Interval => {
            let every = schedule.every.unwrap_or(0);
            let amount = match every % 60 {
                0 => format!("{}h", every / 60),
                _ => format!("{every}m"),
            };
            match schedule.time == NaiveTime::MIN {
                true => format!("every {amount}"),
                false => format!("every {amount} from {time}"),
            }
        }
        Frequency::Daily => format!("daily {time}"),
        Frequency::Weekdays => format!("weekdays {time}"),
        Frequency::Weekly => format!(
            "weekly {} {time}",
            WEEKDAYS[schedule.weekday.unwrap_or(0) as usize % 7]
        ),
        Frequency::Once => format!(
            "once {} {time}",
            schedule.date.map(|d| d.to_string()).unwrap_or_default()
        ),
    }
}

/// The server's own IANA zone, for a schedule given none. macOS and most Linux
/// point `/etc/localtime` into the zoneinfo tree, which names it.
pub(crate) fn local_timezone() -> String {
    let named = std::fs::read_link("/etc/localtime")
        .ok()
        .and_then(|p| {
            let p = p.to_string_lossy().into_owned();
            p.split_once("zoneinfo/").map(|(_, zone)| zone.to_owned())
        })
        .or_else(|| std::env::var("TZ").ok());
    named
        .filter(|zone| zone.parse::<Tz>().is_ok())
        .unwrap_or_else(|| "UTC".into())
}

impl State {
    /// An automation by id, unique id prefix or exact name, so an agent can
    /// name one the way the reader would.
    fn find(&self, key: &str) -> Result<&Automation> {
        if let Some(a) = self.automations.iter().find(|a| a.id == key) {
            return Ok(a);
        }
        let by_prefix: Vec<_> = self
            .automations
            .iter()
            .filter(|a| key.len() >= 4 && a.id.starts_with(key))
            .collect();
        let by_name: Vec<_> = self
            .automations
            .iter()
            .filter(|a| a.spec.name.eq_ignore_ascii_case(key.trim()))
            .collect();
        match (by_prefix.as_slice(), by_name.as_slice()) {
            ([one], _) | ([], [one]) => Ok(one),
            ([], []) => bail!("no automation {key:?} — `carbon automation ls` lists them"),
            _ => bail!("{key:?} names several automations — use its id"),
        }
    }

    fn view(&self, a: &Automation) -> serde_json::Value {
        let last = self.runs.iter().rev().find(|r| r.automation_id == a.id);
        serde_json::json!({
            "id": a.id,
            "name": a.spec.name,
            "enabled": a.enabled,
            "schedule": describe(&a.spec.schedule),
            "timezone": a.spec.schedule.timezone,
            "nextRun": a.next_run,
            "harness": a.spec.harness.wire_name(),
            "model": a.spec.model.as_str(),
            "permissionMode": a.spec.stance.as_arg(),
            "project": a.spec.project,
            "prompt": a.spec.prompt,
            "lastRun": last.map(|r| serde_json::json!({
                "status": r.status,
                "at": r.at,
                "detail": r.detail,
                "sessionId": r.session_id,
            })),
        })
    }
}

impl Spec {
    fn apply(&mut self, change: Change) -> Result<()> {
        if let Some(timezone) = change.timezone.clone() {
            self.schedule.timezone = timezone;
        }
        if let Some(text) = change.schedule {
            self.schedule = parse_schedule(&text, self.schedule.timezone.clone())?;
        }
        if let Some(name) = change.name {
            self.name = name;
        }
        if let Some(prompt) = change.prompt {
            self.prompt = prompt;
        }
        if let Some(project) = change.project {
            self.project = project;
        }
        if let Some(harness) = change.harness {
            self.harness = harness;
        }
        if let Some(model) = change.model {
            self.model = model;
        }
        if let Some(stance) = change.stance {
            self.stance = stance;
        }
        Ok(())
    }
}

/// The agent an automation runs, so an edit switching agents can pick a model for the new one.
pub(crate) async fn agent_of(key: &str) -> Result<(String, Harness)> {
    let state = service()?.state.lock().await;
    let a = state.find(key)?;
    Ok((a.id.clone(), a.spec.harness))
}

/// Every automation on this server, with its last run, for `carbon automation ls`.
pub(crate) async fn cli_list() -> Result<serde_json::Value> {
    let state = list().await.map_err(|e| anyhow!("{}", e.0))?;
    let rows: Vec<_> = state.automations.iter().map(|a| state.view(a)).collect();
    Ok(serde_json::json!({ "automations": rows }))
}

async fn checked_save(id: Option<String>, spec: Spec) -> Result<serde_json::Value> {
    // The schedule is what the caller just typed, so its mistake is named first.
    spec.schedule.preview(Utc::now())?;
    attached(&spec.project).await?;
    ensure_agent_available(spec.harness).await?;
    let service = service()?;
    let id = service
        .update(|state| state.save(id, spec, Utc::now()))
        .await?;
    let state = service.state.lock().await;
    Ok(state.view(state.find(&id)?))
}

/// `carbon automation new`. Project, agent and model arrive resolved; the
/// name falls back to the prompt's first line and the stance to asking.
pub(crate) async fn create_from(change: Change) -> Result<serde_json::Value> {
    let prompt = change.prompt.clone().context("an automation needs a prompt")?;
    let text = change
        .schedule
        .clone()
        .context("an automation needs --schedule, like `every 6h` or `daily 09:00`")?;
    let timezone = change.timezone.clone().unwrap_or_else(local_timezone);
    let name = change.name.clone().unwrap_or_else(|| {
        prompt.trim().lines().next().unwrap_or("").chars().take(60).collect()
    });
    let mut spec = Spec {
        name,
        prompt,
        project: change.project.clone().context("an automation needs a project")?,
        harness: change.harness.context("an automation needs an agent")?,
        model: change.model.clone().unwrap_or_default(),
        schedule: parse_schedule(&text, timezone)?,
        stance: ApprovalPolicy::Manual,
    };
    spec.apply(Change {
        schedule: None,
        timezone: None,
        ..change
    })?;
    checked_save(None, spec).await
}

/// `carbon automation edit`: only what was given changes, and the schedule's
/// cursor moves only when the schedule did.
pub(crate) async fn edit_from(key: &str, change: Change) -> Result<serde_json::Value> {
    let (id, mut spec) = {
        let state = service()?.state.lock().await;
        let a = state.find(key)?;
        (a.id.clone(), a.spec.clone())
    };
    spec.apply(change)?;
    checked_save(Some(id), spec).await
}

/// `carbon automation run|pause|resume|rm`, answering with the automation as
/// it stands after — or as it stood, for one removed.
pub(crate) async fn act(key: &str, verb: Verb, sink: &Sink) -> Result<serde_json::Value> {
    let service = service()?;
    let (id, before) = {
        let state = service.state.lock().await;
        let a = state.find(key)?;
        (a.id.clone(), state.view(a))
    };
    let failed = |e: Fail| anyhow!("{}", e.0);
    match verb {
        Verb::Run => run_now(id.clone(), sink.clone()).await.map_err(failed)?,
        Verb::Pause => enable(id.clone(), false).await.map_err(failed)?,
        Verb::Resume => enable(id.clone(), true).await.map_err(failed)?,
        Verb::Remove => {
            delete(id).await.map_err(failed)?;
            return Ok(before);
        }
    }
    let state = service.state.lock().await;
    Ok(state.view(state.find(&id)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn at(s: &str) -> Instant {
        s.parse().unwrap()
    }
    fn schedule(frequency: Frequency) -> Schedule {
        Schedule {
            frequency,
            timezone: "Europe/Paris".into(),
            time: NaiveTime::from_hms_opt(2, 30, 0).unwrap(),
            date: None,
            weekday: Some(6),
            every: None,
        }
    }
    fn spec(schedule: Schedule) -> Spec {
        Spec {
            name: "Report".into(),
            project: "/fixture".into(),
            prompt: "Write a report".into(),
            harness: Harness::ClaudeCode,
            model: ModelId::new("opus"),
            schedule,
            stance: ApprovalPolicy::Manual,
        }
    }

    #[test]
    fn recurring_wall_clock_handles_gaps_folds_and_weekends() {
        let daily = schedule(Frequency::Daily);
        assert_eq!(
            daily.preview(at("2026-03-28T02:00:00Z")).unwrap(),
            at("2026-03-30T00:30:00Z")
        );
        assert_eq!(
            daily.preview(at("2026-10-24T10:00:00Z")).unwrap(),
            at("2026-10-25T00:30:00Z")
        );
        assert_eq!(
            daily.preview(at("2026-10-25T00:30:00Z")).unwrap(),
            at("2026-10-26T01:30:00Z")
        );
        assert_eq!(
            schedule(Frequency::Weekdays)
                .preview(at("2026-03-27T10:00:00Z"))
                .unwrap(),
            at("2026-03-30T00:30:00Z")
        );
        assert_eq!(
            schedule(Frequency::Weekly)
                .preview(at("2026-03-28T10:00:00Z"))
                .unwrap(),
            at("2026-04-05T00:30:00Z")
        );
    }

    #[test]
    fn interval_slots_restart_each_day_and_skip_dst_gaps() {
        let mut hourly = schedule(Frequency::Interval);
        hourly.time = NaiveTime::from_hms_opt(0, 0, 0).unwrap();
        hourly.every = Some(360);
        // Paris is UTC+1 in November: slots at 00, 06, 12, 18 local.
        assert_eq!(
            hourly.preview(at("2026-11-30T05:00:00Z")).unwrap(),
            at("2026-11-30T11:00:00Z")
        );
        assert_eq!(
            hourly.preview(at("2026-11-30T17:00:00Z")).unwrap(),
            at("2026-11-30T23:00:00Z")
        );
        hourly.every = Some(300);
        hourly.time = NaiveTime::from_hms_opt(7, 15, 0).unwrap();
        // 02:15, 07:15 … 22:15, then 02:15 the next day rather than 03:15.
        assert_eq!(
            hourly.preview(at("2026-11-30T21:20:00Z")).unwrap(),
            at("2026-12-01T01:15:00Z")
        );
        hourly.every = Some(60);
        hourly.time = NaiveTime::from_hms_opt(0, 30, 0).unwrap();
        // 02:30 does not exist on 29 March in Paris.
        assert_eq!(
            hourly.preview(at("2026-03-29T00:45:00Z")).unwrap(),
            at("2026-03-29T01:30:00Z")
        );
        hourly.every = Some(45);
        hourly.time = NaiveTime::from_hms_opt(0, 10, 0).unwrap();
        // 00:10, 00:55, 01:40 local.
        assert_eq!(
            hourly.preview(at("2026-11-30T00:00:00Z")).unwrap(),
            at("2026-11-30T00:40:00Z")
        );
        for every in [None, Some(4), Some(721)] {
            hourly.every = every;
            assert!(hourly.preview(at("2026-11-30T00:00:00Z")).is_err());
        }
    }

    #[test]
    fn schedule_text_round_trips_and_refuses_what_it_cannot_read() {
        for text in [
            "every 6h",
            "every 30m from 00:10",
            "every 90m from 07:15",
            "daily 09:00",
            "weekdays 18:30",
            "weekly sun 08:00",
            "once 2026-12-02 09:00",
        ] {
            let parsed = parse_schedule(text, "Europe/Paris".into()).unwrap();
            assert_eq!(describe(&parsed), text);
        }
        let loose = parse_schedule("Every 1.5 hours from 6:00", "UTC".into()).unwrap();
        assert_eq!(describe(&loose), "every 90m from 06:00");
        assert_eq!(
            describe(&parse_schedule("weekly Monday at 9:05", "UTC".into()).unwrap()),
            "weekly mon 09:05"
        );
        for bad in ["hourly", "every 6", "every six hours", "daily", "weekly 09:00", "once tomorrow 09:00", "every 6h at 09:00"] {
            assert!(parse_schedule(bad, "UTC".into()).is_err(), "{bad}");
        }
        assert!(local_timezone().parse::<Tz>().is_ok());
    }

    #[test]
    fn automations_are_found_by_id_prefix_or_name() {
        let now = at("2026-11-30T00:00:00Z");
        let mut s = State::default();
        let id = s.save(None, spec(schedule(Frequency::Daily)), now).unwrap();
        let mut other = spec(schedule(Frequency::Daily));
        other.name = "Clear build output".into();
        let second = s.save(None, other, now).unwrap();
        assert_eq!(s.find(&id).unwrap().id, id);
        assert_eq!(s.find("clear BUILD output").unwrap().id, second);
        assert_eq!(s.find(&second[..second.len() - 4]).unwrap().id, second);
        // Both ids share their timestamp prefix, so a short one is ambiguous.
        assert!(s.find(&id[..6]).is_err());
        assert!(s.find("nothing").is_err());
    }

    #[test]
    fn an_edit_changes_only_what_it_names() {
        let mut spec = spec(schedule(Frequency::Daily));
        spec.apply(Change {
            schedule: Some("every 6h".into()),
            stance: Some(ApprovalPolicy::BypassPermissions),
            ..Change::default()
        })
        .unwrap();
        assert_eq!(spec.schedule.frequency, Frequency::Interval);
        assert_eq!(spec.schedule.timezone, "Europe/Paris");
        assert_eq!(spec.prompt, "Write a report");
        assert_eq!(spec.stance, ApprovalPolicy::BypassPermissions);
        spec.apply(Change { timezone: Some("UTC".into()), ..Change::default() }).unwrap();
        assert_eq!(spec.schedule.every, Some(360));
        assert_eq!(spec.schedule.timezone, "UTC");
    }

    #[test]
    fn run_history_keeps_the_newest_finished_runs_and_every_running_one() {
        let now = at("2026-11-30T00:00:00Z");
        let mut s = State::default();
        let id = s.save(None, spec(schedule(Frequency::Daily)), now).unwrap();
        let other = s.save(None, spec(schedule(Frequency::Daily)), now).unwrap();
        s.claim(&other, now, Trigger::Manual).unwrap();
        for _ in 0..KEPT_RUNS + 5 {
            let (_, session) = s.claim(&id, now, Trigger::Manual).unwrap().unwrap();
            s.active(&session).unwrap().status = Status::Succeeded;
        }
        let first_kept = s.runs.iter().find(|r| r.automation_id == id).unwrap().id.clone();
        s.claim(&id, now, Trigger::Manual).unwrap();
        let mine: Vec<_> = s.runs.iter().filter(|r| r.automation_id == id).collect();
        assert_eq!(mine.len(), KEPT_RUNS + 1);
        assert_eq!(mine.last().unwrap().status, Status::Running);
        assert_ne!(mine[0].id, first_kept);
        assert!(s.runs.iter().any(|r| r.automation_id == other));
    }

    #[test]
    fn stance_defaults_to_manual_and_must_be_honoured() {
        let mut saved = serde_json::to_value(spec(schedule(Frequency::Daily))).unwrap();
        saved.as_object_mut().unwrap().remove("stance");
        let old: Spec = serde_json::from_value(saved).unwrap();
        assert_eq!(old.stance, ApprovalPolicy::Manual);
        let now = at("2026-11-30T00:00:00Z");
        let mut bypass = spec(schedule(Frequency::Daily));
        bypass.stance = ApprovalPolicy::BypassPermissions;
        assert!(State::default().save(None, bypass, now).is_ok());
        let mut pi = spec(schedule(Frequency::Daily));
        pi.harness = Harness::Pi;
        assert!(State::default().save(None, pi, now).is_err());
    }

    #[test]
    fn invalid_one_off_and_timezone_are_refused() {
        let now = at("2026-03-01T00:00:00Z");
        let mut once = schedule(Frequency::Once);
        once.date = Some("2026-03-29".parse().unwrap());
        assert!(once
            .preview(now)
            .unwrap_err()
            .to_string()
            .contains("does not exist"));
        once.date = Some("2026-02-28".parse().unwrap());
        assert!(once.preview(now).is_err());
        once.timezone = "Bad/Zone".into();
        assert!(once.next(now).is_err());
    }

    #[test]
    fn paused_manual_runs_preserve_the_cursor_and_resume_from_now() {
        let now = at("2026-11-26T00:00:00Z");
        let later = at("2026-11-29T12:00:00Z");
        let mut s = State::default();
        let id = s
            .save(None, spec(schedule(Frequency::Weekdays)), now)
            .unwrap();
        let cursor = s.automations[0].next_run;
        s.enable(&id, false, now).unwrap();
        assert!(s
            .claim(
                &id,
                later,
                Trigger::Timer {
                    available_since: later
                }
            )
            .unwrap()
            .is_none());
        let (_, session) = s.claim(&id, later, Trigger::Manual).unwrap().unwrap();
        assert!(s.runs[0].scheduled_for.is_none());
        assert!(!s.automations[0].enabled);
        assert_eq!(s.automations[0].next_run, cursor);
        assert!(s.claim(&id, later, Trigger::Manual).is_err());
        s.active(&session).unwrap().status = Status::Succeeded;
        assert_ne!(
            s.claim(&id, later, Trigger::Manual).unwrap().unwrap().1,
            session
        );
        s.enable(&id, true, later).unwrap();
        assert_eq!(
            s.automations[0].next_run.unwrap(),
            at("2026-11-30T01:30:00Z")
        );
    }

    #[test]
    fn resuming_an_expired_one_off_records_one_skip_without_dispatch() {
        let start = at("2026-03-01T00:00:00Z");
        let later = at("2026-03-03T00:00:00Z");
        let mut once = schedule(Frequency::Once);
        once.date = Some("2026-03-02".parse().unwrap());
        let mut state = State::default();
        let id = state.save(None, spec(once), start).unwrap();
        let due = state.automation(&id).unwrap().next_run;
        state.enable(&id, false, start).unwrap();
        state.enable(&id, true, later).unwrap();
        state.enable(&id, true, later).unwrap();
        assert!(state.automations[0].enabled);
        assert!(state.automations[0].next_run.is_none());
        assert_eq!(state.runs.len(), 1);
        assert_eq!(state.runs[0].scheduled_for, due);
        assert_eq!(state.runs[0].status, Status::Skipped);
        assert!(state.runs[0].session_id.is_none());
    }

    #[test]
    fn failed_turns_show_the_agent_error_or_a_readable_fallback() {
        for (text, expected) in [
            (Some("Sign in again"), "Sign in again"),
            (None, "Turn failed"),
        ] {
            let event = AgentEvent::mint(
                "test".into(),
                Harness::Codex,
                0,
                None,
                None,
                AgentEventPayload::TurnCompleted {
                    status: TurnStatus::Error,
                    stop_reason: Some("stop_sequence".into()),
                    final_text: text.map(str::to_owned),
                    usage: None,
                    duration_ms: None,
                    head: None,
                    auth_failed: false,
                },
            );
            assert_eq!(
                outcome(&event),
                Some((Status::Failed, Some(expected.into())))
            );
        }
    }

    #[test]
    fn downtime_coalesces_recurring_misses_and_claims_a_one_off_once() {
        let now = at("2026-11-20T00:00:00Z");
        let wake = at("2026-11-30T16:00:00Z");
        let mut s = State::default();
        let recurring = s.save(None, spec(schedule(Frequency::Daily)), now).unwrap();
        let mut once = schedule(Frequency::Once);
        once.date = Some("2026-11-22".parse().unwrap());
        let id = s.save(None, spec(once), now).unwrap();
        assert!(s
            .claim(
                &recurring,
                wake,
                Trigger::Timer {
                    available_since: wake
                }
            )
            .unwrap()
            .is_none());
        assert_eq!(s.runs[0].status, Status::Skipped);
        assert!(s
            .claim(
                &id,
                wake,
                Trigger::Timer {
                    available_since: wake
                }
            )
            .unwrap()
            .is_some());
        let mut restored: State = serde_json::from_slice(&serde_json::to_vec(&s).unwrap()).unwrap();
        for key in [&id, &recurring] {
            assert!(restored
                .claim(
                    key,
                    wake,
                    Trigger::Timer {
                        available_since: now
                    }
                )
                .unwrap()
                .is_none());
        }
        restored.automation(&id).unwrap().next_run = s.runs[1].scheduled_for;
        assert!(restored
            .claim(
                &id,
                wake,
                Trigger::Timer {
                    available_since: now
                }
            )
            .unwrap()
            .is_none());
        assert_eq!(restored.runs.len(), 2);
        assert_eq!(
            restored.automations[0].next_run.unwrap(),
            at("2026-12-01T01:30:00Z")
        );
    }

    #[tokio::test]
    async fn concurrent_manual_claims_and_the_timer_share_one_durable_reservation() {
        let now = at("2026-11-20T00:00:00Z");
        let mut state = State::default();
        let id = state
            .save(None, spec(schedule(Frequency::Daily)), now)
            .unwrap();
        let due = state.automations[0].next_run.unwrap();
        let root = std::env::temp_dir().join(Uuid::now_v7().to_string());
        std::fs::create_dir(&root).unwrap();
        let service = Service {
            path: root.join("automations.json"),
            state: Mutex::new(state),
            completions: mpsc::unbounded_channel().0,
        };
        let manual = || service.update(|s| s.claim(&id, now, Trigger::Manual));
        let (a, b) = tokio::join!(manual(), manual());
        assert_ne!(a.is_ok(), b.is_ok());
        assert!(service
            .update(|s| s.claim(
                &id,
                due,
                Trigger::Timer {
                    available_since: now
                }
            ))
            .await
            .unwrap()
            .is_none());
        let saved: State = store::read_json(&service.path).await.unwrap();
        assert_eq!(saved.runs.len(), 2);
        assert_eq!(saved.runs[0].status, Status::Running);
        assert_eq!(saved.runs[1].status, Status::Skipped);
        assert_eq!(saved.runs[1].scheduled_for, Some(due));
        std::fs::remove_dir_all(root).unwrap();
    }
}
