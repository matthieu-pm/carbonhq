import { changeShapeCount } from "./shapeTools";
import type { ReactNode } from "react";
import { blendModes, pixels, validDash, type Effect, type Document, type Layer, type TokenKind, usesFlow } from "./document";
import { Choice, Field } from "./EditorControls";
import type { Change } from "./CanvasTheme";
import type { PageLayers } from "./graphicsScene";
import { editLayers } from "./layerEdit";
import { SelectionColors } from "./SelectionColors";

function commonValue(layers: Layer[], read: (layer: Layer) => string) {
  const first = read(layers[0]);
  return layers.every(layer => read(layer) === first) ? first : undefined;
}

export function MultiLayerInspector({ doc, layers, ids, tree, change, actions }: {
  doc: Document; layers: Layer[]; ids: ReadonlySet<string>; tree: PageLayers; change: Change; actions: ReactNode;
}) {
  const update = (apply: (layer: Layer) => Layer) => change(d => editLayers(d, ids, apply));
  const vectors = layers.some(l => l.path);
  const corners = ["TopLeft", "TopRight", "BottomLeft", "BottomRight"].map(side => "border" + side + "Radius");
  const style = (key: string, label: string, kinds: TokenKind[] = [], unit = "", fallback = "") => {
    const dimension = key === "width" || key === "height";
    const value = commonValue(layers, l => l.style[key] ?? fallback);
    const mixedCorners = key === "borderRadius" && layers.some(l => corners.some(k => k in l.style && l.style[k] !== value));
    return <Field key={key} label={label} value={mixedCorners ? "" : value ?? ""}
      placeholder={mixedCorners || value === undefined ? "Mixed" : undefined} kinds={kinds} tokens={doc.tokens} unit={unit}
      valid={v => dimension && vectors ? pixels(v) > 0 : CSS.supports(key.replace(/[A-Z]/g, c => "-" + c.toLowerCase()), v)}
      onChange={v => update(l => {
        const style = { ...l.style, [key]: v };
        if (key === "borderRadius") for (const corner of corners) delete style[corner];
        return { ...l, style };
      })} />;
  };
  const choice = (key: string, label: string, options: string[]) => {
    const value = commonValue(layers, l => l.style[key] ?? options[0]);
    return <Choice label={label} value={value ?? ""} options={options} mixed={value === undefined}
      onChange={v => update(l => ({ ...l, style: { ...l.style, [key]: v } }))} />;
  };
  function effectControls(effect: Effect, index: number) {
    const active = (l: Layer) => l.effects.filter(e => e.enabled && e.kind === effect.kind);
    const slot = active(layers[0]).findIndex(e => e.id === effect.id);
    if (slot < 0 || !layers.every(l => active(l)[slot])) return;
    const field = (key: string, label: string, css: string, kinds: TokenKind[] = [], unit = "") => {
      const read = (l: Layer) => active(l)[slot].fields[key];
      if (!layers.every(l => read(l) !== undefined)) return;
      const value = commonValue(layers, read);
      return <Field key={key} label={label} value={value ?? ""} placeholder="Mixed" kinds={kinds} tokens={doc.tokens}
        unit={unit} allowEmpty={key === "dash"} valid={v => key === "dash" ? validDash(v)
          : effect.kind === "Stroke" && key === "width" ? Number.isFinite(pixels(v)) : CSS.supports(css, v)}
        onChange={v => update(l => {
          const target = active(l)[slot];
          return { ...l, effects: l.effects.map(e => e.id === target.id ? { ...e, fields: { ...e.fields, [key]: v } } : e) };
        })} />;
    };
    const fill = effect.kind === "Fill";
    const hasColor = !fill || layers.every(l => active(l)[slot].fields.type !== "Image");
    if (!fill && !effect.fields.color) return;
    return <section className="ce-section" key={index}>
      <h3>{effect.kind}{active(layers[0]).length > 1 ? " " + (slot + 1) : ""}</h3>
      {hasColor && field("color", effect.kind + " color", "color", ["Color"])}
      {fill && field("opacity", "Fill opacity", "opacity", ["Opacity"], "%")}
      {field("width", effect.kind + " width", "border-width", [], "px")}
      {effect.kind === "Stroke" && field("dash", "Dash", "stroke-dasharray")}
      {effect.kind === "Outline" && field("offset", "Outline offset", "outline-offset", [], "px")}
      {(effect.kind === "Shadow" || effect.kind === "Inner shadow") && <div className="ce-grid">
        {field("x", "Shadow X", "left", [], "px")}{field("y", "Shadow Y", "top", [], "px")}
        {field("blur", "Blur", "width", [], "px")}{!vectors && field("spread", "Spread", "left", [], "px")}
      </div>}
    </section>;
  }
  const shape = layers[0].shape?.kind;
  return <>
    <section className="ce-section">
      <div className="ce-heading ce-layer-heading"><h3>{layers.length} layers selected</h3>{actions}</div>
    </section>
    <section className="ce-section">
      <h3>Layout</h3>
      <div className="ce-grid">
        {layers.every(l => !l.parent || !usesFlow(tree.byId.get(l.parent))) && (["x", "y"] as const).map(axis => {
          const value = commonValue(layers, l => String(l[axis]));
          return <Field key={axis} label={axis.toUpperCase()} value={value ?? ""} placeholder="Mixed"
            valid={v => Number.isFinite(Number(v))} onChange={v => update(l => ({ ...l, [axis]: Number(v) }))} />;
        })}
        {style("width", "Width", vectors ? [] : ["Container", "Spacing", "Breakpoint"], "px")}
        {style("height", "Height", vectors ? [] : ["Container", "Spacing"], "px")}
        {style("rotate", "Rotation", [], "deg", "0deg")}
      </div>
      {layers.every(l => l.kind === "Frame") && choice("overflow", "Overflow", ["hidden", "visible", "clip", "auto", "scroll"])}
      {layers.every(l => usesFlow(l)) && <>
        {style("gap", "Gap", ["Spacing"], "px")}
        {style("padding", "Padding", ["Spacing"], "px")}
      </>}
    </section>
    <section className="ce-section">
      <h3>Appearance</h3>
      {style("opacity", "Opacity", ["Opacity"], "%", "100%")}
      {!vectors && style("borderRadius", "Corner radius", ["Radius"], "px", "0px")}
      {choice("mixBlendMode", "Blend mode", blendModes)}
      {shape && layers.every(l => l.shape?.kind === shape) && <Field label={shape === "Star" ? "Points" : "Sides"}
        value={commonValue(layers, l => String(l.shape!.count)) ?? ""} placeholder="Mixed"
        valid={v => /^\d+$/.test(v) && +v >= 3 && +v <= 1024} onChange={v => update(l => changeShapeCount(l, +v))} />}
    </section>
    {layers.every(l => l.kind === "Text") && <section className="ce-section"><h3>Typography</h3>
      {style("fontFamily", "Family", ["Font family"])}
      <div className="ce-grid">
        {style("fontSize", "Size", ["Font size"], "px")}
        {style("fontWeight", "Weight", ["Font weight"])}
        {style("lineHeight", "Line height", ["Line height"])}
        {style("letterSpacing", "Tracking", ["Letter spacing"], "px")}
      </div>
      {choice("textAlign", "Align", ["left", "center", "right", "justify"])}
      {choice("fontStyle", "Style", ["normal", "italic", "oblique"])}
      {choice("textDecoration", "Decoration", ["none", "underline", "line-through", "overline"])}
      {choice("textTransform", "Case", ["none", "uppercase", "lowercase", "capitalize"])}
    </section>}
    {layers[0].effects.map(effectControls)}
    <SelectionColors layer={layers} tree={tree} doc={doc} change={change} />
  </>;
}
