import { segments, spanStyle } from "./textRuns.js";
import { flushSync } from "react-dom";
import { VectorOverlay, type VectorControls } from "./VectorOverlay";
import { VectorShape } from "./VectorShape";
import { commitPreview } from "./geometryPreview";
import { editLayer } from "./layerEdit";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent,
} from "react";
import {
  degrees,
  boardLayerStyle,
  usesFlow,
  newLayer,
  percent,
  resolve,
  type Document,
  type Layer,
  type Page,
} from "./document";
import type { CanvasSession } from "./useCanvasDocument";
import { GraphicsBatch, GraphicsPage, hitGraphics } from "./GraphicsBatch";
import {
  intersection,
  paintViewport,
  previewGeometry,
  type Bounds,
  type GraphicsScene,
  type PaintItem,
  type PaintGroup,
} from "./graphicsScene";
import { CanvasCamera, zoomAt, type View } from "./canvasCamera";
import type { AskHit } from "@/lib/askOverlay.js";
import { CanvasAsk } from "./CanvasAsk";
import { CanvasMarkup } from "./CanvasMarkup";
import { FrameStatuses } from "./reactStatus";
import { ReactFrame } from "./ReactFrame";

import { isShapeTool, newShape, shapeGeometry, type ShapeTool } from "./shapeTools";

export type Tool = "Select" | "Hand" | "Pen" | "Pencil" | "Ask" | ShapeTool | "Frame" | "Rectangle" | "Text";
type Point = { x: number; y: number };
type Box = Point & { w: number; h: number; angle: number };
type Drag = {
  pointer: number;
  start: Point;
  view: View;
  delta: Point;
  mode: "pan" | "move" | "draw" | "resize" | "marquee";
  additive?: boolean;
  local: Point;
  angle: number;
  parent: string | null;
  layer?: Layer;
  size?: Point;
  corner?: string;
};
const SelectedVideo = createContext<string | null>(null);
const LiveReact = createContext<{ id: string | null; exit: () => void }>({ id: null, exit: () => {} });
const DragGeometry = createContext<Drag | null>(null);

function vector(p: Point, degrees: number): Point {
  const rad = (degrees * Math.PI) / 180,
    c = Math.cos(rad),
    s = Math.sin(rad);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}
