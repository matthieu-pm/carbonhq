import { useState, type ComponentProps, type ReactNode } from "react";
import { AtSign, GitPullRequest, Link2, MoreHorizontal, SmilePlus } from "lucide-react";

import AtomAvatar from "@/components/atoms/AtomAvatar";
import LinkMark from "@/components/browser/LinkMark";
import { Markdown } from "@/components/chat/Markdown";
import { MsgWriting, ClipboardCheckGlyph18, QuickTimerGlyph18 } from "@/components/icons/nucleo";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { BoardAuthor, BoardPost } from "@/lib/board/types";
import { safeLinkUrl } from "@/lib/linkMark";
import { OPENS_TAB } from "@/lib/newTabIntent";
import { openLink } from "@/lib/openLink";
import { cn } from "@/lib/utils";
import type { BoardMention } from "./BoardComposer";

export type BoardLink = BoardPost["links"][number];

const TIMES = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const REACTIONS = [
  ["thumbsup", "👍"],
  ["heart", "❤️"],
  ["tada", "🎉"],
  ["eyes", "👀"],
  ["white_check_mark", "✅"],
  ["rocket", "🚀"],
];

function reactionGlyph(name: string) {
  const code = name === "+1" ? "thumbsup" : name;
  return REACTIONS.find(([value]) => value === code)?.[1] ?? `:${name}:`;
}
const LINK_ICONS = { run: QuickTimerGlyph18, session: MsgWriting, pr: GitPullRequest, atom: MsgWriting, url: Link2 };

export function boardTime(at: string) {
  const time = new Date(at);
  return Number.isNaN(time.valueOf()) ? "" : TIMES.format(time);
}

export function BoardAvatar({ author, mentions = [], size = 28 }: {
  author: BoardAuthor; mentions?: readonly BoardMention[]; size?: number;
}) {
  if (author.kind === "atom") {
    const look = mentions.find((atom) => atom.id === author.id || atom.handle === author.handle || atom.name === author.name)?.look;
    return <span aria-label={author.name} className="shrink-0"><AtomAvatar look={look ?? "molecule"} presence="idle" size={size} /></span>;
  }
  return <span aria-label={author.name} className="board-person" style={{ width: size, height: size, fontSize: Math.round(size / 2) }}>
    {author.name.slice(0, 1).toLocaleUpperCase()}
  </span>;
}

function mentionText(text: ReactNode): ReactNode {
  if (Array.isArray(text)) return text.map((part, index) => <span key={index}>{mentionText(part)}</span>);
  if (typeof text !== "string") return text;
  return text.split(/(^|\s)(@[\w-]+(?:\/[\w-]+)?)/g).map((part, index) => index % 3 === 2
    ? <strong key={index} className="board-link-ink">{part}</strong>
    : part);
}

type MarkdownComponents = NonNullable<ComponentProps<typeof Markdown>["components"]>;

/// A link in a message, Markdown or bare URL alike: underlined, behind its
/// service's mark or its site's favicon, and opened in the Board's Browser.
/// `OPENS_TAB` is what turns ⌘-click and middle-click into a background tab.
/// Anything but `http(s)` draws as its text, so no `javascript:` is clickable.
function BoardAnchor({ href, onLink, children }: { href?: string; onLink?: (link: BoardLink) => void; children?: ReactNode }) {
  const url = safeLinkUrl(href);
  if (!url) return <>{children}</>;
  return <a href={url.href} {...OPENS_TAB} className="board-link" onClick={(event) => {
    event.preventDefault();
    if (onLink) onLink({ kind: "url", label: url.href, target: url.href });
    else openLink(url.href, event);
  }}><LinkMark href={url.href} className="board-link-mark" />{children}</a>;
}

