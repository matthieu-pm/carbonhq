import { useCanvasWindowPart } from "@/lib/canvasWindow";
import { useContext, useRef, useState, useSyncExternalStore, type PointerEvent } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Bounds } from "./graphicsScene";
import type { AnnotationRect } from "@/types/events";
import { CanvasCommentTarget } from "@/lib/canvasChat";
import type { Tool } from "./CanvasBoard";
import { initialView, type CanvasCamera, type View } from "./canvasCamera";
import type { CanvasSession } from "./useCanvasDocument";
import { uid, type CommentPin, type InkPoint, type Page } from "./document";

const ink = "#168bf0";

export type Capture = (area: Bounds) => React.ReactNode;

export async function snapshot(board: HTMLElement, view: View, page: Page, capture: Capture, rect: AnnotationRect, pin?: CommentPin) {
  const { default: render } = await import("html2canvas-pro");
  const width = Math.max(1, Math.ceil(rect.width)), height = Math.max(1, Math.ceil(rect.height));
  const x = view.x - rect.x, y = view.y - rect.y;
  const background = await render(board, {
    onclone: (_, clone) => {
      const world = clone.querySelector<HTMLElement>(".ce-world");
      if (world) {
        world.style.transform = `translate(${x}px, ${y}px) scale(${view.zoom})`;
        const host = world.ownerDocument.createElement("div");
        const preview = createRoot(host);
        try {
          flushSync(() => preview.render(capture({ x: -x / view.zoom, y: -y / view.zoom,
            w: width / view.zoom, h: height / view.zoom })));
          world.replaceChildren(...Array.from(host.children, child => child.cloneNode(true)));
        } finally {
          preview.unmount();
        }
      }
    },
    width,
    height,
    scale: 1,
    logging: false,
    backgroundColor: null,
    ignoreElements: (el) => el.matches("carbon-annotate, .ce-markup, .ce-selection, .ce-frame-label, .ce-reference-label, [data-paint-start]"),
  });
  const image = document.createElement("canvas");
  image.width = background.width;
  image.height = background.height;
  const ctx = image.getContext("2d");
  if (!ctx) throw Error("Could not capture this part of the canvas.");
  ctx.drawImage(background, 0, 0);
  ctx.translate(x, y);
  ctx.scale(view.zoom, view.zoom);
  ctx.fillStyle = ctx.strokeStyle = ink;
  ctx.lineWidth = 3;
  ctx.lineCap = ctx.lineJoin = "round";
  for (const { points } of page.strokes ?? []) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const point of points) ctx.lineTo(...point);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(...points[0], 1.5, 0, 2 * Math.PI);
    ctx.fill();
  }
  if (pin) {
    ctx.beginPath();
    ctx.arc(pin.x, pin.y, 5 / view.zoom, 0, 2 * Math.PI);
    ctx.fill();
    ctx.strokeStyle = "white";
    ctx.lineWidth = 1.5 / view.zoom;
    ctx.stroke();
  }
  return image.toDataURL("image/png").split(",")[1];
}

