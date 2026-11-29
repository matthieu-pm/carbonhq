import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ChevronDown,
  FlipHorizontal2,
  FlipVertical2,
  Frame,
  LayoutGrid,
  Minus,
  MoveHorizontal,
  MoveVertical,
  PanelBottom,
  PanelLeft,
  PanelRight,
  PanelTop,
  Plus,
  RotateCw,
  RotateCwSquare,
  Rows3,
  Columns3,
  Scan,
  SlidersHorizontal,
  SquareDashed,
  UnfoldHorizontal,
  UnfoldVertical,
  WrapText,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { degrees, presets, pixels, resolve, type Document, type Layer, type TokenKind } from "./document";
import { Choice, Field } from "./EditorControls";
import { measureExport } from "./measureExport";
import { editLayer } from "./layerEdit";
import {
  alignedOffset,
  autoGap,
  columnsValue,
  flowOf,
  gaps,
  gridColumns,
  inFlow,
  joinGaps,
  joinSides,
  MAX_COLUMNS,
  MIN_COLUMNS,
  padPatch,
  padValue,
  rotated,
  sides,
  sizingOf,
  switchFlow,
  withSizing,
  type Axis,
  type Box,
  type Flow,
  type Place,
  type Sizing,
} from "./layoutModel";
import { transformPath } from "./vectorPath.js";
import type { Change } from "./CanvasTheme";
import type { PageLayers } from "./graphicsScene";
import "./inspector-layout.css";

type Style = Record<string, string>;
const places: Place[] = ["start", "center", "end"];

function drawingBoard(anchor: HTMLElement | null) {
  return anchor?.closest(".ce-editor")?.querySelector<HTMLElement>(".ce-board");
}

type BoardBox = Box & { innerWidth: number; innerHeight: number };

function measureNear(anchor: HTMLElement | null, id: string): BoardBox | undefined {
  const el = drawingBoard(anchor)?.querySelector<HTMLElement>('[data-layer="' + CSS.escape(id) + '"]');
  if (el) return { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight,
    innerWidth: el.clientWidth, innerHeight: el.clientHeight };
}

/** Re-reads the board after every commit, so read-only offsets and Hug sizes follow the flow. */
function useBoxes(anchor: RefObject<HTMLElement | null>, ids: string[]) {
  const [boxes, setBoxes] = useState<Record<string, BoardBox | undefined>>({});
  useLayoutEffect(() => {
    const next = Object.fromEntries(ids.map((id) => [id, measureNear(anchor.current, id)]));
    setBoxes((prev) => {
      const same = ids.every((id) => JSON.stringify(prev[id]) === JSON.stringify(next[id]));
      return same && Object.keys(prev).length === ids.length ? prev : next;
    });
  });
  return boxes;
}

