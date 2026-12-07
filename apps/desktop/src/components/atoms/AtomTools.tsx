import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { TerminalOutline18 } from "@/components/icons/nucleo/TerminalOutline18";

import { HeaderIconButton } from "@/components/layout/IssueTabs";
import { SessionToolBody, SessionToolIcon } from "@/components/layout/SessionToolTab";
import MorePanel from "@/components/MorePanel";
import PlanPanel from "@/components/PlanPanel";
import { PANEL_LABELS, type PanelTab } from "@/components/RightPanel";
import { refreshActiveDoc, useDocs } from "@/hooks/useDocs";
import { useSessionIssues } from "@/hooks/useIssues";
import { usePullRequest } from "@/hooks/usePullRequest";
import type { PaneState } from "@/hooks/useSessions";
import { useWorkStatus } from "@/hooks/useWorkStatus";
import { EmbeddedCanvas } from "@/lib/canvasWindow";
import { changeRange, lastToolResult } from "@/lib/changes";
import { buildTranscript, sessionMedia } from "@/lib/transcript";
import type { AgentEvent, Project, SessionIndexItem } from "@/types/events";
import AtomAvatar from "./AtomAvatar";
import {
  ATOM_TOOL_BUTTONS, closeAtomTab, reconcileAtomTerminals, showAtomTab,
  type AtomDock, type AtomPaneTab,
} from "./atomDock";
import type { Atom } from "./types";

const TerminalPane = lazy(() => import("@/components/terminal/TerminalPane"));
const ChangesView = lazy(() => import("@/components/changes/ChangesView"));
const DocsPanel = lazy(() => import("@/components/DocsPanel"));
const IssuePanel = lazy(() => import("@/components/IssuePanel"));
const PrPanel = lazy(() => import("@/components/PrPanel"));
const BrowserPane = lazy(() => import("@/components/browser/BrowserPane"));
const CanvasEditor = lazy(() => import("@/components/canvases/sdk/CanvasEditor").then(m => ({ default: m.CanvasEditor })));

const NO_EVENTS: AgentEvent[] = [];

/// The tab name for anything the Atom pane shows.
export function atomTabLabel(tab: AtomPaneTab) {
  return tab === "atom" ? "Atom" : tab === "terminal" ? "Terminal" : PANEL_LABELS[tab];
}

/// The titlebar's tool buttons for the Atom page, a session's row with the
/// Atom's own first. Each opens its tab in the side pane, as a session's do.
export function AtomToolButtons({ atom, dock, onDock }: {
  atom: Atom;
  dock: AtomDock;
  onDock: (update: (dock: AtomDock) => AtomDock) => void;
}) {
  return (
    <div role="group" aria-label="Atom tools" className="ml-auto flex shrink-0 items-center gap-0.5">
      {ATOM_TOOL_BUTTONS.map((tab) => (
        <HeaderIconButton key={tab} label={atomTabLabel(tab)} expanded={dock.open && dock.active === tab}
          shortcut={tab === "terminal" ? "terminal.toggle" : undefined}
          onClick={() => onDock((d) => showAtomTab(d, tab))}>
          {tab === "atom" ? <AtomAvatar look={atom.look} presence="idle" size={16} />
            : tab === "terminal" ? <TerminalOutline18 className="size-4" />
            : <SessionToolIcon tab={tab} className="size-4" />}
        </HeaderIconButton>
      ))}
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-4">
      <p className="text-center text-ui text-muted-foreground">{children}</p>
    </div>
  );
}

