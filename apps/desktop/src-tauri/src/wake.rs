//! Waking a stopped machine before a session starts on it (#417). A Boat
//! sandbox stops itself when idle, and its server answers nothing until
//! something resumes it; the reader stores that something as the machine's
//! wake command (`boat resume bx_…`).
//!
//! The command runs on this Mac through the reader's login shell, so a
//! provider CLI on their `PATH` works and signs in with its own login. Its
//! stdout is thrown away and its stderr is read only to explain a failure:
//! nothing it prints is stored or logged.
//!
//! One wake per machine at a time. Callers in one process share the running
//! one; the Mac's app and its server, which both start sessions, queue on a
//! lock file, and the second takes the first's outcome from a record beside
//! it rather than running the command again.

use futures_util::future::{BoxFuture, FutureExt, Shared};
use std::{
    collections::{HashMap, HashSet},
    future::Future,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tokio::time::Instant;

/// The whole wake, command and wait for the server together.
pub const BUDGET: Duration = Duration::from_secs(180);

/// How often a waking machine is asked whether it answers yet.
const POLL: Duration = if cfg!(test) { Duration::from_millis(20) } else { Duration::from_secs(2) };

/// How much of a failed command's stderr the reader is shown.
const STDERR_LINES: usize = 5;

type Wake = Shared<BoxFuture<'static, Result<(), String>>>;

/// Wakes in flight in this process, by machine id.
static WAKES: LazyLock<Mutex<HashMap<String, Wake>>> = LazyLock::new(Default::default);

/// Machines this process is waking.
static WAKING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

/// Machines the Mac's server says it is waking, so the app draws them too.
static MIRRORED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

/// Why the last wake of a machine failed, kept until it connects or the next
/// wake starts, so the row says it rather than a bare "could not reach".
static FAILED: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);

