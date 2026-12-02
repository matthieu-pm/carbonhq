import { editedSlot } from "./layerEdit";
import { SceneMap } from "./sceneIndex";
import type { Layer } from "./document";

export type Bounds = { x: number; y: number; w: number; h: number };
export type PageLayers = {
  elements: Layer[];
  page: string | undefined;
  revision: object;
  topology: object;
  byId: SceneMap<string, Layer>;
  children: SceneMap<string | null, Layer[]>;
  delta?: { from: object; before: Layer; after: Layer };
};

export function pageLayers(elements: Layer[], page: string | undefined, previous?: PageLayers): PageLayers {
  if (previous && previous.page === page && previous.elements === elements) return previous;
  if (previous && previous.page === page && previous.elements.length === elements.length) {
    const hint = editedSlot(previous.elements, elements);
    let changed = hint ?? -1;
    if (hint === undefined) {
      for (let i = 0; i < elements.length; i++) {
        if (elements[i] === previous.elements[i]) continue;
        if (changed !== -1) {
          changed = -2;
          break;
        }
        changed = i;
      }
    }
    if (changed === -1) return { ...previous, elements, delta: undefined };
    if (changed >= 0) {
      const before = previous.elements[changed],
        after = elements[changed];
      if (before.id === after.id && before.page === after.page && before.parent === after.parent) {
        if (after.page !== page) return { ...previous, elements, delta: undefined };
        const siblings = previous.children.get(after.parent)!;
        return {
          elements,
          page,
          revision: {},
          topology: previous.topology,
          byId: previous.byId.with(new Map([[after.id, after]])),
          children: previous.children.with(
            new Map([[after.parent, siblings.map((l) => (l.id === after.id ? after : l))]]),
          ),
          delta: { from: previous.revision, before, after },
        };
      }
    }
  }
  const byId = new Map<string, Layer>();
  const children = new Map<string | null, Layer[]>();
  for (const layer of elements) {
    if (layer.page !== page) continue;
    byId.set(layer.id, layer);
    const siblings = children.get(layer.parent);
    if (siblings) siblings.push(layer);
    else children.set(layer.parent, [layer]);
  }
  return {
    elements,
    page,
    revision: {},
    topology: {},
    byId: SceneMap.from(byId),
    children: SceneMap.from(children),
  };
}

export function union(a: Bounds | undefined, b: Bounds): Bounds {
  if (!a) return b;
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}
