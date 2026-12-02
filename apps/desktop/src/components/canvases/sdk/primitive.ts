import {
  createChange,
  createLasso,
  createMove,
  createResize,
  createSelection,
  createTreeReorder,
  createViewport,
  css,
  definePrimitive,
  live,
  matchesShortcut,
  type LassoDraft,
  type MoveDraft,
  type ResizeDraft,
  type ResizeHandle,
  type TreeReorderDraft,
  type Viewport,
} from "@ui-sdk/core";
import { degrees, type Document, type LayerKind } from "@/components/canvases/document";
import {
  alignedOffset,
  flowOf,
  padPatch,
  rotated,
  sizingOf,
  switchFlow,
  withSizing,
  type Axis,
  type Flow,
  type Place,
  type Sizing,
} from "@/components/canvases/layoutModel";
import {
  boxOf,
  byId,
  duplicate,
  inFlow,
  place,
  remove,
  reparent,
  rowsOf,
  subtree,
  topmost,
  update,
  withBoxes,
  withPositions,
  type Box,
  type Point,
  type Row,
} from "./doc";
import { alignments, distances, shift, snapEdges, snapMove, union, type Line, type Rect } from "./guides";

export type Tool = "select" | "hand" | "Ask" | Extract<LayerKind, "Frame" | "Rectangle" | "Text">;

/**
 * The document is the owner's, never the editor's: an agent or another window can change the
 * file while it is open, so the editor asks for each edit and shows whatever comes back.
 * History lives with the owner for the same reason.
 */
export type CanvasEditorOptions = {
  document: Document;
  /**
   * Asks the owner to take an edit; `false` refuses it. `base` is the document the edit was made
   * from, so an owner whose document has moved on can refuse rather than lose the newer one.
   * Edits sharing a `group` are one undo step.
   */
  onDocumentChange?: (doc: Document, details: { base: Document; group?: string }) => boolean | void;
  onUndo?: () => void;
  onRedo?: () => void;
  /** Look, do not touch: an agent is drafting on this document. Panning, zooming and selecting stay. */
  locked?: boolean;
  canAsk?: boolean;
};

type State = {
  doc: Document;
  page: string;
  tool: Tool;
  selected: string[];
  hovered: string | null;
  editing: string | null;
  viewport: Viewport;
  positions: Record<string, Point>;
  rows: Row[];
  moving: MoveDraft | null;
  resizing: ResizeDraft | null;
  lasso: LassoDraft | null;
  reordering: TreeReorderDraft | null;
  panning: boolean;
  /** Snap guides and the auto layout insertion line, written while a drag runs. */
  guides: Line[];
  /** ⌥ is held: distances from the selection to the hovered layer. */
  measuring: boolean;
  /**
   * Bumped once React has drawn a render, and when a layer's size changes. A commit's live
   * pass runs before React redraws the layers, so overlays measuring then would read the
   * layer where it was; this is their second look.
   */
  layout: number;
  /** An agent working on the board, drawn as a named cursor and a selection of its own. */
  agent: Agent | null;
  agentTarget: string | null;
  /** Layers an agent has placed but not finished: drawn as skeletons, and locked. */
  building: string[];
};

export type Agent = { name: string; color: string };

/** An overlay box in canvas units; `rotate` follows a single rotated layer. */
export type Frame = { left: number; top: number; width: number; height: number; rotate: number };

const frameCss = (f: Frame) =>
  css({ left: f.left + "px", top: f.top + "px", width: f.width + "px", height: f.height + "px", rotate: f.rotate ? f.rotate + "deg" : undefined });

const round = (n: number) => Math.round(n * 100) / 100;

/** Caches one derivation per store state, since every overlay part reads it on each change. */
function perState<T>(read: (s: State) => T) {
  let last: State | undefined;
  let value!: T;
  return (s: State) => {
    if (s !== last) {
      last = s;
      value = read(s);
    }
    return value;
  };
}

const derive = (doc: Document, page: string) => ({
  doc,
  positions: Object.fromEntries(doc.elements.map((l) => [l.id, { x: l.x, y: l.y }])),
  rows: rowsOf(doc, page),
});

const typing = (event: Event) => {
  const t = event.target as HTMLElement | null;
  return !!t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
};

/**
 * The React adapter hands slot handlers the native event, so stopPropagation there never
 * stops React's own bubbling: a press on a nested layer reaches every ancestor layer's
 * handler too. Each layer handler acts only for the innermost layer under the event.
 */
const innermost = (event: Event, el: Element | null | undefined) =>
  !!el && (event.target as Element | null)?.closest("[data-layer]") === el;

