import { settle } from "@ui-sdk/core/testing";
import { newLayer, type Document } from "@/components/canvases/document";
import type { CanvasSdkApi } from "@/components/canvases/sdk/parts";
import { canvasWindowPart, type ViewAction } from "@/lib/canvasWindow";
import type { CanvasFile } from "@/lib/canvasFile";
import { agentBuildsPoster } from "./agentRun";
import { posterLayers } from "./poster";

const frame = settle;
type At = { x: number; y: number };

function pointer(el: Element, type: string, x: number, y: number, extra: PointerEventInit = {}) {
  const Kind = type.startsWith("pointer") ? PointerEvent : MouseEvent;
  el.dispatchEvent(
    new Kind(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      buttons: /up|click/.test(type) ? 0 : 1,
      ...extra,
    }),
  );
}

/** Presses and moves in ten steps without letting go, so a check can read the board mid-drag. */
async function hold(el: Element, from: At, dx: number, dy: number) {
  pointer(el, "pointerdown", from.x, from.y);
  pointer(el, "mousedown", from.x, from.y);
  await frame();
  for (let i = 1; i <= 10; i++) {
    pointer(el, "pointermove", from.x + (dx * i) / 10, from.y + (dy * i) / 10);
    pointer(el, "mousemove", from.x + (dx * i) / 10, from.y + (dy * i) / 10);
  }
  await frame();
  return async () => {
    pointer(el, "pointerup", from.x + dx, from.y + dy);
    pointer(el, "mouseup", from.x + dx, from.y + dy);
    await frame();
  };
}

/** A pointer drag, since `carbon browser` has no drag verb. */
async function drag(el: Element, from: At, dx: number, dy: number) {
  await (await hold(el, from, dx, dy))();
}

async function click(el: Element, extra: PointerEventInit = {}) {
  const { x, y } = center(el);
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) pointer(el, type, x, y, extra);
  await frame();
}

function key(el: EventTarget, k: string, init: KeyboardEventInit = {}, type = "keydown") {
  el.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true, cancelable: true, ...init }));
}

const center = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};

const shown = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.style.display !== "none");

/** The demo's faked file, as the checks reach it: read what is saved, and edit it behind the editor's back. */
export type Disk = {
  read(): Document;
  saves(): number;
  /** `seen` tells the session, as the server's `doc_changed` does; unseen, the next save conflicts. */
  edit(apply: (doc: Document) => Document, seen: boolean): Promise<void>;
  /** An agent's preview: `draft` edits it as one `carbon canvas preview layer …` does, `commit` saves it, `drop` cancels it. */
  draft(apply: (doc: Document) => Document, owner?: string): Promise<void>;
  commit(): Promise<void>;
  drop(): Promise<void>;
};

/**
 * Drives every SDK behavior the demo wires through real DOM events and reads the
 * document back, so a regression shows as a FAIL line rather than a feeling.
 */
