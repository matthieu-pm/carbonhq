import { describe, expect, it } from "vitest";
import type { BoardChannel, BoardOverview } from "@/lib/board/types";
import { BOARD_FOLLOW_MODES, boardStep, followsToSave, matchChannels, MAX_FOLLOWS, NEW_FOLLOW_MODE, setFollowMode, toggleFollow, type NewFollow } from "./newAtomFollows";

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
  it("adds a pick on the panel's default for a new follow and removes it on a second toggle", () => {
    expect(NEW_FOLLOW_MODE).toBe("all");
    let picked = toggleFollow([], "dev");
    picked = toggleFollow(picked, "ops");
    expect(picked).toEqual([{ channel: "dev", mode: "all" }, { channel: "ops", mode: "all" }]);
    expect(toggleFollow(picked, "dev")).toEqual([{ channel: "ops", mode: "all" }]);
  });

  it("sets each channel's mode on its own", () => {
    const picked = setFollowMode(setFollowMode(toggleFollow(toggleFollow([], "dev"), "ops"), "dev", "mentions"), "ops", "thread");
    expect(picked).toEqual([{ channel: "dev", mode: "mentions" }, { channel: "ops", mode: "thread" }]);
  });

  it("stops at the server's cap of follows, while still letting one be taken away", () => {
    let picked: NewFollow[] = [];
    for (let i = 0; i <= MAX_FOLLOWS; i++) picked = toggleFollow(picked, `c${i}`);
    expect(picked).toHaveLength(MAX_FOLLOWS);
    expect(toggleFollow(picked, "c0")).toHaveLength(MAX_FOLLOWS - 1);
  });

  it("offers exactly the panel's three modes", () => {
    expect(BOARD_FOLLOW_MODES.map((m) => [m.value, m.label])).toEqual([
      ["mentions", "Mentions only"],
      ["thread", "Mentions and thread follow-ups"],
      ["all", "All messages"],
    ]);
  });
});

describe("what Create sends", () => {
  const picked: NewFollow[] = [{ channel: "dev", mode: "mentions" }, { channel: "ops", mode: "thread" }];

  it("sends each pick with its mode, as atom_create's follows", () => {
    expect(followsToSave(picked, boardStep(on(channel("dev"), channel("ops")), null))).toEqual(picked);
  });

  it("sends none when the step had nothing to offer", () => {
    expect(followsToSave(picked, boardStep({ state: "off", channels: [], counts }, null))).toEqual([]);
    expect(followsToSave(picked, boardStep(undefined, null))).toEqual([]);
    expect(followsToSave([], boardStep(on(channel("dev")), null))).toEqual([]);
  });
});
