import { expect, it } from "vitest";
import { newLayer, readDocument } from "./model.js";
import { editText, segments, styleRange, validRuns } from "./textRuns.js";
import { exportSvg } from "./svgExport.js";
import { importSvg } from "./svgImport.js";

it("merges style properties across gaps and keeps UTF-16 boundaries", () => {
  const layer = newLayer("Text", "page-1", null, 0, 0);
  layer.text = "🌙 bright";
  expect(
    validRuns(layer.text, [{ start: 1, end: 3, style: { color: "red" } }]),
  ).toBe(false);
  layer.runs = styleRange(layer, 3, 9, { fontWeight: "700" });
  layer.runs = styleRange(layer, 0, 5, { color: "red" });
  expect(segments(layer).map((s) => [s.text, s.style])).toEqual([
    ["🌙 ", { color: "red" }],
    ["br", { fontWeight: "700", color: "red" }],
    ["ight", { fontWeight: "700" }],
  ]);
  expect(editText(layer, "a🌙 bright").runs?.[0].start).toBe(1);
});

it("round trips mixed SVG text, line breaks and a gradient", () => {
  const layer = newLayer("Text", "page-1", null, 0, 0);
  layer.text = "<A🌙\nB";
  layer.runs = styleRange(layer, 1, 4, {
    fontWeight: "700",
    backgroundImage: "linear-gradient(90deg, #112233, #445566)",
  });
  const doc = readDocument(JSON.stringify({ version: 1, elements: [layer] }));
  const imported = importSvg(exportSvg(doc, layer.id), { page: layer.page })
    .layers[1];
  expect(imported.text).toBe(layer.text);
  expect(imported.runs).toEqual(layer.runs);
});
