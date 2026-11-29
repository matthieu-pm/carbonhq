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

/// Reserve the main filename first so the filesystem resolves aliases before any source is written.
fn write_component_tree(
    output: &std::path::Path,
    markup: &str,
    files: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), String> {
    use std::fs::{self, File, OpenOptions};
    use std::io::{self, Write};
    use std::os::unix::fs::MetadataExt;

    let parent = output.parent().unwrap_or(std::path::Path::new("."));
    let mut created = Vec::new();
    let mut write = || -> io::Result<()> {
        let mut main = match File::create_new(output) {
            Ok(file) => {
                created.push(output.to_owned());
                file
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => OpenOptions::new().write(true).open(output)?,
            Err(e) => return Err(e),
        };
        let target = main.metadata()?;
        let mut companions = Vec::new();
        for (name, content) in files {
            let valid = name.split_once('.').is_some_and(|(stem, ext)| {
                matches!(ext, "css" | "tsx")
                    && stem.strip_prefix("CanvasLayer").is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
            });
            if !valid {
                return Err(io::Error::other("Invalid component filename"));
            }
            let source = content.as_str().ok_or_else(|| io::Error::other("Missing component source"))?;
            let path = parent.join(name);
            match File::create_new(&path) {
                Ok(file) => {
                    created.push(path);
                    companions.push((file, source));
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                    let existing = fs::metadata(&path)?;
                    if existing.dev() == target.dev() && existing.ino() == target.ino() {
                        return Err(io::Error::other("Output collides with a component filename"));
                    }
                    if fs::read(&path)? != source.as_bytes() {
                        return Err(io::Error::other(format!("Component already exists: {}", path.display())));
                    }
                }
                Err(e) => return Err(e),
            }
        }
        for (mut file, source) in companions {
            file.write_all(source.as_bytes())?;
        }
        main.write_all(markup.as_bytes())?;
        main.set_len(markup.len() as u64)
    };
    if let Err(error) = write() {
        for path in created {
            let _ = fs::remove_file(path);
        }
        return Err(error.to_string());
    }
    Ok(())
}

/// All commands print JSON so an agent can pass returned IDs to the next action.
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
    let mut output = None;
    let mut image_output = None;
    let mut jsx = false;
    match &mut args.command {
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
        CanvasCommand::FillImage { out, .. } => image_output = Some(std::mem::take(out)),
        CanvasCommand::ExportJsx { out, .. } => {
            jsx = true;
            output = out.take();
        }
        CanvasCommand::ExportSvg(a)
        | CanvasCommand::Preview {
            action: PreviewAction::ExportSvg(a),
            ..
        } => output = a.out.take(),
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
            if let Some(path) = image_output {
                use base64::{engine::general_purpose::STANDARD, Engine};
                let encoded = data
                    .pointer("/data/base64")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing fill image")?;
                let bytes = STANDARD.decode(encoded).map_err(|e| e.to_string())?;
                std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
                println!("{}", serde_json::json!({"path":path}));
                return Ok(());
            }
            if let Some(path) = output {
                let markup = data
                    .pointer(if jsx { "/data/jsx" } else { "/data/markup" })
                    .and_then(|v| v.as_str())
                    .ok_or("Missing exported markup")?;
                if let Some(files) = data.pointer("/data/files").and_then(|v| v.as_object()).filter(|f| jsx && !f.is_empty()) {
                    write_component_tree(std::path::Path::new(&path), markup, files)?;
                } else {
                    std::fs::write(path, markup).map_err(|e| e.to_string())?;
                }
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

    #[test]
    fn component_export_rolls_back_on_output_aliases_and_conflicts() {
        let dir = std::env::temp_dir().join(format!("canvas-export-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let output = dir.join("Design.tsx");
        let files = serde_json::json!({"CanvasLayer1.css":"css", "CanvasLayer1.tsx":"component"});
        let files = files.as_object().unwrap();
        let component = dir.join("CanvasLayer1.tsx");
        std::fs::write(&component, "existing").unwrap();
        assert!(super::write_component_tree(&output, "main", files).is_err());
        assert!(!output.exists() && !dir.join("CanvasLayer1.css").exists());
        std::fs::hard_link(&component, &output).unwrap();
        assert!(super::write_component_tree(&output, "main", files).unwrap_err().contains("collides"));
        assert_eq!(std::fs::read_to_string(component).unwrap(), "existing");
        std::fs::remove_dir_all(dir).unwrap();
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
