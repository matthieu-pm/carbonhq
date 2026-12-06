import { useCallback, useEffect, useRef, useState } from "react";

import { atomActivity, RESTING, type AtomActivity } from "@/components/atoms/activity";
import type { AtomInventory } from "@/components/atoms/types";
import { invoke, listen, LOCAL } from "@/lib/transport";
import type { AgentEvent, Harness, SessionIndexItem } from "@/types/events";

const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/// Atoms live on This Mac's server. Read once at start, so the sidebar can
/// leave their chats out, then polled while the page is open. Only an open page
/// passes `harness`, which is what lets the server make the first Atom: a
/// reader who never opens Atoms never pays for its greeting.
///
/// `listed` says the sidebar already holds the active list. When it shows the
/// settled one, the Atoms' chats and tasks are in neither, so the active list
/// is read here on the same clock and returned as `active`.
export function useAtoms(open: boolean, harness: Harness | null, listed: boolean) {
  const [inventory, setInventory] = useState<AtomInventory | null>(null);
  const [active, setActive] = useState<SessionIndexItem[]>([]);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const [activity, setActivity] = useState<ReadonlyMap<string, AtomActivity>>(new Map());
  const sessionKey = inventory?.atoms.map(atom => atom.sessionId).join("\n") ?? "";
  useEffect(() => {
    const ids = new Set(sessionKey.split("\n").filter(Boolean));
    setActivity(prev => [...prev.keys()].some(id => !ids.has(id))
      ? new Map([...prev].filter(([id]) => ids.has(id))) : prev);
    if (!ids.size) return;
    // Tool completions can be missed while disconnected. A new connection starts with live_state.
    const reconnect = listen("live_state", ({ server }) => {
      if (server === LOCAL) setActivity(prev => prev.size ? new Map() : prev);
    });
    const events = listen<AgentEvent>("agent_event", ({ server, payload: event }) => {
      if (server !== LOCAL || !ids.has(event.sessionId) || event.subagent) return;
      if (event.payload.type === "delta" && event.payload.delta !== "block_start") return;
      setActivity(prev => {
        const current = prev.get(event.sessionId) ?? RESTING;
        const next = atomActivity(current, event.payload);
        return next === current ? prev : new Map(prev).set(event.sessionId, next);
      });
    });
    return () => {
      void reconnect.then(remove => remove());
      void events.then(remove => remove());
    };
  }, [sessionKey]);
  const refresh = useCallback(async (create = false) => {
    const read = ++generation.current;
    try {
      const next = await invoke<AtomInventory>(
        "atom_list",
        { harness: create ? harness : null, timezone: timezone() },
        LOCAL,
      );
      const items = listed
        ? null
        : await invoke<SessionIndexItem[]>("list_session_index_items", { archived: false }, LOCAL).catch(() => null);
      if (generation.current === read) {
        // Kept when unchanged: each new object re-renders all of App, every 3s.
        setInventory((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        if (items) setActive((prev) => (JSON.stringify(prev) === JSON.stringify(items) ? prev : items));
        setError("");
      }
    } catch (e) {
      if (generation.current === read) setError(String(e));
    }
  }, [harness, listed]);
  useEffect(() => {
    let live = true;
    let timer: number;
    const poll = async () => {
      await refresh(open);
      if (live) timer = window.setTimeout(poll, open ? 3000 : 60_000);
    };
    void poll();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [open, refresh]);

  const act = useCallback(async <T,>(command: string, args: Record<string, unknown>): Promise<T> => {
    const out = await invoke<T>(command, args, LOCAL);
    await refresh(false);
    return out;
  }, [refresh]);

  return { inventory, active, activity, error, refresh, act, timezone };
}
