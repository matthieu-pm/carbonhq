import { drawMarkup, type Snapshot } from "../CanvasMarkup";

/** What a video shows now: its current frame once one is decoded, its poster before. */
function still(video: HTMLVideoElement | undefined) {
  if (!video) return;
  if (video.readyState >= 2 && video.videoWidth) {
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    return canvas.toDataURL("image/png");
  }
  return video.poster || undefined;
}

export const captureBoard: Snapshot = async (board, view, page, rect, pin) => {
  // Freeze the layers before loading the renderer. The reader can change pages while it renders.
  const source = board.querySelector<HTMLElement>(".cs-world .cs-layers") ?? board.querySelector<HTMLElement>(".cs-world");
  if (!source) throw Error("Open the canvas before taking a screenshot.");
  const world = source.cloneNode(false) as HTMLElement;
  for (const layer of source.children) {
    if (!layer.hasAttribute("data-layer")) continue;
    const copy = layer.cloneNode(true) as HTMLElement;
    // A cloned video has no frame loaded, so the renderer would draw it empty.
    const live = layer.querySelectorAll("video");
    copy.querySelectorAll("video").forEach((video, i) => {
      const src = still(live[i]);
      if (!src) return;
      const image = document.createElement("img");
      image.src = src;
      image.style.cssText = "display:block;width:100%;height:100%;object-fit:contain";
      video.replaceWith(image);
    });
    world.append(copy);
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