fn lock<T>(m: &'static Mutex<T>) -> std::sync::MutexGuard<'static, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The stored command, where one is worth running.
pub fn command(wake: Option<&str>) -> Option<String> {
    wake.map(str::trim).filter(|c| !c.is_empty()).map(str::to_string)
}

/// Whether machine `id` is being woken, here or by the Mac's server.
pub fn is_waking(id: &str) -> bool {
    lock(&WAKING).contains(id) || lock(&MIRRORED).contains(id)
}

/// Why the last wake of `id` failed, while that still stands.
pub fn failure(id: &str) -> Option<String> {
    lock(&FAILED).get(id).cloned()
}

/// `id` answered, or its command changed: an old failure says nothing now.
pub fn clear_failure(id: &str) {
    lock(&FAILED).remove(id);
}

/// The Mac's server started or finished waking `id`, with why it failed.
#[cfg(feature = "desktop")]
pub fn mirror(id: &str, waking: bool, error: Option<String>) {
    match waking {
        true => lock(&MIRRORED).insert(id.to_string()),
        false => lock(&MIRRORED).remove(id),
    };
    match error {
        Some(error) => lock(&FAILED).insert(id.to_string(), error),
        None => lock(&FAILED).remove(id),
    };
    crate::servers::announce();
}

fn mark(id: &str, waking: bool) {
    match waking {
        true => lock(&WAKING).insert(id.to_string()),
        false => lock(&WAKING).remove(id),
    };
    #[cfg(feature = "desktop")]
    {
        if crate::is_server() {
            // An older app answers "does not answer", which costs nothing.
            let args = serde_json::json!({ "id": id, "waking": waking, "error": failure(id) });
            tokio::spawn(async move { crate::serve::host_call("server_waking", args).await });
        } else {
            crate::servers::announce();
        }
    }
}

/// What asking a machine whether it is up answered.
#[derive(Debug, Clone, PartialEq)]
pub enum Answer {
    Up,
    /// Nothing answered: the box is stopped, or its tunnel has nothing behind it.
    Down,
    /// It answered and said no, such as a stale token or a refused key. Waking
    /// fixes none of that, and running the command anyway would turn the
    /// reader's cure into a three-minute timeout.
    Refused(String),
}

/// Before a session starts on machine `id`: up answers at once, a refusal
/// fails with its own words, and down runs the wake `command` and waits
/// for it to answer, all within [`BUDGET`]. A call while one runs for `id`
/// shares it, in this process and across the Mac's app and server.
pub async fn wake<F, Fut>(id: &str, name: &str, command: &str, answers: F) -> Result<(), String>
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Answer> + Send + 'static,
{
    let shared = crate::store::config_dir().await.ok();
    unless_up(id, name, command, BUDGET, shared, answers).await
}

async fn unless_up<F, Fut>(id: &str, name: &str, command: &str, budget: Duration, shared: Option<PathBuf>, answers: F) -> Result<(), String>
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Answer> + Send + 'static,
{
    match answers().await {
        Answer::Up => Ok(()),
        Answer::Refused(why) => Err(why),
        Answer::Down => wake_within(id, name, command, budget, shared, answers).await,
    }
}

async fn wake_within<F, Fut>(
    id: &str,
    name: &str,
    command: &str,
    budget: Duration,
    shared: Option<PathBuf>,
    answers: F,
) -> Result<(), String>
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Answer> + Send + 'static,
{
    let wake = {
        let mut wakes = lock(&WAKES);
        match wakes.get(id) {
            Some(wake) => wake.clone(),
            None => {
                // Spawned, so a caller giving up never stops it halfway with
                // the machine marked waking and the command killed.
                let job = tokio::spawn(run(id.to_string(), name.to_string(), command.to_string(), budget, shared, answers));
                let wake = async move { job.await.unwrap_or_else(|e| Err(format!("the wake stopped: {e}"))) }.boxed().shared();
                wakes.insert(id.to_string(), wake.clone());
                wake
            }
        }
    };
    wake.await
}

async fn run<F, Fut>(id: String, name: String, command: String, budget: Duration, shared: Option<PathBuf>, answers: F) -> Result<(), String>
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Answer> + Send + 'static,
{
    clear_failure(&id);
    mark(&id, true);
    let outcome = attempt(&id, &name, &command, budget, shared, answers).await;
    lock(&WAKES).remove(&id);
    if let Err(error) = &outcome {
        lock(&FAILED).insert(id.clone(), error.clone());
    }
    mark(&id, false);
    outcome
}

/// One wake, under `shared`'s lock where given. Another process's wake that
/// ended while this one waited for the lock is this one's answer too, failure
/// included, so a machine is never woken twice for one start.
async fn attempt<F, Fut>(id: &str, name: &str, command: &str, budget: Duration, shared: Option<PathBuf>, answers: F) -> Result<(), String>
where
    F: Fn() -> Fut + Sync,
    Fut: Future<Output = Answer>,
{
    let deadline = Instant::now() + budget;
    let seconds = budget.as_secs();
    let late = || format!("{name} did not answer within {seconds} s of running its wake command `{command}`.");
    let asked_at = now_ms();
    let (_held, record) = match &shared {
        Some(dir) => {
            let held = tokio::time::timeout_at(deadline, hold(dir.join(format!("wake-{id}.lock")))).await.map_err(|_| late())?;
            (held, Some(dir.join(format!("wake-{id}.result"))))
        }
        None => (None, None),
    };
    let since = record.as_deref().and_then(|path| ended_since(path, asked_at));
    match since {
        Some(Err(error)) => return Err(error),
        // Woken by the other process; what is left is the wait.
        Some(Ok(())) => {}
        None => {
            if _held.is_some() {
                match answers().await {
                    Answer::Up => return Ok(()),
                    Answer::Refused(why) => return Err(why),
                    Answer::Down => {}
                }
            }
            let ran = match tokio::time::timeout_at(deadline, exec(command)).await {
                Err(_) => Err(format!("The wake command for {name}, `{command}`, was still running after {seconds} s.")),
                Ok(Err(why)) => Err(format!("The wake command for {name}, `{command}`, {why}")),
                Ok(Ok(())) => Ok(()),
            };
            if let (Some(path), Err(error)) = (&record, &ran) {
                write_record(path, Some(error));
            }
            ran?;
        }
    }
    let wait = async {
        loop {
            match answers().await {
                Answer::Up => return Ok(()),
                Answer::Refused(why) => return Err(why),
                Answer::Down => tokio::time::sleep(POLL).await,
            }
        }
    };
    let outcome = tokio::time::timeout_at(deadline, wait).await.unwrap_or_else(|_| Err(late()));
    // Only a wake that ran its command speaks for the processes behind it.
    if let (Some(path), None) = (&record, since) {
        write_record(path, outcome.as_ref().err());
    }
    outcome
}

fn now_ms() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or_default()
}

