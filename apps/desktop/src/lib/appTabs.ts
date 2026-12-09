/// The app's one tab row, as a browser's: each tab is its own trail of places
/// with its own Back and Forward. The lit tab's current place is what the
/// window shows. Navigating — a rail button, a row in a list — moves the lit
/// tab; only + / ⌘T and ⌘-click or middle-click open another.
///
/// A module store, like `atomTabs` before it: the titlebar strip and `App`'s
/// navigation both read it. Persisted whole, histories included, so a restart
/// puts every tab back where it was with its Back still working.
import { useSyncExternalStore } from "react";

import { channel } from "@/lib/channel";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { placeKey, step, visit, type NavHistory, type Place } from "@/lib/navHistory";

export type AppTab = { id: string; history: NavHistory };
export type AppTabsState = { tabs: AppTab[]; active: string };

const KEY = "carbon.tabs";
/// The Atoms page's strip before the app had one row: `atomTabs.ts`'s format.
export const LEGACY_ATOM_TABS_KEY = "carbon.atoms.tabs";

export const HOME: Place = { page: "tasks", sessionId: null };
export const NEW_TAB: Place = { page: "newtab" };

let serial = 0;
/// Unique within a run and across restarts: a saved id is never minted again.
export const mintTabId = () => `tab-${Date.now().toString(36)}-${(serial++).toString(36)}`;

const tabAt = (place: Place, id = mintTabId()): AppTab => ({ id, history: { stack: [place], index: 0 } });

export function placeOf(tab: AppTab): Place {
  return tab.history.stack[tab.history.index] ?? HOME;
}

export function activeTab(state: AppTabsState): AppTab {
  return state.tabs.find((t) => t.id === state.active) ?? state.tabs[0];
}

export function activePlace(state: AppTabsState): Place {
  return placeOf(activeTab(state));
}

export const initialTabs = (place: Place = HOME): AppTabsState => {
  const tab = tabAt(place);
  return { tabs: [tab], active: tab.id };
};

function replaceTab(state: AppTabsState, tab: AppTab): AppTabsState {
  return { ...state, tabs: state.tabs.map((t) => (t.id === tab.id ? tab : t)) };
}

/// The lit tab arrives at `place`, dropping whatever was ahead of it.
export function navigate(state: AppTabsState, place: Place): AppTabsState {
  const tab = activeTab(state);
  const history = visit(tab.history, place);
  return history === tab.history ? state : replaceTab(state, { ...tab, history });
}

/// The lit tab's place rewritten in place, with no history entry: a page
/// settling on what it shows (the Atoms page naming its Inbox view) is the
/// same visit, not a step Back should stop on.
export function settle(state: AppTabsState, place: Place): AppTabsState {
  const tab = activeTab(state);
  const here = placeOf(tab);
  if (JSON.stringify(here) === JSON.stringify(place)) return state;
  const stack = [...tab.history.stack];
  stack[tab.history.index] = place;
  return replaceTab(state, { ...tab, history: { ...tab.history, stack } });
}

/// A new tab right of the lit one, as a browser's link opened in a tab lands.
/// `background` (⌘-click, middle-click) leaves the reader where they are.
export function openTab(state: AppTabsState, place: Place, background = false, id?: string): AppTabsState {
  const tab = tabAt(place, id);
  const at = state.tabs.findIndex((t) => t.id === state.active);
  const tabs = [...state.tabs];
  tabs.splice(at === -1 ? tabs.length : at + 1, 0, tab);
  return { tabs, active: background ? state.active : tab.id };
}

export function activate(state: AppTabsState, id: string): AppTabsState {
  return state.active !== id && state.tabs.some((t) => t.id === id) ? { ...state, active: id } : state;
}

/// Closing the lit tab moves to its right-hand neighbour, else its left. The
/// last tab never closes: the row always has a place to show.
export function closeTab(state: AppTabsState, id: string): AppTabsState {
  const at = state.tabs.findIndex((t) => t.id === id);
  if (at === -1 || state.tabs.length === 1) return state;
  const tabs = state.tabs.filter((t) => t.id !== id);
  if (state.active !== id) return { ...state, tabs };
  return { tabs, active: (tabs[at] ?? tabs[at - 1]).id };
}

