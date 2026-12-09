//! Carbon things a Board message mentions: Pages, issues, Board tasks and threads,
//! canvases, MCP servers, skills, sessions and Atoms. A mention travels in the text as a
//! Markdown link, `[Title](carbon://<kind>/<id>)`, so every Board client still reads it
//! as words. The composer's picker searches here, and a woken Atom's prompt carries
//! each mention resolved again on the server, since a title can change after posting.
use serde::Serialize;
use std::{collections::HashSet, time::Duration};

pub(crate) const SCHEME: &str = "carbon://";
/// Kinds the picker offers, in the order it groups them.
pub(crate) const KINDS: &[&str] = &["page", "issue", "task", "thread", "canvas", "mcp", "skill", "session", "atom"];
/// Mentions resolved per message: a message naming more is cut, never refused.
const RESOLVE_MAX: usize = 20;
/// Picks the picker offers per kind.
const PER_KIND: usize = 6;
/// The longest the picker waits on Linear before answering without issues.
const ISSUE_WAIT: Duration = Duration::from_secs(3);

/// One Carbon thing, as the picker lists it and as an Atom's prompt names it.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Reference {
    pub kind: String,
    pub id: String,
    pub title: String,
    /// Where it lives: a channel, a project, a server's source.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// How an agent reaches it: a URL, a file path or a `carbon` command.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
}

/// A mention as written in a message: its kind, its id, and the label it was posted with.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Mention {
    pub kind: String,
    pub id: String,
    pub label: String,
    /// An issue's URL, carried in the link since a mention must open without a network.
    pub url: Option<String>,
}

fn decode(s: &str) -> String {
    super::http::percent_decode(s)
}

/// Every `[label](carbon://kind/id)` in `text`, once each, in order. Unknown kinds are
/// skipped, so a link someone typed by hand cannot name something Carbon never offered.
pub(crate) fn parse(text: &str) -> Vec<Mention> {
    let mut out: Vec<Mention> = Vec::new();
    let mut rest = text;
    while let Some(at) = rest.find(&format!("]({SCHEME}")) {
        let (before, after) = rest.split_at(at);
        let href_start = 2 + SCHEME.len();
        let Some(close) = after[href_start..].find(')') else { break };
        let href = &after[href_start..href_start + close];
        rest = &after[href_start + close..];
        let label = label_before(before);
        let (path, query) = href.split_once('?').unwrap_or((href, ""));
        let Some((kind, id)) = path.split_once('/') else { continue };
        if !KINDS.contains(&kind) || id.is_empty() {
            continue;
        }
        let url = query
            .split('&')
            .find_map(|pair| pair.strip_prefix("url="))
            .map(decode)
            .filter(|u| u.starts_with("https://") || u.starts_with("http://"));
        let mention = Mention { kind: kind.to_owned(), id: decode(id), label: label.trim().to_owned(), url };
        if !out.iter().any(|m| m.kind == mention.kind && m.id == mention.id) {
            out.push(mention);
        }
    }
    out
}

/// The link text ending at the end of `before`: back to the `[` no backslash escapes,
/// with the composer's escapes taken off again.
fn label_before(before: &str) -> String {
    let bytes = before.as_bytes();
    let open = (0..bytes.len()).rev().find(|&i| bytes[i] == b'[' && (i == 0 || bytes[i - 1] != b'\\'));
    open.map(|i| before[i + 1..].replace("\\[", "[").replace("\\]", "]")).unwrap_or_default()
}

fn first_line(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
    let mut out: String = line.chars().take(80).collect();
    if line.chars().count() > 80 {
        out.push('…');
    }
    out
}

fn matches(query: &str, fields: &[&str]) -> bool {
    query.is_empty() || fields.iter().any(|f| f.to_lowercase().contains(query))
}

