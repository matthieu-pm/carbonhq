// What a render costs, measured on the whole app. Tauri's IPC is mocked in the
// page and answers from real session logs, which a live run replays as
// `agent_event`s with text deltas between them, so every layer above the
// transport is the shipping code. React's Profiler wraps App and counts commits
// and render time; a rAF loop counts frames over 50ms.
//
//   node scripts/render-perf-fixtures.mjs [home] [count]   # real logs, never committed
//   open /demo/render-perf.html
//
// The buttons run each case; `window.perf` runs the same from `carbon browser eval`.
// Read the numbers off a development build relative to each other: React's dev
// build is several times slower than production, and Profiler only runs in dev.

import { appRenders, byComponent, countsOf, slowTimers, tooltipOwners, topComponents, topTimers, topTooltipOwners } from "./renderPerfHook";
import { emit } from "@tauri-apps/api/event";
import { mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";
import React, { Profiler } from "react";
import ReactDOM from "react-dom/client";
import "streamdown/styles.css";

import type { AgentEvent, SessionIndexItem } from "@/types/events";

const CACHE = "/node_modules/.cache/render-perf";
const index: SessionIndexItem[] = await fetch(`${CACHE}/index.json`).then((r) => r.json());
const logs = new Map<string, AgentEvent[]>();
await Promise.all(
  index.map(async (item) => {
    const text = await fetch(`${CACHE}/${item.sessionId}.jsonl`).then((r) => r.text());
    logs.set(item.sessionId, text.split("\n").filter(Boolean).map((line) => JSON.parse(line)));
  }),
);

/// Where the `turns`-th prompt before `end` starts, the way the server cuts a page.
function pageStart(events: AgentEvent[], end: number, turns: number): number {
  let seen = 0;
  for (let i = end - 1; i >= 0; i--) {
    if (events[i].payload.type === "user_message" && ++seen === turns) return i;
  }
  return 0;
}

const unknown = new Map<string, number>();

function answer(cmd: string, a: Record<string, unknown>): unknown {
  switch (cmd) {
    case "list_session_index_items":
      return a.archived ? [] : index;
    case "get_session_by_id": {
      const item = index.find((i) => i.sessionId === a.sessionId);
      const events = logs.get(String(a.sessionId));
      if (!item || !events) return null;
      const start = typeof a.turns === "number" ? pageStart(events, events.length, a.turns) : 0;
      return { ...item, events: events.slice(start), olderBefore: start > 0 ? start : null };
    }
    case "get_session_page": {
      const events = logs.get(String(a.sessionId)) ?? [];
      const end = Number(a.before);
      const start = pageStart(events, end, Number(a.turns));
      return { events: events.slice(start, end), olderBefore: start > 0 ? start : null };
    }
    case "get_session_recovery":
    case "local_server":
      return null;
    case "list_projects":
      return [...new Set(index.map((i) => i.projectPath))].map((path, n) => ({
        path, name: path.split("/").pop(), folders: [], icon: null, color: null, pinned: false, space: null,
        lastSelected: new Date(Date.now() - n * 1000).toISOString(),
      }));
    case "list_acp_agents":
      return { agents: [], error: null };
    case "get_feature_flags":
      return { pagesEnabled: true, canvasEnabled: true };
    case "get_integrations":
      return { linear: null, github: null };
    case "chromium_status":
      return { state: "absent" };
    case "agent_availability":
      return ["claude_code", "codex"].map((harness) => ({
        harness, available: true, label: harness, reason: "", installCommand: null, docsUrl: null, loginCommand: "", loginHint: null,
      }));
    case "work_status":
      return { dirty: 0, branch: "main", upstream: null, ahead: 0, defaultBranch: "main", aheadOfBase: 0 };
    case "changes_since":
      return { base: "a", head: "b", files: [], added: 0, removed: 0 };
    case "head_tree":
      return "tree";
    case "list_branches":
    case "fetch_branches":
      return { current: "main", branches: ["main"], defaultBase: "origin/main", dirty: 0 };
    default:
      unknown.set(cmd, (unknown.get(cmd) ?? 0) + 1);
      return /^(list_|log_|browser_tabs|subscription_usage|pr_marks|prs_for_branch)/.test(cmd) ? [] : null;
  }
}

mockConvertFileSrc("macos");
mockIPC(
  async (cmd, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    if (cmd === "server_invoke") return answer(String(a.cmd), (a.args ?? {}) as Record<string, unknown>);
    return answer(cmd, a);
  },
  { shouldMockEvents: true },
);

// ── measuring ─────────────────────────────────────────────────────────────────

const t0 = performance.now();
const stats = { commits: 0, renderMs: 0, maxCommitMs: 0, lastCommit: 0 };
const onRender: React.ProfilerOnRenderCallback = (_id, _phase, actual) => {
  stats.commits++;
  stats.renderMs += actual;
  stats.maxCommitMs = Math.max(stats.maxCommitMs, actual);
  stats.lastCommit = performance.now();
};

const frames = { count: 0, slow: 0, worstMs: 0 };
let lastFrame = performance.now();
const tick = (now: number) => {
  const gap = now - lastFrame;
  lastFrame = now;
  frames.count++;
  if (gap > 50) frames.slow++;
  frames.worstMs = Math.max(frames.worstMs, gap);
  requestAnimationFrame(tick);
};
requestAnimationFrame(tick);

let longTaskMs = 0;
try {
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) longTaskMs += entry.duration;
  }).observe({ type: "longtask", buffered: true });
} catch {
  // WebKit has no longtask entries; the frame counts still hold.
}

