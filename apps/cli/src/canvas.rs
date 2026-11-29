use carbon_proto::{
    canvas::{CanvasCommand, CanvasRequest, LayerAction, PreviewAction},
    Request, Response,
};

#[derive(clap::Args)]
pub struct CanvasArgs {
    /// Attached project path on the target machine. Defaults to the current Git project or directory.
    #[arg(long, global = true)]
    project: Option<String>,
    /// Folder within the project's canvas library.
    #[arg(long, global = true, default_value = "")]
    folder: String,
    /// Canvas name returned by create or list.
    #[arg(long, global = true)]
    canvas: Option<String>,
    /// Apply a document edit only at this revision.
    #[arg(long, global = true)]
    revision: Option<String>,
    /// Headless window size in CSS pixels, e.g. 1280x720 (default 1440x900).
    #[arg(long, global = true, value_parser = viewport)]
    viewport: Option<[u16; 2]>,
    /// Board size for percentage lengths. Defaults to the viewport.
    #[arg(long, global = true, value_parser = viewport)]
    board_size: Option<[u16; 2]>,
    /// Inherited CSS font shorthand for headless layout. Use boardFont from view state.
    #[arg(long, global = true)]
    board_font: Option<String>,
    #[command(subcommand)]
    command: CanvasCommand,
}

fn viewport(value: &str) -> Result<[u16; 2], String> {
    let (w, h) = value.split_once('x').ok_or("Use WIDTHxHEIGHT")?;
    let dimension = |s: &str| {
        s.parse::<u16>()
            .ok()
            .filter(|n| (1..=16384).contains(n))
            .ok_or("Viewport dimensions must be 1–16384")
    };
    Ok([dimension(w)?, dimension(h)?])
}

/// Fills a React layer's source from a local file or stdin, since the server may be another machine.
fn read_source(
    value: &mut Option<String>,
    file: Option<String>,
    stdin: Option<String>,
    flags: &str,
) -> Result<(), String> {
    use std::io::Read;
    // Matches the document validator's cap, so an oversized file fails here rather than over the wire.
    const LIMIT: u64 = 512 * 1024;
    let reader: Option<Box<dyn Read>> = match (file, stdin) {
        (Some(path), _) => Some(Box::new(
            std::fs::File::open(&path).map_err(|e| format!("{path}: {e}"))?,
        )),
        (None, Some(_)) => Some(Box::new(std::io::stdin())),
        _ => None,
    };
    if let Some(reader) = reader {
        let mut bytes = Vec::new();
        reader
            .take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > LIMIT {
            return Err("Source exceeds 512 KiB".into());
        }
        *value = Some(String::from_utf8(bytes).map_err(|e| e.to_string())?);
    }
    match value {
        None => Err(format!("Provide {flags}")),
        Some(text) if text.len() as u64 > LIMIT => Err("Source exceeds 512 KiB".into()),
        Some(_) => Ok(()),
    }
}

enum Output {
    Json,
    Svg(String),
    Binary(Option<String>),
}

/// Stage beside the destination so a failed write leaves its previous contents intact.
fn save_binary(
    bytes: &[u8],
    destination: Option<&std::path::Path>,
) -> std::io::Result<std::path::PathBuf> {
    use std::io::Write;
    let mut builder = tempfile::Builder::new();
    builder.prefix("carbon-canvas-").suffix(".png");
    let mut file = if let Some(path) = destination {
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(std::path::Path::new("."));
        builder.tempfile_in(parent)?
    } else {
        builder.tempfile()?
    };
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    if let Some(path) = destination {
        file.persist(path)?;
        Ok(path.to_owned())
    } else {
        Ok(file.keep()?.1)
    }
}

