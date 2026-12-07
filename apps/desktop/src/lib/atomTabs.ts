/// The Atoms page's tab strip: one Atom's chat and the tasks Atoms started, in
/// one row the reader arranges. Persisted, so a restart puts the strip back as
/// it was; ids only, since every label is read live off the roster and the index.
///
/// There is one Atom tab, never more: picking another Atom switches it rather
/// than opening a second. Tasks are the only thing that gets tabs of their own.
///
/// A module store rather than state in `App`, for `issueTabs`' reason: the
/// header strip and the page body both read it.
import { useSyncExternalStore } from "react";

import { channel } from "@/lib/channel";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";

export type AtomChatTab = { kind: "atom"; id: string; atomId: string };
/// `atomId` is the Atom whose row the task sits in: the one that started it,
/// else the one on screen when it opened. Absent on a tab an older build saved.
export type AtomTaskTab = { kind: "task"; id: string; sessionId: string; atomId?: string };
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

const atomTab = (atomId: string): AtomChatTab => ({ kind: "atom", id: atomTabId(atomId), atomId });

/// Shows `atomId` in the one Atom tab and lights it. The tab keeps its place
/// in the row; with none yet, it leads the row.
export function openAtomTab(state: AtomTabsState, atomId: string): AtomTabsState {
  const tab = atomTab(atomId);
  const at = state.tabs.findIndex((t) => t.kind === "atom");
  if (at !== -1 && state.tabs[at].id === tab.id) return state.active === tab.id ? state : { ...state, active: tab.id };
  const tabs = [...state.tabs];
  if (at === -1) tabs.unshift(tab);
  else tabs[at] = tab;
  return { tabs, active: tab.id };
}

/// Opens a task beside the lit tab, as a browser's link does, or moves to the
/// tab already showing it: one tab per task, since two composers on one draft
/// would each send it. The row is its Atom's, so the Atom tab switches to it.
export function openTaskTab(state: AtomTabsState, sessionId: string, atomId?: string): AtomTabsState {
  const id = taskTabId(sessionId);
  const open = state.tabs.find((t): t is AtomTaskTab => t.id === id);
  const owner = open ? open.atomId ?? atomId : atomId;
  let next = state;
  if (owner && rowAtom(next) !== owner) next = { ...openAtomTab(next, owner), active: next.active };
  if (open) return next.active === id ? next : { ...next, active: id };
  const at = next.tabs.findIndex((t) => t.id === next.active);
  const tabs = [...next.tabs];
  tabs.splice(at === -1 ? tabs.length : at + 1, 0, { kind: "task", id, sessionId, ...(owner ? { atomId: owner } : {}) });
  return { tabs, active: id };
}

/// The Atom whose row is up: the one in the Atom tab, lit or not.
export function rowAtom(state: AtomTabsState): string | null {
  return state.tabs.find((t): t is AtomChatTab => t.kind === "atom")?.atomId ?? null;
}

/// The task tabs in an Atom's row, in the strip's order. A tab saved without
/// its Atom goes by `ownerOf`, the Atom that started it, and with none known
/// shows in every row rather than in none.
export function rowTasks(state: AtomTabsState, atomId: string | null, ownerOf: (sessionId: string) => string | null): AtomTaskTab[] {
  return state.tabs.filter((t): t is AtomTaskTab => {
    if (t.kind !== "task") return false;
    const owner = t.atomId ?? ownerOf(t.sessionId);
    return !owner || owner === atomId;
  });
}

/// Moves a task among its row's tasks, `at` counting from the row's first
/// task. Tabs of other rows keep their places in the strip.
export function moveTaskTab(state: AtomTabsState, row: readonly string[], sessionId: string, at: number): AtomTabsState {
  const rest = row.filter((id) => id !== sessionId);
  if (rest.length === row.length) return state;
  const to = Math.max(0, Math.min(at, rest.length));
  const without = state.tabs.filter((t) => t.id !== taskTabId(sessionId));
  const anchor = to < rest.length
    ? without.findIndex((t) => t.id === taskTabId(rest[to]))
    : without.findIndex((t) => t.id === taskTabId(rest[rest.length - 1])) + 1;
  const tabs = [...without];
  tabs.splice(anchor, 0, state.tabs.find((t) => t.id === taskTabId(sessionId))!);
  return tabs.every((t, i) => t === state.tabs[i]) ? state : { ...state, tabs };
}