export function moveTab(state: AppTabsState, id: string, to: number): AppTabsState {
  const from = state.tabs.findIndex((t) => t.id === id);
  if (from === -1) return state;
  const tabs = [...state.tabs];
  const [tab] = tabs.splice(from, 1);
  tabs.splice(Math.max(0, Math.min(to, tabs.length)), 0, tab);
  return tabs.every((t, i) => t === state.tabs[i]) ? state : { ...state, tabs };
}

/// The lit tab's Back (`-1`) or Forward (`1`), stepping over places that can
/// no longer be shown. Null where there is nowhere to go.
export function stepTab(
  state: AppTabsState,
  delta: -1 | 1,
  usable: (place: Place) => boolean,
): { state: AppTabsState; place: Place } | null {
  const tab = activeTab(state);
  const next = step(tab.history, delta, usable);
  if (!next) return null;
  return { state: replaceTab(state, { ...tab, history: next.history }), place: next.place };
}

/// A tab already showing `place`, so a ⌘-click on something open lights it
/// rather than opening a second copy. Sessions only: two composers on one
/// draft would each send it.
export function tabShowing(state: AppTabsState, place: Place): AppTab | null {
  const key = placeKey(place);
  return state.tabs.find((t) => placeKey(placeOf(t)) === key) ?? null;
}

/// Whether a click asks for a new tab, as a browser's link does: ⌘-click, or
/// the middle button (whose `click` WebKit still fires for some elements).
export function opensInNewTab(e: { metaKey: boolean; button: number }): boolean {
  return e.metaKey || e.button === 1;
}

/// Where a tab dragged to conversation index `to` lands among `[...before,
/// self, ...after]` (the order `RowSiblings.move` speaks), as that whole order.
export function reorderRow(before: readonly string[], after: readonly string[], key: string, to: number): string[] {
  const rest = [...before, SELF, ...after].filter((k) => k !== key);
  rest.splice(Math.max(0, Math.min(to, rest.length)), 0, key);
  return rest;
}
const SELF = "\u0000self";

/// Reads a saved place, or null where this build cannot draw it.
export function coercePlace(raw: unknown): Place | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  switch (p.page) {
    case "tasks":
    case "issues":
    case "spaces":
    case "automations":
      return { page: p.page, sessionId: str(p.sessionId) };
    case "newtab":
    case "design-spaces":
    case "design-issues":
      return { page: p.page };
    case "atoms": {
      const view = coerceAtomsView(p.view);
      return view ? { page: "atoms", sessionId: str(p.sessionId), view } : null;
    }
    case "canvas": {
      const l = p.location as Record<string, unknown> | undefined;
      if (!l || typeof l.project !== "string" || typeof l.folder !== "string") return null;
      const f = p.file as Record<string, unknown> | null | undefined;
      const file = f && typeof f.project === "string" && typeof f.folder === "string" && typeof f.name === "string"
        ? { project: f.project, folder: f.folder, name: f.name } : null;
      return { page: "canvas", location: { project: l.project, folder: l.folder, archived: l.archived === true }, file };
    }
    case "settings": {
      const returnTo = coercePlace(p.returnTo);
      if (typeof p.tab !== "string" || !returnTo || returnTo.page === "settings") return null;
      return { page: "settings", tab: p.tab as never, returnTo };
    }
  }
  return null;
}

function coerceAtomsView(raw: unknown) {
  if (!raw || typeof raw !== "object") return null;
  const v = raw as Record<string, unknown>;
  if (v.kind === "atom" && typeof v.atomId === "string" && v.atomId) return { kind: "atom", atomId: v.atomId } as const;
  if (v.kind === "task" && typeof v.sessionId === "string" && v.sessionId) {
    return { kind: "task", sessionId: v.sessionId, ...(typeof v.atomId === "string" && v.atomId ? { atomId: v.atomId } : {}) } as const;
  }
  if (v.kind === "board") {
    const r = v.route as Record<string, unknown> | undefined;
    if (r?.kind === "channel" && typeof r.path === "string") return { kind: "board", route: { kind: "channel", path: r.path } } as const;
    if (r && (r.kind === "inbox" || r.kind === "threads" || r.kind === "mentions" || r.kind === "tasks")) {
      return { kind: "board", route: { kind: r.kind } } as const;
    }
  }
  return null;
}

