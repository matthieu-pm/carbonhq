import { describe, expect, it } from "vitest";

import {
  ATOM_TOOL_BUTTONS, ATOM_TOOLS, atomDockOf, closeAtomTab, newAtomDock, reconcileAtomTerminals,
  showAtomTab, toggleAtomDetails, toggleAtomPane, updateAtomDocks,
} from "./atomDock";

describe("Atom tool rail", () => {
  it("offers every session tool, with the Atom tab first", () => {
    expect([...ATOM_TOOLS].sort()).toEqual(["browser", "changes", "design", "docs", "issue", "more", "plan", "pr"]);
    expect(ATOM_TOOL_BUTTONS[0]).toBe("atom");
    expect(ATOM_TOOL_BUTTONS).toEqual([
      "atom", "changes", "terminal", "pr", "browser", "design", "docs", "issue", "plan", "more",
    ]);
  });

  it("opens on the Atom tab by default", () => {
    expect(newAtomDock(true)).toEqual({ open: true, active: "atom", side: [], terminals: false });
    expect(newAtomDock(false).active).toBe("atom");
  });

  it("adds a tool once, after the ones already open", () => {
    const dock = showAtomTab(showAtomTab(showAtomTab(newAtomDock(false), "browser"), "docs"), "browser");
    expect(dock).toMatchObject({ open: true, active: "browser", side: ["browser", "docs"] });
  });

  it("falls back to the next tool, the shells, then the Atom tab on close", () => {
    const tools = showAtomTab(showAtomTab(showAtomTab(newAtomDock(true), "issue"), "docs"), "plan");
    expect(closeAtomTab(showAtomTab(tools, "docs"), "docs").active).toBe("plan");
    expect(closeAtomTab(tools, "plan").active).toBe("docs");
    const shell = showAtomTab(showAtomTab(newAtomDock(true), "terminal"), "pr");
    expect(closeAtomTab(shell, "pr").active).toBe("terminal");
    expect(closeAtomTab(showAtomTab(newAtomDock(true), "pr"), "pr")).toMatchObject({ active: "atom", side: [] });
  });

  it("keeps the lit tab when another closes", () => {
    const dock = showAtomTab(showAtomTab(newAtomDock(true), "issue"), "docs");
    expect(closeAtomTab(dock, "issue")).toMatchObject({ active: "docs", side: ["docs"] });
  });

  it("hides and shows the pane where it was left", () => {
    const dock = showAtomTab(newAtomDock(true), "browser");
    const hidden = toggleAtomPane(dock);
    expect(hidden).toMatchObject({ open: false, active: "browser" });
    expect(toggleAtomPane(hidden)).toEqual(dock);
  });

  it("toggles the details from the chat header", () => {
    const onBrowser = showAtomTab(newAtomDock(true), "browser");
    expect(toggleAtomDetails(onBrowser)).toMatchObject({ open: true, active: "atom" });
    expect(toggleAtomDetails(toggleAtomDetails(onBrowser))).toMatchObject({ open: false, active: "atom" });
    expect(toggleAtomDetails(newAtomDock(false))).toMatchObject({ open: true, active: "atom" });
  });

  it("leaves the shells' tab when the last shell closes", () => {
    const dock = showAtomTab(showAtomTab(newAtomDock(true), "docs"), "terminal");
    expect(reconcileAtomTerminals(dock, [])).toMatchObject({ active: "docs", terminals: false });
    expect(reconcileAtomTerminals(dock, [{ id: "a", number: 1 }])).toBe(dock);
    const bare = showAtomTab(newAtomDock(true), "terminal");
    expect(reconcileAtomTerminals(bare, []).active).toBe("atom");
  });
});

describe("per-Atom panes", () => {
  it("keeps each Atom's pane apart", () => {
    let all = updateAtomDocks({}, "a", (d) => showAtomTab(d, "browser"), true);
    all = updateAtomDocks(all, "b", toggleAtomPane, true);
    expect(atomDockOf(all, "a", true)).toMatchObject({ open: true, active: "browser" });
    expect(atomDockOf(all, "b", true)).toMatchObject({ open: false, active: "atom" });
    expect(atomDockOf(all, "c", false)).toEqual(newAtomDock(false));
  });

  it("returns the same record when nothing changed", () => {
    const all = updateAtomDocks({}, "a", (d) => d, true);
    expect(updateAtomDocks(all, "a", (d) => d, true)).toBe(all);
  });
});
