import { describe, expect, it } from "vitest";

import { atomsViewTab, giveBack, lendSelection, returnsToLoan, sessionTabsPlace, settleLoan } from "./atomTabs";
import { ATOMS_INBOX } from "./navHistory";

describe("the Atoms page's view as a tab", () => {
  it("is an Atom's chat, a task, or nothing on the Board", () => {
    expect(atomsViewTab({ kind: "atom", atomId: "a" })).toEqual({ kind: "atom", id: "atom:a", atomId: "a" });
    expect(atomsViewTab({ kind: "task", sessionId: "t", atomId: "a" })).toEqual({ kind: "task", id: "task:t", sessionId: "t", atomId: "a" });
    expect(atomsViewTab(ATOMS_INBOX)).toBeNull();
  });
});

describe("the Tasks page's selection", () => {
  const tasks = { session: "s", draft: null };

  it("is lent once and remembered across task tabs", () => {
    let loan = lendSelection(null, "t1", tasks);
    expect(loan).toEqual({ from: tasks, task: "t1" });
    // The second task tab finds the selection already on a task tab.
    loan = lendSelection(loan, "t2", { session: "t1", draft: null });
    expect(loan).toEqual({ from: tasks, task: "t2" });
    expect(lendSelection(loan, "t2", { session: "t2", draft: null })).toBe(loan);
  });

  it("comes back unchanged after opening a task in an Atom tab", () => {
    const loan = lendSelection(null, "t1", tasks);
    expect(settleLoan(loan, true, "t1")).toEqual({ loan, restore: null });
    expect(settleLoan(loan, false, "t1")).toEqual({ loan: null, restore: { session: "s", draft: null } });
  });

  it("brings back a new task with its open draft", () => {
    const loan = lendSelection(null, "t1", { session: null, draft: "d1" });
    expect(settleLoan(loan, false, "t1").restore).toEqual({ session: null, draft: "d1" });
  });

  it("comes back when the borrowed task is deleted or settled", () => {
    const loan = lendSelection(null, "t1", tasks);
    // Deleting the selected task resets to a new task; that reset is not a pick.
    expect(settleLoan(loan, false, null, true)).toEqual({ loan: null, restore: tasks });
    // A plain close with the task still selected comes back as before.
    expect(settleLoan(loan, false, "t1", false).restore).toEqual(tasks);
  });

  it("still gives way to explicit navigation when the task is gone", () => {
    const loan = lendSelection(null, "t1", tasks);
    expect(settleLoan(loan, false, "x", true).restore).toBeNull();
    // ⌘N with the task still there.
    expect(settleLoan(loan, false, null, false).restore).toBeNull();
  });

  it("gives way to a way out that picked a session of its own", () => {
    const loan = lendSelection(null, "t1", tasks);
    expect(settleLoan(loan, false, "x")).toEqual({ loan: null, restore: null });
    expect(settleLoan(loan, false, null)).toEqual({ loan: null, restore: null });
    expect(settleLoan(null, false, "t1")).toEqual({ loan: null, restore: null });
  });
});

describe("the session's view tabs", () => {
  it("are the titlebar's row on the Tasks page and on a task, never on an Atom's chat or the Board", () => {
    const task = atomsViewTab({ kind: "task", sessionId: "t1" });
    const atom = atomsViewTab({ kind: "atom", atomId: "a" });
    expect(sessionTabsPlace(false, task)).toBe("titlebar");
    expect(sessionTabsPlace(true, task)).toBe("titlebar");
    expect(sessionTabsPlace(true, atom)).toBe("none");
    expect(sessionTabsPlace(true, null)).toBe("none");
  });
});

describe("giving the selection back", () => {
  type Draft = { id: string; harness: string; model: string };
  const saved: Draft = { id: "d1", harness: "pi", model: "saved-model" };
  const drafts = new Map([[saved.id, saved]]);

  it("reopens a draft with its own controls, not the preferences", () => {
    expect(giveBack({ session: null, draft: "d1" }, (id) => drafts.get(id))).toEqual({ kind: "draft", draft: saved });
  });

  it("falls back to a new task when the draft was deleted while lent", () => {
    expect(giveBack({ session: null, draft: "gone" }, (id) => drafts.get(id))).toEqual({ kind: "new" });
    expect(giveBack({ session: null, draft: null }, (id) => drafts.get(id))).toEqual({ kind: "new" });
  });

  it("selects the session Tasks had", () => {
    expect(giveBack({ session: "s", draft: null }, () => undefined)).toEqual({ kind: "session", sessionId: "s" });
  });
});

describe("stepping back to the Tasks page during a loan", () => {
  const draftLoan = { from: { session: null, draft: "d1" }, task: "t1" };
  it("leaves a lent draft to the give-back rather than opening a new task", () => {
    expect(returnsToLoan(draftLoan, "t1", null)).toBe(true);
  });
  it("selects as usual anywhere else", () => {
    expect(returnsToLoan(null, "t1", null)).toBe(false);
    expect(returnsToLoan(draftLoan, "other", null)).toBe(false);
    expect(returnsToLoan({ from: { session: "s1", draft: null }, task: "t1" }, "t1", "s2")).toBe(false);
  });
});
