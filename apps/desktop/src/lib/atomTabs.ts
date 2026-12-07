/// The Atoms page's tab strip: Atom chats and the tasks Atoms started, in one
/// row the reader arranges. Persisted, so a restart puts the strip back as it
/// was; ids only, since every label is read live off the roster and the index.
///
/// A module store rather than state in `App`, for `issueTabs`' reason: the
/// header strip and the page body both read it.
import { useSyncExternalStore } from "react";

import { channel } from "@/lib/channel";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";

export type AtomChatTab = { kind: "atom"; id: string; atomId: string };
export type AtomTaskTab = { kind: "task"; id: string; sessionId: string };
export type AtomTab = AtomChatTab | AtomTaskTab;

/// `active` is null only while the strip is empty: no Atoms yet, or none read.
export type AtomTabsState = { tabs: AtomTab[]; active: string | null };

const KEY = "carbon.atoms.tabs";
/// Where the page kept its one pick before it had tabs.
const LEGACY_KEY = "carbon.atoms.selected";

export const atomTabId = (atomId: string) => `atom:${atomId}`;
export const taskTabId = (sessionId: string) => `task:${sessionId}`;

export const EMPTY_ATOM_TABS: AtomTabsState = { tabs: [], active: null };

export function activeAtomTab(state: AtomTabsState): AtomTab | null {
  return state.tabs.find((t) => t.id === state.active) ?? null;
}

/// Inserts `tab` beside the lit one, as a browser's link does, or moves to the
/// tab already showing it: one tab per conversation, since two composers on one
/// draft would each send it.
function open(state: AtomTabsState, tab: AtomTab): AtomTabsState {
  if (state.tabs.some((t) => t.id === tab.id)) return state.active === tab.id ? state : { ...state, active: tab.id };
  const at = state.tabs.findIndex((t) => t.id === state.active);
  const tabs = [...state.tabs];
  tabs.splice(at === -1 ? tabs.length : at + 1, 0, tab);
  return { tabs, active: tab.id };
}

export const openAtomTab = (state: AtomTabsState, atomId: string) =>
  open(state, { kind: "atom", id: atomTabId(atomId), atomId });

export const openTaskTab = (state: AtomTabsState, sessionId: string) =>
  open(state, { kind: "task", id: taskTabId(sessionId), sessionId });

/// Closing the lit tab moves to its right-hand neighbour, else its left.
/// Closing the last tab empties the strip; `reconcileAtomTabs` puts an Atom back.
export function closeAtomTab(state: AtomTabsState, id: string): AtomTabsState {
  const at = state.tabs.findIndex((t) => t.id === id);
  if (at === -1) return state;
  const tabs = state.tabs.filter((t) => t.id !== id);
  if (state.active !== id) return { ...state, tabs };
  return { tabs, active: (tabs[at] ?? tabs[at - 1])?.id ?? null };
}

export function activateAtomTab(state: AtomTabsState, id: string): AtomTabsState {
  return state.tabs.some((t) => t.id === id) && state.active !== id ? { ...state, active: id } : state;
}

export function moveAtomTab(state: AtomTabsState, id: string, to: number): AtomTabsState {
  const from = state.tabs.findIndex((t) => t.id === id);
  if (from === -1) return state;
  const tabs = [...state.tabs];
  const [tab] = tabs.splice(from, 1);
  tabs.splice(Math.max(0, Math.min(to, tabs.length)), 0, tab);
  return { ...state, tabs };
}

/// Brings the strip up to date with what exists. `atoms` is the roster's ids
/// in its order, `tasks` the sessions still on the active list; either is null
/// until it has been read, and then nothing of that kind is dropped, or a
/// restart would close every tab before the first read landed.
///
/// A task settled or deleted closes, the lit one handing over as a close does.
/// An Atom deleted closes too. A strip left empty, with Atoms to show, gets the
/// first one back, so the page always has a conversation lit.
export function reconcileAtomTabs(
  state: AtomTabsState,
  atoms: readonly string[] | null,
  tasks: ReadonlySet<string> | null,
): AtomTabsState {
  let next = state;
  for (const tab of state.tabs) {
    const gone = tab.kind === "atom" ? atoms && !atoms.includes(tab.atomId) : tasks && !tasks.has(tab.sessionId);
    if (gone) next = closeAtomTab(next, tab.id);
  }
  if (!next.tabs.length && atoms?.length) next = openAtomTab(next, atoms[0]);
  if (next.tabs.length && !next.tabs.some((t) => t.id === next.active)) next = { ...next, active: next.tabs[0].id };
  return next;
}

/// Reads whatever a previous build wrote, keeping only tabs this one can draw.
/// A bad entry costs that tab, never the strip. With nothing saved, the Atom
/// the page last showed opens as the one tab.
export function coerceAtomTabs(raw: unknown, legacy: unknown = null): AtomTabsState {
  const fallback = typeof legacy === "string" && legacy ? openAtomTab(EMPTY_ATOM_TABS, legacy) : EMPTY_ATOM_TABS;
  if (!raw || typeof raw !== "object") return fallback;
  const { tabs, active } = raw as { tabs?: unknown; active?: unknown };
  if (!Array.isArray(tabs)) return fallback;
  const kept: AtomTab[] = [];
  for (const t of tabs) {
    if (!t || typeof t !== "object") continue;
    const tab: AtomTab | null =
      t.kind === "atom" && typeof t.atomId === "string" && t.atomId
        ? { kind: "atom", id: atomTabId(t.atomId), atomId: t.atomId }
        : t.kind === "task" && typeof t.sessionId === "string" && t.sessionId
          ? { kind: "task", id: taskTabId(t.sessionId), sessionId: t.sessionId }
          : null;
    if (tab && !kept.some((k) => k.id === tab.id)) kept.push(tab);
  }
  if (!kept.length) return fallback;
  return { tabs: kept, active: kept.some((t) => t.id === active) ? (active as string) : kept[0].id };
}

const changed = channel<void>();
let current: AtomTabsState | null = null;

function read(): AtomTabsState {
  current ??= coerceAtomTabs(readLocalStorage<unknown>(KEY, null), readLocalStorage<unknown>(LEGACY_KEY, null));
  return current;
}

/// Applies one of the rules above to the stored strip.
export function editAtomTabs(edit: (state: AtomTabsState) => AtomTabsState): void {
  const next = edit(read());
  if (next === current) return;
  current = next;
  writeLocalStorage(KEY, next);
  changed.emit();
}

export function useAtomTabs(): AtomTabsState {
  return useSyncExternalStore(changed.subscribe, read);
}
