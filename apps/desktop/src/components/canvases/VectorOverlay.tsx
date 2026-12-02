import {
  useEffect,
  useLayoutEffect,
  useImperativeHandle,
  useReducer,
  useRef,
  useSyncExternalStore,
  type Ref,
  type PointerEvent as PE,
} from "react";
import { type Layer } from "./document";
import type { CanvasSession } from "./useCanvasDocument";
import type { CanvasCamera } from "./canvasCamera";
import type { ShapeTool } from "./shapeTools";
import { serializePath, type Point, type Subpath } from "./vectorPath";
import {
  anchor,
  editablePaths,
  dragHandle,
  editedLayer,
  drawnVector,
  length,
  rotate,
  snap,
  split,
  sub,
  togglePoint,
  translate,
} from "./vectorEdit";
import { placeAnchor, shapeAnchor } from "./penTool";
import { pencilFit } from "./pencilFit";

/** The tool names the overlay speaks; the SDK editor maps its own onto these. */
export type Tool = "Select" | "Hand" | "Pen" | "Pencil" | "Ask" | ShapeTool | "Frame" | "Rectangle" | "Text";

type Event = PE<HTMLDivElement>;
export type VectorControls = {
  down(e: Event, world: Point, local: Point, parent: string | null, angle: number, hit?: Layer): boolean;
  move(e: Event): void;
  up(e: Event): void;
  cancel(pointer: number): void;
  key(e: React.KeyboardEvent): boolean;
  double(e: React.MouseEvent, layer?: Layer): void;
};
type Draft = {
  paths: Subpath[];
  index: number;
  parent: string | null;
  origin: Point;
  angle: number;
  pencil: boolean;
  source?: string;
};
type Gesture = {
  id: number;
  start: Point;
  mode: "pen" | "pencil" | "point" | "in" | "out" | "marquee";
  path: number;
  index: number;
  closing?: boolean;
  background?: boolean;
  before: Subpath[];
};
const id = (s: number, i: number) => s + "/" + i;
const blue = "var(--ce-vector-accent,#498bff)";
export function VectorOverlay({
  controls,
  camera,
  tool,
  setTool,
  selected,
  select,
  session,
  page,
  editing,
  setEditing,
}: {
  controls: Ref<VectorControls>;
  camera: Pick<CanvasCamera, "get" | "subscribe">;
  tool: Tool;
  setTool: (tool: Tool) => void;
  selected?: Layer;
  select: (id: string | null) => void;
  session: Pick<CanvasSession, "change">;
  page: string;
  editing: boolean;
  setEditing: (value: boolean, id?: string) => void;
}) {
  const svg = useRef<SVGSVGElement>(null),
    draft = useRef<Draft | null>(null),
    gesture = useRef<Gesture | null>(null);
  const selection = useRef(new Set<string>()),
    preview = useRef<Subpath[] | null>(null),
    cursor = useRef<Point | null>(null);
  const [, paint] = useReducer((x) => x + 1, 0);
  const view = useSyncExternalStore(camera.subscribe, camera.get),
    z = view.zoom;
  const paths =
    draft.current?.paths ??
    preview.current ??
    (editing && selected?.path ? editablePaths(selected.path.d) : []);
  useLayoutEffect(() => {
    if (editing) paint();
  }, [selected, editing, view]);
  const livePath = preview.current && serializePath(preview.current);
  useLayoutEffect(() => {
    if (!livePath || !selected) return;
    // The attribute, not the CSS `d` property, which Safari does not support. Every path the
    // layer draws follows, its fills and its strokes alike.
    const paths = [
      ...(svg.current?.parentElement?.querySelectorAll<SVGPathElement>(`[data-layer="${CSS.escape(selected.id)}"] > svg > path`) ?? []),
    ];
    const was = paths.map((p) => p.getAttribute("d"));
    for (const p of paths) p.setAttribute("d", livePath);
    return () => {
      paths.forEach((p, i) => was[i] !== null && p.setAttribute("d", was[i]!));
    };
  }, [livePath, selected]);
  const box = () => svg.current!.parentElement!.getBoundingClientRect();
  function frame() {
    const board = svg.current?.parentElement;
    const el = editing && selected?.path && board?.querySelector<HTMLElement>(`[data-layer="${CSS.escape(selected.id)}"]`);
    const graphic = el && el.querySelector<SVGSVGElement>(":scope > svg");
    if (el && graphic && selected?.path) {
      // Built from the drawn box, not getScreenCTM: WebKit leaves CSS transforms on HTML
      // ancestors out of that, and the board zooms with one, so handles sat at 100%.
      let turn = 0;
      for (let n: Element | null = el; n && n !== board; n = n.parentElement)
        if (n.hasAttribute("data-layer")) turn += parseFloat(getComputedStyle(n).rotate) || 0;
      const r = graphic.getBoundingClientRect(),
        b = box();
      // The box on screen is the rotated one; its centre is not, and the size comes from layout.
      const sx = (z * (graphic.clientWidth || el.clientWidth)) / selected.path.width,
        sy = (z * (graphic.clientHeight || el.clientHeight)) / selected.path.height;
      return new DOMMatrix()
        .translate(r.left + r.width / 2 - b.left, r.top + r.height / 2 - b.top)
        .rotate(turn)
        .scale(sx, sy)
        .translate(-selected.path.width / 2, -selected.path.height / 2);
    }
    const g = draft.current;
    return new DOMMatrix()
      .translate(view.x, view.y)
      .scale(z)
      .translate(g?.origin.x ?? 0, g?.origin.y ?? 0)
      .rotate(g?.angle ?? 0);
  }
  const local = (e: { clientX: number; clientY: number }) => {
    const r = box();
    return new DOMPoint(e.clientX - r.left, e.clientY - r.top).matrixTransform(frame().inverse());
  };
  function reset() {
    draft.current = null;
    gesture.current = null;
    preview.current = null;
    cursor.current = null;
    selection.current.clear();
    paint();
  }
  function commit(next: Subpath[], group?: string) {
    if (!selected) return;
    session.change(
      (d) => ({
        ...d,
        elements: d.elements.flatMap((l) =>
          l.id !== selected.id ? [l] : next.length ? [editedLayer(l, next)] : [],
        ),
      }),
      group,
    );
    if (!next.length) {
      setEditing(false);
      select(null);
    }
  }
  function finish(switchBack = true) {
    const g = draft.current;
    if (g) {
      const path = g.paths[g.index];
      if (g.pencil) g.paths[g.index] = pencilFit(path.points, z);
      if (g.paths[g.index].points.length >= 2) {
        if (g.source) {
          if (g.source === selected?.id) commit(g.paths);
        } else {
          const result = drawnVector(page, g.parent, g.paths, g.index, g.pencil);
          session.change((d) => ({ ...d, elements: [...d.elements, result] }));
          select(result.id);
        }
      }
    }
    reset();
    setEditing(false);
    if (switchBack) setTool("Select");
  }
  useEffect(() => {
    if (draft.current && tool !== (draft.current.pencil ? "Pencil" : "Pen")) finish(false);
    if (editing && tool !== "Pen" && tool !== "Select") setEditing(false);
  }, [tool]);
  useEffect(() => {
    if (draft.current?.source && draft.current.source !== selected?.id) reset();
    selection.current.clear();
    preview.current = null;
  }, [selected?.id]);
  function move(e: Event) {
    const g = gesture.current;
    if (!g && !draft.current) return;
    if (g && g.id !== e.pointerId) return;
    const p = local(e);
    cursor.current = p;
    const drawing = draft.current;
    if (!g) {
      if (e.shiftKey && drawing) cursor.current = snap(drawing.paths[drawing.index].points.at(-1)!, p);
      paint();
      return;
    }
    if (drawing) {
      const pts = drawing.paths[drawing.index].points,
        pt = pts[g.index];
      if (g.mode === "pencil") {
        if (length(sub(pts.at(-1)!, p)) * z >= 0.5) pts.push(anchor(p));
      } else if (length(sub(g.start, p)) * z > 2) {
        shapeAnchor(pt, p, e.shiftKey, e.altKey);
      }
    } else if (g.mode !== "marquee") {
      const next = structuredClone(g.before),
        pt = next[g.path].points[g.index];
      if (g.mode === "point") {
        next.forEach(
          (s, j) =>
            (s.points = s.points.map((v, i) =>
              selection.current.has(id(j, i)) ? translate(v, sub(p, g.start)) : v,
            )),
        );
      } else if (g.mode === "in" || g.mode === "out")
        dragHandle(pt, g.mode, e.shiftKey ? snap(pt, p) : p, e.altKey);
      preview.current = next;
    }
    paint();
  }
  useImperativeHandle(controls, () => ({
    down(e, world, position, parent, angle, hit) {
      if (gesture.current) return true;
      if (!editing && tool !== "Pen" && tool !== "Pencil") return false;
      const target = (e.target as Element).closest<SVGElement>("[data-vpoint],[data-vseg]");
      const [s, i] = (target?.dataset.vpoint ?? target?.dataset.vseg ?? "0/0").split("/").map(Number);
      let p = local(e);
      let mode: Gesture["mode"] = "point",
        index = i,
        path = s,
        closing = false;
      if (
        editing &&
        !draft.current &&
        target?.dataset.vpoint &&
        tool === "Pen" &&
        !paths[s].closed &&
        (i === 0 || i === paths[s].points.length - 1) &&
        !target.dataset.side
      ) {
        const next = structuredClone(paths);
        if (!i) {
          next[s].points.reverse().forEach((v) => {
            [v.in, v.out] = [v.out, v.in];
          });
        }
        draft.current = {
          paths: next,
          index: s,
          parent: null,
          origin: world,
          angle: 0,
          pencil: false,
          source: selected!.id,
        };
        cursor.current = p;
        paint();
        return true;
      }
      if ((!editing && (tool === "Pen" || tool === "Pencil")) || draft.current) {
        const g = (draft.current ??= {
          paths: [{ points: [], closed: false }],
          index: 0,
          parent,
          origin: sub(world, rotate(position, angle)),
          angle,
          pencil: tool === "Pencil",
        });
        p = local(e);
        const pts = g.paths[g.index].points;
        if (g.pencil) {
          pts.push(anchor(p));
          index = 0;
        } else ({ index, closing } = placeAnchor(pts, p, z, e.shiftKey));
        path = g.index;
        mode = g.pencil ? "pencil" : "pen";
      } else if (editing && selected?.path) {
        if (target?.dataset.vpoint) {
          const key = id(s, i);
          if (e.shiftKey && selection.current.has(key) && !target.dataset.side) {
            selection.current.delete(key);
            paint();
            return true;
          }
          if (!selection.current.has(key)) {
            if (!e.shiftKey) selection.current.clear();
            selection.current.add(key);
          }
          mode = (target.dataset.side as "in" | "out") || "point";
        } else if (target?.dataset.vseg) {
          const pts = paths[s].points,
            a = pts[i],
            b = pts[(i + 1) % pts.length];
          let from = 0,
            to = 1;
          const at = (t: number) => length(sub(split({ ...a }, { ...b }, t), p));
          let best = 0,
            dist = Infinity;
          for (let n = 0; n <= 48; n++) {
            const d = at(n / 48);
            if (d < dist) {
              dist = d;
              best = n / 48;
            }
          }
          from = Math.max(0, best - 1 / 48);
          to = Math.min(1, best + 1 / 48);
          for (let n = 0; n < 20; n++) {
            const l = (2 * from + to) / 3,
              r = (from + 2 * to) / 3;
            if (at(l) < at(r)) to = r;
            else from = l;
          }
          pts.splice(i + 1, 0, split(a, b, (from + to) / 2));
          selection.current = new Set([id(s, i + 1)]);
          commit(paths);
          return true;
        } else if (
          (!hit || hit.id === selected.id || hit.id === selected.parent) &&
          p.x >= 0 &&
          p.y >= 0 &&
          p.x <= selected.path.width &&
          p.y <= selected.path.height
        ) {
          mode = "marquee";
          if (!e.shiftKey) selection.current.clear();
        } else {
          reset();
          setEditing(false);
          if (tool === "Pen") {
            setTool("Select");
            select(hit?.id ?? null);
            return true;
          }
          return false;
        }
      } else return false;
      gesture.current = {
        id: e.pointerId,
        start: p,
        mode,
        path,
        index,
        closing,
        before: paths,
        background: !hit || hit.id !== selected?.id,
      };
      cursor.current = p;
      if (e.currentTarget.hasPointerCapture(e.pointerId) || e.isTrusted)
        (target ?? e.currentTarget).setPointerCapture(e.pointerId);
      paint();
      return true;
    },
    move,
    up(e) {
      const g = gesture.current;
      if (!g || g.id !== e.pointerId) return;
      move(e);
      gesture.current = null;
      if (g.closing) {
        draft.current!.paths[g.path].closed = true;
        finish();
      } else if (g.mode === "pencil") finish();
      else if (g.mode === "marquee") {
        const matrix = frame(),
          start = matrix.transformPoint(g.start),
          end = matrix.transformPoint(local(e));
        if (g.background && length(sub(start, end)) < 2 && !e.shiftKey) {
          reset();
          setEditing(false);
          setTool("Select");
          select(null);
          return;
        }
        paths.forEach((s, j) =>
          s.points.forEach((a, i) => {
            const p = matrix.transformPoint(a);
            if ((p.x - start.x) * (p.x - end.x) <= 0 && (p.y - start.y) * (p.y - end.y) <= 0)
              selection.current.add(id(j, i));
          }),
        );
      } else if (preview.current) {
        if (length(sub(local(e), g.start)) > 0) commit(preview.current);
        else if (g.mode === "point" && !e.shiftKey) selection.current = new Set([id(g.path, g.index)]);
        preview.current = null;
      }
      paint();
    },
    cancel(pointer) {
      if (gesture.current?.id === pointer) reset();
    },
    double(e, layer) {
      const key = (e.target as Element).closest<SVGElement>("[data-vpoint]")?.dataset.vpoint;
      if (editing && key) {
        selection.current = new Set([key]);
        const [s, i] = key.split("/").map(Number);
        togglePoint(paths[s], i);
        commit(paths);
      } else if (layer?.path && tool === "Select") {
        select(layer.id);
        setEditing(true, layer.id);
        selection.current.clear();
      }
    },
    key(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (draft.current) {
        if (e.key === "Enter" || e.key === "Escape") finish();
        else if (e.key === "Backspace") {
          const g = draft.current;
          g.paths[g.index].points.pop();
          if (!g.paths[g.index].points.length) reset();
          paint();
        } else return false;
      } else if (editing) {
        if (e.key === "Enter" || e.key === "Escape") {
          reset();
          setEditing(false);
          setTool("Select");
        } else if (e.key === "Backspace" || e.key === "Delete") {
          if (selection.current.size) {
            commit(
              paths
                .map((s, j) => ({
                  ...s,
                  points: s.points.filter((_, i) => !selection.current.has(id(j, i))),
                }))
                .filter((s) => s.points.length >= 2),
            );
            selection.current.clear();
          }
        } else if (e.key.startsWith("Arrow")) {
          const step = e.shiftKey ? 10 : 1,
            screenDelta = {
              x: e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0,
              y: e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0,
            };
          const m = frame();
          const delta = rotate(screenDelta, (-Math.atan2(m.b, m.a) * 180) / Math.PI);
          if (selection.current.size)
            commit(
              paths.map((s, j) => ({
                ...s,
                points: s.points.map((p, i) => (selection.current.has(id(j, i)) ? translate(p, delta) : p)),
              })),
              "vector-nudge:" + selected?.id + ":" + [...selection.current].join(","),
            );
        } else return false;
      } else if (e.key === "Enter" && selected?.path) {
        setTool("Select");
        setEditing(true);
      } else return false;
      e.preventDefault();
      return true;
    },
  }));
  const g = draft.current,
    matrix = svg.current ? frame() : new DOMMatrix(),
    active = g?.paths[g.index],
    last = active?.points.at(-1);
  const marquee =
    gesture.current?.mode === "marquee" && cursor.current
      ? { start: matrix.transformPoint(gesture.current.start), end: matrix.transformPoint(cursor.current) }
      : null;
  const penHover = g && !gesture.current && cursor.current && last;
  const close =
    penHover && active!.points.length > 1 && length(sub(active!.points[0], cursor.current!)) * z <= 8;
  return (
    <svg
      ref={svg}
      aria-label="Vector controls"
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
        overflow: "hidden",
      }}
    >
      <g transform={matrix.toString()} stroke={blue} fill="none" strokeWidth={1.5 / z}>
        {!!paths.length && <path d={serializePath(paths)} />}
        {penHover && (
          <path
            d={serializePath([
              {
                closed: false,
                points: [last!, close ? active!.points[0] : anchor(cursor.current!)],
              },
            ])}
          />
        )}
        {editing &&
          !g &&
          paths.map((s, j) =>
            s.points.map((p, i) => {
              const key = id(j, i),
                next = (i + 1) % s.points.length;
              const segment = s.closed || i + 1 < s.points.length;
              return (
                segment && (
                  <path
                    key={key}
                    className="ce-vector-segment"
                    data-vseg={key}
                    d={serializePath([{ closed: false, points: [p, s.points[next]] }])}
                    stroke="transparent"
                    strokeWidth={10 / z}
                    pointerEvents="stroke"
                  />
                )
              );
            }),
          )}
        {!g?.pencil &&
          paths.map((s, j) =>
            s.points.map((p, i) => {
              const key = id(j, i),
                chosen = selection.current.has(key);
              return (
                <g key={key}>
                  {(["in", "out"] as const).map((side) => {
                    const k = i + (side === "in" ? -1 : 1),
                      n = s.closed ? (k + s.points.length) % s.points.length : k,
                      h = p[side];
                    if (!h || (!chosen && !g && !selection.current.has(id(j, n)))) return null;
                    return (
                      <g key={side}>
                        <line x1={p.x} y1={p.y} x2={h.x} y2={h.y} />
                        <circle
                          data-vpoint={key}
                          data-side={side}
                          cx={h.x}
                          cy={h.y}
                          r={3.5 / z}
                          fill="white"
                          pointerEvents="all"
                          cursor="move"
                        />
                      </g>
                    );
                  })}
                  <rect
                    data-vpoint={key}
                    className="ce-vector-anchor"
                    x={p.x - 3.5 / z}
                    y={p.y - 3.5 / z}
                    width={7 / z}
                    height={7 / z}
                    fill={chosen ? blue : "white"}
                    pointerEvents="all"
                    cursor="move"
                  />
                  {close && i === 0 && j === g?.index && <circle cx={p.x} cy={p.y} r={8 / z} />}
                </g>
              );
            }),
          )}
      </g>
      {marquee && (
        <rect
          x={Math.min(marquee.start.x, marquee.end.x)}
          y={Math.min(marquee.start.y, marquee.end.y)}
          width={Math.abs(marquee.end.x - marquee.start.x)}
          height={Math.abs(marquee.end.y - marquee.start.y)}
          stroke={blue}
          fill={blue}
          fillOpacity={0.12}
        />
      )}
    </svg>
  );
}