export async function runChecks({
  doc,
  api,
  disk,
  reopen,
  file,
}: {
  doc: () => Document;
  api: () => CanvasSdkApi;
  disk: Disk;
  reopen: () => Promise<void>;
  file: CanvasFile;
}): Promise<string[]> {
  const out: string[] = [];
  const ok = (name: string, pass: boolean, detail = "") => out.push(`${pass ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
  const layer = (name: string) => doc().elements.find((l) => l.name === name)!;
  const elOf = (name: string) => document.querySelector(`[data-layer="${layer(name).id}"]`)!;
  const row = (name: string) => [...document.querySelectorAll(".cs-row")].find((r) => r.textContent === name)!;
  const zoom = () => parseFloat(getComputedStyle(document.querySelector(".cs-world")!).getPropertyValue("--canvas-zoom"));
  const board = document.querySelector(".cs-board")!;
  const button = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
  const step = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (e) {
      ok(name, false, String(e));
    }
  };
  const selectedNames = () =>
    [...document.querySelectorAll(".cs-layer[data-selected]")].map(
      (el) => doc().elements.find((l) => l.id === el.getAttribute("data-layer"))?.name,
    );
  // Snapping may pull a drop up to its threshold, so drags compare within it.
  const near = (a: number, b: number) => Math.abs(a - b) <= 6 / zoom() + 1;
  let w0 = 0,
    w1 = 0;

  await step("row selects layer", async () => {
    await click(row("Card"));
    ok("row selects layer", selectedNames().join() === "Card", selectedNames().join(", ") || "nothing selected");
  });

  await step("size badge", async () => {
    const size = () => document.querySelector(".cs-selection")!.getAttribute("data-size") ?? "none";
    ok("size badge reads the box", size() === "342 × 180", size());
    await click(row("Icon variants"));
    ok("size badge says Hug", /^[\d.]+ Hug × [\d.]+ Hug$/.test(size()), size());
    await click(row("Card"));
  });

  await step("drag moves layer", async () => {
    const el = elOf("Card");
    const before = { ...layer("Card") };
    const z = zoom();
    await drag(el, center(el), 60, 30);
    const moved = layer("Card");
    ok("drag moves layer", near(moved.x - before.x, 60 / z) && near(moved.y - before.y, 30 / z), `x ${before.x}→${moved.x}, y ${before.y}→${moved.y} at zoom ${z.toFixed(2)}`);
    ok("drag keeps the nested pick", selectedNames().join() === "Card", selectedNames().join(", "));
    const s = document.querySelector(".cs-selection")!.getBoundingClientRect(),
      r = el.getBoundingClientRect();
    const off = Math.max(Math.abs(s.left - r.left), Math.abs(s.top - r.top));
    ok("selection box lands with the layer", off < 1.5, `off by ${off.toFixed(1)}px after the drop`);
  });

  await step("arrow nudges", async () => {
    const x = layer("Card").x;
    key(board, "ArrowRight", { shiftKey: true });
    await frame();
    ok("shift-arrow nudges 10", layer("Card").x === x + 10, `x ${x}→${layer("Card").x}`);
  });

  await step("handle resizes layer", async () => {
    const se = document.querySelector('.cs-handle[data-resize-handle="se"]');
    if (!se) throw Error(`no handle; selected ${selectedNames().join(", ")}`);
    w0 = parseFloat(layer("Card").style.width);
    await drag(se, center(se), 40, 0);
    w1 = parseFloat(layer("Card").style.width);
    ok("handle resizes layer", near(w1 - w0, 40 / zoom()), `width ${w0}→${w1}`);
    ok("resize leaves text content-sized", layer("Title").style.height === "fit-content", layer("Title").style.height);
  });

  await step("undo and redo", async () => {
    key(board, "z", { metaKey: true });
    await frame();
    ok("undo restores width", parseFloat(layer("Card").style.width) === w0, layer("Card").style.width);
    key(board, "z", { metaKey: true, shiftKey: true });
    await frame();
    ok("redo reapplies width", parseFloat(layer("Card").style.width) === w1, layer("Card").style.width);
  });

  await step("snapping", async () => {
    await click(row("Note"));
    const el = elOf("Note");
    const target = layer("Detail").y;
    // Aim 3 units short of Detail's top: inside the snap threshold at any zoom this demo fits to.
    const release = await hold(el, center(el), 0, (target - layer("Note").y + 3) * zoom());
    const guides = shown('.cs-guide[data-kind="snap"]').length;
    const s = document.querySelector(".cs-selection")!.getBoundingClientRect(),
      r = el.getBoundingClientRect();
    const follows = Math.abs(s.top - r.top) < 1.5 && Math.abs(s.left - r.left) < 1.5 && Math.abs(s.width - r.width) < 1.5;
    await release();
    ok("drag snaps to an edge", layer("Note").y === target, `y → ${layer("Note").y}, wanted ${target}`);
    ok("snap draws a guide", guides > 0, `${guides} guides mid-drag`);
    ok("selection box follows the drag", follows, `box ${s.top.toFixed(1)} vs layer ${r.top.toFixed(1)}`);
    ok("guides clear on drop", shown(".cs-guide").length === 0);
  });

  await step("alt measures", async () => {
    await click(row("Row 2"));
    key(window, "Alt");
    pointer(elOf("Home"), "pointerover", 0, 0);
    await frame();
    const labels = shown('.cs-guide[data-kind="measure"]').map((g) => g.dataset.label).join(",");
    const r = layer("Row 2");
    const want = [r.x, 390 - r.x - 342, r.y, 720 - r.y - 64].join(",");
    key(window, "Alt", {}, "keyup");
    await frame();
    ok("⌥ shows distances to the frame", labels === want, `${labels} (want ${want})`);
    ok("letting go of ⌥ hides them", shown('.cs-guide[data-kind="measure"]').length === 0);
  });

  await step("align", async () => {
    await click(row("Row 1"));
    button("Align right").click();
    await frame();
    ok("align right inside the frame", layer("Row 1").x === 390 - 342, `x → ${layer("Row 1").x}`);
    await click(row("Row 2"), { shiftKey: true });
    button("Align left").click();
    await frame();
    ok("align several to each other", layer("Row 1").x === layer("Row 2").x, `Row 1 ${layer("Row 1").x}, Row 2 ${layer("Row 2").x}`);
  });

  await step("flow", async () => {
    await click(row("Home"));
    button("Vertical").click();
    await frame();
    const home = layer("Home").style;
    ok("flow writes a vertical auto layout", home.display === "flex" && home.flexDirection === "column", `${home.display} ${home.flexDirection}`);
    const t = elOf("Title").getBoundingClientRect(),
      s = elOf("Subtitle").getBoundingClientRect();
    ok("children stack in order", t.bottom <= s.top + 0.5, `Title ends ${t.bottom.toFixed(0)}, Subtitle starts ${s.top.toFixed(0)}`);
    ok("section reads Auto layout", [...document.querySelectorAll(".cs-section h2")].some((h) => h.textContent === "Auto layout"));
    key(board, "z", { metaKey: true });
    await frame();
    ok("undo puts it back to freeform", layer("Home").style.display === "block", layer("Home").style.display);
  });

  await step("auto layout reorder", async () => {
    await click(row("Standard"));
    const el = elOf("Standard"),
      dark = elOf("Dark").getBoundingClientRect();
    const from = center(el);
    const release = await hold(el, from, dark.left + dark.width * 0.75 - from.x, 0);
    const insert = shown('.cs-guide[data-kind="insert"]').length;
    await release();
    const order = doc().elements.filter((l) => l.parent === layer("Icon variants").id).map((l) => l.name).join(",");
    ok("drag shows the insertion line", insert === 1, `${insert} lines`);
    ok("drop reorders the auto layout", order === "Dark,Standard,Development", order);
  });

  await step("lasso", async () => {
    const b = board.getBoundingClientRect();
    const box = { left: b.left + 4, top: b.top + 60, right: b.right - 4, bottom: b.bottom - 10 };
    // What the rectangle should touch: every page-level layer drawn inside it.
    const want = doc()
      .elements.filter((l) => !l.parent && l.page === "page-1")
      .filter((l) => {
        const r = elOf(l.name).getBoundingClientRect();
        return r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom;
      })
      .map((l) => l.name)
      .sort()
      .join(",");
    await drag(board, { x: box.left, y: box.top }, box.right - box.left, box.bottom - box.top);
    const names = selectedNames().sort().join(",");
    ok("lasso picks page-level layers", names === want, names || "nothing selected");
  });

  await step("tree keyboard reorder", async () => {
    const top = () => doc().elements.filter((l) => !l.parent && l.page === "page-1").map((l) => l.name).join(",");
    const order = top();
    const r = row("Note text") as HTMLElement;
    r.focus();
    for (const k of [" ", "ArrowUp", " "]) {
      key(r, k);
      await frame();
    }
    ok("tree keyboard reorder", top() !== order, `${order} → ${top()}`);
  });

  await step("duplicate and delete", async () => {
    const count = doc().elements.length;
    await click(row("Blob"));
    key(board, "d", { metaKey: true });
    await frame();
    ok("duplicate adds a layer", doc().elements.length === count + 1 && !!layer("Blob copy"), selectedNames().join(", "));
    key(board, "Backspace");
    await frame();
    ok("delete removes it", doc().elements.length === count);
  });

  await step("ctrl-wheel zooms", async () => {
    const b = board.getBoundingClientRect();
    const z0 = zoom();
    board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -200, ctrlKey: true, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 }));
    await frame();
    ok("ctrl-wheel zooms", zoom() > z0, `${z0.toFixed(2)} → ${zoom().toFixed(2)}`);
  });

  await step("selection follows zoom and pan", async () => {
    await click(row("Wordmark"));
    const b = board.getBoundingClientRect();
    board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -300, ctrlKey: true, clientX: b.left + 40, clientY: b.top + 40 }));
    await frame();
    board.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: 80, deltaY: 60, clientX: b.left + 40, clientY: b.top + 40 }));
    await frame();
    const s = document.querySelector(".cs-selection")!.getBoundingClientRect(),
      r = elOf("Wordmark").getBoundingClientRect();
    const off = Math.max(Math.abs(s.left - r.left), Math.abs(s.top - r.top), Math.abs(s.width - r.width), Math.abs(s.height - r.height));
    ok("selection box stays on the layer", off < 1.5, `off by ${off.toFixed(1)}px`);
  });

  // The file behind the editor. These go through the app's own CanvasSession; only the
  // commands under it are faked.
  const until = async (test: () => boolean, ms = 4000) => {
    for (const end = Date.now() + ms; !test() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 25));
    return test();
  };
  const onDisk = (name: string) => disk.read().elements.find((l) => l.name === name)!;
  const moved = (name: string, dx: number) => (d: Document): Document => ({ ...d, elements: d.elements.map((l) => (l.name === name ? { ...l, x: l.x + dx } : l)) });
  const notice = (label: string) => [...document.querySelectorAll<HTMLElement>(".cs-notice button")].find((b) => b.textContent === label);
  const off = (el: Element) => el.matches(":disabled, [aria-disabled='true']");

  await step("saving", async () => {
    await click(row("Hero"));
    const x = layer("Hero").x;
    key(board, "ArrowRight");
    await frame();
    const saved = await until(() => onDisk("Hero").x === x + 1);
    ok("an edit reaches the file", saved, `file x ${onDisk("Hero").x}, editor x ${layer("Hero").x}`);
  });

  await step("outside edit", async () => {
    const x = layer("Back").x;
    await disk.edit(moved("Back", 40), true);
    await frame();
    const left = parseFloat(getComputedStyle(elOf("Back")).left);
    ok("an outside edit shows on the board", layer("Back").x === x + 40 && left === x + 40, `document x ${layer("Back").x}, drawn at ${left}`);
    ok("the selection survives it", selectedNames().join() === "Hero", selectedNames().join(", "));
  });

  await step("conflict", async () => {
    await disk.edit(moved("Back", 5), false);
    const lost = onDisk("Back").x;
    let x = layer("Hero").x;
    key(board, "ArrowRight");
    await frame();
    ok("a save over a changed file asks", await until(() => !!notice("Keep my edits") && !!notice("Reload from disk")));
    notice("Keep my edits")?.click();
    const kept = await until(() => onDisk("Hero").x === x + 1 && !notice("Keep my edits"));
    ok("keeping my edits writes them over the file", kept && onDisk("Back").x !== lost, `file Hero x ${onDisk("Hero").x}, Back x ${onDisk("Back").x}`);

    await disk.edit(moved("Back", 7), false);
    const theirs = onDisk("Back").x;
    x = layer("Hero").x;
    key(board, "ArrowRight");
    await frame();
    await until(() => !!notice("Reload from disk"));
    const confirm = window.confirm;
    window.confirm = () => true;
    notice("Reload from disk")?.click();
    window.confirm = confirm;
    const reloaded = await until(() => layer("Back").x === theirs && !notice("Reload from disk"));
    ok("reloading takes the file's version", reloaded && layer("Hero").x === x, `Back x ${layer("Back").x}, Hero x ${layer("Hero").x}`);
  });

  await step("reopen", async () => {
    await click(row("Hero"));
    button("Align left").click();
    await frame();
    ok("undo has a step after an edit", !off(button("Undo")));
    await until(() => onDisk("Hero").x === layer("Hero").x);
    const before = doc(),
      x = layer("Hero").x;
    await reopen();
    await until(() => !!document.querySelector(".cs-board"));
    await frame();
    ok("reopening reads the file again", doc() !== before && layer("Hero").x === x && x === 0, `Hero x ${layer("Hero").x}`);
    ok("a fresh file has nothing to undo", off(button("Undo")));
  });

  // `carbon canvas view …`, through the same entry the app's dispatcher calls.
  const view = (args: ViewAction) =>
    canvasWindowPart("editor", { project: file.project, folder: file.folder, canvas: file.name, command: { group: "view", args } }) as Promise<Record<string, unknown> | undefined>;
  const refused = async (args: ViewAction) => {
    try {
      await view(args);
      return "";
    } catch (e) {
      return String(e);
    }
  };
  await step("view commands", async () => {
    const state = async () => (await view({ op: "state" }))!;
    const first = await state();
    ok("view state describes the editor", first.ready === true && first.page === "page-1" && first.tool === "Select" && Array.isArray(first.boardSize), JSON.stringify({ page: first.page, tool: first.tool, layers: first.layers }));

    await view({ op: "select", id: layer("Card").id });
    await frame();
    ok("view select picks the layer", selectedNames().join() === "Card" && (await state()).layer === layer("Card").id, selectedNames().join(", "));
    await view({ op: "tool", tool: "Hand" });
    await frame();
    const hand = document.querySelector(".cs-board")!.getAttribute("data-tool");
    await view({ op: "tool", tool: "Select" });
    ok("view tool switches tools", hand === "hand" && (await state()).tool === "Select", String(hand));
    await view({ op: "zoom", factor: 1 });
    const one = ((await state()).view as { zoom: number }).zoom;
    await view({ op: "fit" });
    ok("view zoom and fit move the view", one === 1 && ((await state()).view as { zoom: number }).zoom !== 1, `zoom ${one}`);
    await view({ op: "page", id: "page-2" });
    await frame();
    const paged = (await state()).page;
    await view({ op: "page", id: "page-1" });
    await frame();
    ok("view page changes page", paged === "page-2" && !!row("Home"), String(paged));
    const pen = await refused({ op: "tool", tool: "Pen" });
    const theme = await refused({ op: "mode", mode: "Theme" });
    const fold = await refused({ op: "tree", id: layer("Card").id, visibility: "hide" });
    ok("what is not rebuilt is refused in words", [pen, theme, fold].every((error) => error.endsWith("is not in the new canvas editor yet.")), pen);
    ok("an unknown layer is refused", (await refused({ op: "select", id: "nope" })).includes("Unknown layer"));

    await view({ op: "select", id: layer("Hero").id });
    const x = layer("Hero").x;
    key(document.querySelector(".cs-board")!, "ArrowRight");
    await view({ op: "save" });
    const saved = onDisk("Hero").x === x + 1;
    await view({ op: "undo" });
    const undone = onDisk("Hero").x === x;
    await view({ op: "redo" });
    ok("view save, undo and redo write session history to disk", saved && undone && onDisk("Hero").x === x + 1);
    await disk.edit(moved("Hero", 20), false);
    key(document.querySelector(".cs-board")!, "ArrowRight");
    const conflict = await refused({ op: "save" });
    await view({ op: "keep-mine" });
    ok("view keep-mine resolves a conflicting save", conflict.includes("Canvas changed on disk") && onDisk("Hero").x === x + 2);
    await disk.edit(moved("Hero", 7), false);
    await view({ op: "reload" });
    ok("view reload reads the latest file", layer("Hero").x === x + 9);
  });

  // Last, since it leaves the board on the Poster page. An agent's preview, on the real session path.
  await step("agent preview", async () => {
    let finished = false;
    const saves = disk.saves();
    const known = new Set(doc().elements.map((l) => l.id));
    const firstAppearance = new Map<string, boolean>();
    const board = document.querySelector(".cs-board")!;
    const observer = new MutationObserver(() => {
      for (const el of board.querySelectorAll<HTMLElement>(".cs-layer")) {
        const id = el.dataset.layer!;
        if (known.has(id) || firstAppearance.has(id)) continue;
        const body = el.querySelector(":scope > .cs-text, :scope > .cs-vector, :scope > .cs-placeholder");
        firstAppearance.set(id, el.hasAttribute("data-building") && (!body || getComputedStyle(body).visibility === "hidden"));
      }
    });
    observer.observe(board, { childList: true, subtree: true });
    const run = agentBuildsPoster(api(), disk, { pause: 160 }).finally(() => (finished = true));
    // Sample the whole run: one moment can land between drafts, a run of them cannot.
    let skeletons = 0,
      withCursor = 0,
      boxed = 0;
    let name = "", note = "";
    while (!finished) {
      await new Promise((r) => setTimeout(r, 25));
      skeletons = Math.max(skeletons, document.querySelectorAll(".cs-layer[data-building]").length);
      if (shown(".cs-agent-cursor").length) {
        withCursor++;
        name ||= document.querySelector<HTMLElement>(".cs-agent-cursor")?.dataset.name ?? "";
        const box = document.querySelector<HTMLElement>(".cs-agent-selection");
        if (box && box.style.display !== "none") boxed++;
      }
      note ||= document.querySelector("[data-testid=canvas-agent-notice]")?.textContent ?? "";
    }
    await run;
    observer.disconnect();
    const expected = posterLayers("page-poster").length;
    ok("each new poster layer first appears as a skeleton", firstAppearance.size === expected && [...firstAppearance.values()].every(Boolean),
      `${[...firstAppearance.values()].filter(Boolean).length} of ${expected} layers`);
    await new Promise((r) => setTimeout(r, 700));
    ok("a draft's layers arrive as skeletons", skeletons > 0, `up to ${skeletons} at once`);
    ok("the agent's cursor carries its name", name === "Claude", name || "no cursor seen");
    // The cursor is up a beat before its first visit, and between drafts it rests where it was.
    ok("its selection holds while it works", withCursor > 0 && boxed / withCursor > 0.8, `${boxed} of ${withCursor} samples`);
    ok("a notice says who is editing", note.startsWith("Claude is editing"), note);
    ok("the preview ends clean", !document.querySelector(".cs-layer[data-building]") && !shown(".cs-agent-cursor").length && !document.querySelector("[data-testid=canvas-agent-notice]"));
    const built = (d: Document) => d.elements.filter((l) => l.page === "page-poster").length;
    ok("saving the preview writes the file", built(disk.read()) === expected && built(doc()) === expected, `${built(disk.read())} layers on disk`);
    ok("the preview did not go through the editor's save", disk.saves() === saves, `${disk.saves() - saves} editor saves`);

    const posterLayer = (d: Document, name: string) => d.elements.find((l) => l.page === "page-poster" && l.name === name)!;
    const title = posterLayer(doc(), "Title");
    await click(row("Title"));
    key(board, "ArrowRight");
    ok("the board takes edits again after save", await until(() => posterLayer(disk.read(), "Title").x === title.x + 1));

    const subtitle = posterLayer(doc(), "Subtitle");
    await view({ op: "tool", tool: "Text" });
    await disk.draft((d) => ({ ...d, elements: d.elements.filter((l) => l.id !== subtitle.id) }));
    if (!await until(() => !!document.querySelector("[data-testid=canvas-agent-notice]") && !row("Subtitle")))
      throw Error("The subtitle preview did not open.");
    await click(row("Title"));
    const picked = api().view().selected.includes(title.id);
    key(board, "Backspace");
    key(board, "f");
    const undo = await refused({ op: "undo" });
    const text = await refused({ op: "tool", tool: "Text" });
    const toolsOff = off(button("Frame (F)")) && !off(button("Hand (H)")) && api().view().tool === "select";
    ok("the board selects and refuses edits during a preview",
      picked && api().view().doc.elements.some((l) => l.id === title.id) && toolsOff && undo.includes("locked") && text.includes("locked"));

    await view({ op: "pan", x: 17, y: 29 });
    const pan = api().view().viewport;
    await view({ op: "zoom", factor: 0.75 });
    ok("pan and zoom work during a preview", pan.x === 17 && pan.y === 29 && api().view().viewport.zoom === 0.75);
    const marker = newLayer("Rectangle", "page-poster", null, 30, 30);
    const addMarker = (d: Document) => ({ ...d, elements: [...d.elements.filter((l) => l.id !== subtitle.id), marker] });
    await disk.draft(addMarker);
    const markerOnBoard = () => board.querySelector(`[data-layer="${marker.id}"]`);
    const revealed = await until(() => !!markerOnBoard() && !markerOnBoard()!.hasAttribute("data-building") && shown(".cs-agent-cursor").length > 0);
    await view({ op: "page", id: "page-2" });
    await frame();
    ok("switching pages hides the other page's cursor and selection", revealed && !shown(".cs-agent-cursor").length && !shown(".cs-agent-selection").length);
    await view({ op: "page", id: "page-poster" });
    await frame();
    await disk.draft(addMarker, "demo-codex");
    ok("a new owner starts its own preview even when the draft content matches", await until(() =>
      markerOnBoard()?.hasAttribute("data-building") === true && document.querySelector("[data-testid=canvas-agent-notice]")?.textContent?.startsWith("Codex is editing") === true));
    await disk.drop();
    await frame();
    ok("a dropped preview restores the saved layer", !!row("Subtitle") && !document.querySelector("[data-testid=canvas-agent-notice]"));
    await view({ op: "undo" });
    ok("the board takes edits again after cancel", posterLayer(disk.read(), "Title").x === title.x);
  });
  return out;
}
