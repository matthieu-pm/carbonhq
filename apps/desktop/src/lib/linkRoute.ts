import type { AtomRef } from "@/components/atoms/atomDock";

export type LinkRoute =
  | { to: "system" }
  | { to: "atom"; atom: AtomRef }
  | { to: "session"; sessionId: string };

/// Where a transcript link opens. The Atom on screen takes it into its own
/// Browser and the reader stays on the Atom; selecting its session instead
/// left the Atoms page for the Home page (#323). A task tab shows no Atom, so
/// its links go to the task's Browser as in the Tasks view.
export function linkRoute(atom: AtomRef | null, selected: string | null): LinkRoute {
  if (atom) return { to: "atom", atom };
  if (selected) return { to: "session", sessionId: selected };
  return { to: "system" };
}
