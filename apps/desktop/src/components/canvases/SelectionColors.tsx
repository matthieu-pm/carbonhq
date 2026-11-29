import { useMemo, useState } from "react";
import { Field } from "./EditorControls";
import { PaintRow, alphaOf, colorKey, withAlpha } from "./PaintRow";
import type { Change } from "./CanvasTheme";
import type { PageLayers } from "./graphicsScene";
import type { Document, Effect, Layer } from "./document";

const SHOWN = 5;

function paintKeys(effect: Effect) {
  if (!effect.enabled || !effect.fields.color) return [];
  if (effect.kind !== "Fill" || effect.fields.type === "Solid") return ["color"];
  if (effect.fields.type === "Image") return [];
  return ["color", "end"];
}

type Entry = { key: string; value: string; raws: Set<string>; uses: number };

/**
 * Every visible color under the selection, one row per color however it is spelled.
 * Hidden for a single leaf with one color, where it would repeat Fill.
 */
export function SelectionColors({
  tree,
  doc,
  layer,
  change,
}: {
  tree: PageLayers;
  doc: Document;
  layer: Layer;
  change: Change;
}) {
  const [all, setAll] = useState(false);
  const { ids, entries } = useMemo(() => {
    const ids = new Set<string>();
    const byKey = new Map<string, Entry>();
    const note = (raw: string) => {
      const key = raw.startsWith("@") ? raw : colorKey(raw);
      const entry = byKey.get(key) ?? { key, value: raw, raws: new Set(), uses: 0 };
      entry.raws.add(raw);
      entry.uses++;
      byKey.set(key, entry);
    };
    const pending = [layer];
    while (pending.length) {
      const item = pending.pop()!;
      ids.add(item.id);
      for (const child of tree.children.get(item.id) ?? []) pending.push(child);
      for (const e of item.effects) {
        const keys = paintKeys(e);
        for (const key of keys) if (e.fields[key]) note(e.fields[key]);
        if (keys.includes("end")) e.stops?.forEach((s) => note(s.color));
      }
    }
    // A stable sort keeps first-seen order among ties, so rows hold still while one is edited.
    return { ids, entries: Array.from(byKey.values()).sort((a, b) => b.uses - a.uses) };
  }, [tree, layer]);
  const parent = !!tree.children.get(layer.id)?.length;
  if (!entries.length || (!parent && entries.length < 2)) return null;

  const replace = (raws: Set<string>, next: string) =>
    change((d) => ({
      ...d,
      elements: d.elements.map((l) =>
        !ids.has(l.id)
          ? l
          : {
              ...l,
              effects: l.effects.map((e) => {
                const keys = paintKeys(e);
                if (!keys.length) return e;
                const fields = { ...e.fields };
                for (const key of keys) if (raws.has(fields[key])) fields[key] = next;
                return {
                  ...e,
                  fields,
                  stops: keys.includes("end")
                    ? e.stops?.map((s) => (raws.has(s.color) ? { ...s, color: next } : s))
                    : e.stops,
                };
              }),
            },
      ),
    }));

  const shown = all ? entries : entries.slice(0, SHOWN);
  return (
    <section className="ce-section cia-section">
      <div className="ce-heading cia-heading">
        <h3>Selection colors</h3>
      </div>
      <div className="cia-list">
        {shown.map((entry, i) => {
          const bound = entry.value.startsWith("@");
          return (
            <PaintRow
              // Index, not color: the key would change on every picker step and close the popover.
              key={i}
              label={"Selection color " + (i + 1)}
              title="Selection color"
              color={entry.value}
              tokens={doc.tokens}
              opacity={alphaOf(entry.value, doc.tokens)}
              opacityBound={bound}
              onColor={(next) => replace(entry.raws, next)}
              onOpacity={
                bound
                  ? undefined
                  : (n) => {
                      const next = withAlpha(entry.value, doc.tokens, n);
                      if (next) replace(entry.raws, next);
                    }
              }
              details={
                <>
                  <Field
                    label="Color"
                    value={entry.value}
                    kinds={["Color"]}
                    tokens={doc.tokens}
                    valid={(v) => CSS.supports("color", v)}
                    onChange={(next) => replace(entry.raws, next)}
                  />
                  <p className="cia-note">
                    Used {entry.uses} {entry.uses === 1 ? "time" : "times"} in this selection.
                  </p>
                </>
              }
            />
          );
        })}
      </div>
      {entries.length > SHOWN && (
        <button type="button" className="cia-more" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `See all ${entries.length} colors`}
        </button>
      )}
    </section>
  );
}
