import { useId } from "react";
import { degrees, percent, resolve, type Layer, type Token } from "./document";

export function VectorShape({ layer, tokens, zoom }: { layer: Layer; tokens: Token[]; zoom: number }) {
  const id = useId();
  const path = layer.path!;
  const fields = (f: Record<string, string>) =>
    Object.fromEntries(Object.entries(f).map(([k, v]) => [k, resolve(v, tokens)]));
  const fill = layer.effects.find((e) => e.enabled && e.kind === "Fill");
  const f = fields(fill?.fields ?? {});
  const stroke = layer.effects.find((e) => e.enabled && e.kind === "Stroke");
  const s = fields(stroke?.fields ?? {});
  const gradient = f.type === "Linear" || f.type === "Radial";
  const stops = gradient && [
    <stop key="start" offset={f.startAt || "0%"} stopColor={f.color} />,
    ...(fill?.stops ?? []).map((stop) => (
      <stop key={stop.id} offset={stop.at} stopColor={resolve(stop.color, tokens)} />
    )),
    <stop key="end" offset={f.endAt || "100%"} stopColor={f.end} />,
  ];
  const angle = (degrees(f.angle) * Math.PI) / 180;
  const dx = Math.sin(angle),
    dy = -Math.cos(angle);
  const length = Math.abs(dx) * path.width + Math.abs(dy) * path.height;
  const filter = layer.effects
    .filter((e) => e.enabled && e.kind === "Shadow")
    .map((e) => {
      const { x, y, blur, color } = fields(e.fields);
      return `drop-shadow(${x} ${y} ${blur} ${color})`;
    })
    .join(" ");
  const open =
    stroke && parseFloat(s.width) > 0 && parseFloat(s.width) * zoom < 6
      ? path.d
          .match(/M[^M]*/g)
          ?.filter((p) => !p.includes("Z"))
          .join(" ")
      : "";
  return (
    <svg
      width="100%"
      height="100%"
      viewBox={`0 0 ${path.width} ${path.height}`}
      preserveAspectRatio="none"
      overflow="visible"
      style={{ display: "block", filter }}
    >
      {gradient && (
        <defs>
          {f.type === "Radial" ? (
            <radialGradient id={id}>{stops}</radialGradient>
          ) : (
            <linearGradient
              id={id}
              gradientUnits="userSpaceOnUse"
              x1={(path.width - length * dx) / 2}
              y1={(path.height - length * dy) / 2}
              x2={(path.width + length * dx) / 2}
              y2={(path.height + length * dy) / 2}
            >
              {stops}
            </linearGradient>
          )}
        </defs>
      )}
      <path
        d={path.d}
        fill={fill ? (gradient ? `url(#${id})` : f.color) : "none"}
        fillOpacity={percent(f.opacity || "100%")}
        fillRule={path.fillRule}
        stroke={stroke ? s.color : "none"}
        strokeWidth={s.width}
        strokeLinecap={s.cap as "butt" | "round" | "square"}
        strokeLinejoin={s.join as "miter" | "round" | "bevel"}
        strokeDasharray={s.dash || undefined}
        pointerEvents="visiblePainted"
      />
      {open && (
        <path d={open} fill="none" stroke="transparent" strokeWidth={6 / zoom} pointerEvents="stroke" />
      )}
    </svg>
  );
}
