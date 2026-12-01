import { createContext, memo, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type MutableRefObject, type ReactNode } from "react";
import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import { Toolbar, ToolbarButton, ToolbarGroup, ToolbarSeparator } from "@ui-sdk/react/toolbar";
import { Toggle, ToggleGroup } from "@ui-sdk/react/toggle";
import { NumberInput, NumberInputControl, NumberInputScrubArea } from "@ui-sdk/react/number-input";
import { Select, SelectContent, SelectItem, SelectList, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  Atom,
  Check,
  Columns3,
  Frame,
  Grid2x2,
  Hand,
  Maximize,
  MousePointer2,
  PenTool,
  Redo2,
  RotateCw,
  Rows3,
  Square,
  SquareDashed,
  Type,
  Undo2,
  Video,
  type LucideIcon,
} from "lucide-react";
import { boardLayerStyle, degrees, pixels, type Document, type Layer } from "@/components/canvases/document";
import {
  columnsValue,
  flowOf,
  gridColumns,
  padValue,
  sides,
  sizingOf,
  type Axis,
  type Flow,
  type Place,
  type Sizing,
} from "@/components/canvases/layoutModel";
import { canvasEditor, guideSlots, handles, type CanvasEditorOptions, type Tool } from "./primitive";
import { byId, childrenOf, inFlow, sized, update } from "./doc";
import "./editor.css";

const glyph = { Frame, Vector: PenTool, Rectangle: Square, Text: Type, Video, React: Atom };
const flowGlyph: Record<Flow, LucideIcon> = { free: Frame, vertical: Rows3, horizontal: Columns3, grid: Grid2x2 };
const tools: { tool: Tool; label: string; key: string; Icon: LucideIcon }[] = [
  { tool: "select", label: "Move", key: "V", Icon: MousePointer2 },
  { tool: "hand", label: "Hand", key: "H", Icon: Hand },
  { tool: "Frame", label: "Frame", key: "F", Icon: Frame },
  { tool: "Rectangle", label: "Rectangle", key: "R", Icon: Square },
  { tool: "Text", label: "Text", key: "T", Icon: Type },
];

type Api = ReturnType<typeof usePrimitive<typeof canvasEditor>>["api"];

export type CanvasSdkApi = Api;

type Shown = { doc: Document; page: string; tool: Tool; selected: string[]; editing: string | null; api: Api; locked: boolean };
const EditorState = createContext<Shown | null>(null);
const useEditor = () => {
  const state = useContext(EditorState);
  if (!state) throw Error("Canvas editor parts render inside EditorRoot.");
  return state;
};

/**
 * The editor's root: it holds the primitive, and the three regions below read it. They are
 * separate components because the app's shell owns where each one sits — the nav rides the
 * shell's sidebar, the inspector comes and goes — while one store still joins them.
 */
export function EditorRoot({
  document,
  onDocumentChange,
  onUndo,
  onRedo,
  locked = false,
  apiRef,
  children,
  ...props
}: CanvasEditorOptions & { apiRef?: MutableRefObject<Api | null>; children: ReactNode } & Omit<ComponentProps<"section">, "children" | "className" | "style"> & {
    className?: string;
  }) {
  const handle = usePrimitive(canvasEditor, { document, onDocumentChange, onUndo, onRedo, locked });
  const api = handle.api;
  if (apiRef) apiRef.current = api;
  return usePart(
    handle,
    "root",
    {},
    { ...props, children: (state) => <EditorState.Provider value={{ ...state, api, locked }}>{children}</EditorState.Provider> },
    "section",
  );
}

/** Pages and the layers tree. */
export function EditorNav() {
  const { doc, page, api } = useEditor();
  return (
    <>
      <Pages doc={doc} page={page} api={api} />
      <LayerList />
    </>
  );
}

/** The board under its tool bar. `history` says which of undo and redo have a step to take. */
export function EditorStage({ history }: { history: { undo: boolean; redo: boolean } }) {
  const { doc, page, tool, selected, editing, api, locked } = useEditor();
  return (
    <>
      <Tools tool={tool} history={locked ? { undo: false, redo: false } : history} locked={locked} api={api} />
      <Board doc={doc} page={page} selected={selected} editing={editing} api={api} />
    </>
  );
}

/** The inspector. While the document is locked it still shows the selection's values, and takes no input. */
export function EditorInspector() {
  const { doc, selected, api, locked } = useEditor();
  return (
    <div className="cs-inspector-body" inert={locked}>
      <Inspector doc={doc} selected={selected} api={api} />
    </div>
  );
}

