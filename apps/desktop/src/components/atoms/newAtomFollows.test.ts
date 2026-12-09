import { describe, expect, it } from "vitest";
import type { BoardChannel, BoardOverview } from "@/lib/board/types";
import { BOARD_FOLLOW_MODES, boardStep, followsToSave, matchChannels, MAX_FOLLOWS, NEW_FOLLOW_MODE, toggleChannel } from "./newAtomFollows";

const counts = { inbox: 0, threads: 0, mentions: 0, tasks: 0 };
const channel = (path: string, shared = false): BoardChannel => ({ path, shared, readers: shared ? ["Grace"] : [], unread: 0, followers: [] });
const on = (...channels: BoardChannel[]): BoardOverview => ({ state: "on", channels, counts });

describe("the Board step's state", () => {
  it("offers every channel the board lists, with whether others read it", () => {
    expect(boardStep(on(channel("dev"), channel("ops", true)), null)).toEqual({
      state: "ready",
      channels: [{ path: "dev", shared: false }, { path: "ops", shared: true }],
    });
  });

  it("explains, and never blocks, when Board is off, failing, empty or unreachable", () => {
    expect(boardStep(undefined, null)).toEqual({ state: "loading" });
    expect(boardStep({ state: "off", channels: [], counts }, null)).toEqual({
      state: "unavailable", notice: "Carbon Board is off on this server. You can add channels from the Atom's panel later.",
    });
    expect(boardStep({ state: "error", detail: "Disk full.", channels: [], counts }, null)).toEqual({
      state: "unavailable", notice: "Couldn't read Board's channels: Disk full. You can add channels from the Atom's panel later.",
    });
    expect(boardStep(undefined, "unknown command board_overview")).toMatchObject({ state: "unavailable" });
    expect(boardStep(on(), null)).toEqual({
      state: "empty", notice: "Board has no channels yet. You can add channels from the Atom's panel later.",
    });
  });

  it("keeps showing channels it read when a refresh fails", () => {
    expect(boardStep(on(channel("dev")), "connection lost").state).toBe("ready");
  });

  it("searches channel paths by every word typed, case aside", () => {
    const channels = [channel("www/production"), channel("www/staging"), channel("dev")];
    expect(matchChannels(channels, "").map((c) => c.path)).toEqual(["www/production", "www/staging", "dev"]);
    expect(matchChannels(channels, "WWW prod").map((c) => c.path)).toEqual(["www/production"]);
    expect(matchChannels(channels, "nothing")).toEqual([]);
  });
});

describe("picking channels", () => {
  it("adds a channel and removes it on a second toggle, keeping the order picked", () => {
    let picked = toggleChannel([], "ops");
    picked = toggleChannel(picked, "dev");
    expect(picked).toEqual(["ops", "dev"]);
    expect(toggleChannel(picked, "ops")).toEqual(["dev"]);
  });

  it("stops at the server's cap of follows, while still letting one be taken away", () => {
    let picked: string[] = [];
    for (let i = 0; i <= MAX_FOLLOWS; i++) picked = toggleChannel(picked, `c${i}`);
    expect(picked).toHaveLength(MAX_FOLLOWS);
    expect(toggleChannel(picked, "c0")).toHaveLength(MAX_FOLLOWS - 1);
  });

  it("offers exactly the panel's three modes, starting where a new follow does", () => {
    expect(NEW_FOLLOW_MODE).toBe("all");
    expect(BOARD_FOLLOW_MODES.map((m) => [m.value, m.label])).toEqual([
      ["mentions", "Mentions only"],
      ["thread", "Mentions and thread follow-ups"],
      ["all", "All messages"],
    ]);
  });
});

describe("what Create sends", () => {
  const ready = boardStep(on(channel("dev"), channel("ops")), null);

  it("sends every picked channel on the one mode chosen", () => {
    expect(followsToSave(["dev", "ops"], "thread", ready)).toEqual([
      { channel: "dev", mode: "thread" },
      { channel: "ops", mode: "thread" },
    ]);
    expect(followsToSave(["dev"], NEW_FOLLOW_MODE, ready)).toEqual([{ channel: "dev", mode: "all" }]);
  });

  it("sends none when nothing was picked or the step had nothing to offer", () => {
    expect(followsToSave([], "mentions", ready)).toEqual([]);
    expect(followsToSave(["dev"], "mentions", boardStep({ state: "off", channels: [], counts }, null))).toEqual([]);
    expect(followsToSave(["dev"], "mentions", boardStep(undefined, null))).toEqual([]);
  });
});
