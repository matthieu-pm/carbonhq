import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { boardLayerStyle, usesFlow, type Document, type Layer } from "./document";
import { ReactFrame } from "./ReactFrame";
import { createFrameStatuses, FrameStatuses } from "./reactStatus";
import { VectorShape } from "./VectorShape";

type Selection = { id?: string; layers?: string[]; page?: string; format?: string; scale: number };

export async function prepare(doc: Document, board: HTMLElement, group: string, args: Selection) {
  const png = group === "screenshot" || args.format === "png";
  const scale = args.scale;
  if (!(scale > 0 && Number.isFinite(scale)) || (group === "screenshot" && ![1, 2].includes(scale))) throw Error("Invalid scale");
  const ids = args.page ? doc.elements.filter(l => !l.parent && l.page === args.page).map(l => l.id)
    : args.layers ?? [args.id];
  if (!ids.length || (png && ids.length !== 1)) throw Error("Choose one layer for PNG or at least one layer for PDF");
  const byId = new Map(doc.elements.map(l => [l.id, l]));
  const children = new Map<string, Layer[]>();
  for (const layer of doc.elements) {
    if (!layer.parent) continue;
    if (!children.has(layer.parent)) children.set(layer.parent, []);
    children.get(layer.parent)!.push(layer);
  }
  const sheet = document.createElement("style");
  sheet.textContent = ".ce-react-frame{display:block;border:0}.ce-react-frame[hidden]{display:none}*{-webkit-print-color-adjust:exact}";
  document.head.append(sheet);
  let width = 0, height = 0;
  for (const [index, id] of ids.entries()) {
    const selected = id && byId.get(id);
    if (!selected) throw Error("Unknown layer: " + id);
    let root = selected;
    while (root.parent) root = byId.get(root.parent)!;
    const page = document.createElement("section");
    const scene = board.cloneNode(false) as HTMLElement;
    page.append(scene);
    document.body.append(page);
    Object.assign(page.style, { position: "relative", overflow: "hidden", breakAfter: "page" });
    Object.assign(scene.style, { visibility: "hidden", position: "absolute" });
    const statuses = createFrameStatuses();
    const frames: string[] = [];
    let target: HTMLDivElement | null = null;
    function render(l: Layer, flow: boolean) {
      if (l.kind === "React") frames.push(l.id);
      return <div key={l.id} ref={el => { if (el && l.id === id) target = el; }}
        style={{ ...boardLayerStyle(l, doc.tokens, flow), visibility: l.id === id ? "visible" : undefined }}>
        {l.path ? <VectorShape layer={l} tokens={doc.tokens} zoom={1}/> : l.kind === "React" ?
          <ReactFrame layer={l} live={false} exit={() => {}}/> : l.video ?
          <video src={l.video} poster={l.poster} muted preload="auto" style={{width:"100%",height:"100%",objectFit:"contain"}}/> :
          l.kind === "Text" ? l.text : children.get(l.id)?.map(child => render(child, usesFlow(l)))}
      </div>;
    }
    flushSync(() => createRoot(scene).render(<FrameStatuses.Provider value={statuses}>{render(root, false)}</FrameStatuses.Provider>));
    const deadline = performance.now() + 10000;
    while (frames.some(key => statuses.get(key)?.state !== "running") ||
      Array.from(scene.querySelectorAll("video")).some(v => !v.poster && v.readyState < 2)) {
      const failure = frames.map(key => statuses.get(key)).find(s => s?.state === "failed");
      if (failure?.state === "failed") throw Error(failure.error);
      if (performance.now() > deadline) throw Error("Timed out rendering canvas media");
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    await new Promise(requestAnimationFrame);
    const rect = target!.getBoundingClientRect(), origin = page.getBoundingClientRect();
    width = Math.ceil(rect.width * scale);
    height = Math.ceil(rect.height * scale);
    if (!(width > 0 && height > 0 && width <= 16384 && height <= 16384 && width * height <= 64000000)) throw Error("Invalid export dimensions");
    Object.assign(scene.style, { transformOrigin: "0 0", transform: `scale(${scale}) translate(${origin.x-rect.x}px,${origin.y-rect.y}px)` });
    Object.assign(page.style, { width: width+"px", height: height+"px", page: "canvas"+index });
    sheet.sheet!.insertRule(`@page canvas${index} {size:${width}px ${height}px;margin:0}`);
  }
  board.remove();
  return { width, height };
}