/// The board's tasks and thread roots the owner reads, newest first.
fn board_items(query: &str) -> Vec<Reference> {
    let Some(engine) = super::engine() else { return vec![] };
    let state = engine.lock();
    let (mut tasks, mut threads) = (Vec::new(), Vec::new());
    let mut newest: Vec<_> = state.messages.values().collect();
    newest.sort_by_key(|m| std::cmp::Reverse(m.id));
    for m in newest {
        if m.deleted || m.re.is_some() {
            continue;
        }
        let title = first_line(&m.text);
        if !matches(query, &[&title, &m.channel, &m.id.to_string()]) {
            continue;
        }
        let item = Reference {
            kind: if m.task.is_some() { "task" } else { "thread" }.into(),
            id: m.id.to_string(),
            title: if title.is_empty() { format!("#{}", m.id) } else { title },
            detail: Some(m.channel.clone()),
            link: Some(format!("carbon board read {}", m.id)),
        };
        let list = if m.task.is_some() { &mut tasks } else { &mut threads };
        if list.len() < PER_KIND {
            list.push(item);
        }
        if tasks.len() >= PER_KIND && threads.len() >= PER_KIND {
            break;
        }
    }
    tasks.into_iter().chain(threads).collect()
}

async fn pages(query: &str) -> Vec<Reference> {
    let Ok(pages) = crate::pages::list_pages((!query.is_empty()).then(|| query.to_owned()), None, None).await else { return vec![] };
    pages.into_iter().take(PER_KIND).map(|p| page(&p.id, &p.title)).collect()
}

fn page(id: &str, title: &str) -> Reference {
    Reference { kind: "page".into(), id: id.into(), title: title.into(), detail: None, link: Some(format!("carbon pages read {id} --markdown")) }
}

async fn issues(query: &str) -> Vec<Reference> {
    if query.is_empty() || crate::issues::read_key().await.is_none() {
        return vec![];
    }
    let ask = crate::issues::IssueQuery {
        text: Some(query.to_owned()),
        scope: crate::issues::IssueScope::All,
        ..Default::default()
    };
    let Ok(Ok(found)) = tokio::time::timeout(ISSUE_WAIT, crate::issues::list_issues(ask, PER_KIND)).await else { return vec![] };
    found
        .into_iter()
        .map(|i| Reference { kind: "issue".into(), id: i.identifier, title: i.title, detail: i.team, link: Some(i.url) })
        .collect()
}

async fn canvases(query: &str) -> Vec<Reference> {
    all_canvases()
        .await
        .into_iter()
        .map(|n| n.reference)
        .filter(|r| matches(query, &[&r.title, &r.id, r.detail.as_deref().unwrap_or_default()]))
        .take(PER_KIND)
        .collect()
}

async fn mcp_servers(query: &str) -> Vec<Reference> {
    let Ok(sources) = crate::mcp_servers::list_mcp_servers().await else { return vec![] };
    sources
        .into_iter()
        .flat_map(|source| {
            let label = source.label.clone().unwrap_or_else(|| source.path.clone());
            let id = source.id;
            source.servers.into_iter().map(move |server| (format!("{id}\n{}", server.name), server.name, label.clone()))
        })
        .filter(|(_, name, from)| matches(query, &[name, from]))
        .take(PER_KIND)
        // Keyed like Settings' row, source and name, since two files can each hold a `github`.
        .map(|(id, name, from)| Reference { kind: "mcp".into(), id, title: name, detail: Some(from), link: None })
        .collect()
}

async fn skills(query: &str) -> Vec<Reference> {
    let Ok(listing) = crate::skills::list_skills(Some(false)).await else { return vec![] };
    let mut seen = HashSet::new();
    listing
        .roots
        .into_iter()
        .flat_map(|root| root.skills)
        .filter(|s| matches(query, &[&s.name, &s.description]) && seen.insert(s.path.clone()))
        .take(PER_KIND)
        .map(|s| skill(&s.path, &s.name, Some(s.description)))
        .collect()
}

fn skill(path: &str, name: &str, description: Option<String>) -> Reference {
    let file = std::path::Path::new(path);
    let link = if file.is_dir() { file.join("SKILL.md") } else { file.to_owned() };
    Reference {
        kind: "skill".into(),
        id: path.into(),
        title: name.into(),
        detail: description.filter(|d| !d.is_empty()).map(|d| first_line(&d)),
        link: Some(link.to_string_lossy().into_owned()),
    }
}

async fn sessions(query: &str) -> Vec<Reference> {
    let Ok(index) = crate::store::read_index().await else { return vec![] };
    index
        .into_iter()
        .rev()
        .filter(|s| matches(query, &[&s.title, &s.session_id, &s.project_path]))
        .take(PER_KIND)
        .map(|s| session(&s.session_id, &s.title, &s.cwd))
        .collect()
}