/** The pages of the open document and which one shows, for a host drawing its own page switch. */
export function useEditorPages() {
  const { doc, page, api } = useEditor();
  return { pages: doc.pages, page, setPage: api.setPage };
}

function Pages({ doc, page, api }: { doc: Document; page: string; api: Api }) {
  return (
    <section className="cs-section">
      <h2>Pages</h2>
      <ToggleGroup className="cs-pages" orientation="vertical" value={[page]} onValueChange={(v) => v[0] && api.setPage(v[0])}>
        {doc.pages.map((p) => (
          <Toggle key={p.id} value={p.id} className="cs-page">
            {p.name}
          </Toggle>
        ))}
      </ToggleGroup>
    </section>
  );
}

function Tools({ tool, history, locked, api }: { tool: Tool; history: { undo: boolean; redo: boolean }; locked: boolean; api: Api }) {
  return (
    <Toolbar className="cs-toolbar" aria-label="Canvas tools">
      <ToggleGroup value={[tool]} onValueChange={(v) => v[0] && api.setTool(v[0] as Tool)} className="cs-tool-group">
        {tools.map(({ tool: t, label, key, Icon }) => (
          <Toggle key={t} value={t} aria-label={`${label} (${key})`} title={`${label} · ${key}`} className="cs-tool" disabled={locked && t !== "select" && t !== "hand"}>
            <Icon size={16} />
          </Toggle>
        ))}
      </ToggleGroup>
      <ToolbarSeparator className="cs-tool-sep" />
      <ToolbarGroup className="cs-tool-group">
        <ToolbarButton className="cs-tool" aria-label="Undo" disabled={!history.undo} onClick={() => api.undo()}>
          <Undo2 size={16} />
        </ToolbarButton>
        <ToolbarButton className="cs-tool" aria-label="Redo" disabled={!history.redo} onClick={() => api.redo()}>
          <Redo2 size={16} />
        </ToolbarButton>
        <ToolbarButton className="cs-tool" aria-label="Zoom to fit" onClick={() => api.fit()}>
          <Maximize size={16} />
        </ToolbarButton>
      </ToolbarGroup>
      <Zoom />
    </Toolbar>
  );
}

function Zoom() {
  return usePart(canvasEditor, "zoom", {}, { className: "cs-zoom" }, "span");
}

function Board({ doc, page, selected, editing, api }: { doc: Document; page: string; selected: string[]; editing: string | null; api: Api }) {
  const children = childrenOf(doc, page);
  const background = doc.pages.find((p) => p.id === page)?.background;
  const single = selected.length === 1 && !editing;
  // After every render the layers are where React drew them, so overlays measure again.
  useLayoutEffect(() => api.relayout());
  return usePart(
    canvasEditor,
    "board",
    {},
    {
      className: "cs-board",
      style: { background },
      children: (
        <>
          <World>
            {(children.get(null) ?? []).map((layer) => (
              <LayerNode key={layer.id} layer={layer} doc={doc} childMap={children} editing={editing} api={api} />
            ))}
            {/* Overlays measure layers after the layers' own live styles apply, which holds while
                they bind later; remounting them when the layer set changes keeps that order. */}
            <Overlays key={doc.elements.length + page} selected={selected} handles={single} />
          </World>
          <Lasso />
        </>
      ),
    },
    "div",
  );
}

function Overlays({ selected, handles: withHandles }: { selected: string[]; handles: boolean }) {
  return (
    <>
      <Hover />
      {selected.length > 1 && selected.map((id) => <Outline key={id} id={id} />)}
      <Selection>{withHandles && handles.map((h) => <Handle key={h} h={h} />)}</Selection>
      <AgentSelection />
      <AgentCursor />
      {Array.from({ length: guideSlots }, (_, i) => (
        <Guide key={i} i={i} />
      ))}
    </>
  );
}

function World({ children }: { children: ReactNode }) {
  return usePart(canvasEditor, "world", {}, { className: "cs-world", children }, "div");
}

function Lasso() {
  return usePart(canvasEditor, "lasso", {}, { className: "cs-lasso" }, "div");
}

function Hover() {
  return usePart(canvasEditor, "hover", {}, { className: "cs-outline cs-hover" }, "div");
}

function Outline({ id }: { id: string }) {
  return usePart(canvasEditor, "outline", { value: id }, { className: "cs-outline" }, "div");
}

