import { beforeEach, describe, expect, it } from "vitest";

import {
  activate,
  activeView,
  ATOMS_INBOX,
  closeTab,
  coerceAtomsTabs,
  editAtomsTabs,
  forgetAtomsTabs,
  giveBack,
  initialTabs,
  lendSelection,
  migrateAtomTabs,
  moveTab,
  navigate,
  openTab,
  readAtomsTabs,
  reorderRow,
  returnsToLoan,
  sessionTabsPlace,
  settle,
  settleLoan,
  stepTab,
  tabShowing,
  viewOf,
  type AtomsTabsState,
  type AtomsView,
} from "./atomTabs";
import { wantsNewTab, withNewTabIntent } from "./newTabIntent";

const atom = (atomId: string): AtomsView => ({ kind: "atom", atomId });
const task = (sessionId: string, atomId?: string): AtomsView => ({ kind: "task", sessionId, ...(atomId ? { atomId } : {}) });
const threads: AtomsView = { kind: "board", route: { kind: "threads" } };
const all = () => true;
const go = (state: AtomsTabsState, ...views: AtomsView[]) => views.reduce(navigate, state);

describe("Atoms tabs", () => {
  it("start on the Board's Inbox, with no Atom picked", () => {
    expect(activeView(initialTabs())).toEqual(ATOMS_INBOX);
  });

  it("navigate the lit tab and never open one", () => {
    const s = go(initialTabs(), atom("a"), atom("b"));
    expect(s.tabs).toHaveLength(1);
    expect(activeView(s)).toEqual(atom("b"));
  });

  it("walk Inbox → an Atom → a Board view → a task and back again in one tab", () => {
    let s = go(initialTabs(), atom("a"), threads, task("t", "a"));
    const back = (n: number) => { for (let i = 0; i < n; i++) s = stepTab(s, -1, all)!.state; };
    back(1);
    expect(activeView(s)).toEqual(threads);
    back(2);
    expect(activeView(s)).toEqual(ATOMS_INBOX);
    expect(stepTab(s, -1, all)).toBeNull();
    s = stepTab(s, 1, all)!.state;
    expect(activeView(s)).toEqual(atom("a"));
  });

  it("keep Back and Forward per tab", () => {
    let s = go(initialTabs(), atom("a"));
    s = openTab(s, ATOMS_INBOX, false, "two");
    s = go(s, atom("b"));
    expect(stepTab(s, -1, all)!.view).toEqual(ATOMS_INBOX);
    s = activate(s, s.tabs[0].id);
    expect(activeView(s)).toEqual(atom("a"));
    expect(stepTab(s, -1, all)!.view).toEqual(ATOMS_INBOX);
  });

  it("step over a view that is gone, and say so past either end", () => {
    const s = go(initialTabs(), atom("gone"), atom("b"));
    expect(stepTab(s, -1, (v) => v.kind !== "atom" || v.atomId !== "gone")!.view).toEqual(ATOMS_INBOX);
    expect(stepTab(s, 1, all)).toBeNull();
  });

  it("open new tabs beside the lit one, lit unless in the background", () => {
    const home = initialTabs();
    const first = home.tabs[0].id;
    const bg = openTab(home, atom("a"), true, "a");
    expect(bg.active).toBe(first);
    const lit = openTab(bg, ATOMS_INBOX, false, "n");
    expect(lit.tabs.map((t) => t.id)).toEqual([first, "n", "a"]);
    expect(lit.active).toBe("n");
  });

  it("find a tab already showing a task", () => {
    const s = openTab(initialTabs(), task("t"), true, "x");
    expect(tabShowing(s, task("t", "a"))?.id).toBe("x");
    expect(tabShowing(s, task("u"))).toBeNull();
  });

  it("close to the right-hand neighbour, else the left, and never the last tab", () => {
    const one = initialTabs();
    expect(closeTab(one, one.tabs[0].id)).toBe(one);
    let s = openTab(openTab(one, atom("a"), false, "a"), atom("b"), false, "b");
    s = activate(s, "a");
    expect(closeTab(s, "a").active).toBe("b");
    expect(closeTab(activate(s, "b"), "b").active).toBe("a");
  });

  it("move, and keep the same state when nothing moved", () => {
    const s = openTab(openTab(initialTabs(), atom("a"), false, "a"), atom("b"), false, "b");
    expect(moveTab(s, "b", 0).tabs.map((t) => t.id)[0]).toBe("b");
    expect(moveTab(s, "b", 2)).toBe(s);
  });

  it("place a dragged tab around the lit tab's block of views", () => {
    expect(reorderRow(["a", "b"], "lit", ["c"], "c", 0)).toEqual(["c", "a", "b", "lit"]);
    expect(reorderRow(["a", "b"], "lit", ["c"], "a", 2)).toEqual(["b", "lit", "a", "c"]);
  });

  it("settle a view without a history entry", () => {
    const s = settle(go(initialTabs(), task("t")), atom("a"));
    expect(activeView(s)).toEqual(atom("a"));
    expect(stepTab(s, -1, all)!.view).toEqual(ATOMS_INBOX);
    expect(stepTab(s, 1, all)).toBeNull();
  });
});

