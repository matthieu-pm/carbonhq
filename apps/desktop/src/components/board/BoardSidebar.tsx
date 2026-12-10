import { useState } from "react";
import { Archive, AtSign, Hash, Inbox, Plus, UsersRound } from "lucide-react";

import { ClipboardCheckGlyph18, MsgWriting, Thread } from "@/components/icons/nucleo";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { BoardOverview } from "@/lib/board/types";
import { daysLeft } from "./BoardChannelDelete";
import "./board.css";
import { OPENS_TAB } from "@/lib/newTabIntent";

export const BOARD_VIEWS = ["inbox", "threads", "mentions", "tasks"] as const;
export type BoardViewName = typeof BOARD_VIEWS[number];
/// `thread` is the thread open beside the list, kept on the route so each
/// Atoms tab remembers its own and Back closes it.
export type BoardRoute = { kind: BoardViewName; thread?: string } | { kind: "channel"; path: string; thread?: string };

export const BOARD_LABELS = { inbox: "Inbox", threads: "Threads", mentions: "Mentions", tasks: "Tasks" } satisfies Record<BoardViewName, string>;

const ICONS = { inbox: Inbox, threads: Thread, mentions: AtSign, tasks: ClipboardCheckGlyph18 };

export function boardRouteKey(route: BoardRoute) {
  return route.kind === "channel" ? `board:channel:${route.path}` : `board:${route.kind}`;
}

export function BoardRouteIcon({ route, atom, className = "size-4 shrink-0" }: { route: BoardRoute; atom?: boolean; className?: string }) {
  const Icon = route.kind === "channel" ? atom ? MsgWriting : Hash : ICONS[route.kind];
  return <Icon className={className} aria-hidden />;
}

export function BoardSidebar({ overview, route, onOpen, onCreate }: {
  overview?: BoardOverview;
  route?: BoardRoute;
  onOpen: (route: BoardRoute) => void;
  onCreate: () => void;
}) {
  const channels = overview?.channels.filter((channel) => !channel.atomId && !channel.archived) ?? [];
  // A deleted Atom's channel is archived like any other, so it lands here too.
  const archived = overview?.channels.filter((channel) => channel.archived) ?? [];

  return (
    <div className="board-sidebar">
      <section aria-label="Board">
        <h2 className="board-sidebar-heading">Board</h2>
        {BOARD_VIEWS.map((kind) => (
          <button type="button" {...OPENS_TAB} className="board-sidebar-row" key={kind} aria-current={route?.kind === kind ? "page" : undefined}
            onClick={() => onOpen({ kind })}>
            <BoardRouteIcon route={{ kind }} />
            <span className="truncate">{BOARD_LABELS[kind]}</span>
            <span className="board-sidebar-mark">{overview?.counts[kind] || undefined}</span>
          </button>
        ))}
      </section>
      <section aria-label="Channels">
        <div className="board-sidebar-heading">
          <h2>Channels</h2>
          <HeaderIconButton label="Create channel" size="icon-xs" disabled={overview?.state !== "on"} onClick={onCreate}>
            <Plus />
          </HeaderIconButton>
        </div>
        {channels.map((channel) => (
          <button type="button" {...OPENS_TAB} className="board-sidebar-row" key={channel.path}
            aria-current={route?.kind === "channel" && route.path === channel.path ? "page" : undefined}
            onClick={() => onOpen({ kind: "channel", path: channel.path })}>
            <BoardRouteIcon route={{ kind: "channel", path: channel.path }} />
            <span className="truncate">{channel.path}</span>
            <span className="board-sidebar-mark">
              {channel.shared && <UsersRound className="size-3" aria-label="Shared channel" />}
              {channel.unread > 0 && <span className="board-unread" aria-label={`${channel.unread} unread`} />}
            </span>
          </button>
        ))}
        {overview?.state === "on" && !channels.length && <p className="px-2 pt-1.5 text-xs text-muted-foreground">Channels you make show here.</p>}
      </section>
      {archived.length > 0 && <section aria-label="Archived">
        <h2 className="board-sidebar-heading">Archived</h2>
        {archived.map((channel) => {
          const left = daysLeft(channel.archived!.purgeAt);
          return <button type="button" {...OPENS_TAB} className="board-sidebar-row" key={channel.path} data-archived=""
            aria-current={route?.kind === "channel" && route.path === channel.path ? "page" : undefined}
            onClick={() => onOpen({ kind: "channel", path: channel.path })}>
            <Archive className="size-4 shrink-0" aria-hidden />
            <span className="truncate">{channel.path}</span>
            <span className="board-sidebar-mark" title="Removed for good after this many days">{left}d</span>
          </button>;
        })}
      </section>}
      <h2 className="board-sidebar-heading">Atoms</h2>
    </div>
  );
}

export function CreateBoardChannelDialog({ onClose, onCreate }: { onClose: () => void; onCreate: (path: string) => Promise<void> }) {
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New channel</DialogTitle>
          <DialogDescription>Only you can read the channel until you share it.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={async (event) => {
          event.preventDefault();
          if (!path.trim() || busy) return;
          setError("");
          setBusy(true);
          try { await onCreate(path.trim()); } catch (reason) { setError(String(reason)); } finally { setBusy(false); }
        }}>
          <Input autoFocus required aria-label="Channel name" placeholder="project/releases" value={path}
            disabled={busy} onChange={(event) => setPath(event.currentTarget.value)} />
          {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !path.trim()}>{busy ? "Creating…" : "Create channel"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