function AgentSelection() {
  return usePart(canvasEditor, "agentSelection", {}, { className: "cs-agent-selection" }, "div");
}

/** The agent's pointer: an arrow and its name, kept the same size at any zoom. */
function AgentCursor() {
  return usePart(
    canvasEditor,
    "agentCursor",
    {},
    {
      className: "cs-agent-cursor",
      children: (
        <svg width="18" height="20" viewBox="0 0 18 20" aria-hidden>
          <path d="M1.5 1.5 16 10.2l-6.4 1.4-3.3 6.4z" fill="var(--agent)" stroke="white" strokeWidth="1.5" strokeLinejoin="round" />
        </svg>
      ),
    },
    "div",
  );
}

function Selection({ children }: { children: ReactNode }) {
  return usePart(canvasEditor, "selection", {}, { className: "cs-selection", children }, "div");
}

function Guide({ i }: { i: number }) {
  return usePart(canvasEditor, "guide", { value: String(i) }, { className: "cs-guide" }, "div");
}

function Handle({ h }: { h: string }) {
  return usePart(canvasEditor, "handle", { value: h }, { className: "cs-handle" }, "button");
}

const LayerNode = memo(function LayerNode({
  layer,
  doc,
  childMap,
  editing,
  api,
}: {
  layer: Layer;
  doc: Document;
  childMap: Map<string | null, Layer[]>;
  editing: string | null;
  api: Api;
}) {
  const flow = inFlow(doc, layer);
  const base = boardLayerStyle(layer, doc.tokens, flow);
  // Drags write --resize-* and translate; the committed box is only the fallback.
  const style: CSSProperties = {
    ...base,
    left: flow ? undefined : `var(--resize-x, ${layer.x}px)`,
    top: flow ? undefined : `var(--resize-y, ${layer.y}px)`,
    width: sized(layer, "width") ? `var(--resize-width, ${layer.style.width})` : base.width,
    height: sized(layer, "height") ? `var(--resize-height, ${layer.style.height})` : base.height,
  };
  return usePart(
    canvasEditor,
    "layer",
    { value: layer.id },
    {
      className: "cs-layer",
      style,
      tabIndex: -1,
      children: (
        <>
          {layer.kind === "Text" && <TextBody layer={layer} editing={editing === layer.id} api={api} />}
          {layer.kind === "Vector" && layer.path && <VectorBody layer={layer} />}
          {layer.kind === "React" && <span className="cs-placeholder">React · {layer.name}</span>}
          {layer.kind === "Video" && <span className="cs-placeholder">Video · {layer.name}</span>}
          {(childMap.get(layer.id) ?? []).map((child) => (
            <LayerNode key={child.id} layer={child} doc={doc} childMap={childMap} editing={editing} api={api} />
          ))}
        </>
      ),
    },
    "div",
  );
});

function TextBody({ layer, editing, api }: { layer: Layer; editing: boolean; api: Api }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!editing || !ref.current) return;
    ref.current.focus();
    getSelection()?.selectAllChildren(ref.current);
  }, [editing]);
  return (
    <span
      ref={ref}
      className="cs-text"
      contentEditable={editing ? "plaintext-only" : undefined}
      suppressContentEditableWarning
      onBlur={(e) => {
        const text = e.currentTarget.innerText;
        if (text !== layer.text) api.write((d) => update(d, layer.id, (l) => ({ ...l, text })));
        api.edit(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") e.currentTarget.blur();
      }}
    >
      {layer.text}
    </span>
  );
}

function VectorBody({ layer }: { layer: Layer }) {
  const path = layer.path!;
  const fill = layer.effects.find((e) => e.kind === "Fill" && e.enabled)?.fields.color ?? "none";
  const stroke = layer.effects.find((e) => e.kind === "Stroke" && e.enabled)?.fields;
  return (
    <svg viewBox={`0 0 ${path.width} ${path.height}`} preserveAspectRatio="none" className="cs-vector">
      <path d={path.d} fill={fill} fillRule={path.fillRule} stroke={stroke?.color} strokeWidth={stroke ? pixels(stroke.width ?? "1px") : 0} />
    </svg>
  );
}