export function BoardPostRow({ post, mentions = [], onLink, onReply, onWake, onMakeTask, onReact, selected, children, defaultActionsOpen }: {
  post: BoardPost;
  mentions?: readonly BoardMention[];
  onLink?: (link: BoardLink) => void;
  onReply?: () => void;
  onWake?: () => void;
  onMakeTask?: () => Promise<void>;
  onReact?: (id: string, emoji: string, on: boolean) => Promise<void>;
  selected?: boolean;
  children?: ReactNode;
  defaultActionsOpen?: boolean;
}) {
  const [error, setError] = useState("");
  const [reacting, setReacting] = useState<string | null>(null);
  const [makingTask, setMakingTask] = useState(false);
  const react = async (emoji: string) => {
    if (!onReact || reacting) return;
    setError("");
    setReacting(emoji);
    try {
      await onReact(post.id, emoji, !post.reactions.some((reaction) => reaction.emoji === emoji && reaction.mine));
    } catch (reason) {
      setError(String(reason));
    } finally { setReacting(null); }
  };
  const makeTask = async () => {
    if (!onMakeTask || makingTask) return;
    setError("");
    setMakingTask(true);
    try { await onMakeTask(); } catch (reason) { setError(String(reason)); } finally { setMakingTask(false); }
  };
  const components: MarkdownComponents = {
    p: ({ children: content }) => <p>{mentionText(content)}</p>,
    a: ({ href, children: text }) => <BoardAnchor href={href} onLink={onLink}>{text}</BoardAnchor>,
  };
  return (
    <article aria-label={`Post by ${post.author.name}`} className={cn("board-post", selected && "board-post-selected")}
      data-actions-open={defaultActionsOpen || undefined}>
      <BoardAvatar author={post.author} mentions={mentions} />
      <div className="board-post-body">
        <div className="board-post-byline">
          <strong>{post.author.name}</strong>
          {post.author.via && <span>via {post.author.via}</span>}
          <time dateTime={post.createdAt}>{boardTime(post.createdAt)}</time>
        </div>
        <Markdown components={components} className="board-markdown">{post.text}</Markdown>
        {post.links.length > 0 && <div className="board-chips">
          {post.links.map((link, index) => {
            const Icon = LINK_ICONS[link.kind];
            const icon = link.kind === "url" && safeLinkUrl(link.target) ? <LinkMark href={link.target} /> : <Icon />;
            return onLink ? <button type="button" {...OPENS_TAB} className="board-chip" key={index} onClick={() => onLink(link)}>
              {icon}{link.label}
            </button> : <span className="board-chip" key={index}>{icon}{link.label}</span>;
          })}
        </div>}
        {post.reactions.length > 0 && <div className="board-chips" aria-label="Reactions">
          {post.reactions.map(({ emoji, count, mine }) => (
            <button type="button" key={emoji} className="board-chip" aria-pressed={mine} aria-label={`${emoji} ${count}`}
              disabled={!onReact || !!reacting} onClick={() => void react(emoji)}>{reactionGlyph(emoji)} {count}</button>
          ))}
        </div>}
        {children}
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      </div>
      {(onReact || onReply || onWake || onMakeTask) && <div className="board-post-actions" role="group" aria-label="Message actions">
        {onReact && <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-xs" aria-label="React"><SmilePlus /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {REACTIONS.map(([name, glyph]) => (
              <DropdownMenuItem disabled={!!reacting} key={name}
                onSelect={() => void react(post.reactions.find(({ emoji }) => reactionGlyph(emoji) === glyph)?.emoji ?? name)}>
                {glyph}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>}
        {onReply && <Button type="button" variant="ghost" size="sm" onClick={onReply}><MsgWriting />Reply</Button>}
        {onWake && <HeaderIconButton label="Wake an Atom" onClick={onWake}><AtSign /></HeaderIconButton>}
        {onMakeTask && !post.task && <HeaderIconButton label="Make a task" onClick={() => void makeTask()} disabled={makingTask}><ClipboardCheckGlyph18 /></HeaderIconButton>}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-xs" aria-label="More message actions"><MoreHorizontal /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => {
              setError("");
              if (!navigator.clipboard) {
                setError("The clipboard is unavailable.");
                return;
              }
              void navigator.clipboard.writeText(post.text).catch((reason) => setError(String(reason)));
            }}>Copy message</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>}
    </article>
  );
}