fn session(id: &str, title: &str, cwd: &str) -> Reference {
    Reference { kind: "session".into(), id: id.into(), title: title.into(), detail: Some(cwd.into()), link: Some(format!("carbon session ls --json, session id {id}")) }
}

async fn atoms(query: &str) -> Vec<Reference> {
    crate::atoms::board::roster()
        .await
        .into_iter()
        .filter(|a| matches(query, &[&a.name, &a.profile]))
        .take(PER_KIND)
        .map(atom)
        .collect()
}

fn atom(a: crate::atoms::board::BoardAtom) -> Reference {
    Reference {
        kind: "atom".into(),
        link: a.channel.as_ref().map(|c| format!("Board channel {c}")),
        detail: Some(format!("@{}", a.profile)),
        id: a.id,
        title: a.name,
    }
}

/// What the picker offers for `query`, every kind searched at once. A kind that fails,
/// like Linear offline, offers nothing rather than failing the rest.
pub(crate) async fn search(query: &str) -> Vec<Reference> {
    let query = query.trim().to_lowercase();
    let q = query.as_str();
    let (pages, issues, canvases, mcp, skills, sessions, atoms) =
        tokio::join!(pages(q), issues(q), canvases(q), mcp_servers(q), skills(q), sessions(q), atoms(q));
    let board = board_items(q);
    [pages, issues, board, canvases, mcp, skills, sessions, atoms].into_iter().flatten().collect()
}

/// Whom a message's mentions are resolved for, so its prompt carries nothing its writer
/// couldn't read. A mention resolved for nobody keeps the label and id it was posted with.
pub(crate) struct Readers<'a> {
    /// The board the message came from: its tasks and threads are looked up there alone.
    pub board: Option<&'a dyn super::backend::Board>,
    /// Who must all be able to read a task or thread before its title and channel are
    /// shown: the writer and the recipient.
    pub principals: Vec<String>,
    /// Whether Carbon's own items (Pages, sessions, skills…) are looked up: only for the
    /// user writing as themselves, since nobody else holds any authority over them.
    pub local: bool,
}

/// A mention as it stands now, as far as `readers` may see it. Anything gone, unknown or
/// out of their reach keeps its posted label and id, so the prompt still says what the
/// writer meant.
async fn resolve_one(readers: &Readers<'_>, m: &Mention) -> Reference {
    let fallback = || Reference { kind: m.kind.clone(), id: m.id.clone(), title: m.label.clone(), detail: None, link: m.url.clone() };
    if matches!(m.kind.as_str(), "task" | "thread") {
        let Some(board) = readers.board else { return fallback() };
        return match board.mentioned(&m.id, &readers.principals).await {
            Some((text, channel)) => Reference {
                kind: m.kind.clone(),
                id: m.id.clone(),
                title: first_line(&text),
                detail: Some(channel),
                link: Some(format!("carbon board read {}", m.id)),
            },
            None => fallback(),
        };
    }
    if !readers.local {
        return fallback();
    }
    match m.kind.as_str() {
        "page" => match crate::pages::read_page(m.id.clone()).await {
            Ok(p) => page(&p.id, &p.title),
            Err(_) => fallback(),
        },
        "canvas" => Reference { link: Some(m.id.clone()), ..fallback() },
        "skill" => skill(&m.id, &m.label, None),
        "session" => match crate::store::get_session_index_item(&m.id).await {
            Ok(Some(s)) => session(&s.session_id, &s.title, &s.cwd),
            _ => fallback(),
        },
        "atom" => crate::atoms::board::roster().await.into_iter().find(|a| a.id == m.id).map(atom).unwrap_or_else(fallback),
        _ => fallback(),
    }
}

/// Every mention in `text`, resolved for `readers`, up to [`RESOLVE_MAX`].
pub(crate) async fn resolve(readers: &Readers<'_>, text: &str) -> Vec<Reference> {
    let mut out = Vec::new();
    for m in parse(text).iter().take(RESOLVE_MAX) {
        out.push(resolve_one(readers, m).await);
    }
    out
}

