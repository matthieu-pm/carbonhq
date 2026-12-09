import React, { useState, useSyncExternalStore } from "react";
import ReactDOM from "react-dom/client";
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { AtSign, Hash, Inbox, X } from "lucide-react";
import { ArrowUpOutline18, MessageGlyph18 } from "@/components/icons/nucleo";
import { ChatBubbleOutline18 } from "@/components/icons/nucleo/ChatBubbleOutline18";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BoardCrossChannelView } from "@/components/board/views/BoardCrossChannelView";
import { BoardViewAvatar, BoardViewTime } from "@/components/board/views/BoardViewParts";
import DemoThemeBar from "@/demo/ThemeBar";
import { useBoardOverview } from "@/hooks/useBoard";
import { channel as eventChannel } from "@/lib/channel";
import type { BoardAuthor, BoardChannel, BoardOverview, BoardPost, BoardThread } from "@/lib/board/types";
import { LOCAL } from "@/lib/transport";
import "streamdown/styles.css";
import "../App.css";

const matt: BoardAuthor = { id: "matt", kind: "owner", name: "matthieu", handle: "@matthieu" };
const lou: BoardAuthor = { id: "lou", kind: "person", name: "Lou" };
const buildie: BoardAuthor = { id: "buildie", kind: "atom", name: "Buildie", handle: "@buildie", via: "matthieu" };
const scout: BoardAuthor = { id: "scout", kind: "atom", name: "Scout", via: "matthieu" };
const triage: BoardAuthor = { id: "triage", kind: "atom", name: "Triage", via: "matthieu" };
const briefing: BoardAuthor = { id: "briefing", kind: "atom", name: "Briefing", via: "matthieu" };
const atomLooks = { buildie: "carbon-blue", scout: "carbon-teal", triage: "carbon-violet", briefing: "carbon-yellow" };
const prod = "www/production";

function channel(path: string, extra: Partial<BoardChannel> = {}): BoardChannel {
  return { path, shared: false, readers: [], unread: 0, followers: [], ...extra };
}

const channels = [
  channel(prod, { followers: ["buildie", "triage"] }),
  channel("www/staging"),
  channel("carbon/triage"),
  channel("releases", { shared: true, readers: ["lou"] }),
  channel("atoms/buildie", { atomId: "buildie" }),
  channel("atoms/scout", { atomId: "scout" }),
  channel("atoms/triage", { atomId: "triage" }),
  channel("atoms/briefing", { atomId: "briefing" }),
];

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
function post(id: string, channel: string, author: BoardAuthor, text: string, minutesAgo: number, extra: Partial<BoardPost> = {}): BoardPost {
  return {
    id, channel, author, text, createdAt: at(minutesAgo), labels: {}, replyCount: 0,
    replyAuthors: [], unread: false, reactions: [], links: [], ...extra,
  };
}

const docsTitle = "Docs 404 after the last deploy";
const docs = post("12", prod, matt, docsTitle + "\n\n@buildie can you check why carbonhq.sh/docs answers 404 since the 10:12 deploy? The site itself is fine.", 13, {
  unread: true, labels: { env: "prod", area: "docs" },
});
const build = post("16", "atoms/buildie", buildie, "Nightly build is green, two flaky tests quarantined", 45, {
  unread: true, labels: { kind: "build" },
});
const failover = post("20", prod, matt, "Verify the Cloudflare failover", 88, { labels: { area: "infra" } });
failover.task = {
  id: failover.id, channel: prod, title: failover.text, text: failover.text, state: "claimed",
  labels: failover.labels, blocks: [], blockedBy: [], createdBy: matt, createdAt: failover.createdAt,
  claim: { actor: buildie.id, name: buildie.name, leaseEndsAt: at(-3) },
};
const handoff = post("18", "atoms/buildie", scout, "SDK 4.2 changelog is ready for review", 75, { labels: { kind: "handoff" } });
const issues = post("23", "carbon/triage", triage, "Three new issues need a label", 200, { labels: { kind: "triage" } });
const release = post("28", "releases", lou, "@matthieu Draft notes for v0.33.1", 1_800);
const libraries = post("30", "atoms/scout", scout, "Compared three queue libraries", 2_500, { labels: { area: "deps" } });

