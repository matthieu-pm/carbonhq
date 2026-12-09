import type { ReactNode } from "react";

import type { BoardOverview } from "@/lib/board/types";
import { BOARD_LABELS, type BoardRoute } from "./BoardSidebar";
import { BoardState } from "./BoardState";

export function BoardView({ route, overview, error, loading, offline, refresh, open, onSettings, onCreate, channel }: {
  route: BoardRoute;
  overview?: BoardOverview;
  error?: string | null;
  loading?: boolean;
  offline?: boolean;
  refresh: () => void;
  open: (route: BoardRoute) => void;
  onSettings: () => void;
  onCreate: () => void;
  channel: (path: string) => ReactNode;
}) {
  if (offline) return <BoardState kind="offline" onRetry={refresh} />;
  if (overview?.state === "off") return <BoardState kind="off" onSettings={onSettings} />;
  if (error || overview?.state === "error") return <BoardState kind="error" detail={error || overview?.detail || "Board couldn’t read its messages."} onRetry={refresh} />;
  if (!overview && loading) return <BoardState kind="loading" title={route.kind === "channel" ? route.path : BOARD_LABELS[route.kind]} />;

  switch (route.kind) {
    case "channel": return channel(route.path);
    case "inbox":
    case "threads":
    case "mentions":
    case "tasks": {
      const firstAtom = overview?.channels.find((entry) => entry.atomId);
      if (!overview?.channels.some((entry) => entry.unread) && !overview?.counts[route.kind]) {
        return <BoardState kind="empty" onCreate={onCreate} onAtom={firstAtom && {
          path: firstAtom.path,
          open: () => open({ kind: "channel", path: firstAtom.path }),
        }} />;
      }
      return <div className="board-state"><h1>{BOARD_LABELS[route.kind]}</h1></div>;
    }
  }
}
