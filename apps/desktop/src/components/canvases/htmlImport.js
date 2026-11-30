import { embeddedImage, localCssValue, newLayer, styleKeys } from "./model.js";
import { importSvg } from "./svgImport.js";

const typography = new Set(["fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "textAlign", "textTransform", "textDecoration"]);
const layout = new Set(["display", "gap", "padding", "flexDirection", "flexWrap", "alignItems", "justifyContent", "justifyItems", "gridTemplateColumns"]);

function tokenFor(value, tokens) {
  const variable = /^var\(\s*--([\w-]+)\s*\)$/.exec(value);
  if (!variable) return null;
  const matches = tokens.filter(t => t.name === variable[1] || t.name === "--" + variable[1]);
  if (matches.length !== 1) throw Error("Expected one canvas token named " + variable[1]);
  return matches[0];
}

const svgPaintStyles = new Set([
  "color", "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity",
  "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "opacity", "stop-color", "stop-opacity",
]);

const svgTags = new Set("svg g defs symbol use path line polygon polyline circle ellipse rect linearGradient radialGradient stop title desc".split(" "));
const svgAttrs = new Set(("id aria-label xmlns xmlns:xlink viewBox preserveAspectRatio width height transform x y x1 x2 y1 y2 " +
  "cx cy r rx ry points d href xlink:href gradientUnits gradientTransform offset").split(" "));

function prepareSvg(root) {
  for (const node of [root, ...root.querySelectorAll("*")]) {
    if (!svgTags.has(node.localName)) throw Error("Unsupported SVG element: " + node.localName);
    for (const declaration of (node.getAttribute("style") ?? "").split(";")) {
      if (!declaration.trim()) continue;
      const colon = declaration.indexOf(":");
      const key = declaration.slice(0, colon).trim().toLowerCase();
      const value = declaration.slice(colon + 1).trim();
      const dimension = node === root && (key === "width" || key === "height");
      if (colon < 1 || (!svgPaintStyles.has(key) && !dimension) || !CSS.supports(key, value))
        throw Error("Unsupported SVG style: " + declaration);
      if (dimension && !/^(?:0|(?:\d*\.)?\d+(?:px|pt|pc|in|cm|mm))$/i.test(value))
        throw Error("Use an absolute SVG dimension: " + declaration);
      node.setAttribute(key, value);
    }
    node.removeAttribute("style");
    for (const { name, value } of node.attributes) {
      if (!svgAttrs.has(name) && !svgPaintStyles.has(name))
        throw Error("Unsupported SVG attribute: " + name);
      if (value.includes("var(") && !["color", "fill", "stroke", "stop-color"].includes(name))
        throw Error("Unsupported SVG token on " + name);
    }
  }
}

function applyStyles(node, layer, textStyle, tokens) {
  for (const declaration of (node.getAttribute("style") ?? "").split(";")) {
    if (!declaration.trim()) continue;
    const colon = declaration.indexOf(":");
    const css = declaration.slice(0, colon).trim().toLowerCase();
    const key = css.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const literal = declaration.slice(colon + 1).trim();
    const token = tokenFor(literal, tokens);
    const cssValue = token?.value ?? literal;
    const value = token ? "@" + token.id : literal;
    if (colon < 1 || !localCssValue(cssValue) || !CSS.supports(css, cssValue))
      throw Error("Unsupported inline declaration: " + declaration);
    if ((key === "color" || typography.has(key)) && layer.kind === "Rectangle")
      throw Error("Text style on img: " + css);
    if (key === "color") textStyle.color = value;
    else if (typography.has(key)) textStyle[key] = value;
    else if (key === "background" || key === "backgroundColor") {
      if (layer.kind !== "Frame" || !CSS.supports("color", cssValue))
        throw Error("Only solid backgrounds on div are supported.");
      layer.effects[0].fields.color = value;
    } else {
      if (!styleKeys.has(key) || (layout.has(key) && layer.kind !== "Frame"))
        throw Error("Unsupported property on <" + node.localName + ">: " + css);
      if (key === "display" && !["flex", "grid", "inline-grid", "inline-flex"].includes(value))
        throw Error("Use flex or grid for frame display.");
      layer.style[key] = value;
    }
  }
}

export function importHtml(doc, { page, parent = null, markup }) {
  if (typeof markup !== "string" || markup.length > 512 * 1024) throw Error("Provide HTML of at most 512 KiB.");
  // Template contents stay inert, including image requests, until converted to native layers.
  const template = document.createElement("template");
  template.innerHTML = markup;
  const layers = [];
  function walk(node, owner, inherited, depth) {
    if (node.nodeType === 8 || (node.nodeType === 3 && !node.data.trim())) return;
    if (layers.length >= 2000 || depth > 48) throw Error("HTML exceeds the layer or nesting limit.");
    const tag = node.localName;
    if (tag === "svg") {
      prepareSvg(node);
      const svg = importSvg(node.outerHTML, { page, parent: owner }, (paint, opacity) => {
        const token = paint?.startsWith("@")
          ? doc.tokens.find(t => "@" + t.id === paint)
          : tokenFor(paint, doc.tokens);
        if (!token) return;
        if (token.kind !== "Color" || (opacity != null && Number(opacity) !== 1))
          throw Error("SVG token paint requires a Color token at full paint opacity.");
        return "@" + token.id;
      }, { color: inherited.color ?? "black" });
      if (svg.dropped.length) throw Error("Unsupported SVG content: " + svg.dropped.join(", "));
      layers.push(...svg.layers);
      return;
    }
    const kind = node.nodeType === 3 || ["span", "p"].includes(tag) ? "Text"
      : tag === "div" ? "Frame" : tag === "img" ? "Rectangle" : null;
    if (!kind) throw Error("Unsupported HTML element: <" + tag + ">");
    const layer = newLayer(kind, page, owner, 0, 0);
    layers.push(layer);
    const textStyle = { ...inherited };
    if (kind !== "Rectangle") Object.assign(layer.style, { width: "fit-content", height: "fit-content" });
    if (kind === "Frame") {
      Object.assign(layer.style, { display: "flex", flexDirection: "column", alignItems: "stretch" });
      layer.effects[0].fields.color = "transparent";
    }
    if (tag) {
      for (const attr of node.attributes) {
        if (!["style", "id", "aria-label"].includes(attr.name) && !(tag === "img" && ["alt", "src"].includes(attr.name)))
          throw Error("Unsupported attribute on <" + tag + ">: " + attr.name);
      }
      layer.name = node.getAttribute("aria-label") || node.id || node.getAttribute("alt") || layer.name;
      if (["flex", "inline-flex"].includes(node.style.display)) layer.style.flexDirection = "row";
      applyStyles(node, layer, textStyle, doc.tokens);
    }
    const { color, ...font } = textStyle;
    Object.assign(layer.style, font);
    if (kind === "Text") {
      if (node.childElementCount) throw Error("Nested markup in text requires separate text layers.");
      layer.text = node.textContent.replace(/[\t\n\r ]+/g, " ");
      if (color) layer.effects[0].fields.color = color;
    } else if (kind === "Rectangle") {
      const image = node.getAttribute("src") || "";
      if (!embeddedImage.test(image)) throw Error("img requires an embedded PNG, JPEG, GIF or WebP data URL.");
      Object.assign(layer.effects[0].fields, { type: "Image", image });
    } else {
      const childStyle = { color };
      for (const key of Object.keys(font)) childStyle[key] = "inherit";
      for (const child of node.childNodes) walk(child, layer.id, childStyle, depth + 1);
    }
  }
  const roots = [...template.content.childNodes].filter(node =>
    node.nodeType !== 8 && (node.nodeType !== 3 || node.data.trim()));
  if (roots.length !== 1) throw Error("Provide one HTML group per call. Wrap sibling elements in a div.");
  walk(roots[0], parent, {}, 0);
  if (!layers.length || layers.length > 2000) throw Error("Provide between 1 and 2,000 canvas layers.");
  doc.elements.push(...layers);
  return layers.map(l => l.id);
}