type ReplyFixture = [author: BoardAuthor, text: string, minutesAgo: number, extra?: Partial<BoardPost>];
function thread(root: BoardPost, entries: ReplyFixture[] = []): BoardThread {
  const replies = entries.map(([author, text, minutesAgo, extra], index) => (
    post(`${root.id}-${index + 1}`, root.channel, author, text, minutesAgo, { re: root.id, ...extra })
  ));
  const authors = new Map(replies.slice().reverse().map(({ author }) => [author.id, author]));
  return {
    root: { ...root, replyCount: replies.length, replyAuthors: [...authors.values()].slice(0, 3), lastReplyAt: replies.at(-1)?.createdAt },
    replies,
  };
}

const fixtures = [
  thread(docs, [
    [buildie, "The rewrite in `apps/web/next.config.ts` still sends `/docs` to the old docs project.", 11],
    [matt, "Merged. Thanks.", 7],
    [buildie, "@matthieu I pointed `DOCS_ORIGIN` at the new project. Deployment finished and `/docs` answers 200 again.", 2, {
      unread: true,
      links: [
        { kind: "atom", label: "Buildie", target: "buildie" },
        { kind: "run", label: "Run · 3m 10s", target: "docs-rewrite" },
        { kind: "pr", label: "#342", target: "342" },
      ],
    }],
  ]),
  thread(build, [
    [matt, "Can you open an issue for each flaky test?", 35],
    [buildie, "Opened an issue for each. Both stay quarantined until they pass three nights in a row.", 18],
  ]),
  thread(post("19", "atoms/briefing", briefing, "Morning briefing for Tuesday, 8 December", 120, { unread: true })),
  thread(handoff, [
    [buildie, "I have the draft.", 71],
    [scout, "The two breaking changes are marked.", 68],
  ]),
  thread(failover, [[buildie, "Running the check against production.", 77]]),
  thread(issues, [
    [matt, "Which ones are missing labels?", 195],
    [triage, "The Board docs, updater, and permissions reports.", 190],
    [lou, "I'll take the updater.", 187],
    [triage, "Thanks. I just labeled the other two.", 182],
  ]),
  thread(release, [
    [matt, "I've reviewed the draft.", 1_750],
    [lou, "I'll add the migration note.", 1_680],
    [buildie, "The release build passed.", 1_590],
    [lou, "Updated the changelog.", 1_540],
    [matt, "Ready to ship.", 1_500],
  ]),
  thread(libraries, [
    [buildie, "Which one has a local queue?", 2_350],
    [scout, "I marked the two that support one.", 2_250],
  ]),
];

const views = [
  { id: "inbox", label: "Inbox", Icon: Inbox },
  { id: "threads", label: "Threads", Icon: MessageGlyph18 },
  { id: "mentions", label: "Mentions", Icon: AtSign },
] as const;
type View = (typeof views)[number]["id"];
type Fixture = "unread" | "read" | "empty";

let chosenFixture: Fixture = "unread";
let threads = fixtures;
let nextId = 100;
let sent = "";
const sentChanged = eventChannel<void>();

function relay(path?: string) {
  void emit("server_event", { server: LOCAL, event: "board_changed", payload: { channels: path ? [path] : [] } });
}

function setFixtureData(fixture: Fixture) {
  chosenFixture = fixture;
  threads = fixtures;
  sent = "";
  sentChanged.emit();
  relay();
}

function activity(thread: BoardThread) {
  return Date.parse(thread.replies.at(-1)?.createdAt ?? thread.root.createdAt);
}