export function CanvasBoard({
  scene: savedScene,
  vectorControls,
  agentScene,
  graphics,
  reference = false,
  askActive,
  selectAskBoard,
  doc,
  page,
  selected,
  selection,
  pickMany,
  toggle,
  select,
  tool,
  setTool,
  camera,
  session,
  live = null,
  setLive,
}: {
  /** The React layer taking input, entered by double-click or Enter. */
  live?: string | null;
  setLive?: (id: string | null) => void;
  vectorControls?: React.RefObject<VectorControls | null>;
  agentScene: GraphicsScene;
  scene: GraphicsScene;
  graphics: boolean;
  reference?: boolean;
  askActive: boolean;
  selectAskBoard: (reference: boolean) => void;
  doc: Document;
  page: Page;
  selected?: Layer;
  selection: ReadonlySet<string>;
  pickMany: (ids: string[]) => void;
  toggle: (id: string) => void;
  select: (id: string | null) => void;
  tool: Tool;
  setTool: (t: Tool) => void;
  camera: CanvasCamera;
  session: CanvasSession;
}) {
  const fallbackControls = useRef<VectorControls>(null);
  const controls = vectorControls ?? fallbackControls;
  const [editId, edit] = useState<string | null>(null);
  const vectorEditing = !!selected && selected.id === editId;
  useEffect(() => { if (editId && !vectorEditing) edit(null); }, [editId, vectorEditing]);
  const change = session.change;
  const board = useRef<HTMLDivElement>(null);
  const statusStore = useContext(FrameStatuses);
  const liveReact = useMemo(() => ({
    id: live,
    exit: () => {
      setLive?.(null);
      board.current?.focus({ preventScroll: true });
    },
  }), [live, setLive]);
  const gesture = useRef<Drag | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const scene = measuring || drag ? savedScene : agentScene;
  const tree = savedScene.tree;
  const [box, setBox] = useState<Box | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = board.current!;
    const measure = () =>
      setSize((prev) =>
        prev.w === el.clientWidth && prev.h === el.clientHeight
          ? prev
          : { w: el.clientWidth, h: el.clientHeight },
      );
    measure();
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);
  const worldElement = useRef<HTMLDivElement>(null);
  const labelContainer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const world = worldElement.current!;
    let zoom = 0;
    const transform = () => {
      const v = camera.get();
      world.style.transform = `translate(${v.x}px,${v.y}px) scale(${v.zoom})`;
      if (zoom !== v.zoom) {
        zoom = v.zoom;
        labelContainer.current!.style.setProperty("--ce-inverse-zoom", String(1 / zoom));
      }
    };
    transform();
    return camera.subscribe(transform);
  }, [camera]);
  const readViewport = useMemo(() => {
    let retained: ReturnType<typeof paintViewport> | null = null;
    return () => {
      const v = camera.get();
      const area = { x: -v.x / v.zoom, y: -v.y / v.zoom, w: size.w / v.zoom, h: size.h / v.zoom };
      retained = paintViewport(retained, area, v.zoom);
      return retained;
    };
  }, [camera, size]);
  const viewport = useSyncExternalStore(camera.subscribe, readViewport);
  const editing =
    drag && (drag.mode === "move" || drag.mode === "resize") && (drag.delta.x !== 0 || drag.delta.y !== 0);
  const retainedPreview = useRef<{ source: GraphicsScene; drag: Drag; scene: GraphicsScene } | null>(null);
  const preview = useMemo(() => {
    if (!graphics || !editing || !drag?.layer) return;
    const previous = retainedPreview.current;
    const source = previous?.source === scene && previous.drag.start === drag.start ? previous.scene : scene;
    return previewGeometry(source, { ...drag.layer, ...geometry(drag.layer, drag) });
  }, [graphics, scene, drag, editing]);
  useLayoutEffect(() => {
    retainedPreview.current = preview && drag?.layer ? { source: scene, drag, scene: preview } : null;
  }, [scene, preview, drag]);
  const flat = graphics ? (preview ?? scene).flat : undefined;
  const showFlat = !!flat && (!editing || !!preview);
  const visible = useMemo(() => (showFlat ? [] : scene.visible(viewport.area)), [showFlat, scene, viewport]);
  const find = (id: string | null) => (id ? tree.byId.get(id) : undefined);
  function angle(id: string | null) {
    let sum = 0,
      layer = find(id);
    while (layer) {
      sum += degrees(layer.style.rotate ?? "0deg");
      layer = find(layer.parent);
    }
    return sum;
  }
  function geometry(l: Layer, g: Drag | null) {
    if (g?.layer?.id !== l.id) return { x: l.x, y: l.y, style: l.style };
    if (g.mode === "move") return { x: l.x + g.delta.x, y: l.y + g.delta.y, style: l.style };
    if (g.mode === "resize" && g.size && g.corner) {
      const left = g.corner.includes("w"),
        top = g.corner.includes("n");
      const w = Math.max(1, g.size.x + (left ? -1 : 1) * g.delta.x),
        h = Math.max(1, g.size.y + (top ? -1 : 1) * g.delta.y);
      const dw = w - g.size.x,
        dh = h - g.size.y;
      const shift = vector(
        { x: dw * (left ? -0.5 : 0.5), y: dh * (top ? -0.5 : 0.5) },
        degrees(l.style.rotate),
      );
      return {
        x: l.x + shift.x - dw / 2,
        y: l.y + shift.y - dh / 2,
        style: { ...l.style, width: Math.round(w) + "px", height: Math.round(h) + "px" },
      };
    }
    return { x: l.x, y: l.y, style: l.style };
  }
  function node(id: string) {
    return board.current?.querySelector<HTMLElement>('[data-layer="' + CSS.escape(id) + '"]');
  }
  useLayoutEffect(() => {
    const el = selected && node(selected.id),
      root = board.current;
    const painted = selected && (preview ?? scene).byId.get(selected.id);
    if (graphics && !el && (flat || painted?.paint) && painted?.layout) {
      setBox({ ...painted.layout, angle: 0 });
      return;
    }
    if (!el || !root) {
      setBox(null);
      return;
    }
    const measure = () => {
      const view = camera.get();
      const r = el.getBoundingClientRect(),
        b = root.getBoundingClientRect(),
        w = el.offsetWidth,
        h = el.offsetHeight;
      setBox({
        x: (r.left - b.left - view.x + r.width / 2) / view.zoom - w / 2,
        y: (r.top - b.top - view.y + r.height / 2) / view.zoom - h / 2,
        w,
        h,
        angle: angle(selected.id),
      });
    };
    measure();
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    obs.observe(root);
    return () => obs.disconnect();
  }, [doc, selected, camera, viewport, drag, scene, preview, graphics, size]);
  useEffect(() => {
    const root = board.current;
    if (!root) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = camera.latest();
      if (e.ctrlKey || e.metaKey) {
        const r = root.getBoundingClientRect();
        camera.move(zoomAt(v, v.zoom * Math.exp(-e.deltaY * 0.012), e.clientX - r.left, e.clientY - r.top));
      } else {
        camera.move({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY });
      }
    };
    root.addEventListener("wheel", wheel, { passive: false });
    return () => root.removeEventListener("wheel", wheel);
  }, [camera]);
  function layerIdAt(clientX: number, clientY: number) {
    const root = board.current!;
    const r = root.getBoundingClientRect(), v = camera.get();
    const point = { x: (clientX - r.left - v.x) / v.zoom, y: (clientY - r.top - v.y) / v.zoom };
    for (const el of document.elementsFromPoint(clientX, clientY)) {
      if (el === root) break;
      if (!root.contains(el)) continue;
      const id =
        (el instanceof SVGElement ? el.closest("[data-layer]") : el)?.getAttribute("data-layer") ??
        el.getAttribute("data-frame-label");
      if (id) {
        return id;
      }
      if (el instanceof HTMLCanvasElement && el.dataset.paintStart !== undefined) {
        const id = hitGraphics(el, point.x, point.y);
        if (id) {
          return id;
        }
      }
    }
  }
  function askHit(x: number, y: number): AskHit | null {
    const root = board.current!.getBoundingClientRect();
    const id = layerIdAt(root.left + x, root.top + y);
    const layer = id && scene.tree.byId.get(id);
    if (!layer) return null;
    const el = node(layer.id);
    const bounds = scene.byId.get(layer.id)?.layout;
    const view = camera.get();
    const box = el?.getBoundingClientRect();
    const rect = box ? { x: box.x - root.left, y: box.y - root.top, width: box.width, height: box.height }
      : bounds && { x: view.x + bounds.x * view.zoom, y: view.y + bounds.y * view.zoom, width: bounds.w * view.zoom, height: bounds.h * view.zoom };
    return rect ? { target: { kind: "element", selector: layer.id, tag: layer.kind, text: layer.name }, rect } : null;
  }
  function visibleBoxes() {
    const el = board.current!;
    const rect = el.getBoundingClientRect();
    const view = camera.get();
    const boxes = new Map<string, Bounds>();
    for (const node of el.querySelectorAll<HTMLElement>(".ce-world [data-layer]")) {
      const b = node.getBoundingClientRect();
      boxes.set(node.dataset.layer!, { x: (b.x - rect.x - view.x) / view.zoom, y: (b.y - rect.y - view.y) / view.zoom,
        w: b.width / view.zoom, h: b.height / view.zoom });
    }
    return boxes;
  }
  function marqueeIds(g: Drag) {
    const area = { x: g.local.x + Math.min(0, g.delta.x), y: g.local.y + Math.min(0, g.delta.y),
      w: Math.abs(g.delta.x), h: Math.abs(g.delta.y) };
    const dom = visibleBoxes();
    const ids: string[] = [];
    function visit(l: Layer) {
      const b = dom.get(l.id) ?? savedScene.byId.get(l.id)?.layout;
      const kids = tree.children.get(l.id);
      if (b && intersection(area, b).w > 0 && intersection(area, b).h > 0 &&
        (!kids || (b.x >= area.x && b.y >= area.y && b.x + b.w <= area.x + area.w && b.y + b.h <= area.y + area.h))) {
        ids.push(l.id);
      } else {
        kids?.forEach(visit);
      }
    }
    tree.children.get(g.parent)?.forEach(visit);
    return ids;
  }
  const [multiBoxes, setMultiBoxes] = useState<Bounds[]>([]);
  useLayoutEffect(() => {
    if (selection.size < 2) return;
    const update = () => {
      const dom = visibleBoxes();
      const boxes: Bounds[] = [];
      for (const id of selection) {
        const b = dom.get(id) ?? scene.byId.get(id)?.layout;
        if (b && intersection(viewport.area, b).w > 0 && intersection(viewport.area, b).h > 0) boxes.push(b);
      }
      setMultiBoxes(boxes);
    };
    update();
    const observer = new ResizeObserver(update);
    for (const el of board.current!.querySelectorAll<HTMLElement>(".ce-world [data-layer]")) {
      if (selection.has(el.dataset.layer!)) observer.observe(el);
    }
    return () => observer.disconnect();
  }, [selection, scene, viewport, camera, graphics, size]);
  function down(e: PointerEvent<HTMLDivElement>) {
    if (tool === "Ask" || gesture.current || (e.button !== 0 && e.button !== 1)) return;
    // A live frame swallows its own pointers, so any press that reaches the board landed outside it.
    if (live) setLive?.(null);
    const view = camera.get(),
      root = e.currentTarget;
    root.focus({ preventScroll: true });
    if (tool === "Hand" || e.button === 1) {
      gesture.current = {
        mode: "pan",
        pointer: e.pointerId,
        start: { x: e.clientX, y: e.clientY },
        view,
        delta: { x: 0, y: 0 },
        local: { x: 0, y: 0 },
        angle: 0,
        parent: null,
      };
      root.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    const r = root.getBoundingClientRect(),
      target = e.target as HTMLElement;
    const corner = target.closest<HTMLElement>("[data-corner]")?.dataset.corner;
    const point = {
      x: (e.clientX - r.left - view.x) / view.zoom,
      y: (e.clientY - r.top - view.y) / view.zoom,
    };
    let hit = find(layerIdAt(e.clientX, e.clientY) ?? null);
    if (tool === "Select" && hit && !selection.has(hit.id) && !e.metaKey && !e.ctrlKey && !vectorEditing) {
      for (let ancestor = find(hit?.parent ?? null); ancestor; ancestor = find(ancestor.parent)) {
        if (ancestor.group) hit = ancestor;
      }
    }
    const draw = tool !== "Select";
    const layer = corner ? selected : hit;
    const parent = draw ? (hit?.kind === "Frame" ? hit.id : (hit?.parent ?? null)) : (layer?.parent ?? null);
    // Measure the saved layout so an editor gesture cannot commit an agent's draft dimensions.
    if (scene !== savedScene) flushSync(() => setMeasuring(true));
    const parentEl = parent && node(parent),
      parentAngle = angle(parent);
    let local = { x: (e.clientX - r.left - view.x) / view.zoom, y: (e.clientY - r.top - view.y) / view.zoom };
    if (parentEl) {
      const p = parentEl.getBoundingClientRect(),
        offset = vector(
          {
            x: (e.clientX - p.left - p.width / 2) / view.zoom,
            y: (e.clientY - p.top - p.height / 2) / view.zoom,
          },
          -parentAngle,
        );
      local = {
        x: offset.x + parentEl.offsetWidth / 2 - parentEl.clientLeft,
        y: offset.y + parentEl.offsetHeight / 2 - parentEl.clientTop,
      };
    }
    if (parent && !parentEl) {
      const b = savedScene.byId.get(parent)?.layout;
      if (b) local = { x: point.x - b.x, y: point.y - b.y };
    }
    if (controls.current?.down(e, point, local, parent, parentAngle, hit)) {
      setMeasuring(false);
      return;
    }
    const label = target.closest("[data-frame-label]");
    const marquee = !draw && !corner && (!layer || (layer.kind === "Frame" && !layer.group && !label && !selection.has(layer.id)));
    if (!draw && e.shiftKey && layer && !corner) {
      toggle(layer.id);
      setMeasuring(false);
      e.preventDefault();
      return;
    }
    if (marquee) {
      const g: Drag = { pointer: e.pointerId, start: { x: e.clientX, y: e.clientY }, view,
        delta: { x: 0, y: 0 }, mode: "marquee", local: point, angle: 0, parent: layer?.id ?? null,
        additive: e.shiftKey, layer };
      root.setPointerCapture(e.pointerId);
      gesture.current = g;
      setDrag(g);
      setMeasuring(false);
      e.preventDefault();
      return;
    }
    if (!draw) select(layer?.id ?? null);
    if (!draw && !corner && (!layer || usesFlow(find(layer.parent)))) {
      setMeasuring(false);
      return;
    }
    const el = layer && node(layer.id);
    const bounds = layer && savedScene.byId.get(layer.id)?.layout;
    const g: Drag = {
      pointer: e.pointerId,
      start: { x: e.clientX, y: e.clientY },
      view,
      delta: { x: 0, y: 0 },
      local,
      parent,
      mode: draw ? "draw" : corner ? "resize" : "move",
      angle: corner && layer ? angle(layer.id) : parentAngle,
      layer,
      corner,
      size: el ? { x: el.offsetWidth, y: el.offsetHeight } : bounds && { x: bounds.w, y: bounds.h },
    };
    root.setPointerCapture(e.pointerId);
    gesture.current = g;
    setDrag(g);
    setMeasuring(false);
    e.preventDefault();
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return;
    const dx = e.clientX - g.start.x,
      dy = e.clientY - g.start.y;
    if (g.mode === "pan") {
      camera.move({ ...g.view, x: g.view.x + dx, y: g.view.y + dy });
      return;
    }
    const offset = vector({ x: dx / g.view.zoom, y: dy / g.view.zoom }, -g.angle);
    const next = { ...g, delta: { x: Math.round(offset.x), y: Math.round(offset.y) } };
    gesture.current = next;
    setDrag(next);
  }
  function up(e: PointerEvent<HTMLDivElement>) {
    if (gesture.current?.pointer !== e.pointerId) return;
    move(e);
    const g = gesture.current!;
    if (g.mode === "marquee") {
      if (Math.hypot(g.delta.x, g.delta.y) * g.view.zoom > 3) {
        const hits = marqueeIds(g);
        pickMany(g.additive ? [...new Set([...selection, ...hits])] : hits);
      } else if (!g.additive) select(g.layer?.id ?? null);
    } else if (g.mode === "draw" && (tool === "Frame" || tool === "Text" || tool === "Rectangle" || isShapeTool(tool))) {
      const sized = Math.hypot(g.delta.x, g.delta.y) * g.view.zoom > 4;
      const l = isShapeTool(tool) ? newShape(tool, page.id, g.parent, g.local, sized ? g.delta : undefined) : newLayer(
        tool,
        page.id,
        g.parent,
        Math.round(g.local.x + (sized ? Math.min(0, g.delta.x) : 0)),
        Math.round(g.local.y + (sized ? Math.min(0, g.delta.y) : 0)),
      );
      if (!g.parent && (tool === "Text" || tool === "Line" || tool === "Arrow")) {
        const sample = document.createElement("canvas").getContext("2d");
        if (sample) {
          sample.fillStyle = "#282828";
          sample.fillRect(0, 0, 1, 1);
          sample.fillStyle = getComputedStyle(e.currentTarget).backgroundColor;
          sample.fillRect(0, 0, 1, 1);
          const [r, g, b] = sample.getImageData(0, 0, 1, 1).data;
          const paint = l.effects[tool === "Text" ? 0 : 1];
          paint.fields.color = 0.2126 * r + 0.7152 * g + 0.0722 * b > 140 ? "#202020" : "#fafafa";
        }
      }
      if (sized && !l.path) {
        l.style.width = Math.max(1, Math.abs(g.delta.x)) + "px";
        l.style.height = Math.max(1, Math.abs(g.delta.y)) + "px";
      }
      change((d) => ({ ...d, elements: [...d.elements, l] }));
      select(l.id);
      setTool("Select");
    } else if ((g.mode === "move" || g.mode === "resize") && g.layer && (g.delta.x || g.delta.y)) {
      const layer = g.layer;
      const last = retainedPreview.current;
      change((d) => {
        if (
          last?.source === scene &&
          last.drag.start === g.start &&
          last.drag.delta.x === g.delta.x &&
          last.drag.delta.y === g.delta.y
        ) {
          const next = commitPreview(d, layer, scene, last.scene);
          if (next) return next;
        }
        return editLayer(d, layer, (l) => ({ ...l, ...geometry(l, g) }));
      });
    }
    gesture.current = null;
    setDrag(null);
  }
  const activeLayer = drag?.mode === "move" || drag?.mode === "resize" ? drag.layer : undefined;
  const frameAncestors = useMemo(() => {
    const ids = new Set<string>();
    for (const layer of doc.elements) {
      if (layer.kind !== "React") continue;
      let parent = layer.parent;
      while (parent && !ids.has(parent)) {
        ids.add(parent);
        parent = scene.tree.byId.get(parent)?.parent ?? null;
      }
    }
    return ids;
  }, [doc.elements, scene.tree]);
  function render(l: Layer, inFlow: boolean, contents?: React.ReactNode): React.ReactNode {
    const body =
      l.kind === "Text"
        ? l.runs?.length ? segments(l).map(s => <span key={s.start} style={spanStyle(s.style)}>{s.text}</span>) : l.text
        : (contents ?? scene.tree.children.get(l.id)?.map((c) => render(c, usesFlow(l))));
    function element(current: Drag | null) {
      const g = geometry(l, current);
      const style = boardLayerStyle({ ...l, ...g }, doc.tokens, inFlow);
      return (
        <div key={l.id} data-layer={l.id} aria-label={l.name} style={style}>
          {l.path ? <VectorShape layer={l} tokens={doc.tokens} zoom={viewport.zoom} /> : l.video ?
            <VideoPreview layer={l} /> : l.kind === "React" ? <ReactLayer layer={l} /> : body}
        </div>
      );
    }
    // A React layer always renders through the consumer, so starting a drag never remounts its frame and resets the component.
    return l === activeLayer || l.kind === "React" || frameAncestors.has(l.id) ? (
      <DragGeometry.Consumer key={l.id}>{element}</DragGeometry.Consumer>
    ) : (
      element(null)
    );
  }
  const rasterZoom = viewport.zoom;
  function paintWorld(
    group: PaintGroup,
    items: PaintItem[],
    viewport: Bounds,
    origin: Point,
  ): React.ReactNode[] {
    const nodes: React.ReactNode[] = [];
    let batch: PaintItem[] = [];
    function flush() {
      if (!batch.length) return;
      if (batch.length === 1) {
        nodes.push(render(batch[0].layer, false));
        batch = [];
        return;
      }
      const first = batch[0].order,
        last = batch[batch.length - 1].order;
      const hit = (x: number, y: number) =>
        group
          .visible({ x, y, w: 0, h: 0 })
          .reverse()
          .find(
            (i) =>
              i.order >= first && i.order <= last && i.paint && i.paint.bounds.w > 0 && i.paint.bounds.h > 0,
          )?.layer.id;
      nodes.push(
        <GraphicsBatch
          key={"paint:" + nodes.length}
          items={batch}
          viewport={viewport}
          origin={origin}
          zoom={rasterZoom}
          hit={hit}
        />,
      );
      batch = [];
    }
    for (const item of items) {
      if (item.paint && item.layer !== activeLayer) {
        batch.push(item);
        continue;
      }
      flush();
      let contents: React.ReactNode;
      if (item.group && item.layer !== activeLayer) {
        const inner = item.bounds ? intersection(item.bounds, viewport) : viewport;
        contents = paintWorld(item.group, item.group.visible(inner), inner, {
          x: origin.x + item.layer.x,
          y: origin.y + item.layer.y,
        });
      }
      nodes.push(render(item.layer, false, contents));
    }
    flush();
    return nodes;
  }
  const world = useMemo(
    () =>
      showFlat
        ? null
        : graphics
          ? paintWorld(scene, visible, viewport.area, { x: 0, y: 0 })
          : visible.map((i) => render(i.layer, false)),
    [showFlat, scene, visible, graphics, viewport, doc, activeLayer],
  );
  const capture = (region: Bounds) => <FrameStatuses.Provider value={null}>{scene.visible(region).map((i) => render(i.layer, false))}</FrameStatuses.Provider>;
  const labels = useMemo(
    () => (preview ?? scene).visibleLabels(viewport.area, viewport.zoom),
    [scene, preview, viewport],
  );
  return (
    <div
      ref={board}
      className="ce-board"
      role="region"
      aria-label={reference ? "DOM reference board" : "Canvas drawing area"}
      data-renderer={graphics ? "graphics" : "dom"}
      tabIndex={0}
      data-tool={tool}
      style={{
        backgroundColor: `color-mix(in srgb, ${resolve(page.background, doc.tokens)} ${percent(resolve(page.opacity ?? "100%", doc.tokens))}, transparent)`,
      }}
      onPointerDownCapture={() => {
        if (tool === "Ask" && !askActive) flushSync(() => selectAskBoard(reference));
      }}
      onPointerDown={down}
      onDoubleClick={e => {
        const hit = document.elementsFromPoint(e.clientX, e.clientY).map(el => el.closest("[data-layer]")).find(Boolean);
        const layer = find(hit?.getAttribute("data-layer") ?? null);
        if (layer?.kind === "React" && tool === "Select" && setLive) {
          select(layer.id);
          setLive(layer.id);
          return;
        }
        controls.current?.double(e, layer);
      }}
      onPointerMove={e => { controls.current?.move(e); move(e); }}
      onPointerUp={e => { controls.current?.up(e); up(e); }}
      onLostPointerCapture={e => {
        controls.current?.cancel(e.pointerId);
        gesture.current = null;
        setDrag(null);
      }}
      onPointerCancel={e => {
        controls.current?.cancel(e.pointerId);
        gesture.current = null;
        setDrag(null);
      }}
    >
      <div className="ce-world" ref={worldElement}>
        {flat && (
          <div hidden={!showFlat}>
            <GraphicsPage flat={flat} area={viewport.area} zoom={viewport.zoom} />
          </div>
        )}
        <SelectedVideo.Provider value={tool === "Select" && selected?.kind === "Video" ? selected.id : null}>
          <FrameStatuses.Provider value={reference ? null : statusStore}>
          <LiveReact.Provider value={liveReact}>
            <DragGeometry.Provider value={drag}>{world}</DragGeometry.Provider>
          </LiveReact.Provider>
          </FrameStatuses.Provider>
        </SelectedVideo.Provider>
        {selection.size > 1 && multiBoxes.map((b, i) => <div key={i} className="ce-selection" aria-hidden
          style={{ left: b.x, top: b.y, width: b.w, height: b.h, borderWidth: 1 / viewport.zoom }} />)}
        <div ref={labelContainer}>
          {labels.map((l) => {
            const g = geometry(scene.tree.byId.get(l.id) ?? l, drag);
            return (
              <button
                key={l.id}
                data-frame-label={l.id}
                className="ce-frame-label"
                style={{ left: g.x, top: g.y, transform: "scale(var(--ce-inverse-zoom)) translateY(-100%)" }}
                onClick={e => { if (e.detail === 0 && find(l.id)) select(l.id); }}
              >
                {l.name}
              </button>
            );
          })}
        </div>
      </div>
      {reference && <span className="ce-reference-label">DOM reference</span>}
      {!reference && (
        <VectorOverlay key={"vector:" + page.id} controls={controls} camera={camera} tool={tool}
          setTool={setTool} selected={selected} select={select} session={session} page={page.id}
          editing={vectorEditing} setEditing={(on, id) => edit(on ? id ?? selected?.id ?? null : null)} />
      )}
      {box && selected && !vectorEditing && <Selection box={box} camera={camera} live={live === selected.id} />}
      <CanvasMarkup
        change={change}
        reference={reference}
        capture={capture}
        key={page.id}
        page={page}
        camera={camera}
      />
      <CanvasAsk board={board} primary={askActive} active={tool === "Ask" && askActive} setTool={setTool} file={session.file}
        page={page} camera={camera} capture={capture} hit={askHit} />
      {drag?.mode === "draw" && isShapeTool(tool) && (
        <ShapePreview tool={tool} drag={drag} board={board.current!} />
      )}
      {(drag?.mode === "marquee" || (drag?.mode === "draw" && !isShapeTool(tool))) && (
        <div
          className="ce-marquee"
          style={{
            left:
              Math.min(drag.start.x, drag.start.x + vector(drag.delta, drag.angle).x * drag.view.zoom) -
              (board.current?.getBoundingClientRect().left ?? 0),
            top:
              Math.min(drag.start.y, drag.start.y + vector(drag.delta, drag.angle).y * drag.view.zoom) -
              (board.current?.getBoundingClientRect().top ?? 0),
            width: Math.abs(drag.delta.x) * drag.view.zoom,
            height: Math.abs(drag.delta.y) * drag.view.zoom,
          }}
        />
      )}
    </div>
  );
}

