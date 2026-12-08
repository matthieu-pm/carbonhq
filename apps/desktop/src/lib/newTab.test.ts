import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  coerceLayout, defaultLayout, forgetLayouts, menuTools, moveTool, pinnedTools, readLayout, readQuery,
  resetLayout, togglePin, writeLayout, NEW_TAB_TOOLS,
} from "./newTab";

const storage = new Map<string, string>();
beforeEach(() => {
  storage.clear();
  forgetLayouts();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("the search field's text", () => {
  it("is nothing when blank", () => {
    expect(readQuery("   ")).toEqual({ kind: "empty" });
  });

  it("searches files for words and paths", () => {
    expect(readQuery("view tabs")).toEqual({ kind: "files", query: "view tabs" });
    expect(readQuery("ViewTabs")).toEqual({ kind: "files", query: "ViewTabs" });
    expect(readQuery("src/components/layout")).toEqual({ kind: "files", query: "src/components/layout" });
  });

  it("opens a scheme, www. or a loopback host as a page first", () => {
    expect(readQuery("https://example.com/a")).toMatchObject({ kind: "url", url: "https://example.com/a", first: true });
    expect(readQuery("www.figma.com")).toMatchObject({ url: "https://www.figma.com", first: true });
    expect(readQuery("localhost:5173")).toMatchObject({ url: "http://localhost:5173", first: true });
    expect(readQuery("127.0.0.1:3000/x")).toMatchObject({ url: "http://127.0.0.1:3000/x", first: true });
  });

  it("puts a domain with a web ending first", () => {
    expect(readQuery("github.com")).toMatchObject({ kind: "url", url: "https://github.com", first: true });
    expect(readQuery("linear.app/carbon")).toMatchObject({ url: "https://linear.app/carbon", first: true });
  });

  it("offers a file-like name as a page, but behind the files", () => {
    expect(readQuery("App.tsx")).toMatchObject({ kind: "url", url: "https://App.tsx", first: false });
    expect(readQuery("carbonhq.sh")).toMatchObject({ kind: "url", first: false });
  });

  it("lets a file named exactly what was typed win over a web ending", () => {
    expect(readQuery("notes.app", ["src/notes.app"].map((p) => p.split("/").pop()!))).toMatchObject({ first: false });
  });

  it("never turns words with a dot into a page", () => {
    expect(readQuery("fix the README.md")).toEqual({ kind: "files", query: "fix the README.md" });
  });
});

describe("default pins", () => {
  it("pins Changes, Terminal, Page and Files in a coding session", () => {
    expect(defaultLayout("session").pinned).toEqual(["changes", "terminal", "page", "files"]);
  });

  it("pins Terminal, Browser, Page and Files in an Atom", () => {
    expect(defaultLayout("atom").pinned).toEqual(["terminal", "browser", "page", "files"]);
  });

  it("lists every tool once, pins first", () => {
    for (const context of ["session", "atom"] as const) {
      const { order, pinned } = defaultLayout(context);
      expect([...order].sort()).toEqual([...NEW_TAB_TOOLS].sort());
      expect(order.slice(0, pinned.length)).toEqual(pinned);
    }
  });

  it("draws only the tools the context has", () => {
    const atom = defaultLayout("atom");
    expect(pinnedTools(atom, ["terminal", "browser", "files", "docs"])).toEqual(["terminal", "browser", "files"]);
    expect(menuTools(atom, ["docs", "terminal"])).toEqual(["terminal", "docs"]);
  });
});

describe("pins and order", () => {
  it("pin and unpin", () => {
    const unpinned = togglePin(defaultLayout("session"), "changes");
    expect(unpinned.pinned).toEqual(["terminal", "page", "files"]);
    expect(togglePin(unpinned, "slides").pinned).toEqual(["terminal", "page", "files", "slides"]);
  });

  it("moves past tools the context cannot open", () => {
    const layout = defaultLayout("atom");
    // Atom order: terminal, browser, page, files, changes, slides…; changes is not offered.
    const moved = moveTool(layout, "files", 1, ["terminal", "browser", "page", "files", "slides"]);
    expect(menuTools(moved, ["terminal", "browser", "page", "files", "slides"])).toEqual(["terminal", "browser", "page", "slides", "files"]);
    expect(moveTool(layout, "terminal", -1, ["terminal"])).toBe(layout);
  });

  it("persist per context and survive a restart", () => {
    writeLayout("session", togglePin(readLayout("session"), "browser"));
    expect(readLayout("atom")).toEqual(defaultLayout("atom"));
    forgetLayouts();
    expect(readLayout("session").pinned).toEqual(["changes", "terminal", "page", "files", "browser"]);
    expect(JSON.parse(storage.get("carbon.newTab.session")!).pinned).toContain("browser");
  });

  it("reset puts the defaults back and clears the store", () => {
    writeLayout("atom", moveTool(togglePin(readLayout("atom"), "terminal"), "files", -1, NEW_TAB_TOOLS));
    resetLayout("atom");
    expect(readLayout("atom")).toEqual(defaultLayout("atom"));
    expect(storage.has("carbon.newTab.atom")).toBe(false);
    forgetLayouts();
    expect(readLayout("atom")).toEqual(defaultLayout("atom"));
  });

  it("repairs a stored layout from another build", () => {
    const layout = coerceLayout({ order: ["files", "gone", "files"], pinned: ["gone", "files"] }, "session");
    expect(layout.order[0]).toBe("files");
    expect([...layout.order].sort()).toEqual([...NEW_TAB_TOOLS].sort());
    expect(layout.pinned).toEqual(["files"]);
    expect(coerceLayout("nonsense", "atom")).toEqual(defaultLayout("atom"));
  });
});