/// Closing the lit tab moves to its right-hand neighbour, else its left.
/// The reader only ever closes task tabs; the Atom tab goes only when its
/// Atom does and no other is left to take its place.
export function closeAtomTab(state: AtomTabsState, id: string): AtomTabsState {
  const at = state.tabs.findIndex((t) => t.id === id);
  if (at === -1) return state;
  const tabs = state.tabs.filter((t) => t.id !== id);
  if (state.active !== id) return { ...state, tabs };
  // A lit task drew its own row, so the reader goes back to its Atom's rather
  // than into a neighbour they could not see.
  const atom = tabs.find((t) => t.kind === "atom");
  return { tabs, active: (atom ?? tabs[at] ?? tabs[at - 1])?.id ?? null };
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
/// A deleted Atom's tab switches to the first Atom left, in place and as lit as
/// it was, and closes only when none is. With Atoms to show, the strip always
/// holds the Atom tab, so the page always has a conversation to light.
export function reconcileAtomTabs(
  state: AtomTabsState,
  atoms: readonly string[] | null,
  tasks: ReadonlySet<string> | null,
): AtomTabsState {
  let next = state;
  for (const tab of state.tabs) {
    if (tab.kind === "task" ? !tasks || tasks.has(tab.sessionId) : !atoms || atoms.includes(tab.atomId)) continue;
    if (tab.kind === "task" || !atoms?.length) {
      next = closeAtomTab(next, tab.id);
      continue;
    }
    const heir = atomTab(atoms[0]);
    next = {
      tabs: next.tabs.map((t) => (t.id === tab.id ? heir : t)),
      active: next.active === tab.id ? heir.id : next.active,
    };
  }
  if (atoms?.length && !next.tabs.some((t) => t.kind === "atom")) {
    next = { tabs: [atomTab(atoms[0]), ...next.tabs], active: next.active ?? atomTabId(atoms[0]) };
  }
  if (next.tabs.length && !next.tabs.some((t) => t.id === next.active)) next = { ...next, active: next.tabs[0].id };
  return next;
}

/// Gives every task tab its Atom once `ownerOf` knows it, and puts the lit
/// task's Atom in the Atom tab, so its crumb, its row and a close all name the
/// one that started it. A strip saved before task tabs carried an Atom keeps
/// whichever Atom tab it had, which need not be the task's. An owner not known
/// yet — the roster or the index still unread — is left for a later call.
/// The row moves only to an Atom on `atoms`, the roster read so far, or a
/// deleted Atom's task would take back the tab `reconcileAtomTabs` handed on.
export function claimTaskOwners(
  state: AtomTabsState,
  ownerOf: (sessionId: string) => string | null,
  atoms: readonly string[] | null,
): AtomTabsState {
  let claimed = false;
  const tabs = state.tabs.map((t) => {
    if (t.kind !== "task" || t.atomId) return t;
    const owner = ownerOf(t.sessionId);
    if (!owner) return t;
    claimed = true;
    return { ...t, atomId: owner };
  });
  const next = claimed ? { ...state, tabs } : state;
  const lit = activeAtomTab(next);
  if (lit?.kind !== "task" || !lit.atomId || rowAtom(next) === lit.atomId || !atoms?.includes(lit.atomId)) return next;
  return { ...openAtomTab(next, lit.atomId), active: next.active };
}

/// The open task tabs whose session is still on the active list, for
/// `reconcileAtomTabs`. Null while the list counts as unread: not read for
/// this stint, or empty, since an Atom's own chat is always on it.
export function liveTaskTabs(
  state: AtomTabsState,
  items: readonly { sessionId: string; archived?: boolean }[] | null,
): Set<string> | null {
  if (!items?.length) return null;
  const live = new Set(items.filter((i) => !i.archived).map((i) => i.sessionId));
  return new Set(state.tabs.flatMap((t) => (t.kind === "task" && live.has(t.sessionId) ? [t.sessionId] : [])));
}

/// Reads whatever a previous build wrote, keeping only tabs this one can draw.
/// A bad entry costs that tab, never the strip. A strip saved with several Atom
/// tabs keeps one: the lit one, else the first. With nothing saved, the Atom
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
          ? { kind: "task", id: taskTabId(t.sessionId), sessionId: t.sessionId,
              ...(typeof t.atomId === "string" && t.atomId ? { atomId: t.atomId } : {}) }
          : null;
    if (tab && !kept.some((k) => k.id === tab.id)) kept.push(tab);
  }
  const atoms = kept.filter((t) => t.kind === "atom");
  const atom = atoms.find((t) => t.id === active) ?? atoms[0];
  const one = kept.filter((t) => t.kind === "task" || t === atom);
  if (!one.length) return fallback;
  return { tabs: one, active: one.some((t) => t.id === active) ? (active as string) : one[0].id };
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

