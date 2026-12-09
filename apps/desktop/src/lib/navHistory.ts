/// Back and forward over the places one app tab visited.

import type { SettingsTab } from "@/components/SettingsPage";
import type { BoardRoute } from "@/components/board/BoardSidebar";
import type { CanvasFile, CanvasLocation } from "@/hooks/useCanvasLibrary";

/// What the Atoms page shows. With no Atom picked it is the Board, on its
/// Inbox unless a view or channel was chosen.
export type AtomsView =
  | { kind: "board"; route: BoardRoute }
  | { kind: "atom"; atomId: string }
  /// `atomId` is the Atom that started the task, where known.
  | { kind: "task"; sessionId: string; atomId?: string };

export const ATOMS_INBOX: AtomsView = { kind: "board", route: { kind: "inbox" } };

export type PagePlace =
  | { page: "tasks" | "issues" | "spaces" | "automations"; sessionId: string | null }
  | { page: "atoms"; sessionId: string | null; view: AtomsView }
  | { page: "newtab" }
  | { page: "design-spaces" | "design-issues" }
  | { page: "canvas"; location: CanvasLocation; file: CanvasFile | null };
export type Place = PagePlace | { page: "settings"; tab: SettingsTab; returnTo: PagePlace };

export type NavHistory = { stack: Place[]; index: number };

/// How far back history reaches. Older entries fall off the bottom.
const DEPTH = 50;

/// What makes two places one. Issues and Spaces keep whichever session was
/// selected under them, so it says nothing about where the reader is.
export function placeKey(place: Place): string {
  if (place.page === "canvas") {
    const { location, file } = place;
    return JSON.stringify(["canvas", location.project, location.folder, location.archived, file?.project, file?.folder, file?.name]);
  }
  if (place.page === "settings") return `settings:${place.tab}`;
  if (place.page === "tasks") return `tasks:${place.sessionId ?? ""}`;
  if (place.page === "atoms") return `atoms:${atomsViewKey(place.view)}`;
  return place.page;
}

export function atomsViewKey(view: AtomsView): string {
  if (view.kind === "atom") return `atom:${view.atomId}`;
  if (view.kind === "task") return `task:${view.sessionId}`;
  return view.route.kind === "channel" ? `board:channel:${view.route.path}` : `board:${view.route.kind}`;
}

/// Arriving somewhere new drops whatever was ahead, as a browser does.
export function visit(history: NavHistory, place: Place): NavHistory {
  const here = history.stack[history.index];
  if (here && placeKey(here) === placeKey(place)) return history;
  const stack = [...history.stack.slice(0, history.index + 1), place].slice(-DEPTH);
  return { stack, index: stack.length - 1 };
}

/// The nearest place `delta`'s way that can still be shown — a deleted
/// session is stepped over rather than landed on. `null` where none is.
export function step(
  history: NavHistory,
  delta: -1 | 1,
  usable: (place: Place) => boolean,
): { history: NavHistory; place: Place } | null {
  const here = history.stack[history.index];
  for (let i = history.index + delta; i >= 0 && i < history.stack.length; i += delta) {
    const place = history.stack[i];
    if (here && placeKey(place) === placeKey(here)) continue;
    if (usable(place)) return { history: { ...history, index: i }, place };
  }
  return null;
}
