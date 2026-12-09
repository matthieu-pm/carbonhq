import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import type { Atom, AtomBoard } from "@/components/atoms/types";
import { XmarkOutline18 } from "@/components/icons/nucleo";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import { Button } from "@/components/ui/button";
import { useBoardInbox, useBoardMentions, useBoardThread, useBoardThreads } from "@/hooks/useBoard";
import type { BoardOverview } from "@/lib/board/types";
import { invoke, LOCAL } from "@/lib/transport";
import { BoardComposer, type BoardMention } from "../BoardComposer";
import { BoardState } from "../BoardState";
import { BoardThreadPane } from "../BoardThreadPane";
import type { AtomLooks } from "./BoardViewParts";
import { InboxView } from "./InboxView";
import { MentionsView } from "./MentionsView";
import { ThreadsView } from "./ThreadsView";

type View = "inbox" | "threads" | "mentions";
type Reply = ComponentProps<typeof ThreadsView>["onReply"];
type Composer = ComponentProps<typeof ThreadsView>["renderReplyComposer"];
type OpenLink = ComponentProps<typeof ThreadsView>["onOpenLink"];
type GetMentions = (channel: string) => readonly BoardMention[];

export type BoardViewAtom = Pick<Atom, "id" | "name" | "role" | "look"> & {
  board?: Pick<AtomBoard, "mention" | "profile">;
};

type ViewProps = {
  overview?: BoardOverview;
  atomLooks?: AtomLooks;
  onOpenThread: (id: string) => void;
};

type ListProps = ViewProps & { selectedThreadId?: string };

function ReadError({ detail, onRetry }: { detail: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex items-center justify-between gap-2 px-4 py-1 text-xs text-destructive">
      {detail}
      <Button type="button" size="xs" variant="ghost" onClick={onRetry}>Retry</Button>
    </div>
  );
}

function BoardResults<T>({ query, title, children }: {
  query: { data?: T; error: string | null; refresh: () => void };
  title: string;
  children: (data: T) => ReactNode;
}) {
  if (query.data === undefined) {
    return query.error
      ? <BoardState kind="error" detail={query.error} onRetry={query.refresh} />
      : <BoardState kind="loading" title={title} />;
  }
  return (
    <>
      {query.error && <ReadError detail={query.error} onRetry={query.refresh} />}
      {children(query.data)}
    </>
  );
}

function LiveInbox({ overview, atomLooks, onOpenThread, selectedThreadId }: ListProps) {
  const inbox = useBoardInbox();
  return (
    <BoardResults query={inbox} title="Inbox">
      {data => <InboxView
        rows={data.rows}
        channels={overview?.channels}
        unreadCount={overview?.counts.inbox}
        atomLooks={atomLooks}
        selectedThreadId={selectedThreadId}
        onOpenThread={onOpenThread}
      />}
    </BoardResults>
  );
}

function LiveMentions({ overview, atomLooks, onOpenThread, selectedThreadId }: ListProps) {
  const mentions = useBoardMentions();
  return (
    <BoardResults query={mentions} title="Mentions">
      {posts => <MentionsView
        posts={posts}
        channels={overview?.channels}
        unreadCount={overview?.counts.mentions}
        atomLooks={atomLooks}
        selectedThreadId={selectedThreadId}
        onOpenThread={onOpenThread}
      />}
    </BoardResults>
  );
}

function InlineReply({ root, onSend, mentions }: Parameters<Composer>[0] & { mentions: readonly BoardMention[] }) {
  const [alsoPost, setAlsoPost] = useState(false);
  return (
    <div>
      <BoardComposer placeholder="Reply…" draftKey={`board-thread:${root.channel}:${root.id}`} mentions={mentions}
        onSend={async (text) => { await onSend(text, alsoPost); setAlsoPost(false); }} />
      <label className="board-also-post">
        <input type="checkbox" checked={alsoPost} onChange={(event) => setAlsoPost(event.currentTarget.checked)} />
        Also post to {root.channel}
      </label>
    </div>
  );
}

