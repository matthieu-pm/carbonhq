import { describe, it, expect } from "vitest";
import { importSvg } from "./svgImport.js";
import { exportSvg } from "./svgExport.js";
import { newEffect, newLayer, readDocument } from "./model.js";
import icon from "./fixtures/svg/icon.svg?raw";
import scaled from "./fixtures/svg/icon-48.svg?raw";
import ai from "./fixtures/svg/illustrator.svg?raw";
import figma from "./fixtures/svg/figma.svg?raw";
import shapes from "./fixtures/svg/shapes.svg?raw";
import hostile from "./fixtures/svg/hostile.svg?raw";

const read = (s: string) => importSvg(s, { page: "page-1" });
describe("SVG transfer", () => {
  it.each([
    [icon, 1],
    [scaled, 1],
    [ai, 2],
    [figma, 1],
    [shapes, 7],
    [hostile, 1],
  ] as const)("round trips fixture %#", (markup, count) => {
    const { root, layers } = read(markup);
    expect(layers).toHaveLength(count + 1);
    const doc = readDocument(JSON.stringify({ version: 1, elements: layers }));
    const again = read(exportSvg(doc, root));
    const geometry = (ls: typeof layers) =>
      ls
        .slice(1)
        .map((l) => [
          l.x,
          l.y,
          l.path,
          l.style.opacity,
          l.effects.map((e) => [e.fields, e.stops?.map(({ at, color }) => ({ at, color }))]),
        ]);
    expect(geometry(again.layers)).toEqual(geometry(layers));
  });
  it("scales stroke width and flattens groups", () => {
    expect(read(scaled).layers[1]).toMatchObject({
      x: 8,
      y: 12,
      effects: [{ fields: { width: "4px", cap: "round", color: "#000000" } }],
    });
    expect(read(ai).layers[2]).toMatchObject({
      x: 54,
      y: 8,
      effects: [{ fields: { color: "#623795" } }],
    });
    expect(read(figma).dropped).toContain("clip-path");
    expect(read(figma).layers[1].path?.fillRule).toBe("evenodd");
  });
  it("ignores executable and external content and leaves custom entities inert", () => {
    expect(read(hostile).layers[1].name).toBe("&&b;");
    expect(read(hostile).dropped).toEqual(["text", "image"]);
  });
  it("maps viewport units, alignment, inherited gradients and symbol instances", () => {
    const { layers } = read(
      `<svg width="1in" height="48" viewBox="0 0 24 24"><defs><linearGradient id="a"><stop stop-color="blue"/></linearGradient><linearGradient id="b" href="#a"/><symbol id="s"><rect width="4" height="8" fill="url(#b)"/></symbol></defs><use href="#s" x="3"/></svg>`,
    );
    expect(layers[1]).toMatchObject({
      x: 30,
      path: { width: 8, height: 16 },
      effects: [{ fields: { type: "Linear", color: "#0000ff" } }],
    });
  });
  it("exports clipped frames, token colours, shadows, rounded rectangles and escaped multiline text", () => {
    const frame = newLayer("Frame", "page-1", null, 10, 12);
    const rect = newLayer("Rectangle", frame.page, frame.id, 2, 4);
    rect.style.borderRadius = "8px";
    rect.effects[0].fields.color = "@accent";
    rect.effects.push(newEffect("Shadow"));
    const text = newLayer("Text", frame.page, frame.id, 4, 6);
    text.text = "<one>\n&two";
    const doc = readDocument(
      JSON.stringify({
        version: 1,
        elements: [frame, rect, text],
        tokens: [{ id: "accent", name: "Accent", kind: "Color", value: "#123456" }],
      }),
    );
    const markup = exportSvg(doc, frame.id);
    for (const fragment of [
      "<clipPath",
      "<feDropShadow",
      'fill="#123456"',
      'rx="8"',
      "&lt;one&gt;",
      "&amp;two",
    ])
      expect(markup).toContain(fragment);
    expect(markup.match(/<tspan/g)).toHaveLength(2);
  });
  it("preserves child layers, text and fill opacity when exporting image fills", () => {
    const frame = newLayer("Frame", "page-1", null, 0, 0);
    const text = newLayer("Text", frame.page, frame.id, 4, 8);
    text.text = "Caption";
    for (const layer of [frame, text])
      Object.assign(layer.effects[0].fields, { type: "Image", image: "data:image/png;base64,AA==", opacity: "40%" });
    frame.style.borderRadius = "12px";
    const markup = exportSvg(readDocument(JSON.stringify({ version: 1, elements: [frame, text] })), frame.id);
    expect(markup.match(/<pattern /g)).toHaveLength(2);
    expect(markup).toContain('fill-opacity="40%"');
    expect(markup).toContain('rx="12"');
    expect(markup).toContain("<clipPath");
    expect(markup).toContain("Caption</tspan>");
  });
  it("inherits and overrides paint, multiplies group opacity and scales nested SVG coordinates", () => {
    const { layers } = read(`<svg width="40" height="40"><g opacity=".5" stroke="red" stroke-dasharray="2,4">
      <svg x="4" y="5" viewBox="0 0 10 10" width="20" height="20">
      <path stroke="inherit" stroke-opacity=".5" opacity=".5" style="fill: none" d="M0 0h3"/>
      <path display="none" d="M0 0h10"/></svg></g></svg>`);
    expect(layers).toHaveLength(2);
    expect(layers[1]).toMatchObject({
      x: 4,
      y: 5,
      style: { opacity: "25%" },
      path: { width: 6 },
      effects: [{ kind: "Stroke", fields: { color: "#ff000080", dash: "4 8", width: "2px" } }],
    });
  });
  it("bounds nesting, instances and input bytes", () => {
    expect(() => read("<svg>" + "<g>".repeat(65) + "</g>".repeat(65) + "</svg>")).toThrow(/64/);
    expect(() => read("<svg>" + "<path d='M0 0'/>".repeat(5001) + "</svg>")).toThrow(/5 000/);
    expect(() => read("é".repeat(3 << 20))).toThrow(/5 MB/);
  });
});