/// The outcome another process wrote at `path`, where it ended at or after `asked_at`.
fn ended_since(path: &Path, asked_at: u128) -> Option<Result<(), String>> {
    let record: serde_json::Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let at = record["at"].as_u64()? as u128;
    (at >= asked_at).then(|| match record["error"].as_str() {
        Some(error) => Err(error.to_string()),
        None => Ok(()),
    })
}

fn write_record(path: &Path, error: Option<&String>) {
    let body = serde_json::json!({ "at": now_ms() as u64, "error": error });
    if let Err(e) = std::fs::write(path, body.to_string()) {
        eprintln!("[wake] could not record the outcome: {e}");
    }
}

/// An exclusive `flock` on `path`, held until the file drops. `None` where it
/// cannot be had, which costs a second run of the command, not a refusal.
async fn hold(path: PathBuf) -> Option<std::fs::File> {
    tokio::task::spawn_blocking(move || {
        let file = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(path).ok()?;
        let locked = unsafe { libc::flock(std::os::fd::AsRawFd::as_raw_fd(&file), libc::LOCK_EX) } == 0;
        locked.then_some(file)
    })
    .await
    .ok()
    .flatten()
}

/// `$SHELL -lc command`, answering why it failed. `-l` so a `PATH` exported
/// from `.zprofile`, where installers write it, is there.
async fn exec(command: &str) -> Result<(), String> {
    let shell = login_shell();
    let output = tokio::process::Command::new(&shell)
        .args(["-l", "-c", command])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|e| format!("could not start: {shell}: {e}"))?;
    if output.status.success() {
        return Ok(());
    }
    let code = match output.status.code() {
        Some(code) => format!("exited with code {code}"),
        None => "was killed by a signal".to_string(),
    };
    match tail(&String::from_utf8_lossy(&output.stderr)) {
        tail if tail.is_empty() => Err(format!("{code}.")),
        tail => Err(format!("{code}:\n{tail}")),
    }
}

/// The reader's shell. launchd hands its jobs no `SHELL`, so the Mac's
/// background server asks the user database instead.
fn login_shell() -> String {
    if let Some(shell) = std::env::var("SHELL").ok().filter(|s| !s.is_empty()) {
        return shell;
    }
    // SAFETY: getpwuid's record is read at once, before any other call could reuse it.
    let from_passwd = unsafe {
        let entry = libc::getpwuid(libc::getuid());
        (!entry.is_null() && !(*entry).pw_shell.is_null())
            .then(|| std::ffi::CStr::from_ptr((*entry).pw_shell).to_string_lossy().into_owned())
    };
    from_passwd.filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/sh".to_string())
}

