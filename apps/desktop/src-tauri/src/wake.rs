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
//! lock file, and the second finds the machine already answering.

use futures_util::future::{BoxFuture, FutureExt, Shared};
use std::{
    collections::{HashMap, HashSet},
    future::Future,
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

/// Runs machine `id`'s wake `command`, then asks `answers` until it says yes,
/// all within [`BUDGET`]. A call while one runs for `id` shares it.
pub async fn wake<F, Fut>(id: &str, name: &str, command: &str, answers: F) -> Result<(), String>
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = bool> + Send + 'static,
{
    wake_within(id, name, command, BUDGET, true, answers).await
}

async fn wake_within<F, Fut>(
    id: &str,
    name: &str,
    command: &str,
    budget: Duration,
    across_processes: bool,
    answers: F,
) -> Result<(), String>
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = bool> + Send + 'static,
{
    let wake = {
        let mut wakes = lock(&WAKES);
        match wakes.get(id) {
            Some(wake) => wake.clone(),
            None => {
                // Spawned, so a caller giving up never stops it halfway with
                // the machine marked waking and the command killed.
                let job = tokio::spawn(run(id.to_string(), name.to_string(), command.to_string(), budget, across_processes, answers));
                let wake = async move { job.await.unwrap_or_else(|e| Err(format!("the wake stopped: {e}"))) }.boxed().shared();
                wakes.insert(id.to_string(), wake.clone());
                wake
            }
        }
    };
    wake.await
}

async fn run<F, Fut>(id: String, name: String, command: String, budget: Duration, across_processes: bool, answers: F) -> Result<(), String>
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = bool> + Send + 'static,
{
    clear_failure(&id);
    mark(&id, true);
    let outcome = attempt(&id, &name, &command, budget, across_processes, answers).await;
    lock(&WAKES).remove(&id);
    if let Err(error) = &outcome {
        lock(&FAILED).insert(id.clone(), error.clone());
    }
    mark(&id, false);
    outcome
}

async fn attempt<F, Fut>(id: &str, name: &str, command: &str, budget: Duration, across_processes: bool, answers: F) -> Result<(), String>
where
    F: Fn() -> Fut + Sync,
    Fut: Future<Output = bool>,
{
    let deadline = Instant::now() + budget;
    let seconds = budget.as_secs();
    let late = || format!("{name} did not answer within {seconds} s of running its wake command `{command}`.");
    let _held = match across_processes {
        true => tokio::time::timeout_at(deadline, crate::store::lock_across_processes(&format!("wake-{id}")))
            .await
            .map_err(|_| late())?,
        false => None,
    };
    // Whoever held the lock may have woken it already.
    if _held.is_some() && answers().await {
        return Ok(());
    }
    match tokio::time::timeout_at(deadline, exec(command)).await {
        Err(_) => return Err(format!("The wake command for {name}, `{command}`, was still running after {seconds} s.")),
        Ok(Err(why)) => return Err(format!("The wake command for {name}, `{command}`, {why}")),
        Ok(Ok(())) => {}
    }
    let wait = async {
        while !answers().await {
            tokio::time::sleep(POLL).await;
        }
    };
    tokio::time::timeout_at(deadline, wait).await.map_err(|_| late())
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
    fn answers_after(after: usize) -> (Arc<AtomicUsize>, impl Fn() -> BoxFuture<'static, bool> + Send + Sync + 'static) {
        let asked = Arc::new(AtomicUsize::new(0));
        let count = asked.clone();
        (asked, move || {
            let n = count.fetch_add(1, Ordering::SeqCst) + 1;
            async move { n > after }.boxed()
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
        let woke = wake_within("ok", "boat", &command, Duration::from_secs(10), false, answers).await;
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
        let first = wake_within("shared", "boat", &command, Duration::from_secs(10), false, answers);
        let joiners = (0..4).map(|_| {
            let command = command.clone();
            async move {
                // Started once the first is already running.
                tokio::time::sleep(Duration::from_millis(50)).await;
                assert!(is_waking("shared"));
                wake_within("shared", "boat", &command, Duration::from_secs(10), false, || async { panic!("only the first wake asks") }).await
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
        let error = wake_within("fails", "boat", command, Duration::from_secs(10), false, answers).await.unwrap_err();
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
        let error = wake_within("late", "boat", "true", Duration::from_millis(300), false, answers).await.unwrap_err();
        assert!(error.contains("boat did not answer within") && error.contains("`true`"), "{error}");
        assert!(!is_waking("late"));
        assert_eq!(failure("late"), Some(error.clone()));
        // The next start begins clean, and a connect clears it too.
        let (_, answers) = answers_after(0);
        wake_within("late", "boat", "true", Duration::from_secs(5), false, answers).await.unwrap();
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
        let error = wake_within("hung", "boat", "sleep 30", Duration::from_millis(300), false, answers).await.unwrap_err();
        assert!(error.contains("still running"), "{error}");
    }

    #[test]
    fn keeps_the_last_lines_short() {
        let long = "x".repeat(1000);
        let tail = tail(&format!("a\n\nb\n{long}\n"));
        assert_eq!(tail.lines().count(), 3);
        assert!(tail.ends_with('…') && tail.len() < 400, "{tail}");
    }
}
