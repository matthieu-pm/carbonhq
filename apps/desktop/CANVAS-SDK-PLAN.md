# Canvas on UI SDK

Moving the canvas editor onto Vercel's UI SDK (`@ui-sdk/core`, `@ui-sdk/react`). Linear project: Canvas on UI SDK. The prototype (CBN-266) is [demo/canvas-sdk.html](demo/canvas-sdk.html).

## How we work

**One track, one step at a time.** A step is one issue. It is finished and checked before the next starts. Its issue is created when it starts, never earlier.

**The steps collect on one branch, `worktree-deft-peach-summit`, and nothing merges to `main` yet.** Step 1 alone would hand every build a smaller Design workspace. The branch merges once enough steps have landed that it is no longer a step back, and Matthieu decides when that is. Until then, `main` is merged into the branch often, so the gap never grows into its own job.

**Start from the demo, not from today's editor.** The demo already works. Each step adds one thing to it. We do not port the old editor file by file, and we do not chase parity in parallel lanes: the Canvas parity push did both, and reconciling the lanes became its own work.

**The new editor replaces today's at step 1.** From then on the Design workspace has fewer features than before, and each step gives some back. Nothing hides that gap: the `canvasEnabled` flag the server reports is read by no one, so Design is live in every build. That is why the branch waits. The old editor's files stay in the tree, unmounted, as the reference each step reads from. Step 10 deletes them.

**Every step extends the interaction check.** The demo's **Run interaction check** is the regression gate. A step adds checks for what it adds, and all of them pass before the step is called done. Pure logic (`doc.ts`, `guides.ts`) also gets vitest tests.

## What stays, whatever the step

- **The document format does not change.** Same `Document`, same files, same `carbon canvas` commands on the server. Only the editor that draws and edits it moves.
- **`CanvasSession` owns the document and its history.** The editor asks for a change (`session.change`) and for undo (`session.travel`). It keeps no undo stack of its own: an agent's edit and another window's edit arrive through the session, and a second history would drift from it.
- **Layout rules come from `layoutModel.ts`**, appearance from `document.ts`. The SDK supplies interaction, not layout or paint.
- **The SDK is pinned to an exact beta.** A bump is its own PR, with the interaction check run before and after.

## Steps

1. **Reproduce the demo in the app** (CBN-267). Move the editor out of `src/demo/canvasSdk` into `src/components/canvases/sdk`. Mount it where `CanvasEditor` mounts today ([CanvasLibrary.tsx](src/components/canvases/CanvasLibrary.tsx) and the session's Design tab in [App.tsx](src/App.tsx)), with the same props, so the shell's sidebar width, collapse and peek keep working. Read and save through `useCanvasDocument`: loading, error and conflict states, the saving mark, undo through the session. The demo page stays and mounts the same component over a faked file. The floating composer's slot is kept too, one line, or the Design tab would have no way to talk to its agent. *Not in this step:* anything else the demo lacks.
2. **Agents** (CBN-269). The visible editor in the Design workspace or a session’s Design tab answers `carbon canvas view state`, `page`, `select`, `tool`, `pan`, `zoom`, `fit`, `undo`, `redo`, `save`, `reload` and `keep-mine`. Commands for editor features still to come explain which feature is missing. During a preview, the board shows the drafting session’s agent name, cursor and selection. New layers shimmer until the cursor visits them. A new frame fills in with its last new descendant. The reader can pan, zoom and select throughout. Saving or dropping the preview unlocks editing. The demo exercises the same preview path through `CanvasSession`.
3. **Ask and comments** (CBN-271). Press C to pick a layer, drag a region or capture the visible page. Send adds the notes and their crops to the active composer. Saved comment pins follow the page as it pans and zooms. Threads support replies, resolve and reopen through the document’s history. Both editor mounts answer `view annotate` and `comment send`. An agent preview keeps thread edits locked.
4. **Paint** (CBN-272). The Design workspace inspector edits page and layer paint, including gradient and image fills, strokes, shadows, filters, and selection colors. Theme manages tokens and imports them from DESIGN.md. Both boards render the resolved paint. The workspace answers `view mode Theme`, `view token` and `view token-search`. Paint edits save and undo through the session. Agent previews close open paint editors and lock the inspector and Theme.
5. **Rich text.** Styled ranges, the text inspector, fonts.
6. **Structure.** Add, rename and reorder pages. Group and frame a selection. The multi-layer inspector. Copy, paste, import (SVG, Figma, media) and export.
7. **Vector tools.** Pen, pencil, shapes and point editing. The SDK has nothing for these, so this is the old code moved onto the new viewport, and the largest step.
8. **React and video layers.** Live React frames, their status, and video.
9. **Large documents.** Measure against the 100k-vector fixture first. Then decide: cull DOM layers, or keep the graphics renderer for big pages.
10. **Delete the old editor**, its CSS, and the demos that only mounted it.

The order puts what makes Carbon's canvas different — agents working on it — right after the base, and the piece with the least SDK help (vectors) late, once the base has been lived on.

## Step 1 is done when

- A real canvas opens in the dev app's Design workspace and in a session's Design tab.
- Move, resize, reorder, align and auto layout edits survive quit and reopen.
- `carbon canvas layer style …` from a terminal changes the open board.
- A conflicting save shows the conflict choice, and both answers work.
- ⌘Z and ⌘⇧Z step through the session's history, the same one the old editor used.
- The interaction check passes on the demo page, `tsc` is clean, `pnpm test` passes.

## Known risks

- **The SDK is a beta** (0.1.0-beta.23) and two things lean on its internals. Its React adapter hands slot handlers the native event, so `stopPropagation` never stops a nested part's ancestors; every layer handler checks it is the innermost. Snapping wraps the store given to `createMove` and `createResize`, which works because both commit from their draft. Both are covered by the interaction check, which is why a bump runs it.
- **Until step 9, every layer is a DOM node with no culling.** A very large page will be slow in the new editor.
- **Parity-push work still targets the old editor** (CBN-261 and its lanes). After step 1 a patch to the old editor lands on unmounted code. Each one is either dropped or redone in the step that covers its area.