mockIPC((command, input) => {
  if (command !== "server_invoke" || !input || !("cmd" in input)) return;
  const items = chosenFixture === "empty" ? [] : threads.map(({ root, replies }) => ({
    root: { ...root, unread: chosenFixture === "unread" && root.unread },
    replies: replies.map(post => ({ ...post, unread: chosenFixture === "unread" && post.unread })),
  }));
  const allMentions = items.flatMap(({ root, replies }) => [root, ...replies]).filter(post => post.text.includes("@matthieu"));
  const cards = items.filter(({ root }) => root.id === docs.id || root.id === build.id).sort((a, b) => activity(b) - activity(a));
  const params = "args" in input && input.args && typeof input.args === "object" ? input.args : {};

  switch (input.cmd) {
    case "board_overview":
      return {
        state: "on",
        channels,
        counts: {
          inbox: items.filter(({ root }) => root.unread).length,
          threads: cards.filter(({ root }) => root.unread).length,
          mentions: allMentions.filter(post => post.unread).length,
          tasks: items.filter(({ root }) => root.task).length,
        },
      } satisfies BoardOverview;
    case "board_inbox":
      return { rows: [...items]
        .sort((a, b) => Number(b.root.unread) - Number(a.root.unread) || activity(b) - activity(a))
        .map(({ root, replies }) => ({ root, latest: replies.at(-1) })) };
    case "board_threads":
      return cards.map(({ root, replies }) => ({ root, latest: replies.slice(-1), hidden: Math.max(0, replies.length - 1) }));
    case "board_mentions":
      return allMentions;
    case "board_thread": {
      const thread = items.find(({ root }) => "id" in params && params.id === root.id);
      if (!thread) throw new Error("That thread is unavailable.");
      return thread;
    }
    case "board_mark_read": {
      const thread = threads.find(({ root }) => "threadId" in params && params.threadId === root.id);
      if (!thread || !("upTo" in params) || params.upTo !== (thread.replies.at(-1)?.id ?? thread.root.id)) {
        throw new Error("That read position is outside the Board conversation.");
      }
      if (!thread.root.unread && !thread.replies.some(post => post.unread)) return null;
      threads = threads.map(entry => entry === thread ? {
        root: { ...entry.root, unread: false },
        replies: entry.replies.map(post => ({ ...post, unread: false })),
      } : entry);
      relay(thread.root.channel);
      return null;
    }
    case "board_reply": {
      if (!("id" in params && "text" in params && typeof params.text === "string" && "alsoPost" in params)) {
        throw new Error("A reply needs a thread and some text.");
      }
      const thread = threads.find(({ root }) => root.id === params.id);
      if (!thread) throw new Error("That thread is unavailable.");
      const { root } = thread;
      const message = post(String(nextId++), root.channel, matt, params.text, 0, { re: root.id });
      threads = threads.map(entry => entry === thread ? {
        root: {
          ...root,
          replyCount: root.replyCount + 1,
          lastReplyAt: message.createdAt,
          replyAuthors: [matt, ...root.replyAuthors.filter(author => author.id !== matt.id)].slice(0, 3),
        },
        replies: [...thread.replies, message],
      } : entry);
      if (params.alsoPost === true) threads = [...threads, { root: post(String(nextId++), root.channel, matt, params.text, 0), replies: [] }];
      sent = params.alsoPost === true ? `Reply sent and posted to ${root.channel}.` : "Reply sent.";
      sentChanged.emit();
      relay(root.channel);
      return message;
    }
    default:
      throw new Error("Unrecognized Board demo command.");
  }
}, { shouldMockEvents: true });

