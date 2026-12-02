import { expect, it } from "vitest";
import { newLayer } from "./document";
import { pageLayers } from "./pageLayers";

const frame = newLayer("Frame", "p", null, 0, 0);
const child = newLayer("Rectangle", "p", frame.id, 10, 10);
const other = newLayer("Rectangle", "q", null, 0, 0);
const elements = [frame, child, other];

it("indexes one page's layers by id and by parent", () => {
  const tree = pageLayers(elements, "p");
  expect(tree.byId.get(child.id)).toBe(child);
  expect(tree.byId.get(other.id)).toBeUndefined();
  expect(tree.children.get(frame.id)).toEqual([child]);
  expect(pageLayers(elements, "p", tree)).toBe(tree);
});

it("updates one edited layer in place and rebuilds on a structural change", () => {
  const tree = pageLayers(elements, "p");
  const moved = { ...child, x: 40 };
  const next = pageLayers([frame, moved, other], "p", tree);
  expect(next.topology).toBe(tree.topology);
  expect(next.delta).toEqual({ from: tree.revision, before: child, after: moved });
  expect(next.byId.get(child.id)).toBe(moved);
  expect(next.children.get(frame.id)).toEqual([moved]);
  expect(tree.byId.get(child.id)).toBe(child);

  const offPage = pageLayers([frame, child, { ...other, x: 5 }], "p", tree);
  expect(offPage.delta).toBeUndefined();
  expect(offPage.byId).toBe(tree.byId);

  const reparented = pageLayers([frame, { ...child, parent: null }, other], "p", tree);
  expect(reparented.topology).not.toBe(tree.topology);
  expect(reparented.children.get(null)?.map((l) => l.id)).toEqual([frame.id, child.id]);
});