function ShapePreview({ tool, drag, board }: { tool: ShapeTool; drag: Drag; board: HTMLElement }) {
  const g = shapeGeometry(tool, drag.delta.x, drag.delta.y);
  const rect = board.getBoundingClientRect();
  const open = tool === "Line" || tool === "Arrow";
  return (
    <svg className="ce-shape-preview" width="100%" height="100%" aria-hidden="true">
      <g transform={`translate(${drag.start.x - rect.left} ${drag.start.y - rect.top}) rotate(${drag.angle}) scale(${drag.view.zoom}) translate(${g.x} ${g.y})`}>
        <path d={g.d} fill={open ? "none" : "#4b93ff20"} stroke="#4b93ff" vectorEffect="non-scaling-stroke" />
      </g>
    </svg>
  );
}

function VideoPreview({ layer }: { layer: Layer }) {
  const selected = useContext(SelectedVideo) === layer.id;
  const [failed, setFailed] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (!selected) player.current?.pause(); }, [selected]);
  if (failed) return <span role="status">This video format can’t be played here.</span>;
  return <video ref={player} className="ce-video" src={layer.video} poster={layer.poster} aria-label={layer.name}
    preload={layer.poster ? "metadata" : "auto"} playsInline controls={selected} onError={() => setFailed(true)}
    onPointerDown={e => {
      if (selected && e.clientY >= e.currentTarget.getBoundingClientRect().bottom - 48) e.stopPropagation();
    }} />;
}

function ReactLayer({ layer }: { layer: Layer }) {
  const { id, exit } = useContext(LiveReact);
  return <ReactFrame layer={layer} live={id === layer.id} exit={exit} />;
}

function Selection({ box, camera, live }: { box: Box; camera: CanvasCamera; live: boolean }) {
  const view = useSyncExternalStore(camera.subscribe, camera.get);
  return (
    <div
      className="ce-selection"
      data-live={live || undefined}
      style={{
        left: view.x + box.x * view.zoom,
        top: view.y + box.y * view.zoom,
        width: box.w * view.zoom,
        height: box.h * view.zoom,
        transform: `rotate(${box.angle}deg)`,
      }}
    >
      {["nw", "ne", "sw", "se"].map((c) => (
        <span key={c} className={"ce-handle " + c} data-corner={c} />
      ))}
      <span className="ce-dimensions">
        {live ? "Interacting · Esc to leave" : `${Math.round(box.w)} × ${Math.round(box.h)}`}
      </span>
    </div>
  );
}