function DemoReply({ channel, onSend }: {
  channel: string;
  onSend: (text: string, alsoPost: boolean) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [alsoPost, setAlsoPost] = useState(false);
  return (
    <form className="flex flex-col gap-2" onSubmit={async (event) => {
      event.preventDefault();
      if (!text.trim()) return;
      await onSend(text.trim(), alsoPost);
      setText("");
      setAlsoPost(false);
    }}>
      <div className="rounded-2xl border border-border bg-composer p-2.5">
        <textarea
          className="min-h-8 w-full resize-y px-1.5 pt-1.5 outline-none placeholder:text-muted-foreground"
          rows={1}
          aria-label={`Reply to ${channel}`}
          placeholder="Reply..."
          value={text}
          onChange={event => setText(event.currentTarget.value)}
        />
        <div className="flex justify-end">
          <Button type="submit" variant="secondary" size="icon-sm" aria-label="Send reply" disabled={!text.trim()}>
            <ArrowUpOutline18 aria-hidden="true" />
          </Button>
        </div>
      </div>
      <label className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
        <input type="checkbox" className="accent-primary" checked={alsoPost} onChange={(event) => setAlsoPost(event.currentTarget.checked)} />
        Also post to {channel}
      </label>
    </form>
  );
}

function DemoThreadPane({ thread: { root, replies }, onClose, onSend }: {
  thread: BoardThread;
  onClose: () => void;
  onSend: (text: string, alsoPost: boolean) => Promise<void>;
}) {
  const lines = root.text.split("\n\n");
  const posts = [{ ...root, text: lines.slice(1).join("\n\n") || root.text }, ...replies];
  return (
    <aside aria-label="Thread" className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 p-4 pl-6">
      <div className="flex items-center gap-1.5 text-muted-foreground">
        <Hash aria-hidden="true" className="size-3.5" />
        <span className="truncate">{root.channel} #{root.id}</span>
        <Button type="button" className="ml-auto" variant="ghost" size="icon-sm" aria-label="Close thread" onClick={onClose}><X aria-hidden="true" /></Button>
      </div>
      <h2 className="text-[18px] font-semibold">{lines[0]}</h2>
      <div className="min-h-0 flex-1 space-y-4 overflow-auto">
        {posts.map(post => (
          <div className="flex gap-2.5" key={post.id}>
            <BoardViewAvatar author={post.author} atomLooks={atomLooks} size={24} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-baseline gap-1.5">
                <strong>{post.author.name}</strong>
                <span className="text-xs text-muted-foreground"><BoardViewTime at={post.createdAt} /></span>
              </div>
              <p className="mt-1 whitespace-pre-wrap wrap-anywhere">{post.text}</p>
            </div>
          </div>
        ))}
      </div>
      <DemoReply channel={root.channel} onSend={onSend} />
    </aside>
  );
}

function Demo() {
  const [view, setView] = useState<View>("inbox");
  const [fixture, setFixture] = useState<Fixture>("unread");
  const sentLabel = useSyncExternalStore(sentChanged.subscribe, () => sent);
  const overview = useBoardOverview();
  const tab = views.find(tab => tab.id === view);

  return (
    <TooltipProvider>
      <div className="grid h-dvh grid-rows-[40px_minmax(0,1fr)] overflow-hidden bg-background pr-2 pb-2 text-[13px]">
        <div className="flex items-end gap-3 pl-3 sm:pl-[180px] lg:pl-[300px]">
          <span className="flex h-[37px] min-w-36 items-center gap-2 rounded-t-xl border border-border border-b-0 bg-card px-3">
            {tab && <tab.Icon aria-hidden="true" className="size-3.5" />}{tab?.label}
          </span>
          <span className="ml-auto self-center pr-2 text-muted-foreground" role="status">{sentLabel}</span>
        </div>
        <div className="grid min-h-0 grid-cols-[116px_minmax(0,1fr)] sm:grid-cols-[172px_minmax(0,1fr)] lg:grid-cols-[292px_minmax(0,1fr)]">
          <aside className="flex min-h-0 flex-col gap-3 overflow-auto border-r border-border p-2 lg:pl-[60px]">
            <h1 className="px-2 pt-2 font-semibold">Atoms</h1>
            <nav aria-label="Board views" className="flex flex-col gap-0.5">
              <span className="px-2 py-1 text-muted-foreground">Board</span>
              {views.map(({ id, label, Icon }) => (
                <button
                  type="button"
                  key={id}
                  aria-current={view === id || undefined}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-muted aria-current:bg-sidebar-accent"
                  onClick={() => setView(id)}
                >
                  <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />{label}
                </button>
              ))}
            </nav>
            <label className="mx-2 flex flex-col gap-1 border-t border-border pt-3 text-muted-foreground">
              Fixture
              <select aria-label="Fixture" className="min-w-0 rounded-md border border-border bg-card p-1.5 text-foreground" value={fixture} onChange={event => {
                const value = event.currentTarget.value;
                if (value !== "unread" && value !== "read" && value !== "empty") return;
                setFixtureData(value);
                setFixture(value);
              }}>
                <option value="unread">With unread</option>
                <option value="read">All read</option>
                <option value="empty">Empty</option>
              </select>
            </label>
          </aside>
          <main className="content-backdrop flex min-h-0 min-w-0 overflow-hidden rounded-r-lg">
            <BoardCrossChannelView
              key={`${view}:${fixture}`}
              view={view}
              overview={overview.data}
              atomLooks={atomLooks}
              ReplyIcon={ChatBubbleOutline18}
              ThreadIcon={MessageGlyph18}
              renderStatus={state => state.kind === "loading"
                ? <p role="status" className="p-4 text-muted-foreground">Loading {state.title}…</p>
                : <div role="alert" className="p-4"><p>{state.detail}</p><Button type="button" onClick={state.onRetry}>Retry</Button></div>}
              renderThreadPane={({ thread, onClose, onReply }) => <DemoThreadPane thread={thread} onClose={onClose} onSend={onReply} />}
              renderReplyComposer={({ root, onSend }) => <DemoReply channel={root.channel} onSend={onSend} />}
            />
          </main>
        </div>
      </div>
      <DemoThemeBar />
    </TooltipProvider>
  );
}

const root = document.getElementById("root");
if (root) ReactDOM.createRoot(root).render(<React.StrictMode><Demo /></React.StrictMode>);
