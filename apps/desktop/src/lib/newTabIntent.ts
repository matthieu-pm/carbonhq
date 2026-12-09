/// Whether the click being handled asked for a new tab: ⌘-click, or a
/// middle-click, which arrives here replayed as one. Read by the Atoms page's
/// navigation handlers in `App`, so every Atom row, Board item, card and link
/// that reaches them opens in a new tab the way a browser's link does, with
/// no prop threaded through.
///
/// Set in the window's capture phase, before React's root listener runs the
/// handlers, and cleared in its bubble phase, after them: a handler reading it
/// later — past an `await` — sees no intent rather than a stale one. Listening
/// only while the Atoms page is up, so other pages' clicks are untouched.

let pending = false;

export function wantsNewTab(): boolean {
  return pending;
}

/// Test seam: the intent for one dispatch.
export function withNewTabIntent(run: () => void) {
  const before = pending;
  pending = true;
  try {
    run();
  } finally {
    pending = before;
  }
}

/// Starts listening, and answers how to stop.
export function installNewTabIntent(): () => void {
  if (typeof window === "undefined") return () => {};
  const note = (e: MouseEvent) => { pending = e.metaKey && !e.ctrlKey; };
  const clear = () => { pending = false; };
  // A middle-click nothing claimed (a tab's middle-click closes it, and calls
  // preventDefault) replays as a click with the intent, so it lands on the
  // same handler a ⌘-click does. Bubble phase, so React's handlers ran first.
  const replay = (e: MouseEvent) => {
    if (e.button !== 1 || e.defaultPrevented || !(e.target instanceof Element)) return;
    if (e.target.closest("input, textarea, [contenteditable=true], [role=tab]")) return;
    e.preventDefault();
    e.target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true, view: window }));
  };
  window.addEventListener("click", note, true);
  window.addEventListener("click", clear);
  window.addEventListener("auxclick", replay);
  return () => {
    window.removeEventListener("click", note, true);
    window.removeEventListener("click", clear);
    window.removeEventListener("auxclick", replay);
    pending = false;
  };
}