function Hint({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

type Item<T> = { value: T; label: string; icon: LucideIcon; disabled?: string };

/**
 * A row of icon buttons. With `value` it is a radio group (arrow keys move and pick); without, each is an action.
 * Disabled items take `aria-disabled` rather than `disabled`, so their tooltip can still say why.
 */
function Segments<T extends string>({
  label,
  items,
  value,
  onPick,
}: {
  label: string;
  items: Item<T>[];
  value?: T;
  onPick: (value: T) => void;
}) {
  const radio = value !== undefined;
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const enabled = items.map((item, i) => (item.disabled ? -1 : i)).filter((i) => i >= 0);
  function key(e: KeyboardEvent, index: number) {
    if (!radio) return;
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step || !enabled.length) return;
    e.preventDefault();
    const at = enabled.indexOf(index);
    const next = enabled[(at + step + enabled.length) % enabled.length];
    refs.current[next]?.focus();
    onPick(items[next].value);
  }
  const selected = items.findIndex((item) => item.value === value);
  return (
    <div className="il-segments" role={radio ? "radiogroup" : "group"} aria-label={label}>
      {items.map((item, i) => {
        const Icon = item.icon;
        const checked = radio && item.value === value;
        return (
          <Hint key={item.value} label={item.disabled ?? item.label}>
            <button
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role={radio ? "radio" : undefined}
              aria-checked={radio ? checked : undefined}
              aria-label={item.label}
              aria-disabled={!!item.disabled || undefined}
              tabIndex={radio ? (checked || (selected < 0 && i === enabled[0]) ? 0 : -1) : undefined}
              className="il-segment"
              onClick={() => !item.disabled && onPick(item.value)}
              onKeyDown={(e) => key(e, i)}
            >
              <Icon />
            </button>
          </Hint>
        );
      })}
    </div>
  );
}

function Toggle({
  label,
  icon: Icon,
  pressed,
  disabled,
  expands,
  onToggle,
}: {
  label: string;
  icon: LucideIcon;
  pressed: boolean;
  disabled?: string;
  expands?: boolean;
  onToggle: () => void;
}) {
  return (
    <Hint label={disabled ?? label}>
      <button
        type="button"
        className="ce-icon il-toggle"
        aria-label={label}
        aria-pressed={expands ? undefined : pressed}
        aria-expanded={expands ? pressed : undefined}
        aria-disabled={!!disabled || undefined}
        onClick={() => !disabled && onToggle()}
      >
        <Icon />
      </button>
    </Hint>
  );
}

type MenuOption = { value: string; label: string; group?: string };

/** An icon that opens a native menu; the select sits over it, as the token binding does. */
function Menu({
  label,
  icon: Icon = ChevronDown,
  options,
  value = "",
  onPick,
  className = "",
}: {
  label: string;
  icon?: LucideIcon;
  options: MenuOption[];
  value?: string;
  onPick: (value: string) => void;
  className?: string;
}) {
  const groups = [...new Set(options.map((o) => o.group ?? ""))];
  return (
    <Hint label={label}>
      <label className={"il-menu " + className}>
        <Icon />
        <select aria-label={label} value={value} onChange={(e) => onPick(e.target.value)}>
          {!options.some((o) => o.value === value) && <option value={value} hidden />}
          {groups.map((group) =>
            group ? (
              <optgroup key={group} label={group}>
                {options.filter((o) => o.group === group).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </optgroup>
            ) : (
              options.filter((o) => !o.group).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)
            ),
          )}
        </select>
      </label>
    </Hint>
  );
}

/** A Field labelled by a glyph; the text label stays as its accessible name. */
function GlyphField({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <div className="il-glyph">
      <Icon aria-hidden />
      {children}
    </div>
  );
}

function ReadOnly({ label, value }: { label: string; value: string }) {
  return (
    <div className="ce-field il-readonly">
      <span>{label}</span>
      <input aria-label={label} readOnly value={value} />
    </div>
  );
}

function AlignPad({ style, flow, onChange }: { style: Style; flow: Flow; onChange: (patch: Style) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const current = padValue(style, flow);
  const spread = flow !== "grid" && autoGap(style);
  const mainIsX = flow === "horizontal";
  const lit = (x: Place, y: Place) =>
    spread ? (mainIsX ? x === "center" && current.y === y : y === "center" && current.x === x) : current.x === x && current.y === y;
  const focusable = places.flatMap((y) => places.map((x) => [x, y] as const)).findIndex(([x, y]) => lit(x, y));
  const rows = { start: "Top", center: "Center", end: "Bottom" };
  const cols = { start: "left", center: "center", end: "right" };
  function pick(index: number) {
    const x = places[index % 3],
      y = places[Math.floor(index / 3)];
    if (!refs.current[index]) return;
    refs.current[index]?.focus();
    onChange(padPatch(style, flow, x, y));
  }
  function key(e: KeyboardEvent, index: number) {
    const dx = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const dy = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    const x = Math.min(2, Math.max(0, (index % 3) + dx)),
      y = Math.min(2, Math.max(0, Math.floor(index / 3) + dy));
    pick(y * 3 + x);
  }
  return (
    <div className="il-pad" role="radiogroup" aria-label="Alignment" data-flow={flow}>
      {places.flatMap((y, row) =>
        places.map((x, col) => {
          const index = row * 3 + col;
          if (spread && (mainIsX ? col !== 1 : row !== 1)) return null;
          const name = y === "center" && x === "center" ? "Center" : rows[y] + " " + cols[x];
          const on = lit(x, y);
          return (
            <button
              key={index}
              ref={(el) => {
                refs.current[index] = el;
              }}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={name}
              tabIndex={index === (focusable < 0 ? 4 : focusable) ? 0 : -1}
              style={spread ? { gridRow: row + 1, gridColumn: col + 1 } : undefined}
              className="il-cell"
              data-x={x}
              data-y={y}
              onClick={() => pick(index)}
              onKeyDown={(e) => key(e, index)}
            >
              {on ? (
                <span className="il-bars" aria-hidden>
                  <i />
                  <i />
                  <i />
                </span>
              ) : (
                <span className="il-dot" aria-hidden />
              )}
            </button>
          );
        }),
      )}
    </div>
  );
}

/** Drops the unit Field appends anyway, so narrow fields keep their digits. */
const bare = (value: string) => value.replace(/^(-?(?:\d+\.?\d*|\.\d+))(px|deg)$/, "$1");

/** Options for a select that must still show a value nobody offered, so nothing is rewritten by opening it. */
const keep = (value: string | undefined, options: string[]) => (value && !options.includes(value) ? [value, ...options] : options);

/**
 * Position and Auto layout sections of the canvas inspector, for one selected layer.
 * Every edit goes through `change`, so each control is one undo step.
 */
export function InspectorLayout({
  layer,
  tree,
  doc,
  change,
}: {
  layer: Layer;
  tree: PageLayers;
  doc: Document;
  change: Change;
}) {
  const [advanced, setAdvanced] = useState(false);
  const [perSide, setPerSide] = useState(() => {
    const [t, r, b, l] = sides(layer.style.padding, doc.tokens);
    return t !== b || r !== l;
  });
  const parent = layer.parent ? tree.byId.get(layer.parent) : undefined;
  const placedBy = parent ? flowOf(parent.style) : undefined;
  const placed = inFlow(placedBy);
  const frame = layer.kind === "Frame";
  const flow = flowOf(layer.style);
  const flex = flow === "horizontal" || flow === "vertical";
  const anchor = useRef<HTMLElement>(null);
  function setFlow(next: Flow) {
    change(d => {
      const board = drawingBoard(anchor.current);
      const saved = next === "free" && board ? measureExport(d, layer, board, "padding") : undefined;
      return switchFlow(d, layer.id, next, id => {
        const box = saved?.get(id);
        return box && { x: box.x, y: box.y, w: box.width, h: box.height };
      });
    });
  }
  const boxes = useBoxes(anchor, parent ? [layer.id, parent.id] : [layer.id]);
  const own = boxes[layer.id];
  const tokens = doc.tokens;
  const s = layer.style;

  const update = (fn: (l: Layer) => Layer) => change((d) => editLayer(d, layer, fn));
  const patch = (values: Style) => update((l) => ({ ...l, style: { ...l.style, ...values } }));
  const size = (l: Layer, axis: Axis, box?: Box) => {
    const fixed = pixels(resolve(l.style[axis], tokens));
    return Number.isFinite(fixed) ? fixed : axis === "width" ? box?.w : box?.h;
  };

  const alignBlocked = !parent ? "Align works inside a frame" : placed ? "Auto layout places this layer" : undefined;
  function align(axis: "x" | "y", place: Place) {
    const board = drawingBoard(anchor.current);
    if (!parent || !board) return;
    const parentBox = boxes[parent.id];
    const saved = !parentBox || !own ? measureExport(doc, layer, board) : undefined;
    const inner = parentBox ?? saved?.get(parent.id);
    const child = saved?.get(layer.id);
    const w = child?.width ?? size(layer, "width", own);
    const h = child?.height ?? size(layer, "height", own);
    if (!inner || w === undefined || h === undefined) return;
    const angle = degrees(s.rotate);
    const value = axis === "x" ? alignedOffset(place, inner.innerWidth, w, h, angle) : alignedOffset(place, inner.innerHeight, h, w, angle);
    update((l) => ({ ...l, [axis]: value }));
  }

  function flip(horizontal: boolean) {
    update((l) => {
      if (!l.path) return l;
      const angle = -degrees(l.style.rotate);
      // Regular stars and polygons are horizontally symmetric. Keep their generated path editable.
      if (l.shape) return { ...l, style: { ...l.style, rotate: rotated("0deg", angle + (horizontal ? 0 : 180)) } };
      const { d, width, height } = l.path;
      return {
        ...l,
        style: { ...l.style, rotate: rotated("0deg", angle) },
        path: { ...l.path, d: transformPath(d, horizontal ? [-1, 0, 0, 1, width, 0] : [1, 0, 0, -1, 0, height]) },
      };
    });
  }
  const flipBlocked = layer.path ? undefined : "Flip works on vector layers";

  function sizeField(axis: Axis) {
    const mode = sizingOf(layer, axis, placedBy);
    const short = axis === "width" ? "W" : "H";
    const word = axis === "width" ? "width" : "height";
    const kinds: TokenKind[] = layer.path ? [] : axis === "width" ? ["Container", "Breakpoint", "Spacing"] : ["Container", "Spacing"];
    const canHug = mode === "hug" || layer.kind === "Text" || (frame && inFlow(flow));
    const canFill = placedBy === "grid" && !layer.path;
    const measured = axis === "width" ? own?.w : own?.h;
    const options: MenuOption[] = [
      { value: "fixed", label: `Fixed ${word}` },
      ...(canHug ? [{ value: "hug", label: "Hug contents" }] : []),
      ...(canFill ? [{ value: "fill", label: "Fill container" }] : []),
    ];
    const pick = (value: string) =>
      update((l) => withSizing(l, axis, value as Sizing, measured ?? size(l, axis)));
    return (
      <div className="il-size">
        <Field
          label={short}
          value={mode === "hug" ? "Hug" : mode === "fill" ? "Fill" : bare(s[axis] ?? "")}
          tokens={tokens}
          kinds={kinds}
          unit="px"
          valid={(v) =>
            layer.path ? Number.isFinite(pixels(v)) && pixels(v) > 0 : CSS.supports(axis, v)
          }
          onChange={(v) => patch({ [axis]: v })}
        />
        {!layer.path && <Menu label={`${short} sizing`} options={options} value={mode} onPick={pick} className="il-inset" />}
      </div>
    );
  }


  const wrapped = flex && !!s.flexWrap && s.flexWrap !== "nowrap";
  const [gapRow, gapColumn] = gaps(s.gap, tokens);
  function setGap(index: 0 | 1, v: string) {
    if (v.toLowerCase() === "auto") return patch({ justifyContent: "space-between" });
    const next = gaps(s.gap, tokens);
    next[index] = v;
    // With one field on screen the cross gap does nothing, so write one value and keep token binding.
    const single = flex && !wrapped;
    patch({
      gap: single ? v : joinGaps(next, tokens),
      ...(autoGap(s) && index === (flow === "horizontal" ? 1 : 0) ? { justifyContent: "flex-start" } : {}),
    });
  }
  function gapField(index: 0 | 1, label: string, icon: LucideIcon, main: boolean) {
    const auto = main && autoGap(s);
    return (
      <div className="il-size" key={label}>
        <GlyphField icon={icon}>
          <Field
            label={label}
            value={auto ? "Auto" : bare(index === 0 ? gapRow : gapColumn)}
            tokens={tokens}
            kinds={["Spacing"]}
            unit="px"
            valid={(v) => (main && flex && v.toLowerCase() === "auto") || CSS.supports("column-gap", v)}
            onChange={(v) => setGap(index, v)}
          />
        </GlyphField>
        {main && flex && (
          <Menu
            label="Gap mode"
            className="il-inset"
            value={auto ? "auto" : "fixed"}
            options={[
              { value: "fixed", label: "Fixed gap" },
              { value: "auto", label: "Auto (space between)" },
            ]}
            onPick={(v) => patch({ justifyContent: v === "auto" ? "space-between" : "flex-start" })}
          />
        )}
      </div>
    );
  }
  // gap is [row, column]; a horizontal flow's main axis is the column gap.
  const gapFields =
    flow === "grid"
      ? [gapField(1, "Column gap", MoveHorizontal, false), gapField(0, "Row gap", MoveVertical, false)]
      : flow === "horizontal"
        ? [gapField(1, "Gap", MoveHorizontal, true), wrapped && gapField(0, "Row gap", MoveVertical, false)]
        : [gapField(0, "Gap", MoveVertical, true), wrapped && gapField(1, "Column gap", MoveHorizontal, false)];

  const [pt, pr, pb, pl] = sides(s.padding, tokens);
  const setPadding = (which: number[], v: string) => {
    const next = sides(s.padding, tokens);
    for (const i of which) next[i] = v;
    patch({ padding: joinSides(next, tokens) });
  };
  const padField = (label: string, icon: LucideIcon, which: number[]) => {
    const values = which.map((i) => [pt, pr, pb, pl][i]);
    return (
      <GlyphField key={label} icon={icon}>
        <Field
          label={label}
          value={values.every((v) => v === values[0]) ? bare(values[0]) : "Mixed"}
          tokens={tokens}
          kinds={["Spacing"]}
          unit="px"
          valid={(v) => CSS.supports("padding-left", v)}
          onChange={(v) => setPadding(which, v)}
        />
      </GlyphField>
    );
  };

  const columns = gridColumns(s);
  const presetOptions: MenuOption[] = [
    { value: "", label: "Custom size" },
    ...Object.entries(presets).flatMap(([group, items]) =>
      Object.entries(items).map(([name, wh]) => ({ value: wh.join("x"), label: `${name} · ${wh.join(" × ")}`, group })),
    ),
  ];

  return (
    <>
      <section ref={anchor} className="ce-section il-section" aria-label="Position">
        <h3>Position</h3>
        <div className="il-label">Alignment</div>
        <div className="il-row il-pair">
          <Segments
            label="Align horizontally"
            onPick={(p: Place) => align("x", p)}
            items={[
              { value: "start", label: "Align left", icon: AlignStartVertical, disabled: alignBlocked },
              { value: "center", label: "Align horizontal centers", icon: AlignCenterVertical, disabled: alignBlocked },
              { value: "end", label: "Align right", icon: AlignEndVertical, disabled: alignBlocked },
            ]}
          />
          <Segments
            label="Align vertically"
            onPick={(p: Place) => align("y", p)}
            items={[
              { value: "start", label: "Align top", icon: AlignStartHorizontal, disabled: alignBlocked },
              { value: "center", label: "Align vertical centers", icon: AlignCenterHorizontal, disabled: alignBlocked },
              { value: "end", label: "Align bottom", icon: AlignEndHorizontal, disabled: alignBlocked },
            ]}
          />
        </div>
        <div className="il-label">Position</div>
        <div className="il-row">
          {placed ? (
            <>
              <ReadOnly label="X" value={own ? String(own.x) : "–"} />
              <ReadOnly label="Y" value={own ? String(own.y) : "–"} />
            </>
          ) : (
            (["x", "y"] as const).map((key) => (
              <Field
                key={key}
                label={key.toUpperCase()}
                value={String(layer[key])}
                valid={(v) => Number.isFinite(Number(v))}
                onChange={(v) => update((l) => ({ ...l, [key]: Number(v) }))}
              />
            ))
          )}
        </div>
        <div className="il-label">Rotation</div>
        <div className="il-row">
          <GlyphField icon={RotateCwSquare}>
            <Field
              label="Rotation"
              value={bare(s.rotate ?? "0deg")}
              unit="deg"
              valid={(v) => /^[-+]?(?:\d+\.?\d*|\.\d+)(deg|grad|rad|turn)$/.test(v)}
              onChange={(v) => patch({ rotate: v })}
            />
          </GlyphField>
          <Segments
            label="Rotate and flip"
            onPick={(v) => (v === "rotate" ? patch({ rotate: rotated(s.rotate, 90) }) : flip(v === "flip-x"))}
            items={[
              { value: "rotate", label: "Rotate 90°", icon: RotateCw },
              { value: "flip-x", label: "Flip horizontal", icon: FlipHorizontal2, disabled: flipBlocked },
              { value: "flip-y", label: "Flip vertical", icon: FlipVertical2, disabled: flipBlocked },
            ]}
          />
        </div>
      </section>

      <section className="ce-section il-section" aria-label={frame ? "Auto layout" : "Layout"}>
        <h3>{frame ? "Auto layout" : "Layout"}</h3>
        {frame && (
          <>
            <div className="il-label">Flow</div>
            <div className="il-row il-wide">
              <Segments
                label="Flow"
                value={flow}
                onPick={setFlow}
                items={[
                  {
                    value: "free",
                    label: "Free",
                    icon: SquareDashed,
                  },
                  { value: "vertical", label: "Vertical", icon: Rows3 },
                  { value: "horizontal", label: "Horizontal", icon: Columns3 },
                  { value: "grid", label: "Grid", icon: LayoutGrid },
                ]}
              />
              <Toggle
                label="Wrap"
                icon={WrapText}
                pressed={wrapped}
                disabled={flex ? undefined : "Wrap applies to vertical and horizontal flows"}
                onToggle={() => patch({ flexWrap: wrapped ? "nowrap" : "wrap" })}
              />
            </div>
            {flow === "grid" && (
              <>
                <div className="il-label">Columns</div>
                <div className="il-row">
                  <GlyphField icon={Columns3}>
                    <Field
                      label="Columns"
                      value={columns !== undefined ? String(columns) : (s.gridTemplateColumns ?? "")}
                      valid={(v) => /^\d+$/.test(v) && +v >= MIN_COLUMNS && +v <= MAX_COLUMNS}
                      onChange={(v) => patch({ gridTemplateColumns: columnsValue(Number(v)) })}
                    />
                  </GlyphField>
                  <Segments
                    label="Change columns"
                    onPick={(v) => patch({ gridTemplateColumns: columnsValue((columns ?? 3) + (v === "add" ? 1 : -1)) })}
                    items={[
                      {
                        value: "remove",
                        label: "Remove column",
                        icon: Minus,
                        disabled: (columns ?? 3) <= MIN_COLUMNS ? "One column is the least" : undefined,
                      },
                      {
                        value: "add",
                        label: "Add column",
                        icon: Plus,
                        disabled: (columns ?? 3) >= MAX_COLUMNS ? `${MAX_COLUMNS} columns is the most` : undefined,
                      },
                    ]}
                  />
                </div>
              </>
            )}
          </>
        )}
        <div className="il-label">Dimensions</div>
        <div className="il-row">
          {sizeField("width")}
          {sizeField("height")}
          {frame && (
            <Menu
              label="Frame preset"
              icon={Frame}
              options={presetOptions}
              className="ce-icon"
              onPick={(v) => {
                const [w, h] = v.split("x").map(Number);
                if (w && h)
                  update((l) => withSizing(withSizing(l, "width", "fixed", w), "height", "fixed", h));
              }}
            />
          )}
        </div>
        {frame && inFlow(flow) && (
          <>
            <div className="il-row il-labels">
              <span className="il-label">Alignment</span>
              <span className="il-label">Gap</span>
            </div>
            <div className="il-row il-top">
              <AlignPad style={s} flow={flow} onChange={patch} />
              <div className="il-stack">{gapFields}</div>
              <Toggle
                label="More layout options"
                icon={SlidersHorizontal}
                pressed={advanced}
                expands
                onToggle={() => setAdvanced(!advanced)}
              />
            </div>
            {advanced && (
              <div className="il-advanced">
                {flex ? (
                  <>
                    <Choice label="Direction" value={s.flexDirection ?? "row"} options={keep(s.flexDirection, ["row", "column", "row-reverse", "column-reverse"])} onChange={(v) => patch({ flexDirection: v })} />
                    <Choice label="Align" value={s.alignItems ?? "stretch"} options={keep(s.alignItems, ["flex-start", "center", "flex-end", "stretch", "baseline"])} onChange={(v) => patch({ alignItems: v })} />
                    <Choice label="Justify" value={s.justifyContent ?? "flex-start"} options={keep(s.justifyContent, ["flex-start", "center", "flex-end", "space-between", "space-around", "space-evenly"])} onChange={(v) => patch({ justifyContent: v })} />
                    <Choice label="Wrap" value={s.flexWrap ?? "nowrap"} options={keep(s.flexWrap, ["nowrap", "wrap", "wrap-reverse"])} onChange={(v) => patch({ flexWrap: v })} />
                  </>
                ) : (
                  <>
                    <Choice label="Justify items" value={s.justifyItems ?? "stretch"} options={keep(s.justifyItems, ["start", "center", "end", "stretch"])} onChange={(v) => patch({ justifyItems: v })} />
                    <Choice label="Align items" value={s.alignItems ?? "stretch"} options={keep(s.alignItems, ["start", "center", "end", "stretch", "baseline"])} onChange={(v) => patch({ alignItems: v })} />
                  </>
                )}
              </div>
            )}
            <div className="il-label">Padding</div>
            {perSide ? (
              <>
                <div className="il-row">
                  {padField("Top padding", PanelTop, [0])}
                  {padField("Right padding", PanelRight, [1])}
                  <Toggle label="Padding per side" icon={Scan} pressed onToggle={() => setPerSide(false)} />
                </div>
                <div className="il-row">
                  {padField("Bottom padding", PanelBottom, [2])}
                  {padField("Left padding", PanelLeft, [3])}
                </div>
              </>
            ) : (
              <div className="il-row">
                {padField("Horizontal padding", UnfoldHorizontal, [1, 3])}
                {padField("Vertical padding", UnfoldVertical, [0, 2])}
                <Toggle label="Padding per side" icon={Scan} pressed={false} onToggle={() => setPerSide(true)} />
              </div>
            )}
          </>
        )}
        {frame && (
          <label className="ce-check">
            <input
              type="checkbox"
              checked={s.overflow === "hidden" || s.overflow === "clip"}
              onChange={(e) => patch({ overflow: e.target.checked ? "hidden" : "visible" })}
            />
            Clip content
          </label>
        )}
      </section>
    </>
  );
}