function LayerList() {
  return usePart(
    canvasEditor,
    "tree",
    {},
    {
      className: "cs-section cs-tree",
      children: ({ rows, doc }) => {
        const layers = byId(doc);
        return (
          <>
            <h2>Layers</h2>
            <div className="cs-rows">
              {rows.map((r) => {
                const layer = layers.get(r.key);
                return layer ? <Row key={r.key} layer={layer} depth={r.depth} /> : null;
              })}
            </div>
          </>
        );
      },
    },
    "div",
  );
}

function Row({ layer, depth }: { layer: Layer; depth: number }) {
  const Icon = layer.kind === "Frame" ? flowGlyph[flowOf(layer.style)] : glyph[layer.kind];
  return usePart(
    canvasEditor,
    "row",
    { value: layer.id },
    {
      className: "cs-row",
      style: { paddingLeft: 8 + depth * 14 },
      children: (
        <>
          <Icon size={13} aria-hidden />
          <span>{layer.name}</span>
        </>
      ),
    },
    "div",
  );
}

/** Reads the board's rendered size after it commits, for layers whose CSS hugs or fills. */
function useRendered(api: Api, id: string, doc: Document) {
  const [size, setSize] = useState<{ w: number; h: number }>();
  useLayoutEffect(() => {
    const s = api.size(id);
    setSize(s && { w: s.w, h: s.h });
  }, [api, id, doc]);
  return size;
}

function Inspector({ doc, selected, api }: { doc: Document; selected: string[]; api: Api }) {
  if (selected.length === 0) return <p className="cs-empty">Select a layer to edit it.</p>;
  const layers = byId(doc);
  const many = selected.length > 1;
  const layer = layers.get(selected[0]);
  if (!layer) return null;
  return (
    <div className="cs-inspector">
      <section className="cs-section cs-head">
        <h2>{many ? `${selected.length} layers` : layer.kind}</h2>
        {!many && (
          <input
            className="cs-input"
            aria-label="Name"
            value={layer.name}
            onChange={(e) => api.write((d) => update(d, layer.id, (l) => ({ ...l, name: e.target.value })), `${layer.id}:name`)}
          />
        )}
      </section>
      <PositionSection doc={doc} selected={selected} api={api} />
      {!many && <LayoutSection key={layer.id} doc={doc} layer={layer} api={api} />}
      {!many && <AppearanceSection layer={layer} api={api} />}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="cs-section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="cs-field">
      <span className="cs-label">{label}</span>
      {children}
    </div>
  );
}

const alignX: { place: Place; label: string; Icon: LucideIcon }[] = [
  { place: "start", label: "Align left", Icon: AlignStartVertical },
  { place: "center", label: "Align horizontal centers", Icon: AlignCenterVertical },
  { place: "end", label: "Align right", Icon: AlignEndVertical },
];
const alignY: { place: Place; label: string; Icon: LucideIcon }[] = [
  { place: "start", label: "Align top", Icon: AlignStartHorizontal },
  { place: "center", label: "Align vertical centers", Icon: AlignCenterHorizontal },
  { place: "end", label: "Align bottom", Icon: AlignEndHorizontal },
];

function PositionSection({ doc, selected, api }: { doc: Document; selected: string[]; api: Api }) {
  const layers = byId(doc);
  const free = selected.filter((k) => !inFlow(doc, layers.get(k)!));
  const layer = layers.get(selected[0])!;
  // Figma aligns one layer inside its frame and several to each other; auto layout places its own.
  const why =
    selected.length === 1
      ? !layer.parent
        ? "Align works inside a frame"
        : free.length === 0
          ? "Auto layout places this layer"
          : undefined
      : free.length < 2
        ? "Auto layout places these layers"
        : undefined;
  const group = (axis: "x" | "y", items: typeof alignX) => (
    <ToolbarGroup className="cs-seg">
      {items.map(({ place, label, Icon }) => (
        <ToolbarButton key={place} className="cs-icon" aria-label={label} title={why ?? label} disabled={!!why} onClick={() => api.align(axis, place)}>
          <Icon size={15} />
        </ToolbarButton>
      ))}
    </ToolbarGroup>
  );
  const one = selected.length === 1;
  const flowChild = one && inFlow(doc, layer);
  return (
    <Section title="Position">
      <Field label="Alignment">
        <Toolbar className="cs-pair" aria-label="Alignment">
          {group("x", alignX)}
          {group("y", alignY)}
        </Toolbar>
      </Field>
      {one && (
        <>
          <Field label="Position">
            <div className="cs-pair">
              <Num label="X" value={layer.x} disabled={flowChild} onCommit={(x) => api.write((d) => update(d, layer.id, (l) => ({ ...l, x })))} />
              <Num label="Y" value={layer.y} disabled={flowChild} onCommit={(y) => api.write((d) => update(d, layer.id, (l) => ({ ...l, y })))} />
            </div>
          </Field>
          <Field label="Rotation">
            <div className="cs-pair">
              <Num label="∠" value={degrees(layer.style.rotate)} suffix="°" onCommit={(r) => api.setStyle(layer.id, { rotate: r + "deg" })} />
              <Toolbar className="cs-seg" aria-label="Rotate">
                <ToolbarButton className="cs-icon" aria-label="Rotate 90° right" onClick={() => api.rotate(layer.id, 90)}>
                  <RotateCw size={15} />
                </ToolbarButton>
              </Toolbar>
            </div>
          </Field>
        </>
      )}
    </Section>
  );
}

