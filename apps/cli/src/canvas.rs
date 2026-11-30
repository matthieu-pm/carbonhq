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
    command: CanvasCliCommand,
}

#[derive(clap::Subcommand)]
enum CanvasCliCommand {
    /// Read the canvas design guide or one section.
    Guide { topic: Option<GuideTopic> },
    #[command(flatten)]
    Document(CanvasCommand),
}

#[derive(Clone, Copy, clap::ValueEnum)]
enum GuideTopic {
    Workflow,
    Styles,
    Handoff,
    Review,
}

impl GuideTopic {
    fn text(self) -> &'static str {
        match self {
            Self::Workflow => include_str!("../guide/workflow.md"),
            Self::Styles => include_str!("../guide/styles.md"),
            Self::Handoff => include_str!("../guide/handoff.md"),
            Self::Review => include_str!("../guide/review.md"),
        }
    }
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

/// Serve the guide locally and send canvas operations to the target machine.
pub fn run(args: CanvasArgs) -> Result<(), String> {
    use clap::ValueEnum;
    let mut command = match args.command {
        CanvasCliCommand::Guide { topic } => {
            let sections = match &topic {
                Some(section) => std::slice::from_ref(section),
                None => GuideTopic::value_variants(),
            };
            let text = sections.iter().map(|section| section.text()).collect::<Vec<_>>();
            print!("{}", text.join("\n"));
            return Ok(());
        }
        CanvasCliCommand::Document(command) => command,
    };
    let project = match args.project {
        Some(path) => path,
        None => {
            let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
            super::repo_root(&cwd).unwrap_or_else(|| cwd.display().to_string())
        }
    };
    if let CanvasCommand::Preview { session, .. } = &mut command {
        if session.is_none() {
            *session = super::parent_session_id();
        }
    }
    let mut output = None;
    match &mut command {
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
        } => output = a.out.take(),
        CanvasCommand::Layer(LayerAction::Html { markup, file, stdin, .. })
        | CanvasCommand::Preview {
            action: PreviewAction::Layer(LayerAction::Html { markup, file, stdin, .. }), ..
        } => read_source(markup, file.take(), stdin.take(), "--file, --markup or -")?,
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
    if let CanvasCommand::Layer(action)
    | CanvasCommand::Preview { action: PreviewAction::Layer(action), .. } = &mut command
    {
        if let LayerAction::Text { id, text, runs: Some(runs) } = action {
            serde_json::from_str::<Vec<serde_json::Value>>(runs)
                .map_err(|e| format!("Invalid --runs JSON: {e}"))?;
            *action = LayerAction::StyledText {
                id: std::mem::take(id),
                text: std::mem::take(text),
                runs: std::mem::take(runs),
            };
        }
    }
    // Structure reads print one line so an agent's context holds more of the tree.
    let compact = matches!(
        &command,
        CanvasCommand::Layer(action) | CanvasCommand::Preview { action: PreviewAction::Layer(action), .. }
            if matches!(action, LayerAction::Tree { .. } | LayerAction::Find { .. } | LayerAction::Info { .. } | LayerAction::List { parent: Some(_), .. })
    );
    let request = CanvasRequest {
        session_id: super::parent_session_id(),
        project,
        folder: args.folder,
        canvas: args.canvas,
        revision: args.revision,
        command,
        viewport: args.viewport,
        board_size: args.board_size,
        board_font: args.board_font,
    };
    match super::send(Request::Canvas(request))? {
        Response::Canvas { data } => {
            if let Some(path) = output {
                let markup = data
                    .pointer("/data/markup")
                    .and_then(|v| v.as_str())
                    .ok_or("Missing SVG markup")?;
                std::fs::write(path, markup).map_err(|e| e.to_string())?;
            }
            let json = if compact {
                serde_json::to_string(&data)
            } else {
                serde_json::to_string_pretty(&data)
            };
            println!("{}", json.map_err(|e| e.to_string())?);
            Ok(())
        }
        Response::Error { message } => Err(message),
        other => Err(super::unexpected(other)),
    }
}

#[cfg(test)]
mod tests {
    use super::{read_source, GuideTopic};
    use clap::{Parser, ValueEnum};

    #[test]
    fn guide_topics_have_named_sections_in_reading_order() {
        let topics = GuideTopic::value_variants();
        assert!(matches!(topics.first(), Some(GuideTopic::Workflow)));
        assert!(matches!(topics.last(), Some(GuideTopic::Review)));
        for topic in topics {
            let name = topic.to_possible_value().unwrap();
            let heading = topic.text().lines().next().unwrap().to_ascii_lowercase();
            assert_eq!(heading, format!("## {}", name.get_name()));
        }
    }

    #[test]
    fn duplicate_placement_flags_apply_to_saved_and_preview_edits() {
        #[derive(Parser)]
        struct Cli {
            #[command(flatten)]
            canvas: super::CanvasArgs,
        }

        for preview in [false, true] {
            let mut args = vec!["canvas"];
            if preview {
                args.push("preview");
            }
            args.extend(["layer", "duplicate", "row"]);
            for (flags, valid) in [
                (vec![], true),
                (vec!["--offset", "-4,8", "--count", "2"], true),
                (vec!["--x", "-4", "--y", "8"], true),
                (vec!["--x", "4"], false),
                (vec!["--count", "0"], false),
                (vec!["--x", "4", "--y", "8", "--offset", "2,2"], false),
            ] {
                assert_eq!(Cli::try_parse_from([args.clone(), flags].concat()).is_ok(), valid);
            }
        }
    }

    #[test]
    fn page_move_requires_one_destination() {
        let parse = |flags: &[&str]| {
            crate::Cli::try_parse_from(["carbon", "canvas", "page", "move", "p"].into_iter().chain(flags.iter().copied()))
        };
        assert!(parse(&[]).is_err());
        assert!(parse(&["--before", "a", "--index", "0"]).is_err());
        assert!(parse(&["--after", "d"]).is_ok());
    }

    #[test]
    fn fonts_accepts_names_or_used() {
        let parses = |args: &[&str]| crate::Cli::try_parse_from(args).is_ok();
        assert!(parses(&["carbon", "canvas", "fonts", "Helvetica Neue", "serif"]));
        assert!(parses(&["carbon", "canvas", "fonts", "--used"]));
        assert!(!parses(&["carbon", "canvas", "fonts"]));
        assert!(!parses(&["carbon", "canvas", "fonts", "--used", "serif"]));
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
