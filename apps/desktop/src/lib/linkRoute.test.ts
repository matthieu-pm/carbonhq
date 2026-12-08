import { describe, expect, it } from "vitest";

import { expandAtomTab, newAtomDock, showAtomLink } from "@/components/atoms/atomDock";
import { linkRoute } from "./linkRoute";

const atom = { id: "atom-1", sessionId: "atom-chat" };

describe("linkRoute", () => {
  it("keeps a link on an Atom's chat in that Atom, never the selected session", () => {
    expect(linkRoute(atom, "task-or-home-session")).toEqual({ to: "atom", atom });
    expect(linkRoute(atom, null)).toEqual({ to: "atom", atom });
  });

  it("opens a task tab's link in the task's own browser, as in the Tasks view", () => {
    expect(linkRoute(null, "task")).toEqual({ to: "session", sessionId: "task" });
  });

  it("falls back to the system browser with nothing to hold a tab", () => {
    expect(linkRoute(null, null)).toEqual({ to: "system" });
  });
});

describe("showAtomLink", () => {
  it("opens the sidebar Browser and leaves the chat in the row", () => {
    const dock = showAtomLink({ ...newAtomDock("atom-chat"), open: false });
    expect(dock).toMatchObject({ open: true, active: "browser", side: ["browser"], main: "chat" });
  });

  it("lights the expanded Browser in the row when Browser is expanded", () => {
    const expanded = expandAtomTab(newAtomDock("atom-chat"), "browser", false);
    expect(showAtomLink(expanded)).toMatchObject({ main: "browser", full: ["browser"], side: [] });
  });
});
