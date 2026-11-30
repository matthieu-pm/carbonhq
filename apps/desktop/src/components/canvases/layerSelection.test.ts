import { expect, it } from "vitest";
import { newLayer, readDocument, type Document } from "./document";
import { pageLayers } from "./graphicsScene";
import { editLayers } from "./layerEdit";
import { selectionRoots, wrapLayers } from "./layerSelection";

it("wraps each sibling set in document order and keeps a selected descendant in its original subtree", () => {
  const frame = newLayer("Frame", "p", null, 30, 50);
  const inner = newLayer("Text", "p", frame.id, 10, 10);
  const other = newLayer("Frame", "p", null, 500, 40);
  const a = newLayer("Rectangle", "p", other.id, -10, 20);
  const b = newLayer("Rectangle", "p", other.id, 200, 60);
  const doc: Document = { version: 1, pages: [{ id: "p", name: "Page", background: "#fff" }], tokens: [], elements: [frame, inner, other, a, b] };
  const roots = selectionRoots([b, frame, a, inner], pageLayers(doc.elements, "p"));
  const boxes = new Map(roots.map(l => [l.id, { x: l.x, y: l.y, w: parseFloat(l.style.width), h: parseFloat(l.style.height) }]));
  const wrapped = wrapLayers(doc, roots, boxes, "Group");
  const result = readDocument(JSON.stringify(wrapped.doc));
  const [top, nested] = wrapped.ids;
  expect(result.elements.find(l => l.id === top)).toMatchObject({ group: true, parent: null, x: 30, y: 50, effects: [] });
  expect(result.elements.find(l => l.id === nested)).toMatchObject({ parent: other.id, x: -10, y: 20, style: { width: "330px", height: "120px" } });
  expect(result.elements.filter(l => l.parent === nested).map(l => [l.id, l.x, l.y])).toEqual([[a.id, 0, 0], [b.id, 210, 40]]);
  expect(result.elements.find(l => l.id === inner.id)).toEqual(inner);
});

it("resizes each selected vector's path without touching unselected layers", () => {
  const a = newLayer("Vector", "p", null, 0, 0);
  const b = newLayer("Vector", "p", null, 30, 20);
  const c = newLayer("Rectangle", "p", null, 60, 40);
  const doc: Document = { version: 1, pages: [], tokens: [], elements: [a, b, c] };
  const result = editLayers(doc, new Set([a.id, b.id]), l => ({ ...l, style: { ...l.style, width: "50px" } }));
  expect(result.elements.slice(0, 2).map(l => l.path!.width)).toEqual([50, 50]);
  expect(result.elements[2]).toBe(c);
});