// Chromium's long-animation-frame entries split a slow frame into scripts (named
// by function and file) and style/layout, which is what Profiler cannot see.
type Loaf = { duration: number; layout: number; scripts: { fn: string; ms: number }[] };
let loafs: Loaf[] = [];
try {
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as unknown as Array<{
      duration: number; styleAndLayoutStart: number; startTime: number; renderStart: number;
      scripts: Array<{ duration: number; sourceFunctionName: string; sourceURL: string; invoker: string }>;
    }>) {
      loafs.push({
        duration: Math.round(entry.duration),
        layout: Math.round(entry.styleAndLayoutStart ? entry.startTime + entry.duration - entry.styleAndLayoutStart : 0),
        scripts: entry.scripts.map((s) => ({
          fn: `${s.sourceFunctionName || s.invoker} ${s.sourceURL.split("/").pop()?.split("?")[0] ?? ""}`,
          ms: Math.round(s.duration),
        })),
      });
    }
  }).observe({ type: "long-animation-frame", buffered: false });
} catch {
  // WebKit has none.
}

/// Long frames' time by script and by style/layout, worst first.
function attribution() {
  const byScript = new Map<string, number>();
  let layout = 0;
  for (const f of loafs) {
    layout += f.layout;
    for (const s of f.scripts) byScript.set(s.fn, (byScript.get(s.fn) ?? 0) + s.ms);
  }
  return {
    longFrames: loafs.length,
    longFrameMs: loafs.reduce((n, f) => n + f.duration, 0),
    styleLayoutMs: layout,
    topScripts: [...byScript].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([fn, ms]) => `${ms}ms ${fn}`),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const round = (n: number) => Math.round(n * 10) / 10;

/// Resets the counters, runs `body`, then waits for commits to stop for `quietMs`.
async function measure(name: string, body: () => Promise<void> | void, quietMs = 500) {
  Object.assign(stats, { commits: 0, renderMs: 0, maxCommitMs: 0, lastCommit: performance.now() });
  Object.assign(frames, { count: 0, slow: 0, worstMs: 0 });
  longTaskMs = 0;
  loafs = [];
  byComponent.clear();
  slowTimers.clear();
  tooltipOwners.clear();
  const start = performance.now();
  await body();
  while (performance.now() - stats.lastCommit < quietMs) await sleep(50);
  const result = {
    name,
    wallMs: Math.round(stats.lastCommit - start),
    commits: stats.commits,
    renderMs: Math.round(stats.renderMs),
    maxCommitMs: round(stats.maxCommitMs),
    slowFrames: frames.slow,
    worstFrameMs: Math.round(frames.worstMs),
    longTaskMs: Math.round(longTaskMs),
    ...attribution(),
    timers: topTimers(),
    appRenders: appRenders(),
    tooltipOwners: topTooltipOwners(),
    components: topComponents(),
    chain: countsOf(["App", "Chat", "ChatImpl", "CheckpointRail", "PinnedSummary", "Sidebar", "WindowToolbar", "Rail", "TurnBlock", "EventRow", "AssistantMessage", "MarkdownImpl", "Streamdown", "ChatSessionProvider", "Transcript", "TurnList"]),
  };
  report(result);
  return result;
}

// ── cases ─────────────────────────────────────────────────────────────────────

const byLength = [...index].sort((a, b) => logs.get(b.sessionId)!.length - logs.get(a.sessionId)!.length);

function row(sessionId: string): HTMLElement | null {
  const title = index.find((i) => i.sessionId === sessionId)?.title ?? "";
  const rows = [...document.querySelectorAll<HTMLElement>("aside [role=button]")];
  return rows.find((el) => el.textContent?.includes(title)) ?? null;
}

async function showAll() {
  for (const more of document.querySelectorAll<HTMLElement>("aside button, aside [role=button]")) {
    if (more.textContent?.trim() === "Show more") more.click();
  }
  await sleep(300);
}

async function open(sessionId: string) {
  if (!row(sessionId)) await showAll();
  const el = row(sessionId);
  if (!el) throw new Error(`no sidebar row for ${sessionId}`);
  el.click();
}

/// Opens the session whose log is nearest `events` long, cold.
async function openLong(events = 400) {
  await showAll();
  const pick = index.filter((i) => row(i.sessionId)).sort(
    (a, b) => Math.abs(logs.get(a.sessionId)!.length - events) - Math.abs(logs.get(b.sessionId)!.length - events),
  )[0];
  return measure(`open ${logs.get(pick.sessionId)!.length}-event session`, () => open(pick.sessionId));
}

let seq = 1_000_000;

/// One session's replay: its log from the middle on, each assistant text
/// streamed as deltas first, the way the CLI sends it.
async function replay(item: SessionIndexItem, until: number) {
  const events = logs.get(item.sessionId)!;
  let i = Math.floor(events.length / 2);
  while (performance.now() < until && i < events.length) {
    const source = events[i++];
    const kind = source.payload.type;
    if (kind === "permission_requested" || kind === "questions_asked") continue;
    const event = { ...source, id: crypto.randomUUID(), seq: ++seq, ts: new Date().toISOString() } as AgentEvent;
    if (kind === "assistant_text" && "block" in source.payload && source.payload.block) {
      const block = source.payload.block;
      const text = source.payload.text;
      const base = { id: "", sessionId: item.sessionId, harness: item.harness, seq: 0, ts: "", turnId: null, subagent: null };
      await emit("agent_event", { ...base, payload: { type: "delta", delta: "block_start", block, blockType: { type: "text" } } });
      for (let at = 0; at < Math.min(text.length, 600) && performance.now() < until; at += 24) {
        await sleep(40);
        await emit("agent_event", { ...base, payload: { type: "delta", delta: "text_delta", block, text: text.slice(at, at + 24) } });
      }
    } else {
      await sleep(150);
    }
    await emit("agent_event", event);
    if (kind === "assistant_text" && !source.subagent) lastText.set(item.sessionId, (source.payload as { text: string }).text);
  }
}

/// The newest assistant text each replayed session was sent, for `backlogCheck`.
const lastText = new Map<string, string>();
let lastLive: SessionIndexItem[] = [];

/// A run of plain prose from `text`, which markdown draws as typed.
function prose(text: string): string | null {
  const runs = text.match(/[A-Za-z][A-Za-z ,]{28,}/g);
  return runs ? runs.sort((a, b) => b.length - a.length)[0].slice(0, 28) : null;
}

/// Off-screen sessions' events wait in a backlog; selecting one must draw them
/// in its first frame. While six stream, opens each background one in turn and
/// checks the newest text it was sent is on screen two frames later — well
/// inside the backlog's own flush interval.
async function backlogCheck() {
  const running = stream(6, 14);
  await sleep(8000);
  const checks: string[] = [];
  for (const item of lastLive.slice(1)) {
    const text = lastText.get(item.sessionId);
    const snippet = text && prose(text);
    if (!snippet) {
      checks.push(`skip ${item.title.slice(0, 24)}: no prose sent yet`);
      continue;
    }
    await open(item.sessionId);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const shown = document.querySelector("main, [role=main]")?.textContent ?? document.body.textContent ?? "";
    checks.push(`${shown.includes(snippet) ? "pass" : "FAIL"} ${item.title.slice(0, 24)}: "${snippet}"`);
    await sleep(600);
  }
  await running;
  report({ name: "backlog check", checks });
}

/// `count` sessions streaming at once for `seconds`, the longest one in view.
async function stream(count = 6, seconds = 10) {
  await showAll();
  const live = byLength.filter((i) => logs.get(i.sessionId)!.length >= 100 && row(i.sessionId)).slice(0, count);
  lastLive = live;
  for (const item of [...live].reverse()) {
    await open(item.sessionId);
    await sleep(800);
  }
  for (const item of live) await emit("session_status", { sessionId: item.sessionId, status: "in_progress", modified: null });
  await sleep(500);
  return measure(`stream ${count} sessions ${seconds}s`, async () => {
    const until = performance.now() + seconds * 1000;
    await Promise.all(live.map((item) => replay(item, until)));
  });
}

/// Clicks the control a reader would, by its accessible name.
function press(label: string) {
  const el =
    document.querySelector<HTMLElement>(`[aria-label="${label}"]`) ??
    [...document.querySelectorAll<HTMLElement>("button, [role=button]")].find((b) => b.textContent?.trim() === label);
  if (!el) throw new Error(`no control named ${label}`);
  el.click();
}

/// Every case once, in an order where each starts from where the last left off.
async function baseline() {
  const first = await openLong(400);
  const firstId = index.find((i) => first.name.includes(`${logs.get(i.sessionId)!.length}-event`))!.sessionId;
  await openLong(3000);
  await measure("switch back to 400 (loaded)", () => open(firstId));
  await measure("panel Changes", () => press("Changes"));
  await measure("panel Changes closed", () => press("Changes"));
  await measure("pinned summary", () => press("Toggle pinned summary"));
  await measure("panel Spaces", () => press("Spaces"));
  await measure("Home", () => press("Home"));
  await stream(1);
  await stream(6);
  console.info("[render-perf] summary", JSON.stringify(results.map((r) => {
    const { name, wallMs, commits, renderMs, worstFrameMs, longFrameMs } = r as Record<string, number>;
    return { name, wallMs, commits, renderMs, worstFrameMs, longFrameMs };
  })));
}

// ── page ──────────────────────────────────────────────────────────────────────

const results: unknown[] = [];
const panel = document.createElement("div");
panel.style.cssText =
  "position:fixed;right:8px;bottom:8px;z-index:99999;width:380px;max-height:60vh;overflow:auto;" +
  "background:#111;color:#eee;font:11px/1.4 ui-monospace,monospace;padding:8px;border-radius:8px;opacity:.92";
document.body.append(panel);

function draw() {
  panel.innerHTML = "";
  const buttons = document.createElement("div");
  for (const [label, run] of [
    ["Open 400", () => openLong(400)],
    ["Open 3000", () => openLong(3000)],
    ["Stream 1", () => stream(1)],
    ["Stream 6", () => stream(6)],
    ["Baseline", () => baseline()],
    ["Backlog check", () => backlogCheck()],
  ] as const) {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText = "margin:0 4px 6px 0;padding:2px 6px;background:#333;color:#eee;border-radius:4px";
    b.onclick = () => void run();
    buttons.append(b);
  }
  const pre = document.createElement("pre");
  pre.textContent = JSON.stringify({ results, unknownCommands: Object.fromEntries(unknown) }, null, 1);
  panel.append(buttons, pre);
}

function report(result: unknown) {
  results.push(result);
  console.info("[render-perf]", JSON.stringify(result));
  draw();
}

Object.assign(window, { perf: { measure, open, openLong, stream, press, baseline, backlogCheck, results, unknown, index, logs } });

// After the mock: the app's modules reach for Tauri as they load.
const { default: App } = await import("@/App");
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <Profiler id="app" onRender={onRender}>
    <App />
  </Profiler>,
);
draw();
void measure("startup", () => {}, 1500).then((r) => (r.wallMs = Math.round(stats.lastCommit - t0)));
