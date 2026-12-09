import { useState, type ReactNode } from "react";
import { CircleAlert, Hash, X } from "lucide-react";

import { HeaderIconButton } from "@/components/layout/IssueTabs";
import type { BoardThread } from "@/lib/board/types";
import { BoardComposer, type BoardMention } from "./BoardComposer";
import { BoardPostRow, type BoardLink } from "./BoardPostRow";
import "./board.css";

export function BoardThreadPane({ thread, mentions, onReply, onClose, onLink, onReact, disabled, title, mentionRequest, error, onRetry, postingNotice }: {
  thread: BoardThread;
  mentions?: readonly BoardMention[];
  onReply: (text: string, alsoPost: boolean, attachments?: string[]) => Promise<void>;
  onClose: () => void;
  onLink?: (link: BoardLink) => void;
  onReact?: (id: string, emoji: string, on: boolean) => Promise<void>;
  disabled?: boolean;
  title?: string;
  mentionRequest?: { postId: string };
  error?: string | null;
  onRetry?: () => void;
  postingNotice?: ReactNode;
}) {
  const { root, replies } = thread;
  return (
    <section className="board-thread" aria-label="Thread" data-board-drop>
      <header className="board-thread-header">
        <Hash className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{root.channel} #{root.id}</span>
        <HeaderIconButton label="Close thread" onClick={onClose}><X /></HeaderIconButton>
      </header>
      <div className="board-thread-scroll" key={root.id}>
        <h2>{title || root.task?.title || root.labels.title || root.text.trim().split("\n")[0]?.replace(/^#+\s+/, "") || "Thread"}</h2>
        {!!Object.keys(root.labels).length && <div className="board-chips board-thread-labels">
          {Object.entries(root.labels).map(([key, value]) => <span className="board-chip" key={key}>{key}={value}</span>)}
        </div>}
        <BoardPostRow post={root} mentions={mentions} onLink={onLink} onReact={onReact} />
        {replies.map((reply) => <BoardPostRow key={reply.id} post={reply} mentions={mentions} onLink={onLink} onReact={onReact}
          selected={reply.unread} />)}
        {error && <div className="board-thread-error" role="alert">
          <CircleAlert className="size-4 shrink-0" />
          <span>{error}</span>
          {onRetry && <button type="button" className="ml-auto underline" onClick={onRetry}>Retry</button>}
        </div>}
        {postingNotice}
        {root.labels["carbon.ask"] === "secret"
          // Board refuses any reply here but a decline, since a value typed in could be the secret (#367).
          ? <p className="mt-3 text-ui text-muted-foreground">This card takes no replies. Provide the secret on the card, or deny it there.</p>
          : <ReplyBox root={root.id} channel={root.channel} mentions={mentions} onReply={onReply} disabled={disabled} mentionRequest={mentionRequest} />}
      </div>
    </section>
  );
}

function ReplyBox({ root, channel, mentions, onReply, disabled, mentionRequest }: Pick<Parameters<typeof BoardThreadPane>[0], "mentions" | "onReply" | "disabled" | "mentionRequest"> & { root: string; channel: string }) {
  const [alsoPost, setAlsoPost] = useState(false);
  return (
    <div className="board-thread-reply">
      <BoardComposer placeholder="Reply…" draftKey={`board-thread:${channel}:${root}`} mentions={mentions} disabled={disabled} mentionRequest={mentionRequest}
        onSend={async (text, _labels, attachments) => { await onReply(text, alsoPost, attachments); setAlsoPost(false); }} />
      <label className="board-also-post">
        <input type="checkbox" checked={alsoPost} disabled={disabled} onChange={(event) => setAlsoPost(event.currentTarget.checked)} />
        Also post to {channel}
      </label>
    </div>
  );
}
