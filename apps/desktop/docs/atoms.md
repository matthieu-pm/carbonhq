# Atoms

Atoms are always-on assistants (CBN-355), reached from the rail above Spaces. A fresh roster is empty. Choose New Atom to give it a name, shape, color and agent. It learns its role from the conversation.

## What an Atom is

**An Atom is one endless session running in its own folder.** [atoms.rs](../src-tauri/src/atoms.rs) keeps the record in `<home>/atoms.json` and the folder at `<home>/atoms/<id>/`:

- `AGENTS.md`: the Atom's own file. Its `# ` heading is the name, the line under it is the role, and `## Standing rules` follows. The page and the roster read the name and role from here, never from `atoms.json`, so a blank Atom names itself by rewriting this file. Rename rewrites the heading.
- `memory/`: one fact per file, written by the Atom. Nothing is loaded until it looks, as in Dray.
- `ATOM.md` and `CLAUDE.md`: Carbon's, rewritten at every server start so an update reaches every Atom. `CLAUDE.md` is `@ATOM.md` and `@AGENTS.md`, since Claude Code reads that file and not `AGENTS.md`. Codex reads `AGENTS.md` alone, so the first prompt also names `ATOM.md`. The text is [atoms/ATOM.md](../src-tauri/src/atoms/ATOM.md).
- `<home>/atoms/roster.md`: every Atom with its role and session id, then the attached projects. It is a file, not part of `ATOM.md`, because a session reads its instructions once and Atoms come and go while it runs. It is rebuilt each minute as well as on every Atom change, since an Atom renames itself and projects are attached with no call into Atoms, and written only when it differs. The same pass sets each Atom's chat title to its live name, because `carbon session send` signs a handoff with that title.
- Memory edits from the page refuse links, at `memory/` or the file, and anything but a plain file (`plain_file`), or the editor could reach files outside the folder. A save holds one lock across its stamp check and its atomic write.

**The session exists before anyone messages it.** Creating an Atom sends a first turn asking what the user wants it to do. Routines and other Atoms can then address its session by id. Listing Atoms only reads the roster.

**Reset mints a new session id and deletes the old transcript.** The folder, and so role, memory and routines, carries over. Switch agent is a reset onto another harness, since a session's harness is fixed at creation. The sessions the Atom started move with it, in this order: the new chat starts, `store::reparent_children` files every child under it, `tasks::reparent` hands it every task whose result hasn't been sent yet, and only then is the old chat deleted. Out of that order, its tasks leave the Tasks tab, their results go to a deleted chat, and the delete takes every hidden child with it. Deleting an Atom detaches its children first (`store::detach_children`) for that last reason.

**A chat that never started is started at server start** (`restore_chats`). Create and reset record the new session id before its first turn makes the session, so a server stopped between the two would leave an Atom no routine or handoff can reach.

## Where it shows

**An Atom's chat is an ordinary session drawn on its own page.** `App` renders the real `Chat` and `ChatInput` for it (`atomChat`, `atomComposer`), sending through `handleSendMsg` with a target, as the canvas chat does. Picks made in its composer ride `atomPicks` until the send records them on the session. The Atom's chat id joins `onScreenKey`, so it loads, is marked read and takes its backlog like any pane.

