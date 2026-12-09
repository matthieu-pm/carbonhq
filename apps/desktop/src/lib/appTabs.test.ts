import { beforeEach, describe, expect, it } from "vitest";

import {
  activate,
  activePlace,
  closeTab,
  coerceAppTabs,
  editAppTabs,
  forgetAppTabs,
  HOME,
  initialTabs,
  migrateAtomTabs,
  moveTab,
  navigate,
  NEW_TAB,
  openTab,
  opensInNewTab,
  placeOf,
  readAppTabs,
  reorderRow,
  settle,
  stepTab,
  tabShowing,
  type AppTabsState,
} from "./appTabs";
import { ATOMS_INBOX, type Place } from "./navHistory";
import { wantsNewTab, withNewTabIntent } from "./newTabIntent";

const tasks = (sessionId: string | null): Place => ({ page: "tasks", sessionId });
const atom = (atomId: string): Place => ({ page: "atoms", sessionId: null, view: { kind: "atom", atomId } });
const inbox: Place = { page: "atoms", sessionId: null, view: ATOMS_INBOX };
const all = () => true;

const go = (state: AppTabsState, ...places: Place[]) => places.reduce(navigate, state);

describe("app tabs", () => {
  it("navigates the lit tab and never opens one", () => {
    const s = go(initialTabs(), inbox, atom("a"), tasks("x"));
    expect(s.tabs).toHaveLength(1);
    expect(activePlace(s)).toEqual(tasks("x"));
    expect(s.tabs[0].history.stack).toEqual([HOME, inbox, atom("a"), tasks("x")]);
  });

  it("walks Home → Atoms → an Atom → Tasks and back again in one tab", () => {
    let s = go(initialTabs(), inbox, atom("a"), tasks("x"));
    const back1 = stepTab(s, -1, all)!;
    expect(back1.place).toEqual(atom("a"));
    const back2 = stepTab(back1.state, -1, all)!;
    expect(back2.place).toEqual(inbox);
    s = stepTab(back2.state, 1, all)!.state;
    expect(activePlace(s)).toEqual(atom("a"));
    expect(stepTab(go(initialTabs()), -1, all)).toBeNull();
  });

  it("keeps Back and Forward per tab", () => {
    let s = go(initialTabs(), tasks("a"), tasks("b"));
    s = openTab(s, NEW_TAB);
    s = go(s, inbox);
    expect(activePlace(stepTab(s, -1, all)!.state)).toEqual(NEW_TAB);
    expect(stepTab(stepTab(s, -1, all)!.state, -1, all)).toBeNull();
    s = activate(s, s.tabs[0].id);
    expect(activePlace(s)).toEqual(tasks("b"));
    expect(stepTab(s, -1, all)!.place).toEqual(tasks("a"));
    // Stepping one tab leaves the other where it was.
    const stepped = stepTab(s, -1, all)!.state;
    expect(placeOf(stepped.tabs[1])).toEqual(inbox);
  });

  it("opens new tabs beside the lit one, lit unless in the background", () => {
    let s = go(initialTabs(), tasks("a"));
    s = openTab(s, NEW_TAB);
    const plus = s.active;
    s = activate(s, s.tabs[0].id);
    s = openTab(s, atom("b"), true);
    expect(s.tabs.map(placeOf)).toEqual([tasks("a"), atom("b"), NEW_TAB]);
    expect(activePlace(s)).toEqual(tasks("a"));
    expect(s.tabs[2].id).toBe(plus);
  });

  it("finds a tab already showing a place", () => {
    const s = openTab(go(initialTabs(), tasks("a")), atom("b"));
    expect(tabShowing(s, atom("b"))?.id).toBe(s.active);
    expect(tabShowing(s, atom("c"))).toBeNull();
  });

  it("closes to the right-hand neighbour, else the left, and never the last tab", () => {
    let s = openTab(openTab(initialTabs(), atom("a")), atom("b"));
    const [, a, b] = s.tabs.map((t) => t.id);
    s = activate(s, a);
    s = closeTab(s, a);
    expect(s.active).toBe(b);
    s = closeTab(s, b);
    expect(s.tabs).toHaveLength(1);
    expect(closeTab(s, s.tabs[0].id)).toBe(s);
  });

  it("moves a tab and keeps the same state when nothing moved", () => {
    const s = openTab(openTab(initialTabs(), atom("a")), atom("b"));
    const id = s.tabs[2].id;
    expect(moveTab(s, id, 0).tabs[0].id).toBe(id);
    expect(moveTab(s, id, 2)).toBe(s);
  });

  it("settles a place without a history entry", () => {
    let s = go(initialTabs(), { page: "atoms", sessionId: null, view: { kind: "board", route: { kind: "threads" } } });
    s = settle(s, inbox);
    expect(s.tabs[0].history.stack).toEqual([HOME, inbox]);
    expect(settle(s, inbox)).toBe(s);
  });
});

