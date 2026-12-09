import { lazy, Suspense, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { CanvasLibrary } from "@/components/canvases/CanvasLibrary";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import DocTabBodies from "@/components/layout/DocTabBodies";
import NewTab, { NewTabToolIcon, type NewTabAction } from "@/components/layout/NewTab";
import ViewTabs, { closeActiveTab, isNewTabView, settleNewTab, type RowSiblings, type ViewTab } from "@/components/layout/ViewTabs";
import type { PanelTab } from "@/components/RightPanel";
import type { TerminalControls } from "@/components/terminal/TerminalPane";
import { useCanvasLibrary } from "@/hooks/useCanvasLibrary";
import { PageHotkeys, useHotkey } from "@/hooks/useHotkey";
import { openInBrowser, setPendingTab } from "@/lib/browser";
import { newDocTab } from "@/lib/newDoc";
import { isTerminalView, terminalView, type TerminalTab } from "@/lib/sessionDock";
import { LOCAL } from "@/lib/transport";
import type { Project } from "@/types/events";

const BrowserPane = lazy(() => import("@/components/browser/BrowserPane"));
const TerminalPane = lazy(() => import("@/components/terminal/TerminalPane"));

export const BOARD_TOOL_ROW = "board-workspace";
const TOOLS: PanelTab[] = ["browser", "design"];
const EMPTY: PanelTab[] = [];
const noop = () => {};

export function BoardTools({
  active, showTitleTools, viewsHost, mainHost, alignX, siblings, projects, pages, view, setView, onAttach,
}: {
  active: boolean;
  showTitleTools: boolean;
  viewsHost: HTMLElement | null;
  mainHost: HTMLElement | null;
  alignX: number;
  siblings: RowSiblings;
  projects: Project[];
  pages: boolean;
  view: ViewTab | null;
  setView: (view: ViewTab | null) => void;
  onAttach: (pick?: (path: string) => void) => void;
}) {
  const [canvasTab, setCanvasTab] = useState(false);
  const [terminalAsked, setTerminalAsked] = useState(false);
  const [terminals, setTerminals] = useState<TerminalTab[]>([]);
  const [terminalHost, setTerminalHost] = useState<HTMLDivElement | null>(null);
  const terminal = useRef<TerminalControls>(null);
  const library = useCanvasLibrary(projects, active && view === "design");
  const addTerminal = () => {
    if (terminal.current) terminal.current.addFull();
    else setTerminalAsked(true);
  };
  const addCanvas = () => { settleNewTab(BOARD_TOOL_ROW, view); setCanvasTab(true); setView("design"); };
  const showBrowser = (url?: string) => {
    settleNewTab(BOARD_TOOL_ROW, view);
    setPendingTab(BOARD_TOOL_ROW, true);
    setView("browser");
    if (url) void openInBrowser(BOARD_TOOL_ROW, url, true).catch(() => undefined);
  };
  const addPage = (deck: boolean) => async () => {
    const next = await newDocTab(BOARD_TOOL_ROW, deck, LOCAL, []);
    settleNewTab(BOARD_TOOL_ROW, view, next);
    setView(next);
  };
  const tools: NewTabAction[] = [
    { tool: "terminal", open: addTerminal },
    { tool: "browser", open: () => showBrowser() },
    ...(pages ? [{ tool: "page" as const, open: addPage(false) }, { tool: "slides" as const, open: addPage(true) }] : []),
    { tool: "design", open: addCanvas },
  ];

  useHotkey("terminal.toggle", addTerminal, { enabled: active, page: true, platformOnly: true });

  let body: ReactNode = null;
  if (active && isNewTabView(view)) {
    body = <NewTab key={view} context="board" active cwd={null} tools={tools} openFile={noop} openUrl={showBrowser}
      close={() => { if (!closeActiveTab()) setView(null); }} />;
  } else if (active && view === "browser") {
    body = <Suspense fallback={null}><BrowserPane sessionId={BOARD_TOOL_ROW} active mode="full" /></Suspense>;
  } else if (active && view === "design") {
    body = <CanvasLibrary library={library} projects={projects} collapsed controlsOpen={false} visible
      onAttach={onAttach} onSidebarWidth={noop} />;
  }

  return <PageHotkeys.Provider value>
    {active && viewsHost && createPortal(
      <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
        <ViewTabs active={active} sessionId={BOARD_TOOL_ROW} hideChat title="Board" label="Board tabs"
          tab={view} onChange={setView} alignX={alignX} siblings={siblings} repoTabs={false}
          fullTools={canvasTab ? ["design"] : EMPTY} fullTerminals={terminals} closeTerminal={(id) => terminal.current?.close(id)}
          availableTools={TOOLS} openTool={(tool) => tool === "design" ? addCanvas() : showBrowser()}
          restoreTool={(tool) => { if (tool === "design") setCanvasTab(true); }}
          closeTool={(tool) => { if (tool === "design") setCanvasTab(false); }} />
        {showTitleTools && <div role="group" aria-label="Board tools" className="ml-auto flex shrink-0 items-center gap-0.5">
          <HeaderIconButton label="Terminal" onClick={addTerminal}><NewTabToolIcon tool="terminal" /></HeaderIconButton>
          <HeaderIconButton label="Browser" expanded={view === "browser"} onClick={() => showBrowser()}><NewTabToolIcon tool="browser" /></HeaderIconButton>
          <HeaderIconButton label="Canvas" expanded={view === "design"} onClick={addCanvas}><NewTabToolIcon tool="design" /></HeaderIconButton>
          {pages && <HeaderIconButton label="New Page" onClick={() => void addPage(false)().catch(console.error)}><NewTabToolIcon tool="page" /></HeaderIconButton>}
        </div>}
      </div>, viewsHost)}
    {mainHost && createPortal(<>
      {body}
      <DocTabBodies row={BOARD_TOOL_ROW} tab={view} visible={active} projects={projects} />
      {active && view && isTerminalView(view) && <div ref={setTerminalHost}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background" />}
    </>, mainHost)}
    <Suspense fallback={null}>
      <TerminalPane sessionId={BOARD_TOOL_ROW} browserSession={BOARD_TOOL_ROW} rail={null}
        sideOpen={false} controls={terminal} openFull={terminalAsked ? () => setTerminalAsked(false) : undefined} fullTabs={terminals} fullHost={terminalHost}
        fullId={active ? terminals.find((tab) => terminalView(tab.id) === view)?.id : undefined}
        onTerminalList={(list) => {
          setTerminals((current) => current.filter((tab) => list.some(({ id }) => tab.id === id)));
          if (view && isTerminalView(view) && !list.some(({ id }) => terminalView(id) === view)) setView(null);
        }}
        expandTerminal={(tab) => {
          settleNewTab(BOARD_TOOL_ROW, view);
          setTerminals((current) => current.some(({ id }) => id === tab.id) ? current : [...current, tab]);
          setView(terminalView(tab.id));
        }}
        contentHost={noop} terminals={false} views={EMPTY} selectedView={null} refresh={null}
        showView={noop} closeView={noop} showTerminal={noop} hide={noop} />
    </Suspense>
  </PageHotkeys.Provider>;
}
