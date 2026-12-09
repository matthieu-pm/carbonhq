import { useId, useRef, useState, type ReactNode } from "react";
import { ExternalLink, GitPullRequest } from "lucide-react";
import { Markdown } from "@/components/chat/Markdown";
import { BoltGlyph18, MessageGlyph18, MicrochipGlyph18 } from "@/components/icons/nucleo";
import { MagnifierOutline18 } from "@/components/icons/nucleo/MagnifierOutline18";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { BoardChannel, BoardPost, BoardThreadCard } from "@/lib/board/types";
import { BoardViewAvatar, BoardViewChannelIcon, BoardViewEmpty, BoardViewSearch, BoardViewTime, type AtomLooks, type BoardIcon } from "./BoardViewParts";

type BoardViewLink = BoardPost["links"][number];

const linkIcons = {
  atom: MicrochipGlyph18,
  run: BoltGlyph18,
  session: MessageGlyph18,
  pr: GitPullRequest,
  url: ExternalLink,
} satisfies Record<BoardViewLink["kind"], BoardIcon>;

const names = new Intl.ListFormat(undefined, { type: "conjunction" });

type Reply = { id: string; text: string; alsoPost: boolean };
type ReplyComposer = {
  root: BoardPost;
  onSend: (text: string, alsoPost: boolean) => Promise<void>;
};

type ThreadsViewProps = {
  cards: readonly BoardThreadCard[];
  channels?: readonly BoardChannel[];
  atomLooks?: AtomLooks;
  ThreadIcon: BoardIcon;
  onOpenThread: (id: string) => void;
  onReply: (reply: Reply) => Promise<void>;
  onOpenLink?: (link: BoardViewLink) => void;
  renderReplyComposer: (props: ReplyComposer) => ReactNode;
};

function ThreadMessage({ post, atomLooks, onOpenLink }: {
  post: BoardPost;
  atomLooks?: AtomLooks;
  onOpenLink?: ThreadsViewProps["onOpenLink"];
}) {
  return (
    <div className="board-thread-message">
      <BoardViewAvatar author={post.author} atomLooks={atomLooks} size={28} />
      <div className="min-w-0">
        <div className="board-thread-byline">
          <span className="font-semibold">{post.author.name}</span>
          {post.author.via && <span className="text-muted-foreground">via {post.author.via}</span>}
          <span className="text-muted-foreground"><BoardViewTime at={post.createdAt} /></span>
        </div>
        <Markdown className="board-thread-markdown">{post.text}</Markdown>
        {post.links.length > 0 && (
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {post.links.map((link, index) => {
              const Icon = linkIcons[link.kind];
              const contents = <><Icon aria-hidden="true" size={12} className="text-muted-foreground" />{link.label}</>;
              return (
                <li key={JSON.stringify([link.kind, link.target, index])}>
                  {onOpenLink
                    ? <button type="button" className="board-view-chip board-view-chip-action" onClick={() => onOpenLink(link)}>{contents}</button>
                    : <span className="board-view-chip">{contents}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function ThreadPreview({ card: { root, latest, hidden }, channel, atomLooks, onOpenThread, onReply, onOpenLink, renderReplyComposer }: {
  card: BoardThreadCard;
  channel?: BoardChannel;
} & Pick<ThreadsViewProps, "atomLooks" | "onOpenThread" | "onReply" | "onOpenLink" | "renderReplyComposer">) {
  const newest = latest.reduce<BoardPost | undefined>((mostRecent, post) => (
    !mostRecent || Date.parse(post.createdAt) >= Date.parse(mostRecent.createdAt) ? post : mostRecent
  ), undefined);
  const hiddenCount = hidden + latest.length - Number(!!newest);
  const peopleById = new Map(
    [root.author, ...root.replyAuthors, ...latest.map(post => post.author)]
      .map(author => [`${author.kind}:${author.id}`, author.name]),
  );
  const people = names.format([...peopleById.values()]);

  return (
    <article className="board-thread-card">
      <header className="board-thread-card-heading">
        <h2 className="min-w-0">
          <button type="button" className="board-thread-channel" onClick={() => onOpenThread(root.id)}>
            <BoardViewChannelIcon path={root.channel} channel={channel} atomLooks={atomLooks} size={14} />
            <span className="truncate" title={root.channel}>{root.channel}</span>
          </button>
        </h2>
        <span className="truncate text-xs text-muted-foreground" title={people}>· {people}</span>
        {latest.some(post => post.unread) && (
          <span className="board-thread-new board-view-positive">
            <span className="board-view-dot" data-unread="true" aria-hidden="true" />New reply
          </span>
        )}
      </header>
      <ThreadMessage post={root} atomLooks={atomLooks} onOpenLink={onOpenLink} />
      {hiddenCount > 0 && (
        <button type="button" className="board-thread-more" onClick={() => onOpenThread(root.id)}>
          {hiddenCount} more {hiddenCount === 1 ? "reply" : "replies"}
        </button>
      )}
      {newest && <ThreadMessage post={newest} atomLooks={atomLooks} onOpenLink={onOpenLink} />}
      {renderReplyComposer({ root, onSend: (text, alsoPost) => onReply({ id: root.id, text, alsoPost }) })}
    </article>
  );
}

/// Each card keeps its inline reply attached to the thread root it previews.
export function ThreadsView({
  cards, channels, atomLooks, ThreadIcon, onOpenThread, onReply, onOpenLink, renderReplyComposer,
}: ThreadsViewProps) {
  const heading = useId();
  const searchButton = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const term = query.trim().toLocaleLowerCase();
  const shown = term ? cards.filter(({ root, latest }) => (
    [root.channel, ...[root, ...latest].flatMap(post => [post.text, post.author.name])]
      .some(value => value.toLocaleLowerCase().includes(term))
  )) : cards;

  function toggleSearch() {
    if (searchOpen) setQuery("");
    setSearchOpen(!searchOpen);
  }

  return (
    <section className="board-view" aria-labelledby={heading}>
      <div className="board-view-heading board-threads-heading">
        <ThreadIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <h1 id={heading}>Threads</h1>
        <p className="truncate text-xs text-muted-foreground">Threads you started, replied to or were mentioned in</p>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              ref={searchButton}
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="Search threads"
              aria-expanded={searchOpen}
              className="ml-auto text-muted-foreground"
              onClick={toggleSearch}
            >
              <MagnifierOutline18 aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Search threads</TooltipContent>
        </Tooltip>
      </div>
      {searchOpen && (
        <div className="mx-4">
          <BoardViewSearch value={query} onChange={setQuery} label="Search threads" autoFocus onEscape={() => {
            setSearchOpen(false);
            searchButton.current?.focus();
          }} />
        </div>
      )}
      <div className="board-view-scroll">
        {shown.length ? (
          <div className="board-threads-cards">
            {shown.map(card => (
              <ThreadPreview
                key={card.root.id}
                card={card}
                channel={channels?.find(channel => channel.path === card.root.channel)}
                atomLooks={atomLooks}
                onOpenThread={onOpenThread}
                onReply={onReply}
                onOpenLink={onOpenLink}
                renderReplyComposer={renderReplyComposer}
              />
            ))}
          </div>
        ) : (
          <BoardViewEmpty
            Icon={ThreadIcon}
            title={term ? "No matching threads" : "No threads yet"}
            action={term && <Button type="button" size="sm" variant="outline" onClick={() => setQuery("")}>Clear search</Button>}
          >
            {term ? "Try another search." : "Threads you start, reply to, or get mentioned in will appear here."}
          </BoardViewEmpty>
        )}
      </div>
    </section>
  );
}