/// The last lines of `stderr`, each cut short, since a progress bar can be
/// one line of megabytes.
fn tail(stderr: &str) -> String {
    let lines: Vec<&str> = stderr.lines().map(str::trim_end).filter(|l| !l.trim().is_empty()).collect();
    let start = lines.len().saturating_sub(STDERR_LINES);
    lines[start..]
        .iter()
        .map(|line| match line.char_indices().nth(300) {
            Some((at, _)) => format!("  {}…", &line[..at]),
            None => format!("  {line}"),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("carbon-wake-{name}-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Answers once it has been asked `after` times.
    fn answers_after(after: usize) -> (Arc<AtomicUsize>, impl Fn() -> BoxFuture<'static, Answer> + Send + Sync + 'static) {
        let asked = Arc::new(AtomicUsize::new(0));
        let count = asked.clone();
        (asked, move || {
            let n = count.fetch_add(1, Ordering::SeqCst) + 1;
            async move { if n > after { Answer::Up } else { Answer::Down } }.boxed()
        })
    }

    #[test]
    fn a_blank_command_is_none() {
        assert_eq!(command(None), None);
        assert_eq!(command(Some("  ")), None);
        assert_eq!(command(Some(" boat resume bx ")).as_deref(), Some("boat resume bx"));
    }

    #[tokio::test]
    async fn runs_the_command_then_waits_for_the_server() {
        let dir = scratch("ok");
        let ran = dir.join("ran");
        let (asked, answers) = answers_after(3);
        let command = format!("echo woke >> '{}'", ran.display());
        let woke = wake_within("ok", "boat", &command, Duration::from_secs(10), None, answers).await;
        assert_eq!(woke, Ok(()));
        assert_eq!(std::fs::read_to_string(&ran).unwrap(), "woke\n");
        assert_eq!(asked.load(Ordering::SeqCst), 4);
        assert!(!is_waking("ok"), "the mark goes with the wake");
        assert_eq!(failure("ok"), None);
        std::fs::remove_dir_all(dir).ok();
    }

    #[tokio::test]
    async fn concurrent_starts_share_one_wake() {
        let dir = scratch("shared");
        let ran = dir.join("ran");
        let command = format!("echo woke >> '{}'; sleep 0.3", ran.display());
        let (_, answers) = answers_after(2);
        let first = wake_within("shared", "boat", &command, Duration::from_secs(10), None, answers);
        let joiners = (0..4).map(|_| {
            let command = command.clone();
            async move {
                // Started once the first is already running.
                tokio::time::sleep(Duration::from_millis(50)).await;
                assert!(is_waking("shared"));
                wake_within("shared", "boat", &command, Duration::from_secs(10), None, || async {
                    if true {
                        panic!("only the first wake asks");
                    }
                    Answer::Down
                }).await
            }
        });
        let (first, rest) = tokio::join!(first, futures_util::future::join_all(joiners));
        assert_eq!(first, Ok(()));
        assert!(rest.iter().all(|r| r.is_ok()), "{rest:?}");
        assert_eq!(std::fs::read_to_string(&ran).unwrap(), "woke\n", "ran once");
        std::fs::remove_dir_all(dir).ok();
    }

    #[tokio::test]
    async fn a_failing_command_says_its_code_and_stderr() {
        let (asked, answers) = answers_after(0);
        // Stdout spelled so the command's own text does not contain it.
        let command = "printf 'sec%s' ret; for i in 1 2 3 4 5 6 7; do echo line $i >&2; done; exit 3";
        let error = wake_within("fails", "boat", command, Duration::from_secs(10), None, answers).await.unwrap_err();
        assert!(error.contains("exited with code 3"), "{error}");
        assert!(error.contains("boat") && error.contains(command), "{error}");
        assert!(error.contains("line 7") && error.contains("line 3") && !error.contains("line 2"), "the last five lines: {error}");
        assert!(!error.contains("secret"), "stdout is never shown: {error}");
        assert_eq!(failure("fails"), Some(error), "kept for the row");
        assert_eq!(asked.load(Ordering::SeqCst), 0, "a failed wake does not wait");
        assert!(!is_waking("fails"));
    }

    #[tokio::test]
    async fn a_server_that_never_answers_times_out() {
        let (_, answers) = answers_after(usize::MAX);
        let error = wake_within("late", "boat", "true", Duration::from_millis(300), None, answers).await.unwrap_err();
        assert!(error.contains("boat did not answer within") && error.contains("`true`"), "{error}");
        assert!(!is_waking("late"));
        assert_eq!(failure("late"), Some(error.clone()));
        // The next start begins clean, and a connect clears it too.
        let (_, answers) = answers_after(0);
        wake_within("late", "boat", "true", Duration::from_secs(5), None, answers).await.unwrap();
        assert_eq!(failure("late"), None);
        lock(&FAILED).insert("late".into(), "old".into());
        clear_failure("late");
        assert_eq!(failure("late"), None);
        // Over, so the next start runs it again rather than sharing a failure.
        assert!(!lock(&WAKES).contains_key("late"));
    }

    #[tokio::test]
    async fn a_command_still_running_at_the_deadline_is_stopped() {
        let (_, answers) = answers_after(0);
        let error = wake_within("hung", "boat", "sleep 30", Duration::from_millis(300), None, answers).await.unwrap_err();
        assert!(error.contains("still running"), "{error}");
    }

    /// A stale token on a running server is not a stopped server.
    #[tokio::test]
    async fn a_refusal_never_runs_the_command() {
        let dir = scratch("refused");
        let ran = dir.join("ran");
        let command = format!("echo ran >> '{}'", ran.display());
        let refused = || async { Answer::Refused("boat: the server refused: wrong token".into()) };
        let error = unless_up("refused", "boat", &command, Duration::from_secs(10), None, refused).await.unwrap_err();
        assert_eq!(error, "boat: the server refused: wrong token");
        assert!(!ran.exists(), "the command never ran");
        assert!(!is_waking("refused"));

        // Up front is the common case; one that turns to a refusal once woken
        // ends the wait at once rather than at the deadline.
        let asked = Arc::new(AtomicUsize::new(0));
        let count = asked.clone();
        let then_refused = move || {
            let n = count.fetch_add(1, Ordering::SeqCst);
            async move { if n == 0 { Answer::Down } else { Answer::Refused("boat: the server refused: wrong token".into()) } }
        };
        let started = Instant::now();
        let error = unless_up("refused-late", "boat", "true", Duration::from_secs(30), None, then_refused).await.unwrap_err();
        assert!(error.contains("wrong token") && started.elapsed() < Duration::from_secs(5), "{error}");
        std::fs::remove_dir_all(dir).ok();
    }

    #[tokio::test]
    async fn up_runs_nothing() {
        let woke = unless_up("up", "boat", "exit 9", Duration::from_secs(5), None, || async { Answer::Up }).await;
        assert_eq!(woke, Ok(()));
    }

    /// The other half of [`a_failed_wake_is_shared_across_processes`], run by
    /// it as a second process. Does nothing when run any other way.
    #[tokio::test]
    #[ignore]
    async fn wake_from_a_second_process() {
        let (Some(dir), Ok(command)) = (std::env::var_os("CARBON_WAKE_TEST_DIR"), std::env::var("CARBON_WAKE_TEST_COMMAND")) else {
            return;
        };
        let dir = PathBuf::from(dir);
        std::fs::write(dir.join("ready"), "").unwrap();
        let outcome = wake_within("two", "boat", &command, Duration::from_secs(30), Some(dir.clone()), || async { Answer::Down }).await;
        std::fs::write(dir.join("child"), outcome.unwrap_err()).unwrap();
    }

    /// The app and the Mac's server starting on one stopped machine at once:
    /// the command runs once, and its failure is both answers.
    #[tokio::test]
    async fn a_failed_wake_is_shared_across_processes() {
        let dir = scratch("two");
        let ran = dir.join("ran");
        let command = format!("echo ran >> '{}'; sleep 2; echo not signed in >&2; exit 4", ran.display());
        let child = tokio::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "wake::tests::wake_from_a_second_process", "--ignored", "--test-threads=1"])
            .env("CARBON_WAKE_TEST_DIR", &dir)
            .env("CARBON_WAKE_TEST_COMMAND", &command)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        for _ in 0..500 {
            if dir.join("ready").exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(dir.join("ready").exists(), "the second process started");
        let here = wake_within("two", "boat", &command, Duration::from_secs(30), Some(dir.clone()), || async { Answer::Down }).await.unwrap_err();
        assert!(child.wait_with_output().await.unwrap().status.success());
        let there = std::fs::read_to_string(dir.join("child")).unwrap();
        assert_eq!(std::fs::read_to_string(&ran).unwrap(), "ran\n", "the command ran once");
        assert!(here.contains("exited with code 4") && here.contains("not signed in"), "{here}");
        assert_eq!(here, there, "one failure, both answers");

        // A start after that one ended is a new wake and runs it again.
        let _ = wake_within("two", "boat", &command, Duration::from_secs(30), Some(dir.clone()), || async { Answer::Down }).await;
        assert_eq!(std::fs::read_to_string(&ran).unwrap(), "ran\nran\n");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn keeps_the_last_lines_short() {
        let long = "x".repeat(1000);
        let tail = tail(&format!("a\n\nb\n{long}\n"));
        assert_eq!(tail.lines().count(), 3);
        assert!(tail.ends_with('…') && tail.len() < 400, "{tail}");
    }
}
