import type { ReactNode } from "react";
import { ArrowLeft, ArrowRight, CircleDot, Settings } from "lucide-react";

import { WorkspaceSwitch, type Workspace } from "./WorkspaceSwitch";
import { SIDEBAR_WIDTH } from "./Sidebar";

export const previewViews = ["Home", "Spaces", "Design", "Issues"] as const;
export type PreviewView = (typeof previewViews)[number];
export type PreviewNavigation = { view: PreviewView; onPick: (view: PreviewView) => void };

/// Keeps the website preview on the desktop's rail, inset sidebar and sheet geometry.
export default function Window({
  sidebar,
  tabs,
  headerEnd,
  main,
  crew,
  panel,
  sidebarWidth = SIDEBAR_WIDTH,
  interactive = false,
  workspace = "Coding",
  canvasNavigation = false,
  previewNavigation,
  onWorkspaceChange,
  sidebarOpen = true,
  onToggleSidebar,
  onHome,
  onBack,
  onForward,
  contentClassName,
  className,
}: {
  sidebar: ReactNode;
  /// The tab strip, lined up with the sheet's left edge.
  tabs?: ReactNode;
  /// The strip's far end: the branch, then the PR tab or the panel toggle.
  headerEnd?: ReactNode;
  main: ReactNode;
  /// The crew runs the full height beside the transcript *and* the composer,
  /// inside the chat's sheet. No border between the two: the crew's own
  /// ramped edge is the seam.
  crew?: ReactNode;
  panel?: ReactNode;
  sidebarWidth?: number;
  interactive?: boolean;
  workspace?: Workspace;
  canvasNavigation?: boolean;
  previewNavigation?: PreviewNavigation;
  onWorkspaceChange?: (workspace: Workspace) => void;
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
  onHome?: () => void;
  onBack?: () => void;
  onForward?: () => void;
  contentClassName?: string;
  className?: string;
}) {
  return (
    <div
      aria-hidden={!interactive}
      data-app-window
      className={cx(
        "app-frame relative flex flex-col overflow-hidden rounded-xl border border-border text-foreground shadow-window select-none",
        className,
      )}
    >
      <header className="flex h-(--titlebar-h) shrink-0 items-center pr-3">
        <div className="flex shrink-0 items-center" style={{ width: sidebarOpen ? sidebarWidth + 52 : canvasNavigation ? undefined : 248 }}>
          <TrafficLights className="w-[84px] shrink-0 pl-[19px]" />
          <ChromeControl label="Go back" onClick={onBack} disabled={!onBack}>
            <ArrowLeft className="size-4" />
          </ChromeControl>
          <ChromeControl label="Go forward" onClick={onForward} disabled={!onForward}>
            <ArrowRight className="size-4" />
          </ChromeControl>
          <ChromeControl label="Toggle sidebar" onClick={onToggleSidebar} pressed={sidebarOpen}>
            <PanelLeftIcon className="size-4.5" />
          </ChromeControl>
          {!canvasNavigation && !previewNavigation && <div className="ml-auto mr-2"><WorkspaceSwitch value={workspace} navigate={interactive} onPick={onWorkspaceChange} /></div>}
        </div>
        <span aria-hidden className="h-4 w-px shrink-0 bg-hairline" />
        <div className="flex min-w-0 flex-1 items-center gap-0.5 self-stretch overflow-hidden pl-2">
          {tabs}
        </div>
        {headerEnd && <div className="flex shrink-0 items-center gap-3 pl-3">{headerEnd}</div>}
      </header>

      <div className="flex min-h-0 flex-1 pr-2 pb-2">
        <nav aria-label="App preview navigation" className="flex w-[52px] shrink-0 flex-col items-center gap-1 pt-1">
          {previewNavigation ? previewViews.map((view) => (
            <ChromeControl key={view} label={view} current={view === previewNavigation.view} onClick={() => previewNavigation.onPick(view)} className={cx("size-9", view === previewNavigation.view && "bg-sidebar-accent text-foreground")}>
              {previewIcons[view]}
            </ChromeControl>
          )) : <>
            <ChromeControl label={canvasNavigation ? "Home" : "New task"} onClick={onHome} className={cx("size-9", !canvasNavigation && "bg-sidebar-accent text-foreground")}>
              {previewIcons.Home}
            </ChromeControl>
            <span role="img" aria-label="Spaces" className="group/spaces relative grid size-9 place-items-center text-muted-foreground">
              {previewIcons.Spaces}
              <span role="tooltip" className="pointer-events-none absolute top-full left-0 z-50 mt-1 hidden whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-ui text-foreground shadow-lg group-hover/spaces:block">Spaces</span>
            </span>
            {canvasNavigation && <span aria-current="page" role="img" aria-label="Design" className="grid size-9 place-items-center rounded-lg bg-sidebar-accent text-foreground"><CanvasNavigationIcon name="design" className="size-4.5" /></span>}
            <span aria-hidden className="grid size-9 place-items-center text-muted-foreground"><CircleDot className="size-4.5" /></span>
          </>}
          <div className="flex-1" />
          <span role="img" aria-label="Subscription usage" className="grid size-9 place-items-center text-foreground">
            <svg viewBox="0 0 24 24" className="size-5 shrink-0" fill="none" aria-hidden>
              <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.7" opacity="0.18" />
              <circle cx="12" cy="12" r="9" pathLength="100" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeDasharray="100" strokeDashoffset="26" transform="rotate(-90 12 12)" />
              <path d="m12 8 4 4-4 4-4-4z" fill="currentColor" opacity="0.5" />
            </svg>
          </span>
          <span aria-hidden className="grid size-9 place-items-center text-muted-foreground"><Settings className="size-4.5" /></span>
        </nav>
        <div className="flex min-w-0 flex-1 gap-1.5">
          <Sheet className="flex-1">
            {sidebarOpen && <div className="flex shrink-0 border-r border-hairline bg-surface-frame/50">{sidebar}</div>}
            <div className={cx("flex min-w-0 flex-1 flex-col", contentClassName)}>{main}</div>
            {crew}
          </Sheet>
          {panel && <Sheet className="shrink-0">{panel}</Sheet>}
        </div>
      </div>
    </div>
  );
}

