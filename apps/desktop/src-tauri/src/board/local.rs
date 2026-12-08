//! A throwaway `vb serve` for tests, from the `@vercel/board` dev dependency.
//! Everything it writes, its token included, lives under one temp dir.

use super::cli::{Cli, Target};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

pub(crate) struct Local {
    pub cli: Cli,
    pub dir: PathBuf,
    pub url: String,
    child: Child,
}

impl Drop for Local {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn vb() -> Option<PathBuf> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../node_modules/.bin/vb");
    path.exists().then_some(path)
}

/// A fresh board, or `None` where the dev dependency is not installed.
pub(crate) async fn start() -> Option<Local> {
    let Some(vb) = vb() else {
        eprintln!("skipped: no node_modules/.bin/vb; run pnpm install");
        return None;
    };
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let dir = std::env::temp_dir().join(format!("carbon-board-{}", uuid::Uuid::now_v7()));
    let xdg = dir.join("xdg");
    std::fs::create_dir_all(&xdg).unwrap();
    let child = Command::new(&vb)
        .args(["serve", "--port", &port.to_string(), "--no-inspect", "--no-open", "--dir"])
        .arg(dir.join(".board"))
        .env("XDG_CONFIG_HOME", &xdg)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("vb serve");
    let url = format!("http://127.0.0.1:{port}/api/board");
    let cli = Cli {
        program: vec![vb.to_string_lossy().into_owned()],
        target: Target::Url { url: url.clone() },
        token: None,
        home: None,
        xdg: Some(xdg),
    };
    let local = Local { cli, dir, url, child };
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        use super::cli::Board;
        if local.cli.whoami().await.is_ok() {
            return Some(local);
        }
        assert!(Instant::now() < deadline, "vb serve did not come up");
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

impl Local {
    /// Runs `vb` against this board as the user, for what a test sets up.
    pub async fn vb(&self, args: &[&str]) -> serde_json::Value {
        let mut all = args.to_vec();
        all.extend(["--url", &self.url]);
        let output = tokio::process::Command::new(&self.cli.program[0])
            .args(&all)
            .arg("--json")
            .env("XDG_CONFIG_HOME", self.cli.xdg.as_ref().unwrap())
            .output()
            .await
            .unwrap();
        let text = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success(), "vb {args:?}: {}{text}", String::from_utf8_lossy(&output.stderr));
        serde_json::from_str(&text[text.find('{').unwrap()..]).unwrap()
    }

    /// Posts a message and answers its ID.
    pub async fn post(&self, args: &[&str]) -> String {
        self.vb(&[&["post"], args].concat()).await["message"]["id"].as_str().unwrap().to_owned()
    }
}