describe("Atoms tabs across a restart", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    forgetAtomsTabs();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
  });

  it("round-trip tabs and their histories", () => {
    editAtomsTabs((s) => openTab(go(s, atom("a"), threads), task("t"), true, "t"));
    forgetAtomsTabs();
    const s = readAtomsTabs();
    expect(s.tabs.map((t) => viewOf(t))).toEqual([threads, task("t")]);
    expect(stepTab(s, -1, all)!.view).toEqual(atom("a"));
  });

  it("drop a bad tab or entry, never the row", () => {
    const s = coerceAtomsTabs({
      tabs: [
        { id: "x", history: { stack: [{ kind: "atom", atomId: "a" }, { kind: "nope" }, { kind: "board", route: { kind: "inbox" } }], index: 2 } },
        { id: "y", history: "bad" },
        null,
      ],
      active: "y",
    });
    expect(s.tabs).toHaveLength(1);
    expect(s.active).toBe("x");
    expect(viewOf(s.tabs[0])).toEqual(ATOMS_INBOX);
  });

  it("migrate the old strip: its Atom tab and task tabs, lit as it was", () => {
    const old = { tabs: [{ kind: "atom", id: "atom:a", atomId: "a" }, { kind: "task", id: "task:t", sessionId: "t", atomId: "a" }], active: "task:t" };
    const s = migrateAtomTabs(old)!;
    expect(s.tabs.map((t) => viewOf(t))).toEqual([atom("a"), task("t", "a")]);
    expect(activeView(s)).toEqual(task("t", "a"));
    expect(coerceAtomsTabs(null, old).tabs).toHaveLength(2);
    expect(activeView(coerceAtomsTabs(null, null))).toEqual(ATOMS_INBOX);
  });

  it("prefer the new format once one is saved", () => {
    const saved = { tabs: [{ id: "z", history: { stack: [threads], index: 0 } }], active: "z" };
    expect(coerceAtomsTabs(saved, { tabs: [{ kind: "atom", id: "atom:a", atomId: "a" }], active: "atom:a" }).tabs.map((t) => t.id)).toEqual(["z"]);
  });
});

describe("the new-tab intent", () => {
  it("holds for one dispatch, never past it", () => {
    expect(wantsNewTab()).toBe(false);
    let seen = false;
    withNewTabIntent(() => { seen = wantsNewTab(); });
    expect(seen).toBe(true);
    expect(wantsNewTab()).toBe(false);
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
    const task = { kind: "task", sessionId: "t1" } as const;
    expect(sessionTabsPlace(false, task)).toBe("titlebar");
    expect(sessionTabsPlace(true, task)).toBe("titlebar");
    expect(sessionTabsPlace(true, atom("a"))).toBe("none");
    expect(sessionTabsPlace(true, ATOMS_INBOX)).toBe("none");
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
