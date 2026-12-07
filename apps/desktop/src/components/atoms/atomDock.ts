import { useCallback, useState } from "react";

import { tabOrder, type PanelTab } from "@/components/RightPanel";
import type { TerminalTab } from "@/lib/sessionDock";

/// What an Atom's side pane can show: its details, a session tool, or its shells.
export type AtomPaneTab = "atom" | PanelTab | "terminal";

/// One Atom's side pane, the Atom page's counterpart of a session's `SessionDock`.
///
/// `active` is never empty: the Atom tab is always there to fall back on, so
/// hiding the pane is `open` alone and showing it again lands where it was left.
/// No full view either — the Atom page's main column is its chat.
export type AtomDock = {
  open: boolean;
  active: AtomPaneTab;
  /// Tools opened as tabs after the Atom tab, in the order they were opened.
  side: PanelTab[];
  terminals: boolean;
};

export function newAtomDock(open: boolean): AtomDock {
  return { open, active: "atom", side: [], terminals: false };
}

/// Every tool an Atom offers, in the session row's order. All of them, always:
/// a session hides a tool with nothing in it, but an Atom's tools are its whole
/// way into a page or a document, so each draws an empty state instead.
export const ATOM_TOOLS: readonly PanelTab[] = tabOrder({
  pr: true, docs: true, design: true, issue: true, more: true, plan: true,
});

/// The titlebar's buttons: the session's row with the Atom's own first —
/// Changes and Terminal lead, More ends it, as a session's header draws them.
export const ATOM_TOOL_BUTTONS: readonly AtomPaneTab[] = [
  "atom", "changes", "terminal",
  ...ATOM_TOOLS.filter((tab) => tab !== "changes" && tab !== "more"),
  "more",
];

export function showAtomTab(dock: AtomDock, tab: AtomPaneTab): AtomDock {
  if (tab === "atom") return { ...dock, open: true, active: "atom" };
  if (tab === "terminal") return { ...dock, open: true, active: "terminal", terminals: true };
  return {
    ...dock, open: true, active: tab,
    side: dock.side.includes(tab) ? dock.side : [...dock.side, tab],
  };
}

/// Closes a tool tab. The Atom tab has no close, so the pane always keeps it.
export function closeAtomTab(dock: AtomDock, tab: PanelTab): AtomDock {
  const side = dock.side.filter((t) => t !== tab);
  if (dock.active !== tab) return { ...dock, side };
  const next = side[dock.side.indexOf(tab)] ?? side.at(-1) ?? (dock.terminals ? "terminal" : "atom");
  return { ...dock, side, active: next };
}

export function toggleAtomPane(dock: AtomDock): AtomDock {
  return { ...dock, open: !dock.open };
}

/// The chat header's Atom button: shows the details, or hides the pane when
/// the details are what it is showing.
export function toggleAtomDetails(dock: AtomDock): AtomDock {
  return dock.open && dock.active === "atom" ? { ...dock, open: false } : { ...dock, open: true, active: "atom" };
}

/// Follows the shells the server reports, the way `reconcileTerminals` does for a session.
export function reconcileAtomTerminals(dock: AtomDock, tabs: TerminalTab[]): AtomDock {
  const terminals = tabs.length > 0;
  if (terminals === dock.terminals && (terminals || dock.active !== "terminal")) return dock;
  return {
    ...dock, terminals,
    active: dock.active === "terminal" && !terminals ? dock.side.at(-1) ?? "atom" : dock.active,
  };
}

export type AtomDocks = Record<string, AtomDock>;

/// One Atom's pane out of all of them. An Atom not seen yet opens the way the
/// reader last left a pane (`defaultOpen`), on its Atom tab.
export function atomDockOf(all: AtomDocks, id: string, defaultOpen: boolean): AtomDock {
  return all[id] ?? newAtomDock(defaultOpen);
}

/// Changes one Atom's pane and leaves every other Atom's as it was.
export function updateAtomDocks(
  all: AtomDocks, id: string, update: (dock: AtomDock) => AtomDock, defaultOpen: boolean,
): AtomDocks {
  const before = atomDockOf(all, id, defaultOpen);
  const after = update(before);
  return after === before && all[id] ? all : { ...all, [id]: after };
}

/// Each Atom's pane, in memory like a session's dock: which pane is up is
/// working context, not a preference worth a relaunch.
export function useAtomDocks(defaultOpen: boolean) {
  const [docks, setDocks] = useState<AtomDocks>({});
  const dockFor = useCallback((id: string) => atomDockOf(docks, id, defaultOpen), [docks, defaultOpen]);
  const change = useCallback((id: string, update: (dock: AtomDock) => AtomDock) => {
    setDocks((all) => updateAtomDocks(all, id, update, defaultOpen));
  }, [defaultOpen]);
  return { dockFor, change };
}
