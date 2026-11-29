import { useEffect, useRef, useState, type RefObject } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { invoke, LOCAL } from "@/lib/transport";
import type { FileBody } from "@/types/events";
import type { CanvasSession } from "./useCanvasDocument";
import type { CanvasCamera } from "./canvasCamera";
import type { Layer, Document } from "./document";
import { importSvg } from "./svgImport.js";
import { measureExport } from "./measureExport";
import { exportSvg } from "./svgExport.js";

const isNative = () => "__TAURI_INTERNALS__" in window && !document.documentElement.hasAttribute("data-demo");
async function readSvg(path: string) {
  const body = await invoke<FileBody>("read_file", { path }, LOCAL);
  if (body.kind === "text") return body.text;
  if (body.kind === "image" && body.dataUrl.startsWith("data:image/svg+xml;base64,")) {
    return new TextDecoder().decode(
      Uint8Array.from(atob(body.dataUrl.split(",")[1]), (c) => c.charCodeAt(0)),
    );
  }
  throw Error("Choose an SVG file.");
}
export function useSvgTransfer(
  root: RefObject<HTMLElement | null>,
  session: CanvasSession,
  doc: Document | null | undefined,
  page: string | undefined,
  selected: Layer | undefined,
  camera: CanvasCamera,
  select: (id: string) => void,
) {
  const [notice, setNotice] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const fail = (e: unknown) => setNotice(String(e));
  function insert(sources: string[], point?: { x: number; y: number }) {
    const board = root.current?.querySelector(".ce-board")?.getBoundingClientRect();
    if (!page || !board || !sources.length) return;
    const view = camera.latest(),
      parent = !point && selected?.kind === "Frame" ? selected : undefined;
    const parentElement =
      parent && root.current?.querySelector<HTMLElement>(`[data-layer="${CSS.escape(parent.id)}"]`);
    const batch = sources.map((source, i) => {
      const data = importSvg(source, { page, parent: parent?.id });
      const frame = data.layers[0];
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
      return data;
    });
    session.change((d) => ({
      ...d,
      elements: [...d.elements, ...batch.flatMap((b) => b.layers)],
    }));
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
  async function files(list: File[], point?: { x: number; y: number }) {
    const svg = list.filter((f) => /\.svg$/i.test(f.name) || f.type === "image/svg+xml");
    if (svg.some((f) => f.size > 5 << 20)) throw Error("SVG exceeds 5 MB.");
    insert(await Promise.all(svg.map((f) => f.text())), point);
  }
  async function pick() {
    if (!isNative()) {
      input.current?.click();
      return;
    }
    const paths = await open({
      multiple: true,
      filters: [{ name: "SVG", extensions: ["svg"] }],
    });
    if (paths) insert(await Promise.all(paths.map(readSvg)));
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
        latest.current(await Promise.all(payload.paths.filter((p) => /\.svg$/i.test(p)).map(readSvg)), {
          x,
          y,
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
    files: (list: File[]) => void files(list).catch(fail),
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
          svg = Array.from(data.files).filter((f) => f.type === "image/svg+xml" || /\.svg$/i.test(f.name));
        if (svg.length) {
          e.preventDefault();
          void files(svg).catch(fail);
          return;
        }
        const source =
          data.getData("image/svg+xml") ||
          ["text/plain", "text/html"]
            .map((type) => data.getData(type))
            .find((s) => /^\s*(?:<\?xml[\s\S]*?\?>\s*)?<svg(?:\s|\/?>)/i.test(s));
        if (source) {
          e.preventDefault();
          try {
            insert([source]);
          } catch (err) {
            fail(err);
          }
        }
      },
      onDragOver: (e: React.DragEvent) => {
        if ((e.target as HTMLElement).closest(".ce-board") && e.dataTransfer.types.includes("Files"))
          e.preventDefault();
      },
      onDrop: (e: React.DragEvent) => {
        if (!(e.target as HTMLElement).closest(".ce-board") || !e.dataTransfer.files.length) return;
        e.preventDefault();
        void files(Array.from(e.dataTransfer.files), {
          x: e.clientX,
          y: e.clientY,
        }).catch(fail);
      },
    },
  };
}
