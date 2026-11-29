import { useContext, useLayoutEffect, useRef, type RefObject } from "react";
import mountAsk, { type AskHit, type AskItem } from "@/lib/askOverlay.js";
import { appendAnnotations, type PendingAnnotation } from "@/hooks/useAnnotations";
import { CanvasCommentTarget } from "@/lib/canvasChat";
import { canvasPath, type CanvasFile } from "@/lib/canvasFile";
import { displayPath, invoke, LOCAL } from "@/lib/transport";
import type { Attachment } from "@/types/events";
import type { Tool } from "./CanvasBoard";
import { snapshot, type Capture } from "./CanvasMarkup";
import type { CanvasCamera } from "./canvasCamera";
import type { Page } from "./document";

type Batch = {
  items: Map<number, AskItem>;
  crops: Map<number, Promise<string | null>>;
  bar: { x: number; y: number } | null;
};

// An open canvas tab outlives its editor when the reader switches tabs.
const openBatches = new WeakMap<CanvasFile, Map<string, Batch>>();

function batchFor(file: CanvasFile, destination: string) {
  const batches = openBatches.get(file) ?? new Map<string, Batch>();
  openBatches.set(file, batches);
  const batch: Batch = batches.get(destination) ?? { items: new Map(), crops: new Map(), bar: null };
  batches.set(destination, batch);
  return batch;
}

export function CanvasAsk({ board, active, setTool, file, page, camera, capture, hit }: {
  board: RefObject<HTMLDivElement | null>;
  active: boolean;
  setTool: (tool: Tool) => void;
  file: CanvasFile;
  page: Page;
  camera: CanvasCamera;
  capture: Capture;
  hit: (x: number, y: number) => AskHit | null;
}) {
  const destination = useContext(CanvasCommentTarget)?.draftKey;
  const latest = useRef({ hit, capture, page });
  useLayoutEffect(() => { latest.current = { hit, capture, page }; });
  const path = displayPath(canvasPath(file));
  useLayoutEffect(() => {
    const root = board.current;
    if (!root || !active || !destination) return;
    const state = batchFor(file, destination);
    let leaving = false;
    const api = mountAsk({
      board: root,
      title: file.name + " / " + page.name,
      url: path + "#" + page.id,
      init: { items: [...state.items.values()], bar: state.bar },
      hit: (x, y) => latest.current.hit(x, y),
      toWorld: ({ x, y, width, height }) => {
        const v = camera.get();
        return { x: (x - v.x) / v.zoom, y: (y - v.y) / v.zoom,
          width: width === undefined ? undefined : width / v.zoom, height: height === undefined ? undefined : height / v.zoom };
      },
      toView: ({ x, y, width, height }) => {
        const v = camera.get();
        return { x: v.x + x * v.zoom, y: v.y + y * v.zoom,
          width: width === undefined ? undefined : width * v.zoom, height: height === undefined ? undefined : height * v.zoom };
      },
      onMessage: (msg) => {
        switch (msg.type) {
          case "shot": {
            const { rect } = msg;
            const x = Math.max(0, rect.x), y = Math.max(0, rect.y);
            const width = Math.min(root.clientWidth, rect.x + rect.width) - x;
            const height = Math.min(root.clientHeight, rect.y + rect.height) - y;
            const crop = snapshot(root, camera.get(), latest.current.page, latest.current.capture, { x, y, width, height })
              .catch(() => null);
            state.crops.set(msg.id, crop);
            break;
          }
          case "save": state.items.set(msg.item.id, msg.item); break;
          case "remove": state.items.delete(msg.id); state.crops.delete(msg.id); break;
          case "clear": state.items.clear(); state.crops.clear(); break;
          case "bar": state.bar = msg.at; break;
          case "send": {
            const marked = [...state.items.values()].map(async (item): Promise<PendingAnnotation> => {
              const png = await state.crops.get(item.id);
              const crop = png ? await invoke<Attachment>("canvas_snapshot", { png }, LOCAL).catch(() => null) : null;
              return { id: crypto.randomUUID(), note: item.note, url: item.url, title: item.title,
                target: item.target, rect: item.area, imagePath: crop?.path ?? null, crop };
            });
            void Promise.all(marked).then(items => appendAnnotations(destination, items));
            state.items.clear();
            state.crops.clear();
            setTool("Select");
            break;
          }
          case "close": if (!leaving) setTool("Select"); break;
        }
      },
    });
    const unsubscribe = camera.subscribe(api.render);
    const resize = new ResizeObserver(api.render);
    resize.observe(root);
    root.focus({ preventScroll: true });
    return () => {
      leaving = true;
      resize.disconnect();
      unsubscribe();
      api.close();
      for (const id of state.crops.keys()) if (!state.items.has(id)) state.crops.delete(id);
    };
  }, [active, board, destination, camera, path, file, page.id, page.name, setTool]);
  return null;
}
