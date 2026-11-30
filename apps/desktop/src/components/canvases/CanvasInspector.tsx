import { changeShapeCount } from "./shapeTools";
import { editLayer } from "./layerEdit";
import { editText, styleRange } from "./textRuns.js";
import { memo, useState, type ReactNode } from "react";
import type { Document, Layer, Page, TokenKind } from "./document";
import { Choice, Field } from "./EditorControls";
import type { Change } from "./CanvasTheme";

import type { PageLayers } from "./graphicsScene";
import { InspectorLayout } from "./InspectorLayout";
import { InspectorAppearance } from "./InspectorAppearance";
import { InspectorReact } from "./InspectorReact";

export const CanvasInspector = memo(function CanvasInspector({
  tree,
  doc,
  page,
  layer,
  change,
  actions,
}: {
  tree: PageLayers;
  doc: Document;
  page: Page;
  layer?: Layer;
  change: Change;
  actions: ReactNode;
}) {
  const [selection, setSelection] = useState<{id: string; text: string; start: number; end: number}>();
  const update = (fn: (l: Layer) => Layer) =>
    layer && change(d => editLayer(d, layer, fn));
  if (!layer)
    return (
      <section className="ce-section">
        <h3>Page</h3>
        <Field
          label="Background"
          value={page.background}
          tokens={doc.tokens}
          kinds={["Color"]}
          valid={(v) => CSS.supports("color", v)}
          onChange={(background) =>
            change((d) => ({
              ...d,
              pages: d.pages.map((p) => (p.id === page.id ? { ...p, background } : p)),
            }))
          }
        />
        <Field
          label="Background opacity"
          unit="%"
          kinds={["Opacity"]}
          tokens={doc.tokens}
          value={page.opacity ?? "100%"}
          valid={(v) => CSS.supports("opacity", v)}
          onChange={(opacity) =>
            change((d) => ({ ...d, pages: d.pages.map((p) => (p.id === page.id ? { ...p, opacity } : p)) }))
          }
        />
      </section>
    );
  const range = selection?.id === layer.id && selection.text === layer.text && selection.start < selection.end ? selection : undefined;
  const selectedStyle = range ? layer.runs?.find(r => r.start <= range.start && r.end > range.start)?.style : undefined;
  const rangeFor = (key: string) =>
    ["color", "fontSize", "fontWeight"].includes(key) ? range : undefined;
  const style = (key: string, value: string) => {
    const target = rangeFor(key);
    update(l => target
      ? {...l, runs: styleRange(l, target.start, target.end, {[key]: value})}
      : {...l, style: {...l.style, [key]: value}});
  };
  const field = (key: string, label: string, kinds: TokenKind[] = [], unit = "") => (
    <Field
      key={key}
      label={label}
      value={(rangeFor(key) ? selectedStyle?.[key] : undefined) ?? layer.style[key] ?? ""}
      tokens={rangeFor(key) ? [] : doc.tokens}
      kinds={kinds}
      unit={unit}
      valid={(v) => CSS.supports(key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()), v)}
      onChange={(v) => style(key, v)}
    />
  );
  const choice = (key: string, label: string, options: string[]) => (
    <Choice
      label={label}
      value={layer.style[key] ?? options[0]}
      options={options}
      onChange={(v) => style(key, v)}
    />
  );
  return (
    <>
      <section className="ce-section">
        <div className="ce-heading ce-layer-heading"><h3>{layer.group ? "Group" : layer.shape?.kind ?? layer.kind}</h3>{actions}</div>
        {layer.shape && <Field
          label={layer.shape.kind === "Star" ? "Points" : "Sides"} value={String(layer.shape.count)}
          valid={v => /^\d+$/.test(v) && Number(v) >= 3 && Number(v) <= 1024}
          onChange={v => update(l => changeShapeCount(l, Number(v)))}
        />}
        <Field label="Name" value={layer.name} onChange={(name) => update((l) => ({ ...l, name }))} />
      </section>
      {layer.kind === "React" && <InspectorReact layer={layer} />}
      <InspectorLayout layer={layer} tree={tree} doc={doc} change={change} />
      {layer.kind === "Text" && (
        <section className="ce-section">
          <h3>Typography</h3>
          <textarea
            aria-label="Text content"
            value={layer.text}
            onSelect={e => {
              const {selectionStart: start, selectionEnd: end} = e.currentTarget;
              setSelection({id: layer.id, text: layer.text, start, end});
            }}
            onChange={e => {
              const {value, selectionEnd: caret} = e.currentTarget;
              update(l => editText(l, value, caret, range));
            }}
          />
          {range && <Field label="Selection color" kinds={["Color"]} value={selectedStyle?.color ?? ""}
            valid={v => CSS.supports("color", v)} onChange={v => style("color", v)} />}
          {field("fontFamily", "Family", ["Font family"])}
          <div className="ce-grid">
            {field("fontSize", "Size", ["Font size"], "px")}
            {field("fontWeight", "Weight", ["Font weight"])}
            {field("lineHeight", "Line height", ["Line height"])}
            {field("letterSpacing", "Tracking", ["Letter spacing"], "px")}
          </div>
          {choice("textAlign", "Align", ["left", "center", "right", "justify"])}
          {choice("fontStyle", "Style", ["normal", "italic", "oblique"])}
          {choice("textDecoration", "Decoration", ["none", "underline", "line-through", "overline"])}
          {choice("textTransform", "Case", ["none", "uppercase", "lowercase", "capitalize"])}
        </section>
      )}
      <InspectorAppearance tree={tree} doc={doc} layer={layer} change={change} />
    </>
  );
});