/// `encodeURIComponent`, as the composer writes an id, with `(` and `)` encoded too:
/// [`parse`] ends an href at its first `)`.
fn encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `[Title](carbon://kind/id)`, the composer's `referenceMarkdown`: brackets in the
/// title escaped and runs of space folded, so the link stays one link.
pub(crate) fn markdown(r: &Reference) -> String {
    let title = if r.title.trim().is_empty() { r.id.as_str() } else { r.title.trim() };
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ").replace('\\', "\\\\").replace('[', "\\[").replace(']', "\\]");
    let url = match (&r.link, r.kind.as_str()) {
        (Some(link), "issue") if link.starts_with("https://") || link.starts_with("http://") => format!("?url={}", encode(link)),
        _ => String::new(),
    };
    format!("[{title}]({SCHEME}{}/{}{url})", r.kind, encode(&r.id))
}

/// One Carbon item a `--ref` can name, and the other names it answers to.
#[derive(Clone, Debug, Default)]
pub(crate) struct Named {
    pub reference: Reference,
    /// A title, a profile, a source-qualified name: matched without case.
    pub aliases: Vec<String>,
}

/// Everything the refs of one post can name, loaded once for the kinds they ask for.
/// Board tasks and threads are not here: they are read off the post's own board.
#[derive(Default)]
pub(crate) struct Catalog {
    pub items: Vec<Named>,
    /// Lookups that fell short without failing the post, like Linear not answering.
    pub warnings: Vec<String>,
}

/// How long one issue lookup may hold a post up.
const ISSUE_LOOKUP: Duration = Duration::from_secs(5);

/// A ref as written, `kind:id`, split. The CLI checked the kind; a request from
/// elsewhere is checked again here.
pub(crate) fn split_ref(written: &str) -> anyhow::Result<(&str, &str)> {
    match written.split_once(':') {
        Some((kind, id)) if KINDS.contains(&kind) && !id.trim().is_empty() => Ok((kind, id.trim())),
        _ => anyhow::bail!("--ref {written}: write it as kind:id, with a kind of {}.", KINDS.join(", ")),
    }
}

impl Catalog {
    /// The items of each kind `written` names. Issues are looked up one by one, since
    /// the tracker is searched rather than listed.
    pub(crate) async fn load(written: &[String]) -> Self {
        let mut kinds: Vec<&str> = written.iter().filter_map(|w| split_ref(w).ok()).map(|(k, _)| k).collect();
        kinds.dedup();
        let mut out = Catalog::default();
        for kind in KINDS.iter().filter(|k| kinds.contains(k)) {
            match *kind {
                "session" => {
                    for s in crate::store::read_index().await.unwrap_or_default() {
                        out.items.push(Named { reference: session(&s.session_id, &s.title, &s.cwd), aliases: vec![] });
                    }
                }
                "page" => {
                    for p in crate::pages::list_pages(None, None, None).await.unwrap_or_default() {
                        out.items.push(Named { reference: page(&p.id, &p.title), aliases: vec![p.title] });
                    }
                }
                "canvas" => out.items.extend(all_canvases().await),
                "mcp" => {
                    for source in crate::mcp_servers::list_mcp_servers().await.unwrap_or_default() {
                        let label = source.label.clone().unwrap_or_else(|| source.path.clone());
                        for server in source.servers {
                            let aliases = vec![server.name.clone(), format!("{}/{}", source.id, server.name), format!("{label}/{}", server.name)];
                            let reference = Reference { kind: "mcp".into(), id: format!("{}\n{}", source.id, server.name), title: server.name, detail: Some(label.clone()), link: None };
                            out.items.push(Named { reference, aliases });
                        }
                    }
                }
                "skill" => {
                    let listing = crate::skills::list_skills(Some(false)).await.map(|l| l.roots).unwrap_or_default();
                    let mut seen = HashSet::new();
                    for s in listing.into_iter().flat_map(|root| root.skills).filter(|s| seen.insert(s.path.clone())) {
                        out.items.push(Named { reference: skill(&s.path, &s.name, Some(s.description)), aliases: vec![s.name] });
                    }
                }
                "atom" => {
                    for a in crate::atoms::board::roster().await {
                        let aliases = vec![a.name.clone(), a.profile.clone(), format!("@{}", a.profile)];
                        out.items.push(Named { reference: atom(a), aliases });
                    }
                }
                "issue" => {
                    for id in written.iter().filter_map(|w| split_ref(w).ok()).filter(|(k, _)| *k == "issue").map(|(_, id)| id) {
                        let (reference, warning) = issue(id).await;
                        out.items.push(Named { reference, aliases: vec![] });
                        out.warnings.extend(warning);
                    }
                }
                _ => {}
            }
        }
        out
    }

