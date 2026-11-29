import { expect, it } from "vitest";
import { execute } from "./documentCommands.js";

it("keeps authored feedback through replies, resolution, filtering and reopening", () => {
  let raw = '{"version":1,"elements":[]}';
  const run = (args, author = "user") => {
    const result = JSON.parse(execute(raw, JSON.stringify({ group: "comment", args }), author));
    if (result.content) raw = result.content;
    return result.data;
  };
  const { id } = run({ op: "add", page: "page-1", x: 0, y: 0, text: "Align the title" });
  run({ op: "reply", id, text: "Aligned to the grid" }, "session-42");
  run({ op: "resolve", id });
  const thread = run({ op: "show", id });
  expect(thread).toMatchObject({ author: "user", status: "resolved", timestamp: expect.any(String),
    replies: [{ author: "session-42", text: "Aligned to the grid", timestamp: expect.any(String) }] });
  expect(run({ op: "list" })).toEqual([]);
  expect(run({ op: "list", status: "all" })).toEqual([thread]);
  expect(run({ op: "list", status: "resolved" })).toEqual([thread]);
  run({ op: "reopen", id });
  expect(run({ op: "list", page: "page-1" })).toEqual([{ ...thread, status: "open" }]);
});