const flows: { flow: Flow; label: string; Icon: LucideIcon }[] = [
  { flow: "free", label: "Freeform", Icon: SquareDashed },
  { flow: "vertical", label: "Vertical", Icon: Rows3 },
  { flow: "horizontal", label: "Horizontal", Icon: Columns3 },
  { flow: "grid", label: "Grid", Icon: Grid2x2 },
];
const places: Place[] = ["start", "center", "end"];

function LayoutSection({ doc, layer, api }: { doc: Document; layer: Layer; api: Api }) {
  const rendered = useRendered(api, layer.id, doc);
  const flow = flowOf(layer.style);
  const frame = layer.kind === "Frame";
  const parent = layer.parent ? byId(doc).get(layer.parent) : undefined;
  const parentFlow = parent ? flowOf(parent.style) : undefined;
  const auto = frame && flow !== "free";
  const can = (mode: Sizing) => mode === "fixed" || (mode === "hug" ? auto || layer.kind === "Text" : parentFlow === "grid");
  const sizing = (axis: Axis) => (
    <Size
      axis={axis}
      value={axis === "width" ? rendered?.w : rendered?.h}
      mode={sizingOf(layer, axis, parentFlow)}
      modes={(["fixed", "hug", "fill"] as Sizing[]).filter(can)}
      onValue={(v) => api.setStyle(layer.id, { [axis]: v + "px" })}
      onMode={(m) => api.setSizing(layer.id, axis, m)}
    />
  );
  const pad = padValue(layer.style, flow);
  const [top, right, , left] = sides(layer.style.padding, doc.tokens).map(pixels);
  return (
    <Section title={auto ? "Auto layout" : "Layout"}>
      {frame && (
        <Field label="Flow">
          <ToggleGroup className="cs-seg cs-flow" value={[flow]} onValueChange={(v) => v[0] && api.setFlow(layer.id, v[0] as Flow)} aria-label="Flow">
            {flows.map(({ flow: f, label, Icon }) => (
              <Toggle key={f} value={f} className="cs-icon" aria-label={label} title={label}>
                <Icon size={15} />
              </Toggle>
            ))}
          </ToggleGroup>
        </Field>
      )}
      <Field label="Resizing">
        <div className="cs-pair">
          {sizing("width")}
          {sizing("height")}
        </div>
      </Field>
      {auto && (
        <>
          <div className="cs-pair cs-top">
            <Field label="Alignment">
              <ToggleGroup
                className="cs-pad"
                data-flow={flow}
                aria-label="Align children"
                value={pad.x && pad.y ? [`${pad.x} ${pad.y}`] : []}
                onValueChange={(v) => {
                  const [x, y] = (v[0] ?? "").split(" ") as Place[];
                  if (x && y) api.setPad(layer.id, x, y);
                }}
              >
                {places.flatMap((y) =>
                  places.map((x) => <Toggle key={`${x} ${y}`} value={`${x} ${y}`} className="cs-cell" aria-label={`${y} ${x}`} />),
                )}
              </ToggleGroup>
            </Field>
            <div className="cs-stack">
              <Field label="Gap">
                <Num label="↔" value={pixels(layer.style.gap) || 0} min={0} onCommit={(g) => api.setStyle(layer.id, { gap: g + "px" }, `${layer.id}:gap`)} />
              </Field>
              {flow === "grid" && (
                <Field label="Columns">
                  <Num label="#" value={gridColumns(layer.style) ?? 3} min={1} max={64} onCommit={(n) => api.setStyle(layer.id, { gridTemplateColumns: columnsValue(n) })} />
                </Field>
              )}
            </div>
          </div>
          <Field label="Padding">
            <div className="cs-pair">
              <Num label="H" value={left === right ? left : 0} min={0} onCommit={(h) => api.setStyle(layer.id, { padding: `${top}px ${h}px` })} />
              <Num label="V" value={top} min={0} onCommit={(v) => api.setStyle(layer.id, { padding: `${v}px ${left}px` })} />
            </div>
          </Field>
        </>
      )}
      {frame && (
        <label className="cs-check">
          <Checkbox
            className="cs-box"
            checked={layer.style.overflow === "hidden"}
            onCheckedChange={(c) => api.setStyle(layer.id, { overflow: c ? "hidden" : "visible" })}
          >
            <CheckboxIndicator className="cs-box-mark">
              <Check size={11} />
            </CheckboxIndicator>
          </Checkbox>
          Clip content
        </label>
      )}
    </Section>
  );
}