const toolKeys: Record<string, Tool> = { c: "Ask", v: "select", h: "hand", f: "Frame", r: "Rectangle", t: "Text" };

export const handles: Exclude<ResizeHandle, "move">[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** How many guide lines the board keeps mounted; lines past it are not drawn. */
export const guideSlots = 16;

/**
 * The canvas editor as one ui-sdk primitive: board, layers panel and selection share one
 * store, so a pick in either shows in both without wiring.
 */
export const canvasEditor = definePrimitive({
  name: "canvas-editor",
  options: { document: "value", onDocumentChange: "action", onUndo: "callback", onRedo: "callback", locked: "boolean", canAsk: "boolean" },
  state: (options: CanvasEditorOptions): State => ({
    ...derive(options.document, options.document.pages[0]?.id ?? ""),
    page: options.document.pages[0]?.id ?? "",
    tool: "select",
    selected: [],
    hovered: null,
    editing: null,
    viewport: { x: 0, y: 0, zoom: 1 },
    moving: null,
    resizing: null,
    lasso: null,
    reordering: null,
    panning: false,
    guides: [],
    measuring: false,
    layout: 0,
    agent: null,
    agentTarget: null,
    building: [],
  }),
  live: ["viewport", "moving", "resizing", "lasso", "hovered", "panning", "guides", "measuring", "layout", "agentTarget"],
  api: (context) => {
    const change = createChange(context);
    const get = () => context.store.get();
    // Text layers size themselves; the board reports what it measured so handles fit them.
    const measured = new Map<string, { width: number; height: number }>();

    /**
     * Asks the owner for an edit and shows it at once, without waiting for the document to come
     * back as an option: the behaviors read the store straight after they commit.
     */
    function commit(doc: Document, extra: Partial<State> = {}, group?: string) {
      if (frozen()) return false;
      if (context.options().onDocumentChange?.(doc, { base: get().doc, group }) === false) return false;
      context.store.set({ ...derive(doc, get().page), ...extra });
      return true;
    }
    // A document the editor did not ask for: an undo, an agent's edit, a reload. Whatever
    // pointed at a layer or page that is gone lets go of it.
    context.onOptions(({ document: doc, locked, canAsk }) => {
      const s = get();
      const tool = (locked && s.tool !== "hand") || (s.tool === "Ask" && !canAsk) ? "select" : s.tool;
      if (doc === s.doc && tool === s.tool) return;
      const ids = new Set(doc.elements.map((l) => l.id));
      const kept = (keys: string[]) => (keys.every((k) => ids.has(k)) ? keys : keys.filter((k) => ids.has(k)));
      const page = doc.pages.some((p) => p.id === s.page) ? s.page : (doc.pages[0]?.id ?? "");
      context.store.set({
        ...derive(doc, page),
        page,
        selected: kept(s.selected),
        building: kept(s.building),
        tool,
        editing: !locked && s.editing && ids.has(s.editing) ? s.editing : null,
        hovered: s.hovered && ids.has(s.hovered) ? s.hovered : null,
        agentTarget: s.agentTarget && ids.has(s.agentTarget) ? s.agentTarget : null,
      });
    });
    const layers = () => byId(get().doc);
    const label = (key: string) => layers().get(key)?.name;
    /** A layer an agent is still building takes no edits from the reader. */
    const locked = (key: string) => get().building.includes(key);
    /** No edit lands while the owner has the document locked; `commit` is where every one of them passes. */
    const frozen = () => !!context.options().locked;
    const fixed = (key: string) => frozen() || locked(key);
    const boxes = (state: State) => {
      const out: Record<string, Box> = {};
      for (const l of state.doc.elements) if (l.page === state.page) out[l.id] = boxOf(l, measured.get(l.id));
      return out;
    };

    const element = (key: string) => context.element("layer", key) as HTMLElement | null | undefined;
    /** A layer's bounding box on the page, read off the board, so auto layout and drafts in flight count. */
    const rect = (key: string): Rect | undefined => {
      const el = element(key);
      return el ? viewport.rectOf(el) : undefined;
    };
    /** A layer's own box: its unrotated size about the rendered centre, which CSS rotation keeps. */
    const frameOf = (key: string): Frame | undefined => {
      const el = element(key),
        r = rect(key);
      if (!el || !r) return;
      const cx = (r.left + r.right) / 2,
        cy = (r.top + r.bottom) / 2;
      const rotate = degrees(layers().get(key)?.style.rotate);
      return { left: cx - el.offsetWidth / 2, top: cy - el.offsetHeight / 2, width: el.offsetWidth, height: el.offsetHeight, rotate };
    };
    /** Where the board put a layer inside its parent, and its size. */
    const local = (key: string) => {
      const el = element(key);
      return el ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : undefined;
    };
    const onPage = () => get().doc.elements.filter((l) => l.page === get().page);
    const threshold = () => 6 / get().viewport.zoom;

    // Where a drag of an auto layout child would land among its siblings.
    type Landing = { key: string; parent: string; index: number; line: Line };
    let landing: Landing | null = null;
    function landingFor(key: string, dx: number, dy: number): Landing | undefined {
      const doc = get().doc;
      const layer = byId(doc).get(key);
      const self = rect(key);
      if (!layer?.parent || !inFlow(doc, layer) || !self) return;
      const flow = flowOf(byId(doc).get(layer.parent)!.style);
      const others = doc.elements
        .filter((l) => l.parent === layer.parent && l.id !== key)
        .flatMap((l) => {
          const r = rect(l.id);
          return r ? [r] : [];
        });
      const at = shift(self, dx, dy);
      const cx = (at.left + at.right) / 2,
        cy = (at.top + at.bottom) / 2;
      const across = flow !== "vertical";
      const after = (r: Rect) =>
        flow === "grid"
          ? cy > r.bottom || (cy >= r.top && cx > (r.left + r.right) / 2)
          : across
            ? cx > (r.left + r.right) / 2
            : cy > (r.top + r.bottom) / 2;
      const index = others.filter(after).length;
      const prev = others[index - 1],
        next = others[index];
      const near = next ?? prev ?? self;
      let line: Line;
      if (across) {
        const x = prev && next ? (prev.right + next.left) / 2 : next ? next.left - 2 : (prev ?? self).right + 2;
        line = { kind: "insert", x1: x, y1: near.top, x2: x, y2: near.bottom };
      } else {
        const span = union(others) ?? self;
        const y = prev && next ? (prev.bottom + next.top) / 2 : next ? next.top - 2 : (prev ?? self).bottom + 2;
        line = { kind: "insert", x1: span.left, y1: y, x2: span.right, y2: y };
      }
      return { key, parent: layer.parent, index, line };
    }

    // Figma-style snapping without forking the SDK: createMove and createResize write their
    // drafts through this store, and both commit from the draft, so a snapped draft is what lands.
    let snap: { targets: Rect[]; moving?: Rect; origin?: Point; flow?: boolean } | null = null;
    const targetsBesides = (keys: string[]) => {
      const family = subtree(get().doc, keys);
      return onPage().flatMap((l) => {
        const r = family.has(l.id) ? undefined : rect(l.id);
        return r ? [r] : [];
      });
    };
    function snapped(patch: Partial<State>): Partial<State> {
      if ("moving" in patch) {
        const d = patch.moving;
        if (!d) {
          snap = null;
          return { ...patch, guides: [] };
        }
        if (!snap) {
          const flow = d.keys.length === 1 && !!landingFor(d.keys[0], 0, 0);
          snap = flow
            ? { targets: [], flow }
            : { targets: targetsBesides(d.keys), moving: union(d.keys.flatMap((k) => rect(k) ?? [])) };
          landing = null;
        }
        if (snap.flow) {
          landing = landingFor(d.keys[0], d.dx, d.dy) ?? null;
          return { ...patch, guides: landing ? [landing.line] : [] };
        }
        if (!snap.moving) return patch;
        const r = snapMove(snap.moving, snap.targets, d.dx, d.dy, threshold());
        return { ...patch, moving: { ...d, dx: r.dx, dy: r.dy }, guides: r.guides };
      }
      if ("resizing" in patch) {
        const d = patch.resizing;
        if (!d) {
          snap = null;
          return { ...patch, guides: [] };
        }
        if (!snap) {
          const f = frameOf(d.key),
            l = layers().get(d.key);
          snap = { targets: targetsBesides([d.key]), origin: f && l ? { x: f.left - l.x, y: f.top - l.y } : { x: 0, y: 0 } };
        }
        const o = snap.origin!;
        const at: Rect = { left: d.box.x + o.x, top: d.box.y + o.y, right: d.box.x + d.box.width + o.x, bottom: d.box.y + d.box.height + o.y };
        const e = snapEdges(at, d.handle, snap.targets, threshold());
        const box = { x: d.box.x + e.left, y: d.box.y + e.top, width: d.box.width - e.left + e.right, height: d.box.height - e.top + e.bottom };
        const moved: Rect = { left: at.left + e.left, top: at.top + e.top, right: at.right + e.right, bottom: at.bottom + e.bottom };
        return { ...patch, resizing: { ...d, box }, guides: alignments(moved, snap.targets) };
      }
      return patch;
    }
    const snapping = {
      store: { ...context.store, set: (patch: Partial<State>) => context.store.set(snapped(patch)) } as typeof context.store,
      onDestroy: context.onDestroy,
    };

    const viewport = createViewport(context, {
      key: "viewport",
      surface: () => context.element("board"),
      minZoom: () => 0.05,
      maxZoom: () => 16,
    });
    const selection = createSelection(context, {
      key: "selected",
      set: (value, details) => change("selected", value, details),
      order: () => get().rows.map((r) => r.key),
      multiple: () => true,
    });
    const lasso = createLasso(context, {
      slot: "layer",
      draft: "lasso",
      selected: () => get().selected,
      set: (keys, details) => change("selected", keys, details),
      // Like the real board: a rectangle picks what sits on the page, never inside a frame.
      selectable: (key) => layers().get(key)?.parent === null && !locked(key),
      message: (n) => `${n} ${n === 1 ? "layer" : "layers"} selected`,
    });
    const move = createMove(snapping, {
      key: "positions",
      draft: "moving",
      // An auto layout child has no position of its own: a drag drops it where the insertion
      // line was, and an arrow key steps it one place along the flow.
      set: (value) => {
        let doc = get().doc;
        const all = byId(doc);
        const free: typeof value = {};
        for (const [key, at] of Object.entries(value)) {
          const l = all.get(key);
          if (!l || (at.x === l.x && at.y === l.y)) continue;
          if (!inFlow(doc, l)) free[key] = at;
          else if (landing?.key === key) doc = reparent(doc, key, landing.parent, landing.index);
          else {
            const siblings = doc.elements.filter((x) => x.parent === l.parent);
            const step = Math.sign(at.x - l.x + at.y - l.y);
            const index = Math.max(0, Math.min(siblings.length - 1, siblings.indexOf(l) + step));
            doc = reparent(doc, key, l.parent, index);
          }
        }
        landing = null;
        return commit(withPositions(doc, free));
      },
      group: (key) => (get().selected.includes(key) ? topmost(get().doc, get().selected) : [key]),
      scale: () => get().viewport.zoom,
      disabled: fixed,
      label,
    });
    const resize = createResize(snapping, {
      boxes,
      draft: "resizing",
      // The SDK hands back every box; writing them all would pin content-sized text to pixels.
      set: (value) => {
        const now = boxes(get());
        const same = (a: Box, b?: Box) => !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
        return commit(withBoxes(get().doc, Object.fromEntries(Object.entries(value).filter(([k, b]) => !same(b, now[k])))));
      },
      scale: () => get().viewport.zoom,
      disabled: fixed,
      label,
    });
    const tree = createTreeReorder(context, {
      key: "rows",
      draft: "reordering",
      set: (_rows, { key, parent, index }) => commit(reparent(get().doc, key, parent, index)),
      indent: () => 14,
      preview: true,
      disabled: fixed,
      label,
    });

    function press(event: PointerEvent | MouseEvent, key: string) {
      if (locked(key)) return;
      const details = { reason: "item-press" as const, event };
      if (event.shiftKey) selection.toggle(key, details);
      else if (event.metaKey || event.ctrlKey) selection.extend(key, { ...details, from: get().selected.at(-1) ?? null });
      else if (!get().selected.includes(key)) selection.choose(key, details);
    }

    function create(kind: LayerKind, at: Point) {
      const layer = place(get().doc, get().page, kind, at);
      if (!commit({ ...get().doc, elements: [...get().doc.elements, layer] }, { selected: [layer.id], tool: "select" })) return;
      if (kind === "Text") context.store.set({ editing: layer.id });
    }

    function nudge(dx: number, dy: number) {
      const keys = topmost(get().doc, get().selected);
      if (keys.length) move.moveBy(keys, dx, dy, { reason: "move-key" });
    }

    function fit() {
      const top = get().doc.elements.filter((l) => l.page === get().page && !l.parent);
      if (!top.length) return viewport.setViewport({ x: 0, y: 0, zoom: 1 });
      const rects = top.map((l) => boxOf(l, measured.get(l.id)));
      viewport.fit(
        {
          left: Math.min(...rects.map((r) => r.x)),
          top: Math.min(...rects.map((r) => r.y)),
          right: Math.max(...rects.map((r) => r.x + r.width)),
          bottom: Math.max(...rects.map((r) => r.y + r.height)),
        },
        { padding: 64, maxZoom: 1 },
      );
    }

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === " ") context.store.set({ panning: false });
      if (event.key === "Alt") context.store.set({ measuring: false });
    };
    // ⌥ measures wherever focus is, as in Figma, so it is read off the window.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Alt") context.store.set({ measuring: true });
    };
    const onBlur = () => context.store.set({ measuring: false, panning: false });
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur);
    context.onDestroy(() => {
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
    });

    return {
      viewport,
      camera: {
        get: viewport.get,
        subscribe: (notify: () => void) => context.store.subscribe((_, __, changed) => {
          if (changed.includes("viewport")) notify();
        }),
      },
      selection,
      lasso,
      move,
      resize,
      tree,
      press,
      create,
      fit,
      frameOf,
      measure(key: string, size: { width: number; height: number }) {
        measured.set(key, size);
        this.relayout();
      },
      /** Has the overlays measure the board again; see `State.layout`. */
      relayout: () => context.store.set({ layout: get().layout + 1 }),
      /** The rendered box of a layer inside its parent, for fields whose CSS says hug or fill. */
      size: (key: string) => local(key),
      /** The selection's box: the layer's own for one, the bounding box of all for several. */
      selectionFrame: perState((s: State): Frame | undefined => {
        if (s.selected.length === 1) return frameOf(s.selected[0]);
        const u = union(s.selected.flatMap((k) => rect(k) ?? []));
        return u && { left: u.left, top: u.top, width: u.right - u.left, height: u.bottom - u.top, rotate: 0 };
      }),
      /** The size badge, like Figma's "97 Hug × 26 Hug". */
      sizeLabel(s: State, f: Frame) {
        const one = s.selected.length === 1 ? layers().get(s.selected[0]) : undefined;
        const parent = one?.parent ? layers().get(one.parent) : undefined;
        const mode = (axis: Axis) => {
          if (!one) return "";
          const m = sizingOf(one, axis, parent ? flowOf(parent.style) : undefined);
          return m === "fixed" ? "" : m === "hug" ? " Hug" : " Fill";
        };
        return `${round(f.width)}${mode("width")} × ${round(f.height)}${mode("height")}`;
      },
      /** Guides from the drag in flight, else ⌥'s distances to the hovered layer. */
      lines: perState((s: State): Line[] => {
        if (s.guides.length) return s.guides;
        if (!s.measuring || s.moving || s.resizing || !s.hovered || !s.selected.length || s.selected.includes(s.hovered)) return [];
        const sel = union(s.selected.flatMap((k) => rect(k) ?? [])),
          hov = rect(s.hovered);
        return sel && hov ? distances(sel, hov) : [];
      }),
      /** Figma's alignment buttons: inside the parent for one layer, to each other for several. */
      align(axis: "x" | "y", where: Place) {
        const doc = get().doc,
          all = byId(doc);
        const keys = topmost(doc, get().selected).filter((k) => !inFlow(doc, all.get(k)!));
        if (keys.length === 1) {
          const l = all.get(keys[0])!,
            own = local(keys[0]),
            parent = l.parent ? element(l.parent) : null;
          if (!own || !parent) return;
          const inner = axis === "x" ? parent.clientWidth : parent.clientHeight;
          const [size, cross] = axis === "x" ? [own.w, own.h] : [own.h, own.w];
          const at = alignedOffset(where, inner, size, cross, degrees(l.style.rotate));
          if (at !== l[axis]) commit(update(doc, l.id, (x) => ({ ...x, [axis]: at })));
          return;
        }
        const rects = keys.flatMap((k) => {
          const r = rect(k);
          return r ? [{ k, r }] : [];
        });
        const u = union(rects.map((x) => x.r));
        if (!u || rects.length < 2) return;
        let next = doc;
        for (const { k, r } of rects) {
          const [lo, hi, a, b] = axis === "x" ? [r.left, r.right, u.left, u.right] : [r.top, r.bottom, u.top, u.bottom];
          const d = where === "start" ? a - lo : where === "end" ? b - hi : (a + b) / 2 - (lo + hi) / 2;
          if (Math.abs(d) >= 0.01) next = update(next, k, (x) => ({ ...x, [axis]: Math.round(x[axis] + d) }));
        }
        if (next !== doc) commit(next);
      },
      setFlow(id: string, flow: Flow) {
        commit(switchFlow(get().doc, id, flow, local));
      },
      setSizing(id: string, axis: Axis, mode: Sizing) {
        const size = local(id);
        commit(update(get().doc, id, (l) => withSizing(l, axis, mode, size && (axis === "width" ? size.w : size.h))));
      },
      setPad(id: string, x: Place, y: Place) {
        commit(update(get().doc, id, (l) => ({ ...l, style: { ...l.style, ...padPatch(l.style, flowOf(l.style), x, y) } })));
      },
      setStyle(id: string, patch: Record<string, string>, group?: string) {
        commit(update(get().doc, id, (l) => ({ ...l, style: { ...l.style, ...patch } })), {}, group);
      },
      rotate(id: string, by: number) {
        commit(update(get().doc, id, (l) => ({ ...l, style: { ...l.style, rotate: rotated(l.style.rotate, by) } })));
      },
      /**
       * How an agent's presence is drawn. The layers themselves arrive in the document, from its
       * preview; this only says who is working, which layers have just arrived and still show as
       * skeletons, and where its cursor and selection sit.
       */
      agent: {
        start: (agent: Agent) => context.store.set({ agent, agentTarget: null, building: [] }),
        /** The owner can learn who the agent is after it has started. */
        identify: (agent: Agent) => context.store.set({ agent }),
        arrive: (ids: string[]) => context.store.set({ building: [...new Set([...get().building, ...ids])] }),
        done(ids: string[]) {
          if (!ids.length) return;
          const ready = new Set(ids);
          context.store.set({ building: get().building.filter((k) => !ready.has(k)) });
        },
        target: (id: string | null) => context.store.set({ agentTarget: id }),
        stop: () => context.store.set({ agent: null, agentTarget: null, building: [] }),
      },
      /** The layers still showing as skeletons. */
      building: () => get().building,
      /** What `carbon canvas view state` reports of the editor. */
      view: () => {
        const { doc, page, selected, tool, viewport: at } = get();
        return { doc, page, selected, tool, viewport: at };
      },
      /** Selects layers from outside a press: an agent's `view select`, or a host's own list. */
      select: (ids: string[]) => context.store.set({ selected: ids, editing: null }),
      setTool(tool: Tool) {
        if (tool === "Ask" && !context.options().canAsk) return;
        if (!frozen() || tool === "select" || tool === "hand") context.store.set({ tool });
      },
      setPage(page: string) {
        context.store.set({ ...derive(get().doc, page), page, selected: [], editing: null });
        // The new page's layers mount on the next render; fit once they have.
        requestAnimationFrame(fit);
      },
      setHovered: (hovered: string | null) => context.store.set({ hovered }),
      edit: (editing: string | null) => context.store.set({ editing: frozen() ? null : editing }),
      /** Inspector writes. Typing into one field joins one undo step. */
      write(apply: (doc: Document) => Document, group?: string) {
        const doc = get().doc,
          next = apply(doc);
        if (next !== doc) commit(next, {}, group);
      },
      // Undo is an edit too: while the document is locked it would rewrite what the agent drafts on.
      undo: () => void (frozen() || context.options().onUndo?.()),
      redo: () => void (frozen() || context.options().onRedo?.()),
      remove() {
        if (get().selected.length) commit(remove(get().doc, get().selected), { selected: [] });
      },
      duplicate() {
        if (!get().selected.length) return;
        const { doc, copies } = duplicate(get().doc, get().selected);
        commit(doc, { selected: copies });
      },
      keydown(event: KeyboardEvent) {
        // A handle, a tree row or a layer already took the key; see `innermost`.
        if (get().tool === "Ask" || typing(event) || event.defaultPrevented || (event.target as Element | null)?.closest(".ce-markup, carbon-annotate")) return;
        const { selected } = get();
        // Keys that change layers answer only from the board and the layers tree: the root also
        // holds the inspector and whatever the host floats over the stage, and Delete pressed on
        // a button there must not take the selection with it.
        const target = event.target as Node | null;
        const onLayers = !!target && [context.element("board"), context.element("tree")].some((el) => el?.contains(target));
        const toolKey = !event.metaKey && !event.ctrlKey && !event.altKey ? toolKeys[event.key.toLowerCase()] : undefined;
        if (matchesShortcut(event, "mod+shift+z")) this.redo();
        else if (matchesShortcut(event, "mod+z")) this.undo();
        else if (event.key === "Escape") change("selected", [], { reason: "escape-key", event });
        else if (toolKey) this.setTool(toolKey);
        else if (!onLayers) return;
        else if (matchesShortcut(event, "mod+d")) this.duplicate();
        else if (matchesShortcut(event, "mod+a")) selection.toggleAll({ reason: "list-navigation", event });
        else if (event.key === "Backspace" || event.key === "Delete") this.remove();
        else if (event.key === " " && !event.repeat) context.store.set({ panning: true });
        else if (event.key === "Enter" && selected.length === 1 && layers().get(selected[0])?.kind === "Text") this.edit(selected[0]);
        else if (event.key.startsWith("Arrow") && !event.altKey && selected.length) {
          const step = event.shiftKey ? 10 : 1;
          const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key]!;
          nudge(dx, dy);
        } else return;
        event.preventDefault();
      },
    };
  },
  slots: (slot) => ({
    root: slot({
      state: (s: State) => ({ doc: s.doc, page: s.page, tool: s.tool, selected: s.selected, editing: s.editing }),
      attrs: () => ({}),
      on: { keydown: (event, { api }) => api.keydown(event as KeyboardEvent) },
    }),
    board: slot({
      role: "region",
      attrs: (s: State) => ({
        tabindex: "0",
        "aria-label": "Canvas",
        "data-tool": s.tool,
        style: css({ position: "relative", overflow: "clip", "touch-action": "none", "user-select": "none" }),
      }),
      live: live((s: State) => ({ "data-panning": s.panning ? "" : undefined, "data-measuring": s.measuring ? "" : undefined })),
      // Fit once the board has a size; on mount it may have none yet.
      bind: (el, part) => {
        const observer = new ResizeObserver(() => {
          if (!el.clientWidth || !el.clientHeight) return;
          observer.disconnect();
          part.api.fit();
        });
        observer.observe(el);
        return () => observer.disconnect();
      },
      on: {
        wheel: (event, { api }) => {
          if (!(event.target as Element)?.closest(".ce-comment-box")) api.viewport.wheel(event as WheelEvent);
        },
        keydown: (event, { api }) => {
          if (!typing(event) && !(event.target as Element)?.closest(".ce-markup")) api.viewport.keydown(event as KeyboardEvent);
        },
        pointerdown: (e, { el, api, store }) => {
          const event = e as PointerEvent;
          const { tool, panning } = store.get();
          if (event.button === 1 || tool === "hand" || panning) return api.viewport.pointerdown(event);
          if (event.button !== 0 || !el || tool === "Ask") return;
          if (tool !== "select") return api.create(tool, api.viewport.toCanvas(event.clientX, event.clientY));
          // Presses on layers and handles bubble here too (see `innermost`); only empty board starts a lasso.
          if (event.target !== el) return;
          store.set({ editing: null, ...(!event.shiftKey && { selected: [] }) });
          api.lasso.pointerdown(event, el);
        },
      },
    }),
    world: slot({
      attrs: () => ({ style: css({ position: "absolute", left: "0", top: "0" }) }),
      live: live((s: State, { api }) => ({ style: api.viewport.style(s) })),
    }),
    zoom: slot({
      attrs: () => ({}),
      live: live((s: State) => ({ "data-zoom": Math.round(s.viewport.zoom * 100) + "%" })),
    }),
    layer: slot<{ value: string }>({
      props: { value: "string" },
      attrs: (s: State, { key }) => ({
        "data-layer": key,
        "data-kind": s.doc.elements.find((l) => l.id === key)?.kind,
        "data-building": s.building.includes(key) ? "" : undefined,
        "data-selected": s.selected.includes(key) ? "" : undefined,
      }),
      live: live((s: State, { api, key }) => ({
        style: [api.move.style(s, key), api.resize.style(s, key)].filter(Boolean).join(";") || undefined,
        "data-lassoed": api.lasso.touches(s, key) ? "" : undefined,
      })),
      bind: (el, part) => {
        const observer = new ResizeObserver(() =>
          part.api.measure(part.key, { width: el.offsetWidth, height: el.offsetHeight }),
        );
        observer.observe(el);
        return () => observer.disconnect();
      },
      on: {
        pointerdown: (e, { el, api, key, store }) => {
          const event = e as PointerEvent;
          const { tool, panning, editing } = store.get();
          if (tool !== "select" || panning || event.button !== 0 || !innermost(event, el) || editing === key) return;
          store.set({ editing: null });
          api.press(event, key);
          api.move.pointerdown(event, key, el!);
        },
        dblclick: (event, { el, api, key, store }) => {
          if (innermost(event, el) && byId(store.get().doc).get(key)?.kind === "Text") api.edit(key);
        },
        pointerover: (event, { el, api, key }) => {
          if (innermost(event, el)) api.setHovered(key);
        },
        pointerleave: (_event, { api, key, store }) => {
          if (store.get().hovered === key) api.setHovered(null);
        },
        keydown: (event, { el, api, key }) => {
          if (innermost(event, el)) api.move.keydown(event as KeyboardEvent, key);
        },
      },
    }),
    lasso: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api }) => ({ style: api.lasso.style(s) })),
    }),
    // Overlays read the board rather than the document, so auto layout, hug sizes and drafts
    // in flight all show as drawn. Layers bind before overlays, so their live styles land first.
    outline: slot<{ value: string }>({
      props: { value: "string" },
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api, key }) => {
        const f = s.selected.length > 1 ? api.frameOf(key) : undefined;
        return { style: f ? frameCss(f) : "display:none" };
      }),
    }),
    // The agent's own selection, in its colour with its name, apart from the reader's.
    agentSelection: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api }) => {
        const f = s.agent && s.agentTarget ? api.frameOf(s.agentTarget) : undefined;
        return f
          ? { style: frameCss(f) + `;--agent:${s.agent!.color}`, "data-name": s.agent!.name }
          : { style: "display:none", "data-name": undefined };
      }),
    }),
    agentCursor: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api }) => {
        const f = s.agentTarget ? api.frameOf(s.agentTarget) : undefined;
        return s.agent && f
          ? { style: css({ left: f.left + f.width * 0.6 + "px", top: f.top + f.height * 0.6 + "px", "--agent": s.agent.color }), "data-name": s.agent.name }
          : { style: "display:none", "data-name": undefined };
      }),
    }),
    hover: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api }) => {
        const f = s.hovered && !s.selected.includes(s.hovered) && !s.moving && !s.resizing && !s.lasso ? api.frameOf(s.hovered) : undefined;
        return { style: f ? frameCss(f) : "display:none" };
      }),
    }),
    selection: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api }) => {
        const f = s.selected.length && !s.lasso ? api.selectionFrame(s) : undefined;
        return f ? { style: frameCss(f), "data-size": api.sizeLabel(s, f) } : { style: "display:none", "data-size": undefined };
      }),
    }),
    guide: slot<{ value: string }>({
      props: { value: "string" },
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api, key }) => {
        const line = api.lines(s)[Number(key)];
        if (!line) return { style: "display:none", "data-kind": undefined, "data-axis": undefined, "data-label": undefined };
        const vertical = Math.abs(line.x1 - line.x2) < Math.abs(line.y1 - line.y2);
        return {
          "data-kind": line.kind,
          "data-axis": vertical ? "y" : "x",
          "data-label": line.label,
          style: css({
            left: Math.min(line.x1, line.x2) + "px",
            top: Math.min(line.y1, line.y2) + "px",
            width: Math.abs(line.x2 - line.x1) + "px",
            height: Math.abs(line.y2 - line.y1) + "px",
          }),
        };
      }),
    }),
    handle: slot<{ value: string }>({
      props: { value: "string" },
      attrs: (_s: State, { key, api }) => ({
        type: "button",
        "aria-label": `Resize ${key}`,
        ...api.resize.handleAttrs(key as ResizeHandle),
      }),
      on: {
        pointerdown: (event, { el, api, key, store }) => {
          const target = store.get().selected[0];
          if (el && target) api.resize.pointerdown(event as PointerEvent, target, key as ResizeHandle, el);
        },
        keydown: (event, { api, key, store }) => {
          const target = store.get().selected[0];
          if (target && api.resize.keydown(event as KeyboardEvent, target, key as ResizeHandle)) event.preventDefault();
        },
      },
    }),
    tree: slot({
      state: (s: State, { api }) => ({ rows: api.tree.rows(s), selected: s.selected, doc: s.doc }),
      attrs: () => ({ "aria-label": "Layers" }),
    }),
    row: slot<{ value: string }>({
      props: { value: "string" },
      attrs: (s: State, { key, api }) => ({
        tabindex: "0",
        "data-selected": s.selected.includes(key) ? "" : undefined,
        "data-moving": api.tree.moving(s, key) ? "" : undefined,
      }),
      live: live((s: State, { key }) => ({ "data-hovered": s.hovered === key ? "" : undefined })),
      bind: (el, part) => part.api.tree.bind(el, part.key),
      on: {
        pointerdown: (event, { api, key }) => {
          api.press(event as PointerEvent, key);
          api.tree.pointerdown(event as PointerEvent, key);
        },
        pointerenter: (_event, { api, key }) => api.setHovered(key),
        pointerleave: (_event, { api }) => api.setHovered(null),
        keydown: (event, { api, key }) => {
          if (api.tree.keydown(event as KeyboardEvent, key)) event.preventDefault();
        },
      },
    }),
  }),
});