export function CanvasMarkup({
  reference, capture,
  page,
  camera,
  tool,
  session,
}: {
  reference: boolean;
  capture: Capture;
  page: Page;
  camera: CanvasCamera;
  tool: Tool;
  session: CanvasSession;
}) {
  const target = useContext(CanvasCommentTarget);
  const overlay = useRef<HTMLDivElement>(null);
  const drawing = useRef<{ pointer: number; points: InkPoint[] } | null>(null);
  const [points, setPoints] = useState<InkPoint[]>([]);
  const [selection, setPin] = useState<string | null>(null);
  const locked = useRef(false);
  const pin = page.comments?.find(p => p.id === selection);
  const drawingTool = tool === "Markup";
  const hasMarkup = drawingTool || pin || page.strokes?.length || page.comments?.length;
  const view = useSyncExternalStore(camera.subscribe, hasMarkup ? camera.get : () => initialView);
  function position(e: { clientX: number; clientY: number }): InkPoint {
    const r = overlay.current!.getBoundingClientRect();
    return [(e.clientX - r.left - view.x) / view.zoom, (e.clientY - r.top - view.y) / view.zoom];
  }
  function down(e: PointerEvent<HTMLDivElement>) {
    if (!drawingTool || e.button !== 0 || !e.isPrimary) return;
    e.stopPropagation();
    if (locked.current) return;
    const point = position(e);
    setPin(null);
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = { pointer: e.pointerId, points: [point] };
    setPoints([point]);
  }
  function sample(e: PointerEvent) {
    const stroke = drawing.current;
    if (!stroke || stroke.pointer !== e.pointerId) return;
    for (const event of [...(e.nativeEvent.getCoalescedEvents?.() ?? []), e]) {
      const point = position(event);
      const last = stroke.points[stroke.points.length - 1];
      if (last[0] !== point[0] || last[1] !== point[1]) stroke.points.push(point);
    }
    return stroke.points;
  }
  function clear() {
    drawing.current = null;
    setPoints([]);
  }
  function up(e: PointerEvent) {
    const sampled = sample(e);
    if (!sampled) return;
    const stroke = { id: uid(), points: sampled };
    session.change((d) => ({
      ...d,
      pages: d.pages.map((p) => (p.id === page.id ? { ...p, strokes: [...(p.strokes ?? []), stroke] } : p)),
    }));
    clear();
  }
  useCanvasWindowPart("markup", async ({command}) => {
    if (command.group !== "comment") throw Error("Unknown comment action.");
    const pin = page.comments?.find(p => p.id === command.args.id);
    if (!pin || !target || !overlay.current) throw Error("Open the page containing this comment.");
    if (locked.current) throw Error("A comment is already being sent.");
    if (!pin.text.trim()) throw Error("Enter comment text before sending.");
    const board = overlay.current.parentElement!;
    const width = Math.min(800, board.clientWidth), height = Math.min(600, board.clientHeight);
    const rect = { x: view.x + pin.x * view.zoom - width / 2, y: view.y + pin.y * view.zoom - height / 2, width, height };
    locked.current = true;
    try {
      await target.send(
        pin.text.trim() + "\n\nPage: " + page.name + " (" + Math.round(pin.x) + ", " + Math.round(pin.y) + ")",
        () => snapshot(board, view, page, capture, rect, pin),
      );
    } finally {
      locked.current = false;
    }
  }, !reference);
  const left = (x: number) => view.x + view.zoom * x;
  const top = (y: number) => view.y + view.zoom * y;
  return (
    <div
      ref={overlay}
      className="ce-markup"
      data-drawing={drawingTool}
      onPointerDown={down}
      onPointerMove={(e) => {
        const sampled = sample(e);
        if (sampled) setPoints([...sampled]);
      }}
      onPointerUp={up}
      onPointerCancel={clear}
      onLostPointerCapture={clear}
    >
      <svg className="ce-ink" aria-hidden="true">
        <g
          transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}
          fill={ink}
          stroke={ink}
          strokeWidth={3}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {[...(page.strokes ?? []), ...(points.length ? [{ id: "drawing", points }] : [])].map((s) =>
            s.points.length === 1 ? (
              <circle key={s.id} cx={s.points[0][0]} cy={s.points[0][1]} r={1.5} stroke="none" />
            ) : (
              <polyline key={s.id} points={s.points.join(" ")} fill="none" />
            ),
          )}
        </g>
      </svg>
      {(page.comments ?? []).map((p, i) => (
        <button
          key={p.id}
          type="button"
          className="ce-comment-pin"
          aria-label={`Comment ${i + 1}: ${p.text || "New comment"}`}
          style={{ left: left(p.x), top: top(p.y) }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => {
            if (!locked.current) {
              setPin(pin?.id === p.id ? null : p.id);
            }
          }}
        >
          {i + 1}
        </button>
      ))}
      {pin && (
        <div
          className="ce-comment-box"
          aria-label="Canvas comment"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            left: `clamp(4px, ${left(pin.x) + 37}px, 100% - min(290px, 100% - 8px) - 4px)`,
            top: `clamp(4px, ${top(pin.y) - 31}px, 100% - 72px)`,
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setPin(null);
            }
          }}
        >
          <p>{pin.text}</p>
        </div>
      )}
    </div>
  );
}
