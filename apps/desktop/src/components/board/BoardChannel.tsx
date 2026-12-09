import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";

import type { Atom } from "@/components/atoms/types";
import type { ChannelReaders } from "@/components/automations/BoardFields";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import { useBoardFeed, useBoardThread } from "@/hooks/useBoard";
import type { BoardChannel as Channel, BoardFeed, BoardPost } from "@/lib/board/types";
import { invoke, listen, LOCAL } from "@/lib/transport";
import type { AgentEvent } from "@/types/events";
import { BoardChannelView } from "./BoardChannelView";
import type { BoardMention } from "./BoardComposer";
import { BoardPostingNotice } from "./BoardPostingNotice";
import type { BoardLink } from "./BoardPostRow";
import { BoardThreadPane } from "./BoardThreadPane";
import { BoardState } from "./BoardState";

export function BoardChannel({ channel, atoms, threadId, onThread, onLink, onRefreshOverview, onTask }: {
  channel: Channel;
  threadId?: string;
  onThread: (id?: string) => void;
  atoms: readonly Atom[];
  onLink: (link: BoardLink) => void;
  onRefreshOverview: () => void;
  onTask: () => void;
}) {
  const { path } = channel;
  const [mentionRequest, setMentionRequest] = useState<{ postId: string }>();
  const [reading, setReading] = useState<ReadonlyMap<string, string>>(new Map());
  const [older, setOlder] = useState<BoardFeed>();
  const [readError, setReadError] = useState("");
  const [postingAccess, setPostingAccess] = useState<ChannelReaders>();
  const accessRevision = useRef(0);
  const sessions = atoms.map((atom) => atom.sessionId).join("\n");
  useEffect(() => {
    const ids = new Set(sessions.split("\n").filter(Boolean));
    if (!ids.size) return;
    const unlisten = listen<AgentEvent>("agent_event", ({ server, payload: event }) => {
      if (server !== LOCAL || !ids.has(event.sessionId) || event.subagent) return;
      const message = event.payload;
      if (message.type !== "user_message" && message.type !== "turn_completed") return;
      // The Atom delivery carries its own sender and a server-authored fence.
      const root = message.type === "user_message"
        && message.from?.sessionId === event.sessionId && message.from.title.startsWith("Board: ")
        ? /^<board_message [^\n]*? id="\d+" thread="(\d+)"/m.exec(message.text)?.[1]
        : undefined;
      setReading((previous) => {
        if (previous.get(event.sessionId) === root) return previous;
        const next = new Map(previous);
        if (root) next.set(event.sessionId, root);
        else next.delete(event.sessionId);
        return next;
      });
    });
    const reconnect = listen("live_state", ({ server }) => {
      if (server === LOCAL) setReading((previous) => previous.size ? new Map() : previous);
    });
    return () => {
      void unlisten.then((remove) => remove(), () => {});
      void reconnect.then((remove) => remove(), () => {});
    };
  }, [sessions]);
  const feed = useBoardFeed(path);
  const thread = useBoardThread(threadId);

  useEffect(() => {
    if (!threadId || !channel.shared) return;
    const revision = ++accessRevision.current;
    void invoke<ChannelReaders>("board_channel", { channel: path }, LOCAL).then((value) => {
      if (revision === accessRevision.current) setPostingAccess(value);
    }, () => {
      if (revision === accessRevision.current) setPostingAccess(undefined);
    });
    return () => { accessRevision.current++; };
  }, [channel, path, threadId]);
  const feedPosts = feed.data?.posts;
  const [unread, setUnread] = useState<{ first?: string }>();
  if (feedPosts && !unread) setUnread({ first: feedPosts.find((post) => post.unread)?.id });
  const markedChannel = useRef<string>(undefined);
  const markedThread = useRef<{ id: string; cursor: string }>(undefined);

  useEffect(() => {
    const post = feedPosts?.at(-1);
    if (!post || markedChannel.current === post.id) return;
    if (markedChannel.current && !feedPosts?.some((entry) => entry.unread)) return;
    markedChannel.current = post.id;
    void invoke("board_mark_read", { channel: path, upTo: post.id }, LOCAL).catch((reason) => setReadError(String(reason)));
  }, [feedPosts, path]);

  useEffect(() => {
    if (!threadId || !thread.data) return;
    const post = thread.data.replies.at(-1) ?? thread.data.root;
    if (markedThread.current?.id === threadId && markedThread.current.cursor === post.id) return;
    markedThread.current = { id: threadId, cursor: post.id };
    void invoke("board_mark_read", { threadId, upTo: post.id }, LOCAL).catch((reason) => setReadError(String(reason)));
  }, [thread.data, threadId]);

  function refresh() {
    feed.refresh();
    thread.refresh();
    onRefreshOverview();
  }

  const mentions = useMemo<BoardMention[]>(() => atoms.flatMap((atom) => {
    const identity = atom.board?.profile ? `@${atom.board.profile}` : atom.board?.mention;
    if (!identity) return [];
    return [{
      id: atom.id, name: atom.name, look: atom.look, handle: identity, role: atom.role,
      wakes: channel.followers.includes(atom.id),
    }];
  }), [atoms, channel.followers]);

  const posts = useMemo(() => {
    const current = new Map((feedPosts ?? []).map((post) => [post.id, post]));
    return [...(older?.posts.filter((post) => !current.has(post.id)) ?? []), ...current.values()];
  }, [feedPosts, older]);
  const wakes = atoms.flatMap((atom) => {
    const postId = reading.get(atom.sessionId);
    const mention = mentions.find((entry) => entry.id === atom.id);
    return postId && mention ? [{ postId, atom: mention }] : [];
  });
  const before = older ? older.before : feed.data?.before;
  const loadOlder = before ? async () => {
    const result = await invoke<BoardFeed>("board_feed", { channel: path, before }, LOCAL);
    setOlder(previous => ({ ...result, posts: [...result.posts, ...(previous?.posts ?? [])] }));
  } : undefined;

  const onReact = async (id: string, emoji: string, on: boolean) => {
    await invoke("board_react", { id, emoji, on }, LOCAL);
    refresh();
  };
  if (!feed.data && feed.error) return <BoardState kind="error" detail={feed.error} onRetry={feed.refresh} />;
  if (!feed.data) return <BoardState kind="loading" title={path} />;

  const closeThread = () => {
    markedThread.current = undefined;
    setMentionRequest(undefined);
    onThread(undefined);
  };
  const postingNotice = channel.shared && postingAccess?.exists && !postingAccess.private && !postingAccess.allowed
    ? <BoardPostingNotice channel={path} readers={postingAccess.others} onAllow={async () => {
        await invoke("board_allow_channel", { channel: path, allowed: true }, LOCAL);
        accessRevision.current++;
        setPostingAccess({ ...postingAccess, allowed: true });
        refresh();
      }} />
    : undefined;
  const threadPane = threadId && (thread.data ? <BoardThreadPane thread={thread.data} mentions={mentions} onClose={closeThread}
    postingNotice={postingNotice}
    onLink={onLink} onReact={onReact} error={thread.error} onRetry={thread.refresh} mentionRequest={mentionRequest?.postId === threadId ? mentionRequest : undefined} onReply={async (text, alsoPost, attachments) => {
      await invoke<BoardPost>("board_reply", { id: threadId, text, alsoPost, attachments }, LOCAL);
      refresh();
    }} /> : <section aria-label="Thread" className="board-thread">
      <header className="board-thread-header"><span className="flex-1">Thread</span>
        <HeaderIconButton label="Close thread" onClick={closeThread}><X /></HeaderIconButton>
      </header>
      {thread.error ? <BoardState kind="error" detail={thread.error} onRetry={thread.refresh} /> : <BoardState kind="loading" title="Thread" />}
    </section>);

  return <>
    {(readError || feed.error) && <div role="alert" className="flex items-center justify-between gap-2 px-4 py-1 text-xs text-destructive">
      {readError || feed.error}
      <button type="button" className="underline" onClick={() => {
        markedChannel.current = undefined;
        markedThread.current = undefined;
        setReadError("");
        refresh();
      }}>Retry</button>
    </div>}
    <BoardChannelView channel={channel} posts={posts} mentions={mentions} firstUnread={unread?.first}
      thread={threadPane} threadId={threadId} wakes={wakes} onOpenThread={(id) => { setMentionRequest(undefined); onThread(id); }}
      onWake={(id) => { setMentionRequest({ postId: id }); onThread(id); }} onLoadOlder={loadOlder}
      onPost={async (text, labels, attachments) => {
        await invoke<BoardPost>("board_post", { channel: path, text, labels, attachments }, LOCAL);
        refresh();
      }} onReact={onReact} onMakeTask={async (id) => {
        await invoke("board_make_task", { fromPostId: id }, LOCAL);
        refresh();
        onTask();
      }} onLink={onLink} />
  </>;
}
