// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { installNewTabIntent, wantsNewTab } from "./newTabIntent";
import { IS_MAC } from "./platform";

describe("new-tab intent", () => {
  let uninstall: () => void;
  let seen: boolean[];
  const button = (marked: boolean) => {
    const b = document.createElement("button");
    if (marked) b.setAttribute("data-opens-tab", "");
    b.addEventListener("click", () => seen.push(wantsNewTab()));
    document.body.append(b);
    return b;
  };
  const middle = (el: Element) =>
    el.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
  const click = (el: Element, metaKey = false) =>
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: IS_MAC && metaKey, ctrlKey: !IS_MAC && metaKey }));

  beforeEach(() => { seen = []; uninstall = installNewTabIntent(); });
  afterEach(() => { uninstall(); document.body.innerHTML = ""; });

  it("replays a middle-click on a navigation control as a new-tab click", () => {
    const row = button(true);
    const label = document.createElement("span");
    row.append(label);
    middle(label);
    expect(seen).toEqual([true]);
    expect(wantsNewTab()).toBe(false);
  });

  it("leaves a middle-click on an ordinary action alone", () => {
    middle(button(false));
    expect(seen).toEqual([]);
  });

  it("gives ⌘-click the intent on navigation controls only", () => {
    click(button(true), true);
    click(button(false), true);
    click(button(true));
    expect(seen).toEqual([true, false, false]);
  });

  it("does nothing once uninstalled", () => {
    uninstall();
    const row = button(true);
    middle(row);
    click(row, true);
    expect(seen).toEqual([false]);
  });
});