    /// The one item `kind:id` names: by id, else by a name only it answers to.
    pub(crate) fn pick(&self, kind: &str, id: &str) -> anyhow::Result<Reference> {
        let of_kind = || self.items.iter().filter(|n| n.reference.kind == kind);
        let wanted = if kind == "canvas" && id.starts_with('/') {
            std::fs::canonicalize(id).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| id.to_owned())
        } else {
            id.to_owned()
        };
        if let Some(found) = of_kind().find(|n| n.reference.id == wanted) {
            return Ok(found.reference.clone());
        }
        let lower = id.to_lowercase();
        let by_name: Vec<&Named> = of_kind().filter(|n| n.aliases.iter().any(|a| a.to_lowercase() == lower)).collect();
        match by_name.as_slice() {
            [one] => Ok(one.reference.clone()),
            [] => anyhow::bail!("--ref {kind}:{id}: no {} here by that id or name. {}", noun(kind), where_to_look(kind)),
            many => {
                let ids: Vec<String> = many.iter().map(|n| n.reference.id.replace('\n', "/")).collect();
                anyhow::bail!("--ref {kind}:{id}: several {}s go by that name. Name one by id: {}.", noun(kind), ids.join(", "))
            }
        }
    }
}

fn noun(kind: &str) -> &'static str {
    match kind {
        "session" => "session",
        "page" => "Page",
        "canvas" => "canvas",
        "mcp" => "MCP server",
        "skill" => "skill",
        "atom" => "Atom",
        "issue" => "issue",
        "task" => "Board task",
        _ => "Board thread",
    }
}

fn where_to_look(kind: &str) -> &'static str {
    match kind {
        "session" => "`carbon session ls --all --json` lists session ids.",
        "page" => "`carbon pages list` lists Pages.",
        "canvas" => "Name a canvas by its file's path or its name; `carbon canvas list` lists them.",
        "mcp" => "Name it as Settings does, or as <source>/<name>.",
        "skill" => "Name it by its name or its folder's path.",
        "atom" => "Name it by its name or Board profile.",
        _ => "",
    }
}

/// Every live canvas in every attached project, keyed by its file's path.
async fn all_canvases() -> Vec<Named> {
    let Ok(projects) = crate::projects::list_projects().await else { return vec![] };
    let mut out = Vec::new();
    for project in projects {
        let Ok(library) = crate::canvas_library::list(project.path.clone()).await else { continue };
        for (folder, name) in library.live() {
            let path = std::path::Path::new(&project.path).join("canvases").join(&folder).join(format!("{name}.canvas.json"));
            let path = path.to_string_lossy().into_owned();
            let aliases = vec![name.clone(), format!("{}/{name}", project.name)];
            out.push(Named { reference: Reference { kind: "canvas".into(), id: path.clone(), title: name, detail: Some(project.name.clone()), link: Some(path) }, aliases });
        }
    }
    out
}

/// An issue as its tracker names it now. A tracker that cannot answer still gets a
/// chip, with the id for a title and a warning, since a post should not wait on Linear.
async fn issue(id: &str) -> (Reference, Option<String>) {
    let github = crate::issues::IssueTracker::of(id) == crate::issues::IssueTracker::Github;
    let read = tokio::time::timeout(ISSUE_LOOKUP, crate::issues::get_issue(id.to_owned(), None)).await;
    match read {
        Ok(Ok(found)) => {
            let i = found.issue;
            (Reference { kind: "issue".into(), id: i.identifier, title: i.title, detail: i.team, link: Some(i.url) }, None)
        }
        failed => {
            let why = match failed {
                Ok(Err(e)) => format!("{e:?}"),
                _ => "it didn't answer in time".into(),
            };
            // A GitHub issue's page follows from its id, so its chip still opens.
            let link = github
                .then(|| id.split_once('#').map(|(repo, n)| format!("https://github.com/{repo}/issues/{n}")))
                .flatten();
            let reference = Reference { kind: "issue".into(), id: id.into(), title: id.into(), detail: None, link };
            (reference, Some(format!("Couldn't read {id} from its tracker ({why}), so its chip shows the id alone.")))
        }
    }
}

