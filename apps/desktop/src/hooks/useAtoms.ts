import { useCallback, useEffect, useRef, useState } from "react";

import type { AtomInventory } from "@/components/atoms/types";
import { invoke, LOCAL } from "@/lib/transport";
import type { Harness } from "@/types/events";

const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/// Atoms live on This Mac's server. Read once at start, so the sidebar can
/// leave their chats out, then polled while the page is open. Only an open page
/// passes `harness`, which is what lets the server make the first Atom: a
/// reader who never opens Atoms never pays for its greeting.
export function useAtoms(open: boolean, harness: Harness | null) {
  const [inventory, setInventory] = useState<AtomInventory | null>(null);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const refresh = useCallback(async (create = false) => {
    const read = ++generation.current;
    try {
      const next = await invoke<AtomInventory>(
        "atom_list",
        { harness: create ? harness : null, timezone: timezone() },
        LOCAL,
      );
      if (generation.current === read) {
        setInventory(next);
        setError("");
      }
    } catch (e) {
      if (generation.current === read) setError(String(e));
    }
  }, [harness]);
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

  return { inventory, error, refresh, act, timezone };
}
