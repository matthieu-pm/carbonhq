import type { CSSProperties } from "react";

import { Orb as LatticeOrb, type LatticeVariant } from "@/components/aicss/Orb";
import { cn } from "@/lib/utils";

/// Every state a call site asks for.
export type MarkState =
  | "idle"
  | "working"
  | "reasoning"
  | "searching"
  | "background"
  | "retrying"
  | "compacting"
  | "waiting";

/// Each state on the AICSS lattice orb whose own task label fits it best.
/// There are five lattice looks for eight states, so the quieter ones share.
const VARIANT: Record<MarkState, LatticeVariant> = {
  working: "S3", // Working: a comet on the rim
  reasoning: "S1", // Thinking: waves from the centre
  searching: "S4", // Searching: a column sweeps
  compacting: "S2", // Processing: a diagonal band
  background: "S5", // Finalizing: the rim, scrambled
  waiting: "S1",
  retrying: "S2",
  idle: "S1",
};

/// The activity mark (CBN-173): AICSS's lattice orb, in the page's ink and on
/// a layer of its own.
///
/// `--orb-fg: currentColor` hands it the text colour, and `text-foreground` is
/// the default because most sites sit it in a muted timestamp slot, where
/// inheriting would dim the one thing in the row that says work is happening.
///
/// `will-change: transform` gives it a compositing layer of its own. A small
/// animating element paints into its parent's layer — so each mark in a sidebar
/// row was repainting the whole document's tile set at animation rate, which on
/// WebKit fed a leak of retired backing stores at ~1GB per hour of use
/// (DRA-159). On its own layer a frame repaints the mark and nothing else.
///
/// `variant`, `speed` and `paused` are the old orb's props, still passed by some
/// sites; the lattice's timings are fixed, so they are accepted and ignored.
export default function Orb({
  state = "idle",
  size = 20,
  label,
  className,
}: {
  state?: MarkState;
  variant?: string;
  size?: number;
  speed?: number;
  paused?: boolean;
  label?: string;
  className?: string;
}) {
  // Our classes sit on a wrapper, never on the lattice's root: that root sets
  // its own `color` at the same specificity as `text-foreground`, so which won
  // would hang on stylesheet order. With `--orb-fg: currentColor` it inherits
  // the wrapper's ink instead. Callers also position the mark through
  // `className` (FloatingComposer pins it `absolute`), which needs the outermost
  // element.
  //
  // The lattice always announces itself, falling back to its own task word
  // ("Working…"). Most sites sit it beside a visible label, so without one of
  // ours it is decoration and reading both would say the state twice.
  return (
    <span
      aria-hidden={label ? undefined : true}
      className={cn("inline-flex shrink-0 text-foreground will-change-transform", className)}
    >
      <LatticeOrb
        variant={VARIANT[state]}
        size={size}
        label={label}
        style={{ "--orb-fg": "currentColor" } as CSSProperties}
      />
    </span>
  );
}
