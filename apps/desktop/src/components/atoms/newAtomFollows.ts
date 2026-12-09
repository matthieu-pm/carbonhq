import type { BoardOverview } from "@/lib/board/types";
import type { BoardFollowMode } from "./types";

/** What can wake an Atom in a channel it follows, worded as the panel words it. */
export const BOARD_FOLLOW_MODES: ReadonlyArray<{ value: BoardFollowMode; label: string; description: string }> = [
  { value: "mentions", label: "Mentions only", description: "Messages that @mention this Atom" },
  { value: "thread", label: "Mentions and thread follow-ups", description: "Also follows threads this Atom replies to" },
  { value: "all", label: "All messages", description: "Every new post and reply in this channel" },
];

/** `AtomBoard::set_follow` starts every new follow here, so a pick in New Atom does too. */
export const NEW_FOLLOW_MODE: BoardFollowMode = "all";

/** `AtomBoard::set_follow` refuses a 21st follow. */
export const MAX_FOLLOWS = 20;

/** One channel picked in New Atom, as `atom_create`'s `follows` takes it. */
export type NewFollow = { channel: string; mode: BoardFollowMode };

/** Adds a channel at the default mode, or takes it away. A pick past the cap is ignored. */
export function toggleFollow(picked: readonly NewFollow[], channel: string): NewFollow[] {
  if (picked.some((f) => f.channel === channel)) return picked.filter((f) => f.channel !== channel);
  if (picked.length >= MAX_FOLLOWS) return [...picked];
  return [...picked, { channel, mode: NEW_FOLLOW_MODE }];
}

export function setFollowMode(picked: readonly NewFollow[], channel: string, mode: BoardFollowMode): NewFollow[] {
  return picked.map((f) => (f.channel === channel ? { ...f, mode } : f));
}

/** What the Board step can offer. Anything but `ready` still lets the Atom be created. */
export type BoardStep =
  | { state: "loading" }
  | { state: "unavailable" | "empty"; notice: string }
  | { state: "ready"; channels: { path: string; shared: boolean }[] };

const LATER = "You can add channels from the Atom's panel later.";

export function boardStep(overview: BoardOverview | undefined, error: string | null): BoardStep {
  if (overview?.state === "on") {
    return overview.channels.length
      ? { state: "ready", channels: overview.channels.map(({ path, shared }) => ({ path, shared })) }
      : { state: "empty", notice: `Board has no channels yet. ${LATER}` };
  }
  if (overview?.state === "off") return { state: "unavailable", notice: `Carbon Board is off on this server. ${LATER}` };
  const detail = overview?.detail ?? error;
  if (overview || detail) {
    return { state: "unavailable", notice: `Couldn't read Board's channels${detail ? `: ${detail.replace(/\.$/, "")}` : ""}. ${LATER}` };
  }
  return { state: "loading" };
}

/** Channels whose path holds every word typed, case aside. */
export function matchChannels<T extends { path: string }>(channels: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return channels.filter((c) => words.every((w) => c.path.toLowerCase().includes(w)));
}

/** What Create sends: the picks, only while the step could offer them. */
export function followsToSave(picked: readonly NewFollow[], step: BoardStep): NewFollow[] {
  return step.state === "ready" ? picked.map(({ channel, mode }) => ({ channel, mode })) : [];
}