/// Where the Tasks page stood when a task tab took the session column, so
/// leaving the Atoms page puts it back. The column reads one selection, so a
/// task tab has to borrow it; the Tasks page never sees that it was lent.
export type TasksSelection = { session: string | null; draft: string | null };
export type SelectionLoan = { from: TasksSelection; task: string } | null;

/// A task tab taking the column. The first loan remembers the Tasks page's
/// selection; later ones only move which task holds it, since by then the
/// selection is the page's own and not the reader's.
export function lendSelection(loan: SelectionLoan, task: string, current: TasksSelection): SelectionLoan {
  if (loan) return loan.task === task ? loan : { ...loan, task };
  return { from: current, task };
}

/// Whether the Tasks selection goes back, once no task tab holds the column
/// (`held` false: an Atom's chat lit, or the page left). It goes back where the
/// selection is still the lent task, or where the lent task is gone (`taskGone`:
/// deleted or settled) and its removal left nothing selected, since deleting
/// the selected session falls back to a new task on its own. Anything else
/// means the way out chose for itself — a notice, a link, ⌘N — and that wins.
export function settleLoan(loan: SelectionLoan, held: boolean, selected: string | null, taskGone = false): {
  loan: SelectionLoan;
  restore: TasksSelection | null;
} {
  if (!loan || held) return { loan, restore: null };
  const lent = selected === loan.task || (taskGone && selected === null);
  return { loan: null, restore: lent ? loan.from : null };
}

/// Whether a step back to the Tasks page lands where the loan came from. It
/// then leaves the selection to the give-back, since history records only the
/// session: a lent draft reads as no session, and selecting that opened an
/// empty new task over the draft.
export function returnsToLoan(loan: SelectionLoan, selected: string | null, sessionId: string | null): boolean {
  return !!loan && loan.task === selected && loan.from.session === sessionId;
}

/// What giving the selection back does. A draft comes back with its own
/// controls, read before it reopens: reopened first, it would take the
/// preferences a new task starts from and save them over the draft's picks.
/// A draft deleted while lent falls back to a plain new task.
export type GiveBack<D> = { kind: "session"; sessionId: string } | { kind: "draft"; draft: D } | { kind: "new" };
export function giveBack<D>(from: TasksSelection, getDraft: (id: string) => D | undefined): GiveBack<D> {
  if (from.session) return { kind: "session", sessionId: from.session };
  const draft = from.draft ? getDraft(from.draft) : undefined;
  return draft ? { kind: "draft", draft } : { kind: "new" };
}

/// Whether the session's own row (Chat, Diff, Files, pages) is the titlebar's:
/// on the Tasks page, and on an Atom's task tab, where the Atom and its other
/// tasks join it. On an Atom's chat the Atom's own row takes its place.
export function sessionTabsPlace(atomsOpen: boolean, lit: AtomTab | null): "titlebar" | "none" {
  return !atomsOpen || lit?.kind === "task" ? "titlebar" : "none";
}
