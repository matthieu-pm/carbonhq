import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

it("arranges pages across dividers and keeps dividers out of page lookups", () => {
  const bundle = new URL("../../../src-tauri/src/canvas_agent.generated.js", import.meta.url);
  const agent = runInNewContext(readFileSync(bundle, "utf8") + "\nCanvasAgent", { crypto, TextEncoder });
  let content = JSON.stringify({ version: 1, elements: [] });
  const page = (op: string, args = {}) => {
    const result = JSON.parse(agent.run(content, JSON.stringify({ group: "page", args: { op, ...args } }), ""));
    content = result.content ?? content;
    return result.data;
  };
  const original = page("list")[0];
  const second = page("add", { name: "Second" });
  const divider = page("divider", { action: "add", after: original.id });
  page("icon", { id: second.id, icon: "flag" });
  page("move", { id: second.id, before: divider.id });
  page("move", { id: original.id, after: divider.id });
  page("move", { id: original.id, index: 0 });
  expect(page("list")).toEqual([original, { ...second, icon: "flag" }, divider]);
  expect(() => page("paint", { id: divider.id, background: "#fff" })).toThrow();
  expect(() => page("move", { id: second.id, index: 3 })).toThrow();
  expect(() => page("icon", { id: second.id, icon: "unknown" })).toThrow();
  page("icon", { id: second.id, icon: "none" });
  page("divider", { action: "remove", id: divider.id });
  expect(page("list")).toEqual([original, second]);
});
