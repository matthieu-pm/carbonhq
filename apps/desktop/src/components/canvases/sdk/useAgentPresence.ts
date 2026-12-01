import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { invoke, serverOfPath } from "@/lib/transport";
import type { Harness, SessionIndexItem } from "@/types/events";
import type { Document } from "../document";
import type { CanvasSdkApi } from "./parts";
import { arrivalPlan, draftChanges, type Visit } from "./presence";
import type { Agent } from "./primitive";

/** A cursor's name wants to be short, so these are the agents' first names, not `Harness::label`. */
const AGENTS: Record<Harness, Agent> = {
  claude_code: { name: "Claude", color: "#d97757" },
  codex: { name: "Codex", color: "#10a37f" },
  grok: { name: "Grok", color: "#5b6ee1" },
  pi: { name: "pi", color: "#7c3aed" },
  fx: { name: "fx", color: "#0ea5e9" },
};
/** A draft whose owner is not a session this server lists, like one made with `preview --session`. */
const SOMEONE: Agent = { name: "Agent", color: "#6b7280" };

/** Who is drafting: the agent of the session that owns the preview, looked up once per owner. */
export function usePreviewAgent(owner: string | null, project: string): Agent | null {
  const [harness, setHarness] = useState<{ owner: string; harness: Harness | null } | null>(null);
  useEffect(() => {
    if (!owner) return;
    let current = true;
    void invoke<SessionIndexItem[]>("list_session_index_items", { archived: false }, serverOfPath(project))
      .then((all) => all?.find((i) => i.sessionId === owner)?.harness ?? null)
      .catch(() => null)
      .then((found) => {
        if (current) setHarness({ owner, harness: found });
      });
    return () => {
      current = false;
    };
  }, [owner, project]);
  if (!owner) return null;
  return (harness?.owner === owner && harness.harness && AGENTS[harness.harness]) || SOMEONE;
}

/**
 * The same draft object for as long as the draft says the same thing. The session parses a
 * preview afresh on every read, and it reads on every window focus; handed on as it comes,
 * each read would look like a new document to the editor.
 */
export function useSteadyDraft(preview: Document | null): Document | null {
  const kept = useRef<{ raw: string; doc: Document } | null>(null);
  return useMemo(() => {
    if (!preview) return (kept.current = null);
    const raw = JSON.stringify(preview);
    if (kept.current?.raw !== raw) kept.current = { raw, doc: preview };
    return kept.current.doc;
  }, [preview]);
}

/**
 * Plays an agent's drafts onto the board. Each new draft is compared with the last: what it
 * added arrives as skeletons, the cursor visits what it touched in paint order, and each
 * skeleton fills in as the cursor moves on. When the draft ends, saved or dropped, the agent leaves.
 */
export function useAgentPresence(api: MutableRefObject<CanvasSdkApi | null>, doc: Document | null, draft: Document | null, agent: Agent | null) {
  const seen = useRef<Document | null>(null);
  const queue = useRef<Visit[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const frame = useRef(0);
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const who = agent ?? SOMEONE;

  useLayoutEffect(() => {
    const editor = api.current;
    if (!editor || !doc) return;
    const visit = () => {
      const next = queue.current.shift();
      if (!next) return void (timer.current = undefined);
      const box = editor.frameOf(next.id);
      // A layer on another page has no box here: it fills in at once, with nothing to point at.
      if (!box) {
        editor.agent.done(next.reveal);
        return visit();
      }
      editor.agent.target(next.id);
      editor.agent.point({ x: box.left + box.width * 0.6, y: box.top + box.height * 0.6 });
      timer.current = setTimeout(() => {
        editor.agent.done(next.reveal);
        visit();
      }, next.dwell);
    };

    if (!draft) {
      if (!seen.current) return;
      seen.current = null;
      queue.current = [];
      clearTimeout(timer.current);
      timer.current = undefined;
      // The last layers fill in at once, and the cursor stays a beat so the save is seen to land.
      editor.agent.done(editor.building());
      leaving.current = setTimeout(() => editor.agent.stop(), 500);
      return;
    }
    clearTimeout(leaving.current);
    if (!seen.current) editor.agent.start(who);
    const { added, changed } = draftChanges(seen.current ?? doc, draft);
    seen.current = draft;
    editor.agent.arrive(added);
    queue.current.push(...arrivalPlan(draft, added, changed));
    // The new layers are in the editor's store by now but not yet in the page, and a visit
    // measures them, so it starts on the next frame.
    if (!timer.current && !frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        if (!timer.current) visit();
      });
  }, [api, doc, draft]);

  useLayoutEffect(() => {
    if (seen.current) api.current?.agent.identify(who);
  }, [api, who]);

  // Leaving mid-draft must not strand skeletons: reopening starts the draft over from the document.
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      clearTimeout(leaving.current);
      cancelAnimationFrame(frame.current);
      timer.current = undefined;
      frame.current = 0;
      queue.current = [];
      seen.current = null;
      api.current?.agent.stop();
    },
    [api],
  );
}