function coerceHistory(raw: unknown): NavHistory | null {
  if (!raw || typeof raw !== "object") return null;
  const { stack, index } = raw as { stack?: unknown; index?: unknown };
  if (!Array.isArray(stack)) return null;
  // A bad entry costs that entry; the index follows the entries kept before it.
  const kept: Place[] = [];
  let at = 0;
  stack.forEach((entry, i) => {
    const place = coercePlace(entry);
    if (!place) return;
    if (typeof index === "number" && i <= index) at = kept.length;
    kept.push(place);
  });
  return kept.length ? { stack: kept, index: Math.min(at, kept.length - 1) } : null;
}

/// The Atoms page's old strip as app tabs: the Atom tab one tab on that Atom,
/// each task tab one on its task, in the strip's order and lit as it was.
export function migrateAtomTabs(raw: unknown): AppTabsState | null {
  if (!raw || typeof raw !== "object") return null;
  const { tabs, active } = raw as { tabs?: unknown; active?: unknown };
  if (!Array.isArray(tabs)) return null;
  const out: AppTab[] = [];
  let lit: string | null = null;
  for (const t of tabs) {
    if (!t || typeof t !== "object") continue;
    const view = t.kind === "atom" ? coerceAtomsView({ kind: "atom", atomId: t.atomId })
      : t.kind === "task" ? coerceAtomsView({ kind: "task", sessionId: t.sessionId, atomId: t.atomId })
      : null;
    if (!view) continue;
    const id = mintTabId();
    out.push(tabAt({ page: "atoms", sessionId: null, view }, id));
    if (typeof t.id === "string" && t.id === active) lit = id;
  }
  return out.length ? { tabs: out, active: lit ?? out[0].id } : null;
}

/// Reads whatever a previous build wrote. A bad tab costs that tab, never the
/// row; with nothing usable, the old Atoms strip is migrated, and with none of
/// that either the row starts on one Home tab. Migrated Atom tabs follow a Home
/// tab, the reader's place before the Atoms page was ever opened.
export function coerceAppTabs(raw: unknown, legacyAtoms: unknown = null): AppTabsState {
  if (raw && typeof raw === "object" && Array.isArray((raw as { tabs?: unknown }).tabs)) {
    const { tabs, active } = raw as { tabs: unknown[]; active?: unknown };
    const kept: AppTab[] = [];
    for (const t of tabs) {
      if (!t || typeof t !== "object") continue;
      const { id, history } = t as { id?: unknown; history?: unknown };
      const h = coerceHistory(history);
      if (typeof id !== "string" || !id || !h || kept.some((k) => k.id === id)) continue;
      kept.push({ id, history: h });
    }
    if (kept.length) return { tabs: kept, active: kept.some((t) => t.id === active) ? (active as string) : kept[0].id };
  }
  const home = initialTabs();
  const migrated = migrateAtomTabs(legacyAtoms);
  if (!migrated) return home;
  return { tabs: [...home.tabs, ...migrated.tabs], active: home.active };
}

const changed = channel<void>();
let current: AppTabsState | null = null;

export function readAppTabs(): AppTabsState {
  current ??= coerceAppTabs(readLocalStorage<unknown>(KEY, null), readLocalStorage<unknown>(LEGACY_ATOM_TABS_KEY, null));
  return current;
}

/// Applies one of the rules above to the stored row.
export function editAppTabs(edit: (state: AppTabsState) => AppTabsState): AppTabsState {
  const before = readAppTabs();
  const next = edit(before);
  if (next === before) return before;
  current = next;
  writeLocalStorage(KEY, next);
  changed.emit();
  return next;
}

export function useAppTabs(): AppTabsState {
  return useSyncExternalStore(changed.subscribe, readAppTabs);
}

/// Test seam: forgets what was read, as a restart would.
export function forgetAppTabs() {
  current = null;
}