/// A Board task or thread named by a post on `board` in `channel`. Its title and channel
/// show only where everyone reading `channel` may read it: the user alone, or the same
/// channel. Anywhere else it reads as its number, as #375 resolves a mention.
pub(crate) async fn board_item(board: &dyn super::backend::Board, kind: &str, id: &str, channel: &str, shared: bool) -> anyhow::Result<Reference> {
    let thread = board.thread(id).await.map_err(|_| anyhow::anyhow!("--ref {kind}:{id}: no Board message #{id}."))?;
    let root = thread.message;
    let is_task = root.task.as_ref().is_some_and(|t| !t.is_null());
    if kind == "task" && !is_task {
        anyhow::bail!("--ref task:{id}: #{} is a thread, not a task. Write --ref thread:{id}.", root.id);
    }
    let fallback = Reference {
        kind: kind.into(),
        id: root.id.clone(),
        title: format!("{} #{}", if kind == "task" { "Task" } else { "Thread" }, root.id),
        detail: None,
        link: Some(format!("carbon board read {}", root.id)),
    };
    if shared && root.channel != channel {
        return Ok(fallback);
    }
    Ok(match board.mentioned(&root.id, &[board.principal()]).await {
        Some((text, at)) if !first_line(&text).is_empty() => Reference { title: first_line(&text), detail: Some(at), ..fallback },
        _ => fallback,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mentions_are_read_back_out_of_markdown_once_each() {
        let text = "See [Q3 roadmap](carbon://page/01JPAGE) and [CBN-12 Fix login](carbon://issue/CBN-12?url=https%3A%2F%2Flinear.app%2Fx%2Fissue%2FCBN-12), \
            [Roadmap again](carbon://page/01JPAGE), [Board](carbon://canvas/%2FUsers%2Fa%2Fp%2Fcanvases%2FBoard.canvas.json), \
            [evil](carbon://shell/rm), [plain](https://example.com) and [js](carbon://issue/X-1?url=javascript%3Aalert(1)).";
        let found = parse(text);
        let ids: Vec<(&str, &str)> = found.iter().map(|m| (m.kind.as_str(), m.id.as_str())).collect();
        assert_eq!(ids, [("page", "01JPAGE"), ("issue", "CBN-12"), ("canvas", "/Users/a/p/canvases/Board.canvas.json"), ("issue", "X-1")]);
        assert_eq!(found[0].label, "Q3 roadmap");
        assert_eq!(found[1].url.as_deref(), Some("https://linear.app/x/issue/CBN-12"));
        assert_eq!(found[3].url, None, "only a web link opens an issue");
        assert_eq!(parse(r"[Plan \[draft\] v2](carbon://page/p)")[0].label, "Plan [draft] v2");
    }

    fn named(kind: &str, id: &str, title: &str, aliases: &[&str]) -> Named {
        Named {
            reference: Reference { kind: kind.into(), id: id.into(), title: title.into(), detail: None, link: None },
            aliases: aliases.iter().map(|a| a.to_string()).collect(),
        }
    }

    fn catalog() -> Catalog {
        let mut issue = named("issue", "CBN-12", "Fix [login] (again)", &[]);
        issue.reference.link = Some("https://linear.app/x/issue/CBN-12".into());
        Catalog {
            items: vec![
                named("session", "0195aaaa-0000", "Rich Board posts", &[]),
                named("page", "01JPAGE", "Q3 roadmap", &["Q3 roadmap"]),
                named("canvas", "/p/canvases/Board.canvas.json", "Board", &["Board", "carbonhq/Board"]),
                named("mcp", "project:/p\ngithub", "github", &["github", "project:/p/github"]),
                named("mcp", "user\ngithub", "github", &["github", "user/github"]),
                named("skill", "/s/carbon", "carbon", &["carbon"]),
                named("atom", "a1", "Buildie", &["Buildie", "buildie", "@buildie"]),
                issue,
            ],
            warnings: vec![],
        }
    }

    #[test]
    fn every_local_kind_is_named_by_id_or_by_a_name_only_it_answers_to() {
        let c = catalog();
        let id = |kind: &str, written: &str| c.pick(kind, written).map(|r| r.id).map_err(|e| e.to_string());
        assert_eq!(id("session", "0195aaaa-0000").unwrap(), "0195aaaa-0000");
        assert_eq!(id("page", "01JPAGE").unwrap(), "01JPAGE");
        assert_eq!(id("page", "q3 ROADMAP").unwrap(), "01JPAGE");
        assert_eq!(id("canvas", "carbonhq/Board").unwrap(), "/p/canvases/Board.canvas.json");
        assert_eq!(id("mcp", "user/github").unwrap(), "user\ngithub");
        assert_eq!(id("skill", "carbon").unwrap(), "/s/carbon");
        assert_eq!(id("atom", "@buildie").unwrap(), "a1");
        assert_eq!(id("issue", "CBN-12").unwrap(), "CBN-12");
        let ambiguous = id("mcp", "github").unwrap_err();
        assert!(ambiguous.contains("several MCP servers") && ambiguous.contains("project:/p/github, user/github"), "{ambiguous}");
        assert!(id("session", "nope").unwrap_err().contains("carbon session ls --all --json"));
        assert!(id("page", "nope").unwrap_err().contains("carbon pages list"));
        assert!(id("atom", "a1x").unwrap_err().contains("no Atom here"));
        assert!(split_ref("shell:rm").is_err());
        assert!(split_ref("page:").is_err());
        assert_eq!(split_ref("page: 01J ").unwrap(), ("page", "01J"));
    }

    #[test]
    fn a_chip_is_written_as_the_composer_writes_it_and_reads_back_whole() {
        let c = catalog();
        for (kind, id) in [("session", "0195aaaa-0000"), ("page", "01JPAGE"), ("canvas", "Board"), ("mcp", "user/github"), ("skill", "carbon"), ("atom", "a1"), ("issue", "CBN-12")] {
            let r = c.pick(kind, id).unwrap();
            let text = markdown(&r);
            let back = parse(&format!("Done: {text} and more."));
            assert_eq!(back.len(), 1, "{text}");
            assert_eq!((back[0].kind.as_str(), back[0].id.as_str(), back[0].label.as_str()), (r.kind.as_str(), r.id.as_str(), r.title.as_str()), "{text}");
        }
        let issue = markdown(&c.pick("issue", "CBN-12").unwrap());
        assert_eq!(issue, r"[Fix \[login\] (again)](carbon://issue/CBN-12?url=https%3A%2F%2Flinear.app%2Fx%2Fissue%2FCBN-12)");
        assert_eq!(parse(&issue)[0].url.as_deref(), Some("https://linear.app/x/issue/CBN-12"));
        assert_eq!(markdown(&c.pick("mcp", "user/github").unwrap()), "[github](carbon://mcp/user%0Agithub)");
        let odd = Reference { kind: "canvas".into(), id: "/p/canvases/a (1).canvas.json".into(), title: "a (1)".into(), ..Default::default() };
        assert_eq!(parse(&markdown(&odd))[0].id, "/p/canvases/a (1).canvas.json", "a paren in an id cannot end the link");
    }

    #[tokio::test]
    async fn a_board_task_or_thread_shows_its_title_only_to_readers_who_may_see_it() {
        use crate::board::{backend::Board, scratch};
        let s = scratch::open();
        let b: &dyn Board = &s.board;
        let root = s.say("dev", "Release checklist\nmore");
        let reply = s.post(serde_json::json!({ "re": root, "text": "a reply" }));
        let thread = board_item(b, "thread", &reply, "atoms/buildie", false).await.unwrap();
        assert_eq!((thread.id.as_str(), thread.title.as_str(), thread.detail.as_deref()), (root.as_str(), "Release checklist", Some("dev")));
        // Others read the post's channel: a thread elsewhere reads as its number alone.
        let shared = board_item(b, "thread", &root, "atoms/buildie", true).await.unwrap();
        assert_eq!((shared.title, shared.detail), (format!("Thread #{root}"), None));
        let same_channel = board_item(b, "thread", &root, "dev", true).await.unwrap();
        assert_eq!(same_channel.title, "Release checklist");
        assert!(board_item(b, "task", &root, "dev", false).await.unwrap_err().to_string().contains("is a thread, not a task"));
        assert!(board_item(b, "thread", "404", "dev", false).await.unwrap_err().to_string().contains("no Board message #404"));
    }
}