const previewIcons: Record<PreviewView, ReactNode> = {
  Home: (
    <svg viewBox="0 0 18 18" className="size-4.5" aria-hidden fill="currentColor">
      <path d="M10.059 1.363a1.75 1.75 0 0 0-2.118 0l-5.25 3.99A1.75 1.75 0 0 0 2 6.746v7.504A2.75 2.75 0 0 0 4.75 17h2.5v-3.5a1.75 1.75 0 0 1 3.5 0V17h2.5A2.75 2.75 0 0 0 16 14.25V6.746c0-.546-.255-1.062-.691-1.393Z" />
    </svg>
  ),
  Spaces: (
    <svg viewBox="0 0 18 18" className="size-4.5" aria-hidden>
      <path d="M5.25,14h-1c-1.517,0-2.75-1.233-2.75-2.75V3.25C1.5,1.733,2.733,.5,4.25,.5h5c1.517,0,2.75,1.233,2.75,2.75v1.052c0,.414-.336,.75-.75,.75s-.75-.336-.75-.75v-1.052c0-.689-.561-1.25-1.25-1.25H4.25c-.689,0-1.25,.561-1.25,1.25V11.25c0,.689,.561,1.25,1.25,1.25h1c.414,0,.75,.336,.75,.75s-.336,.75-.75,.75Z" fill="currentColor"></path><path d="M15.487,6.927l-2.914-2.914c-.331-.331-.77-.513-1.237-.513H7.25c-1.517,0-2.75,1.233-2.75,2.75V14.25c0,1.517,1.233,2.75,2.75,2.75h6c1.517,0,2.75-1.233,2.75-2.75v-6.086c0-.467-.182-.907-.513-1.237Zm-1.053,1.068l-.002,.005h-2.432c-.275,0-.5-.225-.5-.5v-2.432l.005-.002,2.929,2.929Z" fill="currentColor"></path>
    </svg>
  ),
  Design: <CanvasNavigationIcon name="design" className="size-4.5" />,
  Issues: <CircleDot className="size-4.5" aria-hidden />,
};

export function CanvasNavigationIcon({ name, className }: { name: "design" | "canvas"; className?: string }) {
  return (
    <svg viewBox="0 0 18 18" aria-hidden className={className}>
      <use href={`/design-proposals/carbon-for-designers/canvas-navigation.svg#${name}`} />
    </svg>
  );
}

/// Gives working preview controls a keyboard label and a real tooltip.
function ChromeControl({ label, children, onClick, disabled, pressed, current, className }: {
  label: string;
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  pressed?: boolean;
  current?: boolean;
  className?: string;
}) {
  return (
    <span className="group/control relative flex shrink-0">
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        aria-current={current ? "page" : undefined}
        disabled={disabled}
        onClick={onClick}
        className={cx("grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-sidebar-accent/50 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-30 disabled:hover:bg-transparent", className)}
      >
        {children}
      </button>
      <span role="tooltip" className="pointer-events-none absolute top-full left-0 z-50 mt-1 hidden whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-ui text-foreground shadow-lg group-hover/control:block group-focus-within/control:block">{label}</span>
    </span>
  );
}

/// A raised card on the frame: an 8px corner, a hairline ring, its contents
/// clipped to that radius.
function Sheet({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cx(
        "app-sheet relative flex min-h-0 min-w-0 overflow-hidden rounded-[8px] shadow-[0_0_0_1px_var(--color-hairline)]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/// The three macOS window controls, which float over the app's own header under
/// `titleBarStyle: Overlay`.
export function TrafficLights({ className }: { className?: string }) {
  return (
    <div className={cx("flex items-center gap-2", className)}>
      {["#ff5f57", "#febc2e", "#28c840"].map((fill) => (
        <span key={fill} className="size-3 rounded-full" style={{ backgroundColor: fill }} />
      ))}
    </div>
  );
}

/// A rounded rectangle with its left column filled — the sidebar toggle, drawn
/// after VS Code's. The fill is a plain rect clipped to the rounded outline, so
/// its corners follow the border's arc instead of squaring off.
export function PanelLeftIcon({
  className,
  mirrored = false,
}: {
  className?: string;
  /// The right panel's toggle is the same glyph flipped.
  mirrored?: boolean;
}) {
  const id = mirrored ? "carbon-panel-right" : "carbon-panel-left";
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth={1.5}
      stroke="currentColor"
      aria-hidden
      className={cx(className, mirrored && "-scale-x-100")}
    >
      <clipPath id={id}>
        <rect x="3" y="5" width="18" height="14" rx="2.5" />
      </clipPath>
      <rect
        x="3"
        y="5"
        width="6.5"
        height="14"
        fill="currentColor"
        stroke="none"
        clipPath={`url(#${id})`}
      />
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
    </svg>
  );
}

/// Class joiner. The app's `cn` folds conflicting Tailwind classes; nothing
/// here overrides a copied class, so plain concatenation is the whole job.
export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}
