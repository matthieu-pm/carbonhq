import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { XmarkOutline18 } from "@/components/icons/nucleo";
import { Button } from "@/components/ui/button";
import { useBoardInbox, useBoardMentions, useBoardThread, useBoardThreads } from "@/hooks/useBoard";
import type { BoardOverview, BoardPost, BoardThread } from "@/lib/board/types";
import { invoke, LOCAL } from "@/lib/transport";
import type { AtomLooks, BoardIcon } from "./BoardViewParts";
import { InboxView } from "./InboxView";
import { MentionsView } from "./MentionsView";
import { ThreadsView } from "./ThreadsView";

type View = "inbox" | "threads" | "mentions";
type Status = { kind: "loading"; title: string } | { kind: "error"; detail: string; onRetry: () => void };
type RenderStatus = (state: Status) => ReactNode;
type Reply = ComponentProps<typeof ThreadsView>["onReply"];
type Composer = ComponentProps<typeof ThreadsView>["renderReplyComposer"];
type OpenLink = ComponentProps<typeof ThreadsView>["onOpenLink"];
type ThreadPane = {
  thread: BoardThread;
  onClose: () => void;
  onReply: (text: string, alsoPost: boolean) => Promise<void>;
  onReact: (id: string, emoji: string, on: boolean) => Promise<void>;
  error: string | null;
  onRetry: () => void;
};

type ViewProps = {
  overview?: BoardOverview;
  atomLooks?: AtomLooks;
  onOpenThread: (id: string) => void;
  renderStatus: RenderStatus;
};

type ListProps = ViewProps & {
  ReplyIcon: BoardIcon;
  selectedThreadId?: string;
};

function ReadError({ detail, onRetry }: { detail: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex items-center justify-between gap-2 px-4 py-1 text-xs text-destructive">
      {detail}
      <Button type="button" size="xs" variant="ghost" onClick={onRetry}>Retry</Button>
    </div>
  );
}

function BoardResults<T>({ query, title, renderStatus, children }: {
  query: { data?: T; error: string | null; refresh: () => void };
  title: string;
  renderStatus: RenderStatus;
  children: (data: T) => ReactNode;
}) {
  if (query.data === undefined) {
    return renderStatus(query.error
      ? { kind: "error", detail: query.error, onRetry: query.refresh }
      : { kind: "loading", title });
  }
  return (
    <>
      {query.error && <ReadError detail={query.error} onRetry={query.refresh} />}
      {children(query.data)}
    </>
  );
}

function LiveInbox({ overview, atomLooks, onOpenThread, renderStatus, ReplyIcon, selectedThreadId }: ListProps) {
  const inbox = useBoardInbox();
  return (
    <BoardResults query={inbox} title="Inbox" renderStatus={renderStatus}>
      {data => <InboxView
        rows={data.rows}
        channels={overview?.channels}
        unreadCount={overview?.counts.inbox}
        atomLooks={atomLooks}
        ReplyIcon={ReplyIcon}
        selectedThreadId={selectedThreadId}
        onOpenThread={onOpenThread}
      />}
    </BoardResults>
  );
}

function LiveMentions({ overview, atomLooks, onOpenThread, renderStatus, ReplyIcon, selectedThreadId }: ListProps) {
  const mentions = useBoardMentions();
  return (
    <BoardResults query={mentions} title="Mentions" renderStatus={renderStatus}>
      {posts => <MentionsView
        posts={posts}
        channels={overview?.channels}
        unreadCount={overview?.counts.mentions}
        atomLooks={atomLooks}
        ReplyIcon={ReplyIcon}
        selectedThreadId={selectedThreadId}
        onOpenThread={onOpenThread}
      />}
    </BoardResults>
  );
}

function LiveThreads({ overview, atomLooks, onOpenThread, renderStatus, ThreadIcon, onReply, onOpenLink, renderReplyComposer }: ViewProps & {
  ThreadIcon: BoardIcon;
  onReply: Reply;
  onOpenLink?: OpenLink;
  renderReplyComposer: Composer;
}) {
  const threads = useBoardThreads();
  return (
    <BoardResults query={threads} title="Threads" renderStatus={renderStatus}>
      {cards => <ThreadsView
        cards={cards}
        channels={overview?.channels}
        atomLooks={atomLooks}
        ThreadIcon={ThreadIcon}
        onOpenThread={onOpenThread}
        onReply={onReply}
        onOpenLink={onOpenLink}
        renderReplyComposer={renderReplyComposer}
      />}
    </BoardResults>
  );
}

async function reply({ id, text, alsoPost }: Parameters<Reply>[0]) {
  await invoke<BoardPost>("board_reply", { id, text, alsoPost }, LOCAL);
}

async function react(id: string, emoji: string, on: boolean) {
  await invoke<BoardPost>("board_react", { id, emoji, on }, LOCAL);
}

function LiveThread({ id, onClose, renderPane, renderStatus }: {
  id: string;
  onClose: () => void;
  renderPane: (props: ThreadPane) => ReactNode;
  renderStatus: RenderStatus;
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
      {thread.data ? renderPane({
        thread: thread.data,
        onClose,
        onReply: (text, alsoPost) => reply({ id, text, alsoPost }),
        onReact: react,
        error: thread.error,
        onRetry: thread.refresh,
      }) : (
        <>
          <div className="flex h-11 shrink-0 items-center justify-between px-4 text-muted-foreground">
            Thread
            <Button type="button" size="icon-sm" variant="ghost" aria-label="Close thread" onClick={onClose}>
              <XmarkOutline18 aria-hidden="true" />
            </Button>
          </div>
          {renderStatus(thread.error
            ? { kind: "error", detail: thread.error, onRetry: thread.refresh }
            : { kind: "loading", title: "Thread" })}
        </>
      )}
    </div>
  );
}

/// Only the active view subscribes to its list, and opening a thread marks that thread alone.
export function BoardCrossChannelView({ view, overview, atomLooks, ReplyIcon, ThreadIcon, renderStatus, renderThreadPane, renderReplyComposer, onOpenLink }: {
  view: View;
  overview?: BoardOverview;
  atomLooks?: AtomLooks;
  ReplyIcon: BoardIcon;
  ThreadIcon: BoardIcon;
  renderStatus: RenderStatus;
  renderThreadPane: (props: ThreadPane) => ReactNode;
  renderReplyComposer: Composer;
  onOpenLink?: OpenLink;
}) {
  const [threadId, setThreadId] = useState<string>();
  const viewProps = { overview, atomLooks, onOpenThread: setThreadId, renderStatus };
  return (
    <div className="board-cross-channel" data-thread-open={Boolean(threadId)}>
      <div className="board-cross-channel-list">
        {view === "inbox" && <LiveInbox {...viewProps} ReplyIcon={ReplyIcon} selectedThreadId={threadId} />}
        {view === "threads" && <LiveThreads
          {...viewProps}
          ThreadIcon={ThreadIcon}
          onReply={reply}
          onOpenLink={onOpenLink}
          renderReplyComposer={renderReplyComposer}
        />}
        {view === "mentions" && <LiveMentions {...viewProps} ReplyIcon={ReplyIcon} selectedThreadId={threadId} />}
      </div>
      {threadId && <LiveThread
        key={threadId}
        id={threadId}
        onClose={() => setThreadId(undefined)}
        renderPane={renderThreadPane}
        renderStatus={renderStatus}
      />}
    </div>
  );
}