describe("persistence", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    forgetAppTabs();
  });

  it("round-trips tabs and their histories across a restart", () => {
    editAppTabs((s) => openTab(go(s, inbox, atom("a")), NEW_TAB));
    const before = readAppTabs();
    forgetAppTabs();
    expect(readAppTabs()).toEqual(before);
    expect(readAppTabs().tabs[0].history.stack).toEqual([HOME, inbox, atom("a")]);
  });

  it("starts on one Home tab with nothing saved", () => {
    const s = readAppTabs();
    expect(s.tabs.map(placeOf)).toEqual([HOME]);
  });

  it("drops a bad tab or entry, never the row", () => {
    const s = coerceAppTabs({
      tabs: [
        { id: "x", history: { stack: [{ page: "tasks", sessionId: "a" }, { page: "nope" }, atom("b")], index: 2 } },
        { id: "y", history: { stack: [] } },
        "junk",
        { id: "x", history: { stack: [HOME], index: 0 } },
      ],
      active: "y",
    });
    expect(s.tabs).toHaveLength(1);
    expect(s.active).toBe("x");
    expect(s.tabs[0].history).toEqual({ stack: [tasks("a"), atom("b")], index: 1 });
  });
});

describe("migration from the Atoms strip", () => {
  const legacy = {
    tabs: [
      { kind: "atom", id: "atom:a", atomId: "a" },
      { kind: "task", id: "task:t1", sessionId: "t1", atomId: "a" },
      { kind: "task", id: "task:t2", sessionId: "t2" },
      { kind: "bogus" },
    ],
    active: "task:t1",
  };

  it("turns the Atom tab and each task tab into app tabs, after a Home tab", () => {
    const s = coerceAppTabs(null, legacy);
    expect(s.tabs.map(placeOf)).toEqual([
      HOME,
      atom("a"),
      { page: "atoms", sessionId: null, view: { kind: "task", sessionId: "t1", atomId: "a" } },
      { page: "atoms", sessionId: null, view: { kind: "task", sessionId: "t2" } },
    ]);
    expect(activePlace(s)).toEqual(HOME);
  });

  it("keeps which old tab was lit", () => {
    const m = migrateAtomTabs(legacy)!;
    expect(placeOf(m.tabs.find((t) => t.id === m.active)!)).toMatchObject({ view: { sessionId: "t1" } });
  });

  it("prefers the new format once one is saved", () => {
    const saved = openTab(initialTabs(), atom("z"));
    expect(coerceAppTabs(saved, legacy)).toEqual(saved);
    expect(coerceAppTabs(null, { tabs: "nope" }).tabs.map(placeOf)).toEqual([HOME]);
  });
});

describe("the one row", () => {
  it("places a dragged app tab among the tabs around the lit tab's views", () => {
    // `a b [lit's views] c`: dragging c to the front, and a past the views.
    expect(reorderRow(["a", "b"], ["c"], "c", 0)).toEqual(["c", "a", "b", "\u0000self"]);
    expect(reorderRow(["a", "b"], ["c"], "a", 2)).toEqual(["b", "\u0000self", "a", "c"]);
    expect(reorderRow(["a"], [], "a", 9)).toEqual(["\u0000self", "a"]);
  });

  it("opens a new tab on ⌘-click and middle-click only", () => {
    expect(opensInNewTab({ metaKey: true, button: 0 })).toBe(true);
    expect(opensInNewTab({ metaKey: false, button: 1 })).toBe(true);
    expect(opensInNewTab({ metaKey: false, button: 0 })).toBe(false);
  });

  it("holds the new-tab intent for one dispatch, never past it", () => {
    expect(wantsNewTab()).toBe(false);
    let seen = false;
    withNewTabIntent(() => { seen = wantsNewTab(); });
    expect(seen).toBe(true);
    expect(wantsNewTab()).toBe(false);
  });

  it("opens ⌘T's New tab beside the lit tab and closes it back to its neighbour", () => {
    const home = initialTabs();
    const first = home.tabs[0].id;
    const start = openTab(home, atom("buildie"), true, "b");
    const opened = openTab(start, NEW_TAB, false, "n");
    expect(opened.tabs.map((t) => t.id)).toEqual([first, "n", "b"]);
    expect(activePlace(opened)).toEqual(NEW_TAB);
    expect(activePlace(closeTab(opened, "n"))).toEqual(atom("buildie"));
  });
});
