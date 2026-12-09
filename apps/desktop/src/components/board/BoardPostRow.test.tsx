// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { siGithub, siLinear } from "simple-icons";

import type { BoardPost } from "@/lib/board/types";
import { installNewTabIntent, wantsNewTab } from "@/lib/newTabIntent";

import { BoardPostRow, type BoardLink } from "./BoardPostRow";

vi.mock("@/components/atoms/AtomAvatar", () => ({ default: () => null }));

const TEXT = [
  "PR: [the fix](https://github.com/matthieu-pm/carbonhq/pull/1).",
  "Spec on https://linear.app/carbon/issue/CBN-1 and docs at https://example.com/guide?x=1&y=2.",
  "Bare host carbonhq.dev/docs too.",
  "[evil](javascript:alert(1)) <a href=\"javascript:alert(2)\">raw</a> <img src=x onerror=alert(3)>",
  "[<b>bold</b> & co](https://example.org/a)",
].join("\n\n");

const post = (text: string, links: BoardPost["links"] = []): BoardPost => ({
  id: "p1", channel: "atoms/buildie", text, labels: {}, createdAt: "2026-12-09T17:00:00Z",
  author: { kind: "person", id: "u", name: "Matthieu", handle: "matthieu" } as BoardPost["author"],
  replyCount: 0, replyAuthors: [], unread: false, reactions: [], links,
});

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let stopIntent: () => void;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  stopIntent = installNewTabIntent();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  stopIntent();
  vi.unstubAllGlobals();
});

async function render(onLink: (link: BoardLink) => void, text = TEXT, links: BoardPost["links"] = []) {
  await act(async () => root.render(<BoardPostRow post={post(text, links)} onLink={onLink} />));
  // Streamdown parses after its first commit.
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  return [...host.querySelectorAll<HTMLAnchorElement>("a.board-link")];
}

const markOf = (a: Element) => a.querySelector(".board-link-mark");

it("links Markdown links, scheme URLs and bare hosts alike", async () => {
  const anchors = await render(() => {});
  expect(anchors.map((a) => a.getAttribute("href"))).toEqual([
    "https://github.com/matthieu-pm/carbonhq/pull/1",
    "https://linear.app/carbon/issue/CBN-1",
    "https://example.com/guide?x=1&y=2",
    "https://carbonhq.dev/docs",
    "https://example.org/a",
  ]);
  for (const a of anchors) expect(a.hasAttribute("data-opens-tab")).toBe(true);
});

it("draws a service's mark, a site's favicon, and a link glyph where the favicon fails", async () => {
  const anchors = await render(() => {});
  expect(markOf(anchors[0])?.querySelector("path")?.getAttribute("d")).toBe(siGithub.path);
  expect(markOf(anchors[1])?.querySelector("path")?.getAttribute("d")).toBe(siLinear.path);
  const favicon = markOf(anchors[2]) as HTMLImageElement;
  expect(favicon.tagName).toBe("IMG");
  expect(favicon.getAttribute("src")).toBe("https://example.com/favicon.ico");
  await act(async () => { favicon.dispatchEvent(new Event("error")); });
  expect(markOf(anchors[2])?.getAttribute("data-mark")).toBe("generic");
});

it("never makes a javascript: link clickable, and escapes what the text holds", async () => {
  await render(() => {});
  expect(host.querySelector("a[href^='javascript' i]")).toBeNull();
  expect(host.querySelector("script, [onerror], [onclick]")).toBeNull();
  expect(host.textContent).toContain("evil");
  // Markdown's sanitizer keeps harmless inline HTML; the ampersand stays text.
  expect(host.querySelector("a[href='https://example.org/a']")?.textContent).toBe("bold & co");
});

it("hands a plain click to the Board as a lit open, and ⌘-click as a new-tab one", async () => {
  const seen: { link: BoardLink; newTab: boolean }[] = [];
  const anchors = await render((link) => seen.push({ link, newTab: wantsNewTab() }));
  act(() => { anchors[0].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
  act(() => { anchors[2].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true })); });
  expect(seen).toEqual([
    { link: { kind: "url", label: "https://github.com/matthieu-pm/carbonhq/pull/1", target: "https://github.com/matthieu-pm/carbonhq/pull/1" }, newTab: false },
    { link: { kind: "url", label: "https://example.com/guide?x=1&y=2", target: "https://example.com/guide?x=1&y=2" }, newTab: true },
  ]);
});

it("puts the same marks on a post's URL chips", async () => {
  await render(() => {}, "No links in the text.", [
    { kind: "url", label: "Linear issue", target: "https://linear.app/carbon/issue/CBN-2" },
    { kind: "run", label: "Open run", target: "run-1" },
  ]);
  const chips = [...host.querySelectorAll(".board-chip")];
  expect(chips[0].querySelector("path")?.getAttribute("d")).toBe(siLinear.path);
  expect(chips[1].querySelector("path")?.getAttribute("d")).not.toBe(siLinear.path);
});
