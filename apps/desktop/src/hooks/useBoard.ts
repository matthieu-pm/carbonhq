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
import { applyChannelMove, type ChannelMove } from "@/lib/board/channelOrder";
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
  // Hook-wide, so `replace` can drop a read already in flight.
  const revision = useRef(0);
  // While a write is held no read starts, since one could answer the state from
  // before the write and draw it over the optimistic one; `replace` drops any
  // already out. `missed` asks for a fresh read once the last hold lets go.
  const holds = useRef(0);
  const missed = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let frame: number | undefined;
    const fetch = async () => {
      if (holds.current) {
        missed.current = true;
        return;
      }
      const current = ++revision.current;
      setResult(previous => {
        const data = previous?.request === request ? previous.data : undefined;
        return { request, data, error: null, loading: data === undefined };
      });
      try {
        const data = await request();
        if (active && current === revision.current) setResult({ request, data, error: null, loading: false });
      } catch (error) {
        if (active && current === revision.current) {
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

  /// Draws `update` over the data now, and drops every read already in flight.
  const replace = useCallback((update: (data: T) => T) => {
    revision.current++;
    setResult(previous => previous?.request === request && previous.data !== undefined
      ? { ...previous, data: update(previous.data), error: null, loading: false }
      : previous);
  }, [request]);

  /// Holds reads off the data until the returned release is called, which
  /// answers how many holds remain.
  const hold = useCallback(() => {
    holds.current++;
    let held = true;
    return () => {
      if (held) holds.current--;
      held = false;
      if (!holds.current && missed.current) {
        missed.current = false;
        refresh();
      }
      return holds.current;
    };
  }, [refresh]);

  const current = enabled && result?.request === request ? result : undefined;
  return {
    data: current?.data,
    error: current?.error ?? null,
    loading: current?.loading ?? enabled,
    refresh,
    replace,
    hold,
  };
}

/// Asks the server to move a Board channel in the sidebar's order; answers the
/// new overview.
export function boardChannelMove(move: ChannelMove): Promise<BoardOverview> {
  return invoke<BoardOverview>("board_channel_move", move, LOCAL);
}

export function useBoardOverview() {
  const query = useBoardQuery<BoardOverview>("board_overview");
  const { replace, hold, refresh } = query;
  // What draws now, kept ahead of the render so a move started in the same
  // tick as another's answer starts from that answer.
  const shown = useRef(query.data);
  shown.current = query.data;
  // The last overview the server answered, and the moves sent since, oldest
  // first. What draws is always the one replayed over the other, so a refused
  // move drops out of the replay rather than being undone against neighbours
  // another pending move has already shifted. Moves are numbered as sent: the
  // server applies them in that order, so an answer is newer than the
  // confirmed one only if its move was sent later, and it already holds every
  // move sent before it.
  const confirmed = useRef<{ overview: BoardOverview; seq: number } | undefined>(undefined);
  const pending = useRef<{ move: ChannelMove; seq: number }[]>([]);
  const sent = useRef(0);

  /// Draws the move at once, then sends it, and answers the order now drawn:
  /// a late answer to an older move is not the order on screen, and the
  /// sidebar announces the channel's place from what this returns. A refusal
  /// leaves the moves still in flight drawn over the last confirmed order,
  /// and rejects with the server's reason.
  const move = useCallback(async (next: ChannelMove) => {
    const redraw = () => {
      const base = confirmed.current?.overview;
      if (!base) return undefined;
      const channels = pending.current.reduce((list, { move: m }) => [...applyChannelMove(list, m)], base.channels);
      const drawn = { ...base, channels };
      shown.current = drawn;
      replace(() => drawn);
      return drawn;
    };
    const seq = ++sent.current;
    // With nothing pending, what shows is what the server last said.
    if (!pending.current.length && shown.current) confirmed.current = { overview: shown.current, seq: seq - 1 };
    pending.current.push({ move: next, seq });
    const release = hold();
    redraw();
    const settle = () => { pending.current = pending.current.filter((e) => e.seq !== seq); };
    try {
      const overview = await boardChannelMove(next);
      settle();
      if (seq > (confirmed.current?.seq ?? 0)) {
        confirmed.current = { overview, seq };
        pending.current = pending.current.filter((e) => e.seq > seq);
      }
      const drawn = redraw();
      release();
      return drawn ?? overview;
    } catch (error) {
      settle();
      redraw();
      if (!release()) refresh();
      throw error;
    }
  }, [hold, refresh, replace]);

  return { ...query, move };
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
