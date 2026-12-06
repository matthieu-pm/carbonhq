import { parseAtomReply } from "@/lib/atomReply";
import type { Schedule } from "@/components/automations/types";
import type { AgentEvent, Harness, SessionIndexItem, SessionStatus } from "@/types/events";

/// Hand-written to match `atoms.rs`, like the automation types beside it.
export type RoutineSpec = {
  name: string;
  prompt: string;
  schedule: Schedule;
  /** A shell command; the Atom wakes only when its output changes. */
  check: string | null;
};

export type RoutineRun = {
  at: string;
  outcome: "sent" | "baseline" | "unchanged" | "failed";
  detail: string | null;
};

export type Routine = RoutineSpec & {
  id: string;
  enabled: boolean;
  nextRun: string | null;
  last: RoutineRun | null;
};

export type Atom = {
  id: string;
  name: string;
  role: string;
  look: string;
  harness: Harness;
  sessionId: string;
  folder: string;
  template: string | null;
  created: string;
  routines: Routine[];
};

export type AtomInventory = { root: string; atoms: Atom[] };

export type MemoryFile = { path: string; text: string | null; modified: string | null };

export const TEMPLATES = [
  { id: "blank", name: "Blank", blurb: "Tell it what to do. It writes its own role." },
  { id: "reviewer", name: "Reviewer", blurb: "Reviews PRs and finished sessions, and sends findings back." },
  { id: "triage", name: "Triage", blurb: "Sorts new issues and starts sessions on the ready ones." },
  { id: "ops", name: "Ops", blurb: "Watches running sessions and nudges stuck work." },
  { id: "briefing", name: "Briefing", blurb: "A weekday morning summary of sessions, PRs and issues." },
  { id: "general", name: "General", blurb: "Answers questions and runs work across your projects." },
] as const;

/// An Atom's folder on any server: `<home>/atoms/<v7 id>`. Read off the shape
/// because every server runs Atoms and `root` names only This Mac's home.
const ATOM_FOLDER = /\/atoms\/[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/// True for a session that is an Atom's own chat, current or reset, on this
/// server or another. Those live in the Atoms page and never in the Tasks sidebar.
export function isAtomSession(item: Pick<SessionIndexItem, "projectPath">, root: string | null): boolean {
  return (!!root && item.projectPath.startsWith(root + "/")) || ATOM_FOLDER.test(item.projectPath);
}

/// What a session an Atom started looks like from the Atom's side.
export type AtomTask = {
  item: SessionIndexItem;
  waiting: boolean;
  running: boolean;
  pr: "open" | "draft" | "merged" | null;
};

export type AtomPresence = "idle" | "thinking" | "working" | "waiting" | "blocked" | "done";

/** A question on either chat takes priority over work the Atom can do on its own. */
export function atomPresence(
  status: SessionStatus,
  thinking: boolean,
  asking: boolean,
  tasks: ReadonlyArray<Pick<AtomTask, "waiting" | "running">>,
): AtomPresence {
  if (asking || tasks.some((task) => task.waiting)) return "blocked";
  if (status === "in_progress") return thinking ? "thinking" : "working";
  if (tasks.some((task) => task.running)) return "waiting";
  return status === "completed" ? "done" : "idle";
}

/** The latest visible chat text for the one-line roster preview. */
export function atomPreview(events: readonly AgentEvent[] = []) {
  for (let i = events.length - 1; i >= 0; i--) {
    const { payload, subagent } = events[i];
    if (subagent) continue;
    const text = payload.type === "turn_completed" ? payload.finalText
      : payload.type === "assistant_text" || payload.type === "user_message" ? payload.text : null;
    if (!text?.trim()) continue;
    const reply = payload.type === "user_message" && !payload.from ? parseAtomReply(text) : null;
    const preview = (reply?.message ?? text).trim();
    if (preview) return preview.slice(0, 160);
  }
}