/// An Atom's side pane: the session side pane (`TerminalPane`) pointed at the
/// Atom's own chat, with the Atom tab pinned first. Every body reads the Atom's
/// session, never the selected one, so the Tasks view behind the page is
/// untouched by anything done here.
export default function AtomTools({
  atom, dock, onDock, pane, item, rail, visible, details, projects, onStopTask, onUnlinkIssue,
}: {
  atom: Atom;
  dock: AtomDock;
  onDock: (update: (dock: AtomDock) => AtomDock) => void;
  /// `paneState` for the Atom's session.
  pane: PaneState;
  /// The index entry, which carries links before the transcript loads.
  item: SessionIndexItem | null;
  /// Where the pane's tab row is drawn, in the titlebar over the pane.
  rail: HTMLDivElement | null;
  /// The page is on screen, so the pane may be.
  visible: boolean;
  /// The Atom tab's body.
  details: ReactNode;
  projects: Project[];
  onStopTask: (taskId: string) => void;
  onUnlinkIssue: (sessionId: string, key: string) => void;
}) {
  const sessionId = atom.sessionId;
  const session = pane.session;
  const events = session?.events ?? NO_EVENTS;
  const cwd = session?.cwd ?? item?.cwd ?? atom.folder;
  const open = visible && dock.open;
  const shown = (tab: AtomPaneTab) => open && dock.active === tab;
  const selectedView = dock.active === "atom" || dock.active === "terminal" ? null : dock.active;
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [subagentId, setSubagentId] = useState<string | null>(null);

  // An Atom's folder is usually no repository, and then git reports no branch:
  // PR says so rather than asking GitHub about a branch that does not exist.
  const { status: work } = useWorkStatus(cwd, pane.busy);
  const pullRequests = usePullRequest(cwd, work?.branch ?? null, shown("pr"));
  const issues = session?.issues ?? item?.issues ?? [];
  const issueData = useSessionIssues(issues, shown("issue"));
  const { docs, activePath, opened } = useDocs(sessionId);
  const activeDoc = docs.find((doc) => doc.path === activePath) ?? null;
  // A markdown link clicked in the chat brings Docs forward, as in a session.
  // The counter is global, so only a click that left this Atom a doc counts.
  const lastOpened = useRef(opened);
  useEffect(() => {
    if (opened === lastOpened.current) return;
    lastOpened.current = opened;
    if (docs.length) onDock((d) => showAtomTab(d, "docs"));
  }, [opened, docs.length, onDock]);

  const { subagents, commandTaskIds, resultByCallId, todos } = useMemo(
    () => buildTranscript(events, pane.busy, pane.liveTaskIds),
    [events, pane.busy, pane.liveTaskIds],
  );
  const media = useMemo(() => sessionMedia(events), [events]);
  const backgroundTasks = [...pane.liveTaskIds].some((id) => !commandTaskIds.has(id));
  const latestRange = useMemo(() => changeRange(events, session?.tailBaseline, "latest"), [events, session?.tailBaseline]);
  // The keys `App` gives a session's diff: turns ended, and that plus the newest tool result.
  const turns = useMemo(() => String(events.filter((e) => e.payload.type === "turn_completed").length), [events]);
  const lastTool = useMemo(() => lastToolResult(events), [events]);
  const canvas = (session?.canvases ?? item?.canvases ?? []).find((file) => !file.archived);

  const refresh =
    dock.active === "pr" ? { onRefresh: pullRequests.refresh, loading: pullRequests.loading }
    : dock.active === "issue" ? { onRefresh: issueData.refresh, loading: issueData.loading }
    : dock.active === "docs" && activeDoc ? { onRefresh: () => refreshActiveDoc(sessionId), loading: activeDoc.body.status === "loading" }
    : null;

  const body = (tab: PanelTab): ReactNode => {
    switch (tab) {
      case "browser":
        return <BrowserPane sessionId={sessionId} active={shown("browser")} mode="panel" />;
      case "pr":
        return <PrPanel branch={work?.branch ?? null} cwd={cwd} {...pullRequests}
          noBranch="This Atom's folder is not on a git branch, so it has no pull request." />;
      case "docs":
        return docs.length ? <DocsPanel sessionId={sessionId} active={shown("docs")} /> : <Empty>No documents open.</Empty>;
      case "plan":
        return <PlanPanel sessionId={sessionId} />;
      case "issue":
        return <IssuePanel sessionId={sessionId} issues={issues} onUnlink={onUnlinkIssue} {...issueData}
          none="No issue on this Atom." />;
      case "design":
        return canvas
          ? <EmbeddedCanvas.Provider value={true}>
              <CanvasEditor key={`${canvas.project}/${canvas.folder}/${canvas.name}`} file={canvas} projects={projects} collapsed controlsOpen={false} />
            </EmbeddedCanvas.Provider>
          : <Empty>No canvas yet.</Empty>;
      case "more":
        return todos || media.length || subagents.length
          ? <MorePanel todos={todos} live={pane.busy} media={media} sessionId={sessionId}
              subagents={{ runs: subagents, selectedId: subagentId, resultByCallId, live: pane.busy || backgroundTasks,
                onSelect: setSubagentId, onStopTask }} />
          : <Empty>No task list, pictures or background tasks yet.</Empty>;
      case "changes":
        return null;
    }
  };

  return (
    <>
      <Suspense fallback={null}>
        <TerminalPane
          sessionId={sessionId}
          browserSession={sessionId}
          rail={rail}
          sideOpen={open}
          contentHost={setHost}
          terminals={dock.terminals}
          views={dock.side}
          selectedView={selectedView}
          refresh={refresh}
          showView={(view) => onDock((d) => showAtomTab(d, view))}
          closeView={(view) => onDock((d) => closeAtomTab(d, view))}
          showTerminal={() => onDock((d) => showAtomTab(d, "terminal"))}
          hide={() => onDock((d) => ({ ...d, open: false }))}
          fullHost={null}
          fullTabs={[]}
          controls={null}
          onTerminalList={(tabs) => onDock((d) => reconcileAtomTerminals(d, tabs))}
          lead={{
            label: "Atom",
            icon: <AtomAvatar look={atom.look} presence="idle" size={14} />,
            active: dock.active === "atom",
            pick: () => onDock((d) => showAtomTab(d, "atom")),
          }}
        />
      </Suspense>
      <SessionToolBody side={dock.active === "atom" ? host : null} full={false}>{details}</SessionToolBody>
      {dock.side.includes("changes") && (
        // Portals itself into the pane while lit, and waits hidden otherwise.
        <div className="hidden">
          <Suspense fallback={null}>
            <ChangesView cwd={cwd} active={shown("changes")} sideHost={dock.active === "changes" ? host : null}
              latestRange={latestRange} summaryDiff={null} revision={turns} writeRevision={`${lastTool}:${turns}`}
              busy={pane.busy} notRepo="This Atom's folder is not a git repository." />
          </Suspense>
        </div>
      )}
      {dock.side.filter((tab) => tab !== "changes").map((tab) => (
        <SessionToolBody key={tab} side={dock.active === tab ? host : null} full={false}>
          <Suspense fallback={null}>{body(tab)}</Suspense>
        </SessionToolBody>
      ))}
    </>
  );
}
