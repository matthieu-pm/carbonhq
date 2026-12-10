import { useCallback, useEffect, useRef, useState } from "react";
import type {
  BoardChannelImpact,
  BoardFeed,
  BoardInboxRow,
  BoardOverview,
  BoardPost,
  BoardTask,
  BoardThread,
  BoardThreadCard,
} from "@/lib/board/types";
import { invoke, listen, LOCAL } from "@/lib/transport";

type BoardQuery<T> = {
  data: T | undefined;
  error: string | null;
  loading: boolean;
};

function useBoardQuery<T>(command: string, key?: string, value?: string | boolean, enabled = true) {
  const request = useCallback(
    () => invoke<T>(command, key && value !== undefined ? { [key]: value } : undefined, LOCAL),
    [command, key, value],
  );
  const [result, setResult] = useState<BoardQuery<T> & { request: typeof request }>();
  const run = useRef<() => void>(() => {});
  const refresh = useCallback(() => run.current(), []);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let frame: number | undefined;
    let revision = 0;
    const fetch = async () => {
      const current = ++revision;
      setResult(previous => {
        const data = previous?.request === request ? previous.data : undefined;
        return { request, data, error: null, loading: data === undefined };
      });
      try {
        const data = await request();
        if (active && current === revision) setResult({ request, data, error: null, loading: false });
      } catch (error) {
        if (active && current === revision) {
          setResult(previous => ({
            request,
            data: previous?.data,
            error: error instanceof Error ? error.message : String(error),
            loading: false,
          }));
        }
      }
    };
    const schedule = () => {
      if (!active || frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        void fetch();
      });
    };
    run.current = schedule;
    const changed = listen<{ channels?: string[] }>("board_changed", ({ server, payload }) => {
      if (server !== LOCAL) return;
      if (key === "channel" && typeof value === "string" && payload.channels?.length && !payload.channels.includes(value)) return;
      schedule();
    });
    const reconnect = listen("live_state", ({ server }) => {
      if (server === LOCAL) schedule();
    });
    const atoms = listen("atoms_changed", ({ server }) => {
      if (server === LOCAL) schedule();
    });
    const subscriptions = [changed, reconnect, atoms];
    void Promise.allSettled(subscriptions).then(schedule);
    return () => {
      active = false;
      run.current = () => {};
      if (frame !== undefined) cancelAnimationFrame(frame);
      for (const subscription of subscriptions) {
        void subscription.then(unlisten => unlisten(), () => {});
      }
    };
  }, [enabled, key, request, value]);

  const current = enabled && result?.request === request ? result : undefined;
  return {
    data: current?.data,
    error: current?.error ?? null,
    loading: current?.loading ?? enabled,
    refresh,
  };
}

export function useBoardOverview() {
  return useBoardQuery<BoardOverview>("board_overview");
}

/** What deleting a channel takes with it, and what archiving it stopped. */
export function useBoardChannelImpact(path: string | undefined) {
  return useBoardQuery<BoardChannelImpact>("board_channel_impact", "path", path, Boolean(path));
}

export function useBoardFeed(channel: string | undefined) {
  return useBoardQuery<BoardFeed>("board_feed", "channel", channel, Boolean(channel));
}

export function useBoardThread(id: string | undefined) {
  return useBoardQuery<BoardThread>("board_thread", "id", id, Boolean(id));
}

export function useBoardInbox() {
  return useBoardQuery<{ rows: BoardInboxRow[]; cursor?: string }>("board_inbox");
}

export function useBoardThreads(settled: boolean) {
  return useBoardQuery<BoardThreadCard[]>("board_threads", "settled", settled);
}

export function useBoardMentions() {
  return useBoardQuery<BoardPost[]>("board_mentions");
}

export function useBoardTasks(channel?: string) {
  return useBoardQuery<BoardTask[]>("board_tasks", "channel", channel);
}
