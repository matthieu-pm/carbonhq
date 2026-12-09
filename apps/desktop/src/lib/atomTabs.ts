/// What the Atoms page shows, in the shape its code reads, and how a task
/// shown there borrows the Tasks page's selection. The page's own strip is
/// gone: an Atom and each task are ordinary app tabs (appTabs.ts), and the
/// strip's saved state is migrated there.
import type { AtomsView } from "@/lib/navHistory";

export type AtomChatTab = { kind: "atom"; id: string; atomId: string };
/// `atomId` is the Atom whose row the task sits in: the one that started it,
/// else the one on screen when it opened. Absent on a tab an older build saved.
export type AtomTaskTab = { kind: "task"; id: string; sessionId: string; atomId?: string };
export type AtomTab = AtomChatTab | AtomTaskTab;


export const atomTabId = (atomId: string) => `atom:${atomId}`;
export const taskTabId = (sessionId: string) => `task:${sessionId}`;

/// The Atoms page's view as the tab shape the page's code reads: an Atom's
/// chat, a task, or null on the Board.
export function atomsViewTab(view: AtomsView): AtomTab | null {
  if (view.kind === "atom") return { kind: "atom", id: atomTabId(view.atomId), atomId: view.atomId };
  if (view.kind === "task") {
    return { kind: "task", id: taskTabId(view.sessionId), sessionId: view.sessionId, ...(view.atomId ? { atomId: view.atomId } : {}) };
  }
  return null;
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
/// on the Tasks page, and on an Atom's task. On an Atom's chat the Atom's own
/// row takes its place.
export function sessionTabsPlace(atomsOpen: boolean, lit: AtomTab | null): "titlebar" | "none" {
  return !atomsOpen || lit?.kind === "task" ? "titlebar" : "none";
}
