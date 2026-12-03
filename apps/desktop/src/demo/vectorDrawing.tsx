import { useRef, useState, type MutableRefObject } from "react";
import { createRoot } from "react-dom/client";
import { CanvasEditor } from "@/components/canvases/sdk/CanvasEditor";
import type { CanvasSdkApi } from "@/components/canvases/sdk/parts";
import { newLayer } from "@/components/canvases/document";
import { openCanvasDocument } from "@/components/canvases/useCanvasDocument";
import { parsePath, type Point } from "@/components/canvases/vectorPath";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "./ThemeBar";
import "../App.css";

const file = { project: "/demo", folder: "", name: "Vector drawing" };
function shape(x: number, y: number, d: string, w: number, h: number, color: string) {
  const layer = newLayer("Vector", "page-1", null, x, y);
  layer.path = { d, width: w, height: h, fillRule: "nonzero" };
  Object.assign(layer.style, { width: w + "px", height: h + "px" });
  layer.effects[0].fields.color = color;
  return layer;
}
const rotated = shape(50, 150, "M0 0 L96 0 L96 64 L0 64 Z", 96, 64, "#9c8af2");
rotated.style.rotate = "30deg";
const seed = [rotated, shape(200, 155, "M0 52 C0 26 52 26 52 0 L52 52 Z", 52, 52, "#72b9a1")];
const initial = {
  version: 1,
  pages: [{ id: "page-1", name: "Page 1", background: "#292929" }],
  elements: seed,
  tokens: [],
};
let saved = JSON.stringify(initial);
Object.assign(window, {
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
  __TAURI_INTERNALS__: {
    transformCallback: () => 1,
    invoke: async (outer: string, args: Record<string, unknown>) => {
      const cmd = outer === "server_invoke" ? args.cmd : outer;
      if (cmd === "read_canvas_document") return saved;
      if (cmd === "save_canvas_document")
        saved = String(((args.args ?? args) as Record<string, unknown>).content);
      return cmd === "list_servers" ? [] : null;
    },
  },
});
const session = openCanvasDocument(file);
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 25));
async function run(report: (line: string) => void, api: CanvasSdkApi) {
  // At 100% from the board's corner, canvas units are board pixels.
  api.viewport.setViewport({ x: 0, y: 0, zoom: 1 });
  await tick();
  const board = document.querySelector<HTMLElement>(".cs-board")!;
  const rect = board.getBoundingClientRect();
  const xy = (x: number, y: number) => ({ x: rect.left + x, y: rect.top + y });
  const key = async (key: string) => {
    board.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    await tick();
  };
  await key("Escape");
  session.change((d) => ({ ...d, elements: seed }));
  await tick();
  // The board listens for mouse events beside pointer ones, so each press sends both.
  const pointer = (type: string, p: Point, target: Element = board) => {
    for (const kind of [type, type.replace("pointer", "mouse")]) {
      const Kind = kind.startsWith("pointer") ? PointerEvent : MouseEvent;
      target.dispatchEvent(new Kind(kind, {
        pointerId: 55, pointerType: "mouse", isPrimary: true, button: 0, buttons: kind.endsWith("up") ? 0 : 1,
        clientX: p.x, clientY: p.y, bubbles: true, cancelable: true, composed: true,
      }));
    }
  };
  const drag = async (a: Point, b = a, target: Element = board) => {
    pointer("pointerdown", a, target);
    await tick();
    pointer("pointermove", b, target);
    pointer("pointerup", b, target);
    target.dispatchEvent(new MouseEvent("click", { clientX: b.x, clientY: b.y, bubbles: true, cancelable: true }));
    await tick();
  };
  const shapeAtEnd = () => session.get().doc!.elements.at(-1)!;
  const check = (ok: boolean, title: string) => {
    report((ok ? "PASS " : "FAIL ") + title);
    if (!ok) throw Error(title);
  };
  await key("p");
  await drag(xy(22, 52));
  await drag(xy(55, 25), xy(68, 25));
  await drag(xy(98, 52), xy(98, 65));
  await drag(xy(50, 87));
  await drag(xy(22, 52));
  let path = parsePath(shapeAtEnd().path!.d)[0];
  check(
    path.closed && path.points.length === 4 && path.points[1].out !== null && path.points[2].in !== null,
    "Closed Pen · four points, two curves",
  );
  await key("p");
  await drag(xy(125, 50));
  await drag(xy(172, 90));
  await key("Enter");
  path = parsePath(shapeAtEnd().path!.d)[0];
  check(
    !path.closed && path.points.length === 2 && !shapeAtEnd().effects.some((e) => e.kind === "Fill"),
    "Open Pen · Enter",
  );
  const openId = shapeAtEnd().id,
    originalD = shapeAtEnd().path!.d;
  await key("Enter");
  await key("p");
  const endpoint = document.querySelector<SVGRectElement>('rect[data-vpoint="0/1"]')!;
  const r = endpoint.getBoundingClientRect(),
    endPoint = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  await drag(endPoint, endPoint, endpoint);
  await drag(xy(182, 62));
  await key("Enter");
  check(
    shapeAtEnd().id === openId && parsePath(shapeAtEnd().path!.d)[0].points.length === 3,
    "Continue open endpoint",
  );
  board.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true }));
  await tick();
  check(shapeAtEnd().id === openId && shapeAtEnd().path!.d === originalD, "Undo continuation in one step");
  board.dispatchEvent(new KeyboardEvent("keydown", { key: "P", shiftKey: true, bubbles: true }));
  await tick();
  for (let i = 0; i <= 40; i++) {
    const a = (i * Math.PI) / 20;
    pointer(i ? "pointermove" : "pointerdown", xy(220 + 22 * Math.cos(a), 65 + 22 * Math.sin(a)));
  }
  pointer("pointerup", xy(242, 65));
  await tick();
  path = parsePath(shapeAtEnd().path!.d)[0];
  check(
    path.closed &&
      path.points.some((p) => p.out !== null) &&
      shapeAtEnd().effects.some((e) => e.fields.width === "2px"),
    "Pencil · closed fitted curve",
  );
  const layer = () => session.get().doc!.elements.find((l) => l.id === rotated.id)!;
  const pts = () => parsePath(layer().path!.d)[0].points;
  const screen = (p: Point) =>
    new DOMPoint(p.x, p.y).matrixTransform(
      document.querySelector<SVGSVGElement>(`[data-layer="${rotated.id}"] svg`)!.getScreenCTM()!,
    );
  const elem = (selector: string) => document.querySelector<SVGGraphicsElement>(selector)!;
  const at = (i: number) => elem(`rect[data-vpoint="0/${i}"]`);
  const dbl = async (target: Element, p: Point) => {
    target.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: p.x, clientY: p.y }));
    await tick();
  };
  const center = screen({ x: 48, y: 32 });
  const painted = elem(`[data-layer="${rotated.id}"] path`);
  await dbl(painted, center);
  const fixed = screen(pts()[2]),
    start = screen(pts()[0]);
  await drag(start, { x: start.x - 15, y: start.y - 8 }, at(0));
  const moved = screen(pts()[0]),
    end = screen(pts()[2]);
  check(
    Math.hypot(end.x - fixed.x, end.y - fixed.y) < 0.1 &&
      Math.hypot(moved.x - start.x + 15, moved.y - start.y + 8) < 0.1,
    "Rotated drag · untouched anchor stays fixed",
  );
  await dbl(at(0), moved);
  check(!!pts()[0].out, "Corner to smooth");
  const h = screen(pts()[0].out!);
  await drag(h, { x: h.x + 6, y: h.y + 5 }, elem('[data-vpoint="0/0"][data-side="out"]'));
  const after = screen(pts()[0].out!);
  check(Math.hypot(after.x - h.x - 6, after.y - h.y - 5) < 0.1, "Handle drag");
  const segment = elem('[data-vseg="0/1"]') as SVGPathElement;
  const mid = screen(segment.getPointAtLength(segment.getTotalLength() / 2));
  await drag(mid, mid, segment);
  check(pts().length === 5, "Insert on segment");
  await key("Backspace");
  check(pts().length === 4, "Delete point");
  await dbl(at(0), screen(pts()[0]));
  check(!pts()[0].out, "Smooth to corner");
}
function Demo() {
  const [lines, setLines] = useState<string[]>([]),
    [busy, setBusy] = useState(false);
  const api = useRef<CanvasSdkApi | null>(null) as MutableRefObject<CanvasSdkApi | null>;
  return (
    <TooltipProvider>
      <div className="app-shell flex h-screen flex-col bg-background">
        <div className="flex items-center gap-4 p-2">
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setLines([]);
              try {
                await run((s) => setLines((l) => [...l, s]), api.current!);
              } catch (e) {
                setLines((l) => [...l, String(e)]);
              } finally {
                setBusy(false);
              }
            }}
          >
            Run drawing check
          </button>
          <div className="[&>div]:static [&>div]:flex-row [&>div]:items-center">
            <DemoThemeBar />
          </div>
        </div>
        <div className="min-h-0 flex flex-1">
          <CanvasEditor rememberView={false} apiRef={api} file={file} projects={[]} collapsed controlsOpen={false} />
        </div>
        <output className="flex flex-wrap gap-x-4 p-2 text-xs">
          {lines.map((l, i) => (
            <span key={i}>{l}</span>
          ))}
        </output>
      </div>
    </TooltipProvider>
  );
}
createRoot(document.getElementById("root")!).render(<Demo />);