const modeLabel: Record<Sizing, string> = { fixed: "Fixed", hug: "Hug", fill: "Fill" };

function Size({
  axis,
  value,
  mode,
  modes,
  onValue,
  onMode,
}: {
  axis: Axis;
  value?: number;
  mode: Sizing;
  modes: Sizing[];
  onValue: (v: number) => void;
  onMode: (m: Sizing) => void;
}) {
  return (
    <div className="cs-size">
      <Num label={axis === "width" ? "W" : "H"} value={value ?? NaN} min={1} onCommit={onValue} />
      <Select value={mode} onValueChange={(m) => m && onMode(m as Sizing)}>
        <SelectTrigger className="cs-mode" aria-label={`${axis} sizing`} disabled={modes.length < 2}>
          <SelectValue>{modeLabel[mode]}</SelectValue>
        </SelectTrigger>
        <SelectContent className="cs-menu" side="bottom" align="end">
          <SelectList>
            {modes.map((m) => (
              <SelectItem key={m} value={m} className="cs-menu-item">
                {modeLabel[m]}
              </SelectItem>
            ))}
          </SelectList>
        </SelectContent>
      </Select>
    </div>
  );
}

function AppearanceSection({ layer, api }: { layer: Layer; api: Api }) {
  const fill = layer.effects.find((e) => e.kind === "Fill");
  const set = (patch: (l: Layer) => Layer, field: string) => api.write((d) => update(d, layer.id, patch), `${layer.id}:${field}`);
  return (
    <>
      <Section title="Appearance">
        <div className="cs-pair">
          <Field label="Opacity">
            <Num label="%" value={parseFloat(layer.style.opacity) || 100} min={0} max={100} onCommit={(o) => api.setStyle(layer.id, { opacity: o + "%" })} />
          </Field>
          <Field label="Corner radius">
            <Num label="◜" value={pixels(layer.style.borderRadius)} min={0} onCommit={(r) => api.setStyle(layer.id, { borderRadius: r + "px" })} />
          </Field>
        </div>
      </Section>
      {fill && (
        <Section title="Fill">
          <label className="cs-fill">
            <input
              type="color"
              value={/^#[0-9a-f]{6}$/i.test(fill.fields.color) ? fill.fields.color : "#000000"}
              onChange={(e) =>
                set(
                  (l) => ({ ...l, effects: l.effects.map((x) => (x.id === fill.id ? { ...x, fields: { ...x.fields, color: e.target.value } } : x)) }),
                  "fill",
                )
              }
            />
            <span>{fill.fields.color}</span>
          </label>
        </Section>
      )}
      {layer.kind === "Text" && (
        <Section title="Text">
          <textarea className="cs-input" aria-label="Text" value={layer.text} rows={3} onChange={(e) => set((l) => ({ ...l, text: e.target.value }), "text")} />
        </Section>
      )}
    </>
  );
}

function Num({
  label,
  value,
  min,
  max,
  suffix,
  disabled,
  onCommit,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  suffix?: string;
  disabled?: boolean;
  onCommit: (v: number) => void;
}) {
  const shown = Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
  return (
    <NumberInput className="cs-num" value={shown} min={min} max={max} disabled={disabled} onValueCommit={(v) => v !== null && v !== shown && onCommit(v)}>
      <NumberInputScrubArea className="cs-num-label">{label}</NumberInputScrubArea>
      <NumberInputControl className="cs-num-input" aria-label={label} />
      {suffix && <span className="cs-num-suffix">{suffix}</span>}
    </NumberInput>
  );
}