function LiveThreads({ overview, atomLooks, onOpenThread, getMentions, onOpenLink }: ViewProps & {
  getMentions: GetMentions;
  onOpenLink?: OpenLink;
}) {
  const threads = useBoardThreads();
  return (
    <BoardResults query={threads} title="Threads">
      {cards => <ThreadsView
        cards={cards}
        channels={overview?.channels}
        atomLooks={atomLooks}
        getMentions={getMentions}
        onOpenThread={onOpenThread}
        onReply={reply}
        onOpenLink={onOpenLink}
        renderReplyComposer={({ root, onSend }) => <InlineReply root={root} onSend={onSend} mentions={getMentions(root.channel)} />}
      />}
    </BoardResults>
  );
}

async function reply({ id, text, alsoPost }: Parameters<Reply>[0]) {
  await invoke("board_reply", { id, text, alsoPost }, LOCAL);
}

async function react(id: string, emoji: string, on: boolean) {
  await invoke("board_react", { id, emoji, on }, LOCAL);
}

function LiveThread({ id, onClose, getMentions, onOpenLink }: {
  id: string;
  onClose: () => void;
  getMentions: GetMentions;
  onOpenLink?: OpenLink;
}) {
  const thread = useBoardThread(id);
  const [readError, setReadError] = useState<string>();
  const [retryRead, setRetryRead] = useState(0);
  const upTo = thread.data?.replies.at(-1)?.id ?? thread.data?.root.id;
  useEffect(() => {
    if (!upTo) return;
    let open = true;
    setReadError(undefined);
    void invoke("board_mark_read", { threadId: id, upTo }, LOCAL).catch((error: unknown) => {
      if (open) setReadError(error instanceof Error ? error.message : String(error));
    });
    return () => { open = false; };
  }, [id, upTo, retryRead]);

  return (
    <div className="board-cross-channel-thread">
      {readError && <ReadError detail={readError} onRetry={() => setRetryRead(attempt => attempt + 1)} />}
      {thread.data ? (
        <BoardThreadPane thread={thread.data} mentions={getMentions(thread.data.root.channel)} onClose={onClose}
          onLink={onOpenLink} onReact={react} error={thread.error} onRetry={thread.refresh}
          onReply={(text, alsoPost) => reply({ id, text, alsoPost })} />
      ) : (
        <>
          <div className="board-thread-header justify-between">
            Thread
            <HeaderIconButton label="Close thread" onClick={onClose}><XmarkOutline18 /></HeaderIconButton>
          </div>
          {thread.error
            ? <BoardState kind="error" detail={thread.error} onRetry={thread.refresh} />
            : <BoardState kind="loading" title="Thread" />}
        </>
      )}
    </div>
  );
}

/// Only the active view subscribes to its list, and opening a thread marks that thread alone.
export function BoardCrossChannelView({ view, overview, atoms, onOpenLink }: {
  view: View;
  overview?: BoardOverview;
  atoms: readonly BoardViewAtom[];
  onOpenLink?: OpenLink;
}) {
  const [threadId, setThreadId] = useState<string>();
  const atomLooks = Object.fromEntries(atoms.map(atom => [atom.id, atom.look]));
  const viewProps = { overview, atomLooks, onOpenThread: setThreadId };

  function getMentions(path: string): BoardMention[] {
    const followers = overview?.channels.find(channel => channel.path === path)?.followers;
    return atoms.flatMap(atom => {
      const handle = atom.board?.mention || (atom.board?.profile ? `@${atom.board.profile}` : "");
      if (!handle) return [];
      return [{
        id: atom.id, name: atom.name, look: atom.look, handle, role: atom.role,
        wakes: followers?.includes(atom.id) ?? false,
      }];
    });
  }

  return (
    <div className="board-cross-channel" data-thread-open={Boolean(threadId)}>
      <div className="board-cross-channel-list">
        {view === "inbox" && <LiveInbox {...viewProps} selectedThreadId={threadId} />}
        {view === "threads" && <LiveThreads {...viewProps} getMentions={getMentions} onOpenLink={onOpenLink} />}
        {view === "mentions" && <LiveMentions {...viewProps} selectedThreadId={threadId} />}
      </div>
      {threadId && <LiveThread key={threadId} id={threadId} onClose={() => setThreadId(undefined)}
        getMentions={getMentions} onOpenLink={onOpenLink} />}
    </div>
  );
}
