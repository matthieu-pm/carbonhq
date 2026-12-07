import { describe, expect, it } from "vitest";

import {
  activateAtomTab,
  returnsToLoan,
  activeAtomTab,
  claimTaskOwners,
  closeAtomTab,
  giveBack,
  coerceAtomTabs,
  EMPTY_ATOM_TABS,
  moveAtomTab,
  openAtomTab,
  openTaskTab,
  reconcileAtomTabs,
  lendSelection,
  liveTaskTabs,
  moveTaskTab,
  rowAtom,
  rowTasks,
  sessionTabsPlace,
  settleLoan,
  type AtomTabsState,
} from "./atomTabs";

const ids = (s: AtomTabsState) => s.tabs.map((t) => t.id);

describe("atom tabs", () => {
  it("keeps one Atom tab: picking another Atom switches it in place", () => {
    let s = openAtomTab(EMPTY_ATOM_TABS, "a");
    s = openTaskTab(s, "t1");
    s = moveAtomTab(s, "atom:a", 1);
    s = openAtomTab(s, "b");
    expect(ids(s)).toEqual(["task:t1", "atom:b"]);
    expect(activeAtomTab(s)).toEqual({ kind: "atom", id: "atom:b", atomId: "b" });
    s = openAtomTab(s, "a");
    expect(ids(s)).toEqual(["task:t1", "atom:a"]);
  });

  it("opens task tabs beside the lit one, never another Atom tab", () => {
    let s = openAtomTab(EMPTY_ATOM_TABS, "a");
    s = openTaskTab(s, "t1");
    s = activateAtomTab(s, "atom:a");
    s = openTaskTab(s, "t2");
    expect(ids(s)).toEqual(["atom:a", "task:t2", "task:t1"]);
    // From a task tab, an Atom pick takes the Atom tab back to where it stood.
    s = openAtomTab(s, "b");
    expect(ids(s)).toEqual(["atom:b", "task:t2", "task:t1"]);
    expect(s.active).toBe("atom:b");
  });

  it("leads the row with the Atom tab when there was none", () => {
    const s = openAtomTab(openTaskTab(EMPTY_ATOM_TABS, "t1"), "a");
    expect(ids(s)).toEqual(["atom:a", "task:t1"]);
    expect(s.active).toBe("atom:a");
  });

  it("moves to a tab already open rather than opening a second", () => {
    let s = openAtomTab(EMPTY_ATOM_TABS, "a");
    s = openTaskTab(s, "t1");
    const again = openTaskTab(activateAtomTab(s, "atom:a"), "t1");
    expect(ids(again)).toEqual(ids(s));
    expect(again.active).toBe("task:t1");
    expect(openAtomTab(again, "a").active).toBe("atom:a");
    // Opening the lit tab again changes nothing at all.
    const lit = openAtomTab(s, "a");
    expect(openAtomTab(lit, "a")).toBe(lit);
  });

  it("closing the lit task tab goes back to its Atom's row", () => {
    let s = openAtomTab(EMPTY_ATOM_TABS, "a");
    s = openTaskTab(s, "t1");
    s = openTaskTab(s, "t2");
    s = activateAtomTab(s, "task:t1");
    s = closeAtomTab(s, "task:t1");
    expect(s.active).toBe("atom:a");
    expect(s.tabs.map((t) => t.id)).toEqual(["atom:a", "task:t2"]);
  });

  it("with no Atom left, closing the lit task hands over to the right, else the left", () => {
    let s: AtomTabsState = { tabs: [{ kind: "task", id: "task:t1", sessionId: "t1" }, { kind: "task", id: "task:t2", sessionId: "t2" }], active: "task:t1" };
    s = closeAtomTab(s, "task:t1");
    expect(s.active).toBe("task:t2");
    expect(closeAtomTab(s, "task:t2")).toEqual({ tabs: [], active: null });
  });

  it("closing a tab off screen keeps the lit one", () => {
    let s = openAtomTab(EMPTY_ATOM_TABS, "a");
    s = openTaskTab(s, "t1");
    s = openTaskTab(s, "t2");
    expect(closeAtomTab(s, "task:t1")).toEqual({ ...s, tabs: s.tabs.filter((t) => t.id !== "task:t1") });
    expect(closeAtomTab(s, "task:missing")).toBe(s);
  });

  it("reorders", () => {
    let s = openAtomTab(EMPTY_ATOM_TABS, "a");
    s = openTaskTab(s, "t1");
    s = openTaskTab(s, "t2");
    expect(ids(moveAtomTab(s, "task:t2", 0))).toEqual(["task:t2", "atom:a", "task:t1"]);
    expect(ids(moveAtomTab(s, "atom:a", 99))).toEqual(["task:t1", "task:t2", "atom:a"]);
  });

  it("drops a settled or deleted task, going back to its Atom", () => {
    let s = openAtomTab(EMPTY_ATOM_TABS, "a");
    s = openTaskTab(s, "t1");
    s = openTaskTab(s, "t2");
    s = activateAtomTab(s, "task:t1");
    s = reconcileAtomTabs(s, ["a"], new Set(["t2"]));
    expect(ids(s)).toEqual(["atom:a", "task:t2"]);
    expect(s.active).toBe("atom:a");
  });

  it("switches a deleted Atom's tab to the first Atom left, in place", () => {
    let s = openAtomTab(EMPTY_ATOM_TABS, "gone");
    s = openTaskTab(s, "t1");
    s = moveAtomTab(s, "atom:gone", 1);
    const lit = activateAtomTab(s, "atom:gone");
    expect(reconcileAtomTabs(lit, ["x", "y"], new Set(["t1"]))).toEqual({
      tabs: [{ kind: "task", id: "task:t1", sessionId: "t1" }, { kind: "atom", id: "atom:x", atomId: "x" }],
      active: "atom:x",
    });
    // Off screen it switches without taking the light from the task.
    expect(reconcileAtomTabs(s, ["x"], new Set(["t1"])).active).toBe("task:t1");
    expect(reconcileAtomTabs(openAtomTab(EMPTY_ATOM_TABS, "gone"), [], new Set())).toEqual(EMPTY_ATOM_TABS);
  });

  it("puts the Atom tab back at the front when the strip holds none", () => {
    const s = openTaskTab(EMPTY_ATOM_TABS, "t1");
    const next = reconcileAtomTabs(s, ["a", "b"], new Set(["t1"]));
    expect(ids(next)).toEqual(["atom:a", "task:t1"]);
    expect(next.active).toBe("task:t1");
  });

  it("drops nothing of a kind not yet read", () => {
    let s = openAtomTab(EMPTY_ATOM_TABS, "a");
    s = openTaskTab(s, "t1");
    expect(reconcileAtomTabs(s, null, null)).toBe(s);
    expect(ids(reconcileAtomTabs(s, ["a"], null))).toEqual(["atom:a", "task:t1"]);
    expect(ids(reconcileAtomTabs(s, null, new Set()))).toEqual(["atom:a"]);
  });

  it("opens an Atom on an empty strip once the roster is read", () => {
    expect(reconcileAtomTabs(EMPTY_ATOM_TABS, null, null)).toBe(EMPTY_ATOM_TABS);
    expect(reconcileAtomTabs(EMPTY_ATOM_TABS, ["a", "b"], null)).toEqual({
      tabs: [{ kind: "atom", id: "atom:a", atomId: "a" }],
      active: "atom:a",
    });
  });

  it("keeps what is saved and drops what it cannot draw", () => {
    const raw = {
      tabs: [
        { kind: "atom", atomId: "a" },
        { kind: "task", sessionId: "t1" },
        { kind: "task", sessionId: "t1" },
        { kind: "atom" },
        { kind: "page", id: "x" },
        null,
      ],
      active: "task:t1",
    };
    expect(coerceAtomTabs(raw)).toEqual({
      tabs: [
        { kind: "atom", id: "atom:a", atomId: "a" },
        { kind: "task", id: "task:t1", sessionId: "t1" },
      ],
      active: "task:t1",
    });
    expect(coerceAtomTabs({ ...raw, active: "atom:missing" }).active).toBe("atom:a");
  });

  it("keeps one Atom tab from a strip an earlier build saved with several", () => {
    const raw = {
      tabs: [{ kind: "atom", atomId: "a" }, { kind: "task", sessionId: "t1" }, { kind: "atom", atomId: "b" }],
      active: "atom:b",
    };
    expect(coerceAtomTabs(raw)).toEqual({
      tabs: [{ kind: "task", id: "task:t1", sessionId: "t1" }, { kind: "atom", id: "atom:b", atomId: "b" }],
      active: "atom:b",
    });
    expect(ids(coerceAtomTabs({ ...raw, active: "task:t1" }))).toEqual(["atom:a", "task:t1"]);
  });

  it("starts from the Atom picked before tabs existed", () => {
    expect(coerceAtomTabs(null, "a")).toEqual({ tabs: [{ kind: "atom", id: "atom:a", atomId: "a" }], active: "atom:a" });
    expect(coerceAtomTabs({ tabs: [] }, "a").active).toBe("atom:a");
    expect(coerceAtomTabs("junk", null)).toEqual(EMPTY_ATOM_TABS);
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
  it("are the titlebar's row on the Tasks page and on a task tab, never on an Atom's chat", () => {
    const task = openTaskTab(EMPTY_ATOM_TABS, "t1");
    const atom = openAtomTab(EMPTY_ATOM_TABS, "a");
    expect(sessionTabsPlace(false, activeAtomTab(task))).toBe("titlebar");
    expect(sessionTabsPlace(true, activeAtomTab(task))).toBe("titlebar");
    expect(sessionTabsPlace(true, activeAtomTab(atom))).toBe("none");
    expect(sessionTabsPlace(true, null)).toBe("none");
  });
});

describe("the active list the strip prunes against", () => {
  const item = (sessionId: string, archived = false) => ({ sessionId, archived });

  it("keeps the tasks still active and drops the settled", () => {
    let s = openAtomTab(EMPTY_ATOM_TABS, "a");
    s = openTaskTab(s, "t1");
    s = openTaskTab(s, "t2");
    const live = liveTaskTabs(s, [item("chat"), item("t1"), item("t2", true)]);
    expect(live).toEqual(new Set(["t1"]));
    expect(ids(reconcileAtomTabs(s, ["a"], live))).toEqual(["atom:a", "task:t1"]);
  });

  it("closes nothing while the list is unread, as after the sidebar flips to settled", () => {
    let s = openAtomTab(EMPTY_ATOM_TABS, "a");
    s = openTaskTab(s, "new");
    expect(liveTaskTabs(s, null)).toBeNull();
    expect(liveTaskTabs(s, [])).toBeNull();
    expect(reconcileAtomTabs(s, ["a"], liveTaskTabs(s, null))).toBe(s);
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

describe("each Atom's row", () => {
  it("opens a task in its Atom's row, switching the Atom tab to it", () => {
    let s = openAtomTab(EMPTY_ATOM_TABS, "a");
    s = openTaskTab(s, "t1", "b");
    expect(rowAtom(s)).toBe("b");
    expect(s.active).toBe("task:t1");
    expect(s.tabs).toContainEqual({ kind: "task", id: "task:t1", sessionId: "t1", atomId: "b" });
    // Lit again later, it brings its own Atom back.
    s = openAtomTab(s, "a");
    s = openTaskTab(s, "t1");
    expect(rowAtom(s)).toBe("b");
  });

  it("shows only the Atom's own tasks, with an unowned old tab going by its starter", () => {
    let s = openAtomTab(EMPTY_ATOM_TABS, "a");
    s = openTaskTab(s, "t1", "a");
    s = openTaskTab(s, "t2", "b");
    s = { ...s, tabs: [...s.tabs, { kind: "task", id: "task:old", sessionId: "old" }] };
    const owner = (id: string) => (id === "old" ? "a" : null);
    expect(rowTasks(s, "a", owner).map((t) => t.sessionId)).toEqual(["t1", "old"]);
    expect(rowTasks(s, "b", owner).map((t) => t.sessionId)).toEqual(["t2"]);
    expect(rowTasks(s, "b", () => null).map((t) => t.sessionId)).toEqual(["t2", "old"]);
  });

  it("moves a task among its row and leaves other rows' tabs in place", () => {
    let s = openAtomTab(EMPTY_ATOM_TABS, "a");
    s = openTaskTab(s, "t1", "a");
    s = openTaskTab(s, "x", "b");
    s = openTaskTab(s, "t2", "a");
    s = openTaskTab(s, "t3", "a");
    const before = ids(s);
    const row = rowTasks(s, "a", () => null).map((t) => t.sessionId);
    const first = moveTaskTab(s, row, "t3", 0);
    expect(rowTasks(first, "a", () => null).map((t) => t.sessionId)).toEqual(["t3", ...row.filter((id) => id !== "t3")]);
    expect(ids(first).indexOf("task:x")).toBeGreaterThan(-1);
    const back = moveTaskTab(first, rowTasks(first, "a", () => null).map((t) => t.sessionId), "t3", 99);
    expect(rowTasks(back, "a", () => null).map((t) => t.sessionId)).toEqual(row.filter((id) => id !== "t3").concat("t3"));
    expect(moveTaskTab(s, row, "missing", 0)).toBe(s);
    expect(ids(s)).toEqual(before);
  });

  it("keeps a task's Atom through a save", () => {
    const s = openTaskTab(openAtomTab(EMPTY_ATOM_TABS, "a"), "t1", "a");
    expect(coerceAtomTabs(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });
  describe("a strip saved before task tabs knew their Atom", () => {
    const legacy = { tabs: [{ kind: "atom", atomId: "A" }, { kind: "atom", atomId: "B" }, { kind: "task", sessionId: "bt" }], active: "task:bt" };
    const owners: Record<string, string> = { bt: "B" };
    const ownerOf = (id: string) => owners[id] ?? null;
    const roster = ["A", "B"];
    const restored = () => claimTaskOwners(coerceAtomTabs(legacy), ownerOf, roster);

    it("gives the lit task to its own Atom, not the first one saved", () => {
      const s = restored();
      expect(rowAtom(s)).toBe("B");
      expect(s.active).toBe("task:bt");
      expect(s.tabs).toEqual([{ kind: "atom", id: "atom:B", atomId: "B" }, { kind: "task", id: "task:bt", sessionId: "bt", atomId: "B" }]);
      expect(rowTasks(s, "B", () => null).map((t) => t.sessionId)).toEqual(["bt"]);
    });

    it("waits for an owner it cannot read yet", () => {
      const s = coerceAtomTabs(legacy);
      expect(claimTaskOwners(s, () => null, null)).toBe(s);
      expect(claimTaskOwners(s, () => null, roster)).toBe(s);
      // The index read first: the owner is kept, the row waits for the roster.
      const owned = claimTaskOwners(s, ownerOf, null);
      expect(rowAtom(owned)).toBe("A");
      expect(rowAtom(claimTaskOwners(owned, () => null, roster))).toBe("B");
    });

    it("returns to the task's Atom with the task still in its row", () => {
      const back = openAtomTab(restored(), "B");
      expect(back.active).toBe("atom:B");
      expect(rowTasks(back, "B", () => null).map((t) => t.sessionId)).toEqual(["bt"]);
    });

    it("lands on the task's Atom when the task closes", () => {
      expect(closeAtomTab(restored(), "task:bt")).toEqual({ tabs: [{ kind: "atom", id: "atom:B", atomId: "B" }], active: "atom:B" });
    });

    it("keeps the owner through another save and load", () => {
      const again = coerceAtomTabs(JSON.parse(JSON.stringify(restored())));
      expect(claimTaskOwners(again, () => null, roster)).toBe(again);
      expect(rowAtom(again)).toBe("B");
      expect(again.tabs.find((t) => t.kind === "task")).toMatchObject({ atomId: "B" });
    });

    it("leaves a strip whose lit task already sits in its Atom's row alone", () => {
      const s = restored();
      expect(claimTaskOwners(s, ownerOf, roster)).toBe(s);
    });

    it("never hands the row back to a deleted Atom", () => {
      const s = reconcileAtomTabs(restored(), ["A"], new Set(["bt"]));
      expect(rowAtom(s)).toBe("A");
      expect(claimTaskOwners(s, ownerOf, ["A"])).toBe(s);
    });
  });
});