/// Print document results as JSON and binary export destinations as local paths.
pub fn run(mut args: CanvasArgs) -> Result<(), String> {
    let project = match args.project {
        Some(path) => path,
        None => {
            let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
            super::repo_root(&cwd).unwrap_or_else(|| cwd.display().to_string())
        }
    };
    if let CanvasCommand::Preview { session, .. } = &mut args.command {
        if session.is_none() {
            *session = super::parent_session_id();
        }
    }
    let mut output = Output::Json;
    match &mut args.command {
        CanvasCommand::Screenshot { out, .. } | CanvasCommand::Preview { action: PreviewAction::Screenshot { out, .. }, .. } => {
            output = Output::Binary(out.take());
        }
        CanvasCommand::Export { out, .. } => output = Output::Binary(Some(std::mem::take(out))),
        CanvasCommand::ImportSvg(a)
        | CanvasCommand::Preview {
            action: PreviewAction::ImportSvg(a),
            ..
        } => {
            use std::io::Read;
            let reader: Option<Box<dyn Read>> = if let Some(path) = a.file.take() {
                Some(Box::new(
                    std::fs::File::open(path).map_err(|e| e.to_string())?,
                ))
            } else if a.stdin.take().is_some() {
                Some(Box::new(std::io::stdin()))
            } else {
                None
            };
            if let Some(reader) = reader {
                let mut text = String::new();
                reader
                    .take((5 << 20) + 1)
                    .read_to_string(&mut text)
                    .map_err(|e| e.to_string())?;
                a.markup = Some(text);
            }
            let markup = a.markup.as_ref().ok_or("Provide --file, --markup or -")?;
            if markup.len() > 5 << 20 {
                return Err("SVG exceeds 5 MB".into());
            }
        }
        CanvasCommand::ExportSvg(a)
        | CanvasCommand::Preview {
            action: PreviewAction::ExportSvg(a),
            ..
        } => {
            if let Some(path) = a.out.take() {
                output = Output::Svg(path);
            }
        }
        CanvasCommand::Layer(LayerAction::Code { code, file, stdin, .. })
        | CanvasCommand::Preview {
            action: PreviewAction::Layer(LayerAction::Code { code, file, stdin, .. }),
            ..
        } => read_source(code, file.take(), stdin.take(), "--file, --code or -")?,
        CanvasCommand::Layer(LayerAction::Css { css, file, stdin, clear, .. })
        | CanvasCommand::Preview {
            action: PreviewAction::Layer(LayerAction::Css { css, file, stdin, clear, .. }),
            ..
        } => {
            if !*clear {
                read_source(css, file.take(), stdin.take(), "--file, --css, - or --clear")?
            }
        }
        _ => {}
    }
    let request = CanvasRequest {
        session_id: super::parent_session_id(),
        project,
        folder: args.folder,
        canvas: args.canvas,
        revision: args.revision,
        command: args.command,
        viewport: args.viewport,
        board_size: args.board_size,
        board_font: args.board_font,
    };
    match super::send(Request::Canvas(request))? {
        Response::Canvas { data } => {
            if let Output::Binary(destination) = output {
                use base64::{engine::general_purpose::STANDARD, Engine};
                let encoded = data.pointer("/data/bytes").and_then(|v| v.as_str()).ok_or("Missing canvas file")?;
                let bytes = STANDARD.decode(encoded).map_err(|e| e.to_string())?;
                let path = save_binary(&bytes, destination.as_deref().map(std::path::Path::new))
                    .map_err(|e| format!("Could not save canvas export: {e}"))?;
                println!("{}", path.display());
                return Ok(());
            }
            if let Output::Svg(path) = output {
                let markup = data
                    .pointer("/data/markup")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing SVG markup")?;
                std::fs::write(path, markup).map_err(|e| e.to_string())?;
            }
            println!(
                "{}",
                serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?
            );
            Ok(())
        }
        Response::Error { message } => Err(message),
        other => Err(super::unexpected(other)),
    }
}

#[cfg(test)]
mod tests {
    use super::read_source;

    #[cfg(unix)]
    #[test]
    fn binary_exports_are_private_and_replace_the_destination() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let tmp = super::save_binary(b"png", None).unwrap();
        let mode = std::fs::metadata(&tmp).unwrap().permissions().mode();
        assert_eq!(mode & 0o077, 0);
        std::fs::remove_file(tmp).unwrap();

        let dir = tempfile::tempdir().unwrap();
        let dst = dir.path().join("design.pdf");
        std::fs::write(&dst, b"original").unwrap();
        let inode = std::fs::metadata(&dst).unwrap().ino();
        super::save_binary(b"new pdf", Some(&dst)).unwrap();
        assert_ne!(inode, std::fs::metadata(&dst).unwrap().ino());
        assert_eq!(std::fs::read(&dst).unwrap(), b"new pdf");
        assert!(super::save_binary(b"cannot replace directory", Some(dir.path())).is_err());
        assert_eq!(std::fs::read(&dst).unwrap(), b"new pdf");
    }

    #[test]
    fn oversized_utf8_file_reports_the_source_limit() {
        let path = std::env::temp_dir().join(format!("carbon-canvas-source-{}", uuid::Uuid::new_v4()));
        std::fs::write(&path, "🌱".repeat(131_073)).unwrap();
        let result = read_source(&mut None, Some(path.display().to_string()), None, "--file");
        std::fs::remove_file(path).unwrap();
        assert_eq!(result.unwrap_err(), "Source exceeds 512 KiB");
    }
}
