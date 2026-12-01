import { useEffect, useRef, useState, type ReactNode } from "react";
import { CircleDot } from "lucide-react";

import { FilesGlyph18, House3Glyph18, PenNib2Outline18, QuickTimerOutline18 } from "@/components/icons/nucleo";

import ShortcutKeys from "@/components/ShortcutKeys";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ShortcutId } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

/// The rail's width. Every pane width that is a share of the window takes this
/// off first, since the rail is drawn whatever else is open.
export const RAIL_W = 52;

export type RailPlace = "home" | "design" | "spaces" | "issues" | "automations" | "settings";

export function useSidebarPeek() {
  const [peek, setPeek] = useState<RailPlace | null>(null);
  const peekTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(peekTimer.current), []);
  const hoverPeek = (place: RailPlace, over: boolean) => {
    window.clearTimeout(peekTimer.current);
    if (over) {
      setPeek(place);
    } else {
      // Leave time to cross the gap from the rail button to its card.
      peekTimer.current = window.setTimeout(() => setPeek(current => current === place ? null : current), 200);
    }
  };
  const closePeek = () => {
    window.clearTimeout(peekTimer.current);
    setPeek(null);
  };
  return { peek, hoverPeek, closePeek };
}

/// The always-on column at the window's left edge: where you are, and the
/// app-wide controls that belong to no list. Sits on the frame, under the
/// titlebar row, so the traffic lights keep the corner to themselves.
export default function Rail({
  place,
  spaces,
  onHome,
  onDesign,
  onSpaces,
  onIssues,
  onAutomations,
  onHover,
  footer,
}: {
  place: RailPlace;
  /// Absent while Pages is off, which drops the button rather than drawing a
  /// door to a page that refuses to open.
  spaces: boolean;
  onHome: () => void;
  onDesign: () => void;
  onSpaces: () => void;
  onIssues: () => void;
  onAutomations?: () => void;
  onHover?: (place: RailPlace, over: boolean) => void;
  /// Usage and Settings, pinned to the foot.
  footer: ReactNode;
}) {
  const hover = (place: RailPlace) => onHover && ((over: boolean) => onHover(place, over));
  return (
    <nav
      aria-label="Navigation"
      className="flex shrink-0 flex-col items-center gap-1 pt-1 pb-2"
      style={{ width: RAIL_W }}
    >
      <RailButton
        label="Home"
        shortcut="session.new"
        current={place === "home"}
        onClick={onHome}
        onHover={hover("home")}
      >
        <House3Glyph18 />
      </RailButton>
      {spaces && (
        <RailButton label="Spaces" shortcut="spaces.open" current={place === "spaces"} onClick={onSpaces} onHover={hover("spaces")}>
          <FilesGlyph18 />
        </RailButton>
      )}
      {onAutomations && <RailButton label="Automations" shortcut="automations.open" current={place === "automations"} onClick={onAutomations}>
        <QuickTimerOutline18 />
      </RailButton>}
      <RailButton label="Design" shortcut="design.open" current={place === "design"} onClick={onDesign} onHover={hover("design")}>
        <PenNib2Outline18 />
      </RailButton>
      <RailButton label="Issues" shortcut="issues.open" current={place === "issues"} onClick={onIssues} onHover={hover("issues")}>
        <CircleDot />
      </RailButton>
      <div className="flex-1" />
      <div className="flex flex-col items-center gap-1">{footer}</div>
    </nav>
  );
}

function RailButton({
  label,
  shortcut,
  current,
  onClick,
  onHover,
  children,
}: {
  label: string;
  shortcut?: ShortcutId;
  current: boolean;
  onClick: () => void;
  onHover?: (over: boolean) => void;
  children: ReactNode;
}) {
  return (
    // `open={false}` rather than dropping the wrapper, so the button keeps its
    // place in the tree and a hover in progress survives the switch.
    <Tooltip open={onHover ? false : undefined}>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={label}
          aria-current={current ? "page" : undefined}
          onClick={onClick}
          onPointerEnter={onHover && ((e) => e.pointerType !== "touch" && onHover(true))}
          onPointerLeave={onHover && (() => onHover(false))}
          className={cn(
            "size-9 text-muted-foreground transition-none hover:bg-sidebar-accent/50 hover:text-foreground active:not-aria-[haspopup]:translate-y-0 dark:hover:bg-sidebar-accent/50 [&_svg:not([class*='size-'])]:size-4.5",
            current && "bg-sidebar-accent text-foreground hover:bg-sidebar-accent dark:hover:bg-sidebar-accent",
          )}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right">
        {label}
        {shortcut && <ShortcutKeys ids={[shortcut]} />}
      </TooltipContent>
    </Tooltip>
  );
}
