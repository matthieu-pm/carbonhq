# Atoms

Atoms are always-on assistants (CBN-355), reached from the rail above Spaces. One general Atom, Atlas, is made the first time the page opens. Users add specialists from templates (Reviewer, Triage, Ops, Briefing) or start a blank one and define it by talking to it. The design follows Dray's bots, Grok Bot's specialists and Hermes Agent's profiles.

## What an Atom is

**An Atom is one endless session running in its own folder.** [atoms.rs](../src-tauri/src/atoms.rs) keeps the record in `<home>/atoms.json` and the folder at `<home>/atoms/<id>/`:

- `AGENTS.md`: the Atom's own file. Its `# ` heading is the name, the line under it is the role, and `## Standing rules` follows. The page and the roster read the name and role from here, never from `atoms.json`, so a blank Atom names itself by rewriting this file. Rename rewrites the heading.
- `memory/`: one fact per file, written by the Atom. Nothing is loaded until it looks, as in Dray.
- `ATOM.md` and `CLAUDE.md`: Carbon's, rewritten at every server start so an update reaches every Atom. `CLAUDE.md` is `@ATOM.md` and `@AGENTS.md`, since Claude Code reads that file and not `AGENTS.md`. Codex reads `AGENTS.md` alone, so the first prompt also names `ATOM.md`. The text is [atoms/ATOM.md](../src-tauri/src/atoms/ATOM.md).
- `<home>/atoms/roster.md`: every Atom with its role and session id, then the attached projects. It is a file, not part of `ATOM.md`, because a session reads its instructions once and Atoms come and go while it runs.

**The session exists before anyone messages it.** Creating an Atom sends a first turn of its own (greet, or ask for a role on a blank one). Routines and other Atoms address the Atom by session id, and an id with no session behind it would refuse them. The first turn costs one model call per Atom. That is why `atom_list` only makes Atlas when the open page passes a harness. A reader who never opens Atoms pays nothing. It does so once per home: the first create sets `seeded` in `atoms.json`, so deleting every Atom leaves the empty page instead of a fresh Atlas on the next poll.

**Reset mints a new session id and deletes the old transcript.** The folder, and so role, memory and routines, carries over. Switch agent is a reset onto another harness, since a session's harness is fixed at creation.

## Where it shows

**An Atom's chat is an ordinary session drawn on its own page.** `App` renders the real `Chat` and `ChatInput` for it (`atomChat`, `atomComposer`), sending through `handleSendMsg` with a target, as the canvas chat does. Picks made in its composer ride `atomPicks` until the send records them on the session. The Atom's chat id joins `onScreenKey`, so it loads, is marked read and takes its backlog like any pane.

**Atom chats stay out of the Tasks sidebar and the home cards by path.** Every Atom's `project_path` sits under `<home>/atoms/`, which `atom_list` returns as `root`, and `isAtomSession` filters on that prefix. A path rather than a flag on the index, so a reset Atom's old chat stays out too, and the index and the iOS wire stay unchanged.

**The page reads Atom chats off the active list, whichever list the sidebar shows.** The sidebar holds one side of the settled split at a time. While it shows settled sessions, `useAtoms` reads the active list itself on its own clock (`active`), or the Atom's chat would never load and its Tasks tab would empty.

**An Atom's finished turn raises no Done notice.** Routines and handoffs end turns all day, and the rail's dot already says one is unread. `setQuietSessions` hands `announce` the Atom chat ids; a question an Atom asks still announces, and clicking any notice for an Atom opens the Atoms page, never the Tasks view.

**Sessions an Atom starts are ordinary sessions.** They show in the sidebar and in the Atom's Tasks tab, joined on `parentSessionId`. A card waiting in one lights the Atom's row, the rail button and a "Waiting on you" strip over the composer. PR state comes from the sidebar's own marks.

**Atoms live on This Mac's server only.** Every call goes to `LOCAL`. That keeps "always on while the app is on" true: the server outlives the window, so routines keep firing after Quit and stop with Quit and stop sessions.

## Routines

A routine is a scheduled prompt sent into the Atom's own session, unlike an automation, which opens a new session per run. Schedules reuse the automation `Schedule` and its editor fields (`ScheduleFields`). The clock ticks every 5s and moves the cursor before the run, so a slow check is never claimed twice. A routine runs once at a time: `Service::running` holds it for the run, so Run now beside a scheduled run is refused rather than sending the prompt twice. The prompt arrives with `from` set to the Atom's own session id and the title `Routine: <name>`, so the transcript draws it as relayed rather than typed. A running turn queues it, as a typed follow-up would.

**A check wakes the Atom only when its output changes.** It is a shell command run in the Atom's folder with a 60s limit. The first run records a baseline and sends nothing. Later runs compare a SHA-256 of stdout (plus the exit code and stderr on failure) and send the prompt with the new output, cut to 4000 characters, only when the hash moved. Never `DefaultHasher`: the hash is saved, and that one may change between Rust releases. Editing the check clears the baseline, and a run that started on the old command doesn't write its hash over the cleared one.

## Handoff

Atoms hand work to each other with `carbon session send <session id>`, reading ids from `roster.md`. The receiving Atom sees the sender's name and id and answers the same way. `ATOM.md` limits a request to one hop, since nothing in the server breaks a loop.

## Not built

- Event triggers beyond a check: no Slack, GitHub or Linear webhooks.
- A one-off reminder an Atom sets for itself. It can ask the user to add a routine.
- Atoms on other machines, and on the iOS app.
- Group chats of several Atoms, as in Grok Bot.