**An Atom's chat shows what it said and made, never the tools it ran** (#281). `Chat` takes `view="messages"`, and each turn draws from `messageView` in [transcript.ts](../src/lib/transcript.ts): every assistant message in its place, never folded, with the pictures, recordings and generated images tools made between them. No tool row, no "N tool calls" line, no toggle. Errors, notices and queued prompts stay; reasoning, the checklist and the MCP proxy's "Sign in to this server" and "Connection failed" notices go with the tools, those two being repeated at every agent start. An MCP server that stopped mid-session still says so. Only prompts the user typed draw (#283): every prompt the server relays — another session's or Atom's message, a delegated task's result, a routine, the greeting on create and reset — carries `from`, which a typed prompt never does, so `messageView` drops those on the field alone, queued ones too, and keeps the Atom's answers. A turn left with nothing to draw is dropped whole, date included. Cards draw below the turns as in any chat. Since `working` clears once a tool block opens, the working indicator here shows for the whole open turn, or a long command would leave nothing moving on screen. A promptless turn that only ran tools draws nothing and takes no gap.

**An Atom's chat puts a time line above a message after a quiet hour** (#284): above the first row drawn, the first row of each local day, and any row coming an hour or more after the row drawn before it. `timeStamps` in [transcript.ts](../src/lib/transcript.ts) places them over `messageRows`, which is `messageView`'s own output, so a row the view hides neither opens a gap nor breaks one. Labels read "Today 12:51 PM", "Yesterday 3:20 PM", "Tue, Nov 3 12:51 PM", with the year outside this one (`stampTime`), in the system's locale and clock. `useToday` re-renders `Chat` at midnight, once a minute and when the window wakes, keyed on the day, the time zone and its offset, so Today, Yesterday and a moved zone all redraw without a reload. **A reply is timed from when it began streaming, the same live and on replay.** Its own `ts` is when it committed, seconds later, and the stream is never persisted, so `reply_start::stamp` in `ingest` writes its `block_start`'s `ts` onto the committed `assistant_text` as `startedAt`, for every harness that streams. The preview still streaming is placed from that same time (`useStreamingSince`), so the line keeps its place and minute through the commit and after a reload. A reply with no `startedAt` (nothing streamed it, or an older log) is read by its `ts`. The oldest mounted row always gets one, so a long chat's first stamp can drop once backfill mounts an older row close above it. A task's chat draws none.

**Atom chats stay out of the Tasks sidebar and the home cards by path.** Every Atom's `project_path` is `<home>/atoms/<v7 id>`. `isAtomSession` matches This Mac's `root` from `atom_list`, and that folder shape for any other server, since every server runs Atoms and `root` names only one home. A path rather than a flag on the index, so a reset Atom's old chat stays out too, and the index and the iOS wire stay unchanged.

**The Atom composer is its own.** Dictation targets it while the page is up (`atomComposerKey`), its model picker loads and refreshes This Mac's list for the Atom's agent (`loadModelsFor`), never the Tasks view's, and its picks clear only once the list it reads holds the send's record. Plan and subagent rows still open in the Tasks view, which is where those panels live.

**The page reads Atom chats off the active list, whichever list the sidebar shows.** The sidebar holds one side of the settled split at a time. While it shows settled sessions, `useAtoms` reads the active list itself on its own clock (`active`), or the Atom's chat would never load and its Tasks tab would empty.

**An Atom's finished turn raises no Done notice.** Routines and handoffs end turns all day, and the rail's dot already says one is unread. `setQuietSessions` hands `announce` the Atom chat ids; a question an Atom asks still announces, in every profile, since an Atom belongs to no project. Clicking a notice for an Atom, or for a hidden session one started, opens the Atoms page, never the Tasks view.

**Sessions an Atom starts are ordinary sessions.** They show in the sidebar and in the Atom's Tasks tab, joined on `parentSessionId`. A card waiting in one lights the Atom's row and the rail button. PR state comes from the sidebar's own marks.

**A task's permission cards and questions are answered in the Atom's chat** (#273). The Atom's `Chat` draws them after its own cards, under the task's title, which opens the task. They are the same components the task draws, read out of the task's own log (`atomChildAsks` in [atomAsks.ts](../src/lib/atomAsks.ts)), so the task loads with the Atom's chat while it holds one. Three rules:

- **Direct children only.** A session the task started has the task as its parent, so its cards stay with the task.
- **One card, two copies, one answer.** Both answer through `answerOnce` ([askClaims.ts](../src/lib/askClaims.ts)): the first click claims the ask and the other copy greys to Answered until the decision retires both. The server's single-shot reply backs it for other clients. Every error a backend path returns once the ask has closed — answered elsewhere, or its child gone, on any harness — reads as closed, never as an error; `CLOSED` in askClaims.ts lists each with its source, and a new one belongs there. A real failure still shows, and the card re-enables for a retry.
- **The live set decides, not the log.** A card shows only while `asksBySession` holds it, so a task that exits first takes its card out of the Atom.
- **A plan is saved under the task.** The ask is the only copy of a plan's text, so the Atom's `Chat` saves each child plan under the child's id while the card shows (`savePlans` in [plan.ts](../src/lib/plan.ts)). Approved from the Atom, the task's Plan tab still has it, even if the task was never opened.

What has no card to draw — a secret request, or a card in a session the task started — still shows in the "Waiting on you" strip over the composer. The strip lists a task by what is still uncovered (`uncoveredAsks`), never by whether it has a card: a task with its own card inline and a hidden session below it asking gets a row too, or the strip would hide the only sign of the hidden one.

**Atoms live on This Mac's server only.** Every call goes to `LOCAL`. A poll that reads what the last one did keeps the old object, since each new one re-renders all of `App`. That keeps "always on while the app is on" true: the server outlives the window, so routines keep firing after Quit and stop with Quit and stop sessions.

## Routines

A routine is a scheduled prompt sent into the Atom's own session, unlike an automation, which opens a new session per run. Schedules reuse the automation `Schedule` and its editor fields (`ScheduleFields`). The clock ticks every 5s and moves the cursor before the run, so a slow check is never claimed twice. A routine runs once at a time: `Service::running` holds it for the run, so Run now beside a scheduled run is refused rather than sending the prompt twice. The claim asks again under the lock whether the routine is still enabled and due, since the reader may have paused or moved it after the tick read the list. The prompt goes through the session's durable inbox, the way a task's result does, keyed `atom-routine-<routine>-<ms>`: a plain send can wait in the in-memory queue behind a running turn, and a server stopping then lost it while the saved hash hid the change from every later run. It arrives with `from` set to the Atom's own session id and the title `Routine: <name>`.

**A check wakes the Atom only when its output changes.** It is a shell command run in the Atom's folder with a 60s limit, in its own process group so a timeout kills what it started, with the full `binpath::child_path` PATH, since launchd's holds no `gh`. Each pipe keeps its first 64KB and drains the rest. A non-zero exit is a failed run, never output to compare: taken as the baseline, "command not found" read as unchanged forever. The first run records a baseline, shown under the routine, and sends nothing. Later runs compare a SHA-256 of stdout and send the prompt with the new output, cut to 4000 characters, only when the hash moved. Never `DefaultHasher`: the hash is saved, and that one may change between Rust releases. Editing the check clears the baseline, and a run that started on the old command doesn't write its hash over the cleared one.

## Handoff

Atoms hand work to each other with `carbon session send <session id>`, reading ids from `roster.md`. The receiving Atom sees the sender's name and id and answers the same way. `ATOM.md` limits a request to one hop, since nothing in the server breaks a loop.

## Not built

- Event triggers beyond a check: no Slack, GitHub or Linear webhooks.
- A one-off reminder an Atom sets for itself. It can ask the user to add a routine.
- Atoms on other machines, and on the iOS app.
- Group chats of several Atoms, as in Grok Bot.
