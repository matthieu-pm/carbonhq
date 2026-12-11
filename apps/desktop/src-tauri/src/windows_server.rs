use crate::{machines, serve, servers, store};
use anyhow::{bail, Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::time::{sleep, timeout};
use tokio_tungstenite::tungstenite::Message;
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

static STOPPED: AtomicBool = AtomicBool::new(false);

/// Handle login, installer and shutdown requests without starting WebView2.
pub async fn handle_command() -> Option<Result<()>> {
    match std::env::args_os().nth(1)?.to_str()? {
        "--background" => Some(supervise().await),
        "--prepare-update" => Some(stop_server(true).await),
        "--stop-server" => Some(stop().await),
        "--install-cli" => Some(crate::cli::configure(true)),
        "--uninstall-cli" => Some(crate::cli::configure(false)),
        _ => None,
    }
}

fn acquire(home: &Path, name: &str) -> Result<Option<File>> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(home.join(name))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(e)) => Err(e.into()),
    }
}

fn running(home: &Path) -> Result<bool> {
    Ok(acquire(home, "supervisor.lock")?.is_none() || acquire(home, "serve.lock")?.is_none())
}

fn command(mode: &str) -> Result<Command> {
    let mut cmd = Command::new(std::env::current_exe()?);
    cmd.arg(mode)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null());
    Ok(cmd)
}

/// Login and a simultaneous app launch must share one restart loop.
async fn supervise() -> Result<()> {
    let home = store::get_home_app_dir().await?;
    let Some(_guard) = acquire(&home, "supervisor.lock")? else {
        return Ok(());
    };
    let mut failures = 0;
    loop {
        if acquire(&home, "serve.lock")?.is_none() {
            return Ok(());
        }
        let started = std::time::Instant::now();
        let log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(home.join(serve::SERVER_LOG))?;
        let mut cmd = command("--serve")?;
        cmd.stdout(log.try_clone()?).stderr(log);
        let bin = std::env::current_exe()?.with_file_name("bin");
        if bin.join("carbon.exe").is_file() {
            let path = std::env::var_os("PATH").unwrap_or_default();
            cmd.env(
                "PATH",
                std::env::join_paths(std::iter::once(bin).chain(std::env::split_paths(&path)))?,
            );
        }
        let status = tokio::process::Command::from(cmd).status().await?;
        if status.success() {
            return Ok(());
        }
        if status.code() == Some(75) || started.elapsed() > Duration::from_secs(60) {
            failures = 0;
        } else {
            failures += 1;
            if failures >= 5 {
                bail!(
                    "Carbon server repeatedly failed to start. See {}",
                    home.join(serve::SERVER_LOG).display()
                );
            }
        }
        sleep(Duration::from_secs(1 << failures)).await;
    }
}

/// A detached child survives the last window closing.
pub async fn ensure() -> Result<()> {
    let home = store::get_home_app_dir().await?;
    if !STOPPED.load(Ordering::Acquire) && !running(&home)? {
        command("--background")?
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
    }
    Ok(())
}

/// Stop only the server that authenticates for this home, never a PID left by a previous run.
async fn request_stop(updating: bool) -> Result<()> {
    let home = store::get_home_app_dir().await?;
    if !running(&home)? {
        return Ok(());
    }
    if !updating {
        let endpoint =
            crate::orchestration::socket_path().context("No Carbon pipe for this home")?;
        tokio::task::spawn_blocking(move || {
            use std::io::Write;
            let mut pipe = carbon_proto::windows::connect(&endpoint.to_string_lossy())?;
            pipe.write_all(carbon_proto::windows::STOP_SERVER.as_bytes())
        })
        .await??;
        return wait_for_exit(&home).await;
    }
    let (url, token, _) = servers::local_address().await.map_err(anyhow::Error::msg)?;
    let (mut socket, _) = machines::admit_with(&url, json!({"v":serve::PROTOCOL,"token":token}))
        .await
        .map_err(anyhow::Error::msg)?;
    socket
        .send(Message::text(
            json!({"id":1,"cmd":"stop_for_update"}).to_string(),
        ))
        .await?;
    while let Some(Ok(message)) = socket.next().await {
        match message {
            Message::Close(_) => break,
            Message::Text(text) => {
                let frame: Value = serde_json::from_str(&text)?;
                if frame["id"] == 1 {
                    if let Some(reason) = frame["err"].as_str() {
                        bail!("{reason}");
                    }
                }
            }
            _ => {}
        }
    }
    wait_for_exit(&home).await
}

async fn wait_for_exit(home: &Path) -> Result<()> {
    while running(home)? {
        sleep(Duration::from_millis(100)).await;
    }
    Ok(())
}

/// Hold reconnection until the installer has replaced the running binaries.
pub async fn stop_server(updating: bool) -> Result<()> {
    STOPPED.store(true, Ordering::Release);
    let result = timeout(Duration::from_secs(12), request_stop(updating))
        .await
        .context("The local server did not stop in time")
        .and_then(|r| r);
    if result.is_err() {
        resume();
    }
    result
}

pub fn resume() {
    STOPPED.store(false, Ordering::Release);
}

/// A complete quit explicitly ends running turns.
pub async fn stop() -> Result<()> {
    stop_server(false).await
}
