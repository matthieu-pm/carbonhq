import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { fileSrc, invoke, LOCAL } from "@/lib/transport";
import type { FileBody } from "@/types/events";
import type { CanvasSession } from "./useCanvasDocument";
import type { CanvasCamera } from "./canvasCamera";
import type { Layer, Document } from "./document";
import { importSvg } from "./svgImport.js";
import { measureExport } from "./measureExport";
import { exportSvg } from "./svgExport.js";
import { checkMediaBytes, importMedia, mediaExtensions, mediaType } from "./mediaImport";

type DropPoint = { x: number; y: number; board: Element };

const isNative = () => "__TAURI_INTERNALS__" in window && !document.documentElement.hasAttribute("data-demo");
async function readMedia(path: string) {
  const name = path.split(/[\\/]/).at(-1)!;
  const body = await invoke<FileBody>("read_file", { path }, LOCAL);
  if (body.kind === "text") return new File([body.text], name);
  const response = await fetch(body.kind === "video" ? fileSrc(body.path) : body.dataUrl);
  if (!response.ok) throw Error("Could not read " + name + ".");
  checkMediaBytes(Number(response.headers.get("content-length")));
  return new File([await response.blob()], name);
}
export function useSvgTransfer(
  root: RefObject<HTMLElement | null>,
  session: CanvasSession,
  doc: Document | null | undefined,
  page: string | undefined,
  selected: Layer | undefined,
  camera: CanvasCamera,
  tool: string,
  select: (id: string) => void,
) {
  const [notice, setNotice] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const context = useMemo(() => ({ session, page, selectedId: selected?.id, tool }), [session, page, selected?.id, tool]);
  const active = useRef<typeof context | null>(null);
  useLayoutEffect(() => {
    active.current = context;
    return () => { active.current = null; };
  }, [context]);
  const fail = (e: unknown) => setNotice(String(e));
  async function insert(sources: (string | File)[], point?: DropPoint) {
    const board = (point?.board ?? root.current?.querySelector(".ce-board"))?.getBoundingClientRect();
    if (!page || !board || !sources.length) return;
    const view = camera.latest(),
      parent = !point && selected?.kind === "Frame" ? selected : undefined;
    const parentElement =
      parent && root.current?.querySelector<HTMLElement>(`[data-layer="${CSS.escape(parent.id)}"]`);
    checkMediaBytes(sources.reduce((total, source) => total +
      (typeof source === "string" || mediaType(source.name, source.type) === "image/svg+xml" ? 0 : source.size), 0));
    const batch = await Promise.all(sources.map(source => typeof source === "string"
      ? importSvg(source, { page, parent: parent?.id })
      : importMedia(source, page, parent?.id ?? null)));
    batch.forEach((data, i) => {
      const frame = data.layers[0];
      if (frame.kind === "Video" || frame.effects.some(e => e.fields.type === "Image")) {
        const width = parseFloat(frame.style.width), height = parseFloat(frame.style.height);
        const availableW = parent ? parentElement?.clientWidth || parseFloat(parent.style.width) : board.width / view.zoom;
        const availableH = parent ? parentElement?.clientHeight || parseFloat(parent.style.height) : board.height / view.zoom;
        const scale = Math.min(1, availableW / width, availableH / height) || 1;
        frame.style.width = Math.max(1, Math.round(width * scale)) + "px";
        frame.style.height = Math.max(1, Math.round(height * scale)) + "px";
      }
      for (const [axis, size, start] of [
        ["x", "width", "left"],
        ["y", "height", "top"],
      ] as const) {
        frame[axis] = point
          ? (point[axis] - board[start] - view[axis]) / view.zoom
          : (parent
              ? (parseFloat(parentElement ? getComputedStyle(parentElement)[size] : parent.style[size]) ||
                  0) / 2
              : (board[size] / 2 - view[axis]) / view.zoom) -
            parseFloat(frame.style[size]) / 2;
        frame[axis] += i * 16;
      }
    });
    await session.importLayers(page, parent?.id ?? null, batch.flatMap(b => b.layers));
    if (active.current !== context) return;
    select(batch[batch.length - 1].root);
    const names: Record<string, string> = {
      "clip-path": "clipping paths",
      clipPath: "clipping paths",
      text: "text",
      image: "images",
    };
    const dropped = [...new Set(batch.flatMap((b) => b.dropped.map((k) => names[k] ?? k)))];
    const count = batch.reduce((n, b) => n + b.layers.length - 1, 0);
    setNotice(
      dropped.length
        ? `Imported ${count} ${count === 1 ? "shape" : "shapes"}. Skipped ${dropped.join(", ")}.`
        : "",
    );
  }
  async function pick() {
    if (!isNative()) {
      input.current?.click();
      return;
    }
    const paths = await open({
      multiple: true,
      filters: [{ name: "Images, videos and SVGs", extensions: mediaExtensions }],
    });
    if (paths) await insert(await Promise.all(paths.map(readMedia)));
  }
  async function output(save: boolean) {
    if (!doc || !selected) return;
    const board = root.current?.querySelector<HTMLElement>(".ce-board");
    const markup = exportSvg(doc, selected.id, board ? measureExport(doc, selected, board) : undefined);
    if (!save) {
      await navigator.clipboard.writeText(markup);
      setNotice("Copied as SVG.");
      return;
    }
    if (isNative()) {
      await invoke("save_svg_file", { title: selected.name, markup }, LOCAL);
      return;
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml" }));
    link.download = selected.name + ".svg";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  const latest = useRef(insert);
  latest.current = insert;
  useEffect(() => {
    if (!isNative()) return;
    const subscription = getCurrentWebview().onDragDropEvent(async ({ payload }) => {
      if (payload.type !== "drop") return;
      const x = payload.position.x / devicePixelRatio,
        y = payload.position.y / devicePixelRatio;
      const board = document.elementFromPoint(x, y)?.closest(".ce-board");
      if (!board || !root.current?.contains(board)) return;
      try {
        await latest.current(await Promise.all(payload.paths.filter(p => mediaType(p)).map(readMedia)), {
          board, x, y,
        });
      } catch (e) {
        fail(e);
      }
    });
    return () => {
      void subscription.then((off) => off());
    };
  }, [root]);
  return {
    notice,
    input,
    files: (list: File[]) => void insert(list).catch(fail),
    pick: () => void pick().catch(fail),
    copy: () => void output(false).catch(fail),
    save: () => void output(true).catch(fail),
    events: {
      onPaste: (e: React.ClipboardEvent) => {
        const target = e.target as HTMLElement;
        if (
          target.closest("input,textarea,[contenteditable=true],.ce-composer") ||
          !(target === root.current || target.closest('.ce-board,nav[aria-label="Layers"]'))
        )
          return;
        const data = e.clipboardData,
          media = Array.from(data.files).filter(f => mediaType(f.name, f.type));
        if (media.length) {
          e.preventDefault();
          void insert(media).catch(fail);
          return;
        }
        const source =
          data.getData("image/svg+xml") ||
          ["text/plain", "text/html"]
            .map((type) => data.getData(type))
            .find((s) => /^\s*(?:<\?xml[\s\S]*?\?>\s*)?<svg(?:\s|\/?>)/i.test(s));
        if (source) {
          e.preventDefault();
          void insert([source]).catch(fail);
        }
      },
      onDragOver: (e: React.DragEvent) => {
        if ((e.target as HTMLElement).closest(".ce-board") && e.dataTransfer.types.includes("Files"))
          e.preventDefault();
      },
      onDrop: (e: React.DragEvent) => {
        const board = (e.target as Element).closest(".ce-board");
        if (!board || !e.dataTransfer.files.length) return;
        e.preventDefault();
        void insert(Array.from(e.dataTransfer.files), {
          board, x: e.clientX,
          y: e.clientY,
        }).catch(fail);
      },
    },
  };
}
