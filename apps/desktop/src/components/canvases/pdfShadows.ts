// Chromium prints a blurred box-shadow as a fill seen through a luminosity soft mask, and PDFKit
// (Preview, Quick Look) drops most of that mask: the fill shows as a grey box. A blurred element
// prints as an image carrying its own alpha, which PDFKit keeps, so a PDF redraws each blurred
// outer shadow as a blurred element behind its layer. Text and shapes stay vector.

export type Shadow = { color: string; x: number; y: number; blur: number; spread: number; inset: boolean };
type Corner = [number, number];

const pattern = /^(.+?)\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px(\s+inset)?$/;

/** Parses a computed `box-shadow` list, which Chromium writes as color, four lengths, then `inset`. */
export function parseShadows(value: string): (Shadow | string)[] {
  if (!value || value === "none") return [];
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "(") depth++;
    else if (value[i] === ")") depth--;
    else if (value[i] === "," && !depth) { parts.push(value.slice(start, i).trim()); start = i + 1; }
  }
  parts.push(value.slice(start).trim());
  return parts.map(part => {
    const m = pattern.exec(part);
    return m ? { color: m[1], x: +m[2], y: +m[3], blur: +m[4], spread: +m[5], inset: !!m[6] } : part;
  });
}

function shadowCss({ color, x, y, blur, spread, inset }: Shadow) {
  return `${color} ${x}px ${y}px ${blur}px ${spread}px${inset ? " inset" : ""}`;
}

/** Resolves a computed corner radius against the box, then shrinks all four as CSS does when they overlap. */
export function cornerRadii(values: string[], width: number, height: number): Corner[] {
  const corners = values.map(value => {
    const [h, v = h] = value.split(/\s+/);
    const px = (s: string, side: number) => (s.endsWith("%") ? (parseFloat(s) / 100) * side : parseFloat(s) || 0);
    return [px(h, width), px(v, height)] as Corner;
  });
  const [tl, tr, br, bl] = corners;
  const fit = Math.min(1, ...[[width, tl[0] + tr[0]], [width, bl[0] + br[0]], [height, tl[1] + bl[1]], [height, tr[1] + br[1]]]
    .filter(([, sum]) => sum > 0).map(([side, sum]) => side / sum));
  return corners.map(([h, v]) => [h * fit, v * fit]);
}

function roundedRect(x: number, y: number, w: number, h: number, [tl, tr, br, bl]: Corner[]) {
  return `M${x + tl[0]} ${y}H${x + w - tr[0]}A${tr[0]} ${tr[1]} 0 0 1 ${x + w} ${y + tr[1]}` +
    `V${y + h - br[1]}A${br[0]} ${br[1]} 0 0 1 ${x + w - br[0]} ${y + h}` +
    `H${x + bl[0]}A${bl[0]} ${bl[1]} 0 0 1 ${x} ${y + h - bl[1]}` +
    `V${y + tl[1]}A${tl[0]} ${tl[1]} 0 0 1 ${x + tl[0]} ${y}Z`;
}

function transformed(style: CSSStyleDeclaration) {
  return style.transform !== "none" || style.rotate !== "none" || style.scale !== "none" || style.translate !== "none";
}

/** Replaces every blurred outer box-shadow under `root` with a blurred element painted just behind its layer. */
export function redrawShadows(root: HTMLElement) {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-layer]"))) {
    const parent = el.parentElement;
    const style = getComputedStyle(el);
    const shadows = parseShadows(style.boxShadow);
    const blurred = shadows.filter((s): s is Shadow => typeof s !== "string" && !s.inset && s.blur > 0);
    if (!parent || !blurred.length) continue;
    const width = parseFloat(style.width), height = parseFloat(style.height);
    // Measured from layout so a fractional position survives; a transform in the chain makes the
    // rectangles disagree with layout, so that case falls back to whole-pixel offsets.
    let left = el.offsetLeft, top = el.offsetTop;
    let chain = false;
    for (let node: HTMLElement | null = el; node && node !== root; node = node.parentElement)
      if (transformed(getComputedStyle(node))) chain = true;
    if (!chain) {
      const box = el.getBoundingClientRect(), outer = parent.getBoundingClientRect();
      left = box.left - outer.left - parent.clientLeft;
      top = box.top - outer.top - parent.clientTop;
    }
    const radii = cornerRadii(
      [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius],
      width, height);
    const [ox, oy] = style.transformOrigin.split(/\s+/).map(parseFloat);
    el.style.boxShadow = shadows.filter(s => !blurred.includes(s as Shadow))
      .map(s => (typeof s === "string" ? s : shadowCss(s))).join(", ") || "none";
    // CSS paints the first shadow on top, and each one inserted before the layer paints above the last.
    for (const shadow of [...blurred].reverse()) {
      const { color, x, y, blur, spread } = shadow;
      const w = Math.max(0, width + 2 * spread), h = Math.max(0, height + 2 * spread);
      const grown = radii.map(([rh, rv]) => [rh > 0 ? Math.max(0, rh + spread) : 0, rv > 0 ? Math.max(0, rv + spread) : 0] as Corner);
      // An outer shadow never shows inside its layer's border box, even where the layer is see-through.
      const reach = 2 * blur + Math.abs(spread) + Math.abs(x) + Math.abs(y);
      const hole = roundedRect(spread - x, spread - y, width, height, radii);
      const clip = `M${-reach} ${-reach}H${w + reach}V${h + reach}H${-reach}Z${hole}`;
      const div = document.createElement("div");
      Object.assign(div.style, {
        position: "absolute", left: left - spread + "px", top: top - spread + "px", width: w + "px", height: h + "px",
        boxSizing: "border-box", margin: "0", pointerEvents: "none", background: color,
        borderRadius: grown.map(([rh]) => rh + "px").join(" ") + " / " + grown.map(([, rv]) => rv + "px").join(" "),
        filter: `blur(${blur / 2}px)`, clipPath: `path(evenodd, "${clip}")`,
        transformOrigin: `${ox + spread}px ${oy + spread}px`,
        rotate: style.rotate, scale: style.scale, translate: style.translate,
        transform: `${style.transform === "none" ? "" : style.transform} translate(${x}px, ${y}px)`,
        opacity: style.opacity, mixBlendMode: style.mixBlendMode, visibility: style.visibility,
      });
      el.before(div);
    }
  }
}
