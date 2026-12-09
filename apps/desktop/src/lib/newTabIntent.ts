/// Whether the click being handled asked for a new tab: ⌘-click, or a
/// middle-click, which arrives here replayed as one. Read by `App`'s
/// navigation handlers, so every list, card and link that reaches them opens
/// in a new tab the way a browser's link does, with no prop threaded through.
///
/// Set in the window's capture phase, before React's root listener runs the
/// handlers, and cleared in its bubble phase, after them: a handler reading it
/// later — past an `await` — sees no intent rather than a stale one.

let pending = false;
let installed = false;

export function wantsNewTab(): boolean {
  return pending;
}

/// Test seam and the replay's own: the intent for one dispatch.
export function withNewTabIntent(run: () => void) {
  const before = pending;
  pending = true;
  try {
    run();
  } finally {
    pending = before;
  }
}

export function installNewTabIntent() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("click", (e) => { pending = e.metaKey && !e.ctrlKey; }, true);
  window.addEventListener("click", () => { pending = false; });
  // A middle-click nothing claimed (a tab's middle-click closes it, and calls
  // preventDefault) replays as a click with the intent, so it lands on the
  // same handler a ⌘-click does. Bubble phase, so React's handlers ran first.
  window.addEventListener("auxclick", (e) => {
    if (e.button !== 1 || e.defaultPrevented || !(e.target instanceof Element)) return;
    if (e.target.closest("input, textarea, [contenteditable=true], [role=tab]")) return;
    e.preventDefault();
    e.target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true, view: window }));
  });
}
