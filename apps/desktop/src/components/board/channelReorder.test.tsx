// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { useBoardOverview } from "@/hooks/useBoard";
import { applyChannelMove, type ChannelMove } from "@/lib/board/channelOrder";
import type { BoardChannel, BoardOverview } from "@/lib/board/types";
import { invoke, listen } from "@/lib/transport";

import { BoardSidebar } from "./BoardSidebar";

vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(),
  listen: vi.fn(),
}));

const channel = (path: string, extra: Partial<BoardChannel> = {}): BoardChannel =>
  ({ path, shared: false, readers: [], unread: 0, followers: [], ...extra });
const overviewOf = (channels: BoardChannel[]): BoardOverview =>
  ({ state: "on", channels, counts: { inbox: 0, threads: 0, mentions: 0, tasks: 0 } });

let server: BoardChannel[];
/// The server's answer to a move, held until the test lets it go.
let pending: { move: ChannelMove; resolve: () => void; reject: (reason: Error) => void } | null;
let listeners: Map<string, (event: { server: string; payload: unknown }) => void>;
let moves: ChannelMove[];

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function Harness() {
  const overview = useBoardOverview();
  return <BoardSidebar overview={overview.data} onOpen={() => {}} onCreate={() => {}} onMoveChannel={overview.move} />;
}

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 40)); });
const shown = () => [...container.querySelectorAll<HTMLElement>("[data-channel-path]")].map((el) => el.dataset.channelPath).join(" ");
const row = (path: string) => container.querySelector<HTMLElement>(`[data-channel-path="${path}"]`)!;
const said = () => container.querySelector("[aria-live]")?.textContent ?? "";
const alert = () => container.querySelector('[role="alert"]')?.textContent ?? null;
const key = (k: string) => act(async () => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: k, altKey: true, bubbles: true }));
});

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  server = [channel("a"), channel("b"), channel("c"), channel("atoms/buildie", { atomId: "buildie" }), channel("old", { archived: { at: "", purgeAt: "" } })];
  pending = null;
  moves = [];
  listeners = new Map();
  vi.mocked(listen).mockImplementation((async (name: string, handler: never) => {
    listeners.set(name, handler);
    return () => {};
  }) as never);
  vi.mocked(invoke).mockImplementation((async (command: string, args?: unknown) => {
    if (command === "board_overview") return overviewOf(server);
    if (command === "board_channel_move") {
      const move = args as ChannelMove;
      moves.push(move);
      await new Promise<void>((resolve, reject) => { pending = { move, resolve, reject }; });
      server = [...applyChannelMove(server, move)];
      return overviewOf(server);
    }
    return null;
  }) as never);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<TooltipProvider><Harness /></TooltipProvider>));
  await settle();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("lists only the Channels section, in the overview's order", () => {
  expect(shown()).toBe("a b c");
  const inbox = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Inbox"))!;
  expect(inbox.hasAttribute("aria-keyshortcuts")).toBe(false);
  expect(row("a").getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowUp Alt+ArrowDown");
});

it("draws ⌥↑ before the server answers, then takes its overview and announces", async () => {
  await act(async () => row("c").focus());
  await key("ArrowUp");
  expect(moves).toEqual([{ path: "c", before: "b" }]);
  expect(shown()).toBe("a c b");
  // The server's answer wins: here it also carries a channel made meanwhile.
  server = [...server, channel("d")];
  await act(async () => pending!.resolve());
  await settle();
  expect(shown()).toBe("a c b d");
  expect(said()).toBe("c moved to position 2 of 4 in Channels.");
  expect(document.activeElement).toBe(row("c"));
});

it("moves down with ⌥↓ and does nothing past either end", async () => {
  await act(async () => row("a").focus());
  await key("ArrowDown");
  expect(moves).toEqual([{ path: "a", before: "c" }]);
  await act(async () => pending!.resolve());
  await settle();
  expect(shown()).toBe("b a c");
  await act(async () => row("c").focus());
  await key("ArrowDown");
  expect(moves).toHaveLength(1);
});

it("ignores ⌥↑ when no channel row has focus", async () => {
  const inbox = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Inbox"))!;
  await act(async () => inbox.focus());
  await key("ArrowUp");
  expect(moves).toEqual([]);
});

it("puts the order back and shows the reason when the server refuses", async () => {
  await act(async () => row("b").focus());
  await key("ArrowUp");
  expect(shown()).toBe("b a c");
  await act(async () => pending!.reject(new Error("An Atom cannot reorder channels.")));
  await settle();
  expect(shown()).toBe("a b c");
  expect(alert()).toBe("Could not move b. An Atom cannot reorder channels.");
  expect(said()).toBe("");
});

it("keeps a read that lands mid-move from drawing the old order", async () => {
  await act(async () => row("c").focus());
  await key("ArrowUp");
  // Another client's change asks for a read while the move is still out.
  await act(async () => listeners.get("board_changed")!({ server: "local", payload: {} }));
  await settle();
  expect(shown()).toBe("a c b");
  const reads = vi.mocked(invoke).mock.calls.filter(([command]) => command === "board_overview").length;
  await act(async () => pending!.resolve());
  await settle();
  expect(shown()).toBe("a c b");
  // The skipped read is made once the move lets go.
  expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "board_overview").length).toBe(reads + 1);
});

it("moves from the row's menu, with the end item disabled", async () => {
  const open = async (path: string) => act(async () => {
    row(path).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }));
  });
  const item = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.startsWith(label))!;
  await open("a");
  expect(item("Move up").hasAttribute("data-disabled")).toBe(true);
  await act(async () => item("Move down").click());
  expect(moves).toEqual([{ path: "a", before: "c" }]);
  expect(shown()).toBe("b a c");
  await act(async () => pending!.resolve());
  await settle();
  expect(said()).toBe("a moved to position 2 of 3 in Channels.");
});

it("drags a row, drawing a drop line, and drops it where the line was", async () => {
  // happy-dom lays nothing out: give the list and its rows 30px each.
  const list = row("a").parentElement!;
  const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 200, width: 200, height, x: 0, y: top, toJSON() {} }) as DOMRect;
  list.getBoundingClientRect = () => rect(0, 90);
  ["a", "b", "c"].forEach((path, i) => { row(path).getBoundingClientRect = () => rect(i * 30, 30); });

  const pointer = (type: string, y: number, target: EventTarget = window) => act(async () => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: 50, clientY: y }));
  });
  await pointer("pointerdown", 5, row("a"));
  await pointer("pointermove", 40);
  // Over b's top half: a would land in front of b, where it already sits.
  expect(document.querySelector(".board-drop-line")).toBeNull();
  expect(document.querySelector(".board-drag-ghost")?.textContent).toBe("a");
  await pointer("pointermove", 70);
  const line = document.querySelector<HTMLElement>(".board-drop-line")!;
  expect(line.style.top).toBe("59px");
  await pointer("pointerup", 70);
  expect(document.querySelector(".board-drop-line")).toBeNull();
  expect(moves).toEqual([{ path: "a", before: "c" }]);
  expect(shown()).toBe("b a c");
});

it("drops nothing on Escape", async () => {
  const list = row("a").parentElement!;
  list.getBoundingClientRect = () => ({ top: 0, bottom: 90, left: 0, right: 200, width: 200, height: 90 }) as DOMRect;
  await act(async () => {
    row("a").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 50, clientY: 5 }));
    window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 50, clientY: 85 }));
  });
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  await act(async () => { window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: 50, clientY: 85 })); });
  expect(moves).toEqual([]);
  expect(document.querySelector(".board-drag-ghost")).toBeNull();
});
