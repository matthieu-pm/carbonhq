import { drawMarkup, type Snapshot } from "../CanvasMarkup";

export const captureBoard: Snapshot = async (board, view, page, rect, pin) => {
  // Freeze the layers before loading the renderer. The reader can change pages while it renders.
  const source = board.querySelector<HTMLElement>(".cs-world");
  if (!source) throw Error("Open the canvas before taking a screenshot.");
  const world = source.cloneNode(false) as HTMLElement;
  for (const layer of source.children) {
    if (layer.hasAttribute("data-layer")) world.append(layer.cloneNode(true));
  }
  world.style.transform = `translate(${view.x - rect.x}px, ${view.y - rect.y}px) scale(${view.zoom})`;
  const width = Math.max(1, Math.ceil(rect.width)), height = Math.max(1, Math.ceil(rect.height));
  const style = getComputedStyle(board);
  const surface = document.createElement("div");
  Object.assign(surface.style, {
    position: "fixed", left: "-100000px", top: "0", width: width + "px", height: height + "px",
    overflow: "hidden", backgroundColor: style.backgroundColor, font: style.font, color: style.color,
  });
  surface.setAttribute("aria-hidden", "true");
  surface.inert = true;
  surface.append(world);
  document.body.append(surface);
  try {
    const { default: render } = await import("html2canvas-pro");
    const image = await render(surface, { width, height, scale: 1, logging: false, backgroundColor: null });
    return drawMarkup(image, view, page, rect, pin);
  } finally {
    surface.remove();
  }
};
