import { useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { Check, ChevronDown, Plus, Search, Star, X } from "lucide-react";

import { HeaderIconButton } from "@/components/layout/IssueTabs";
import "./atoms-workspace.css";
import { SidebarFrame, SlidingSidebar } from "@/components/layout/AppShell";
import { useSidebarResize } from "@/components/ResizeHandle";
import { AGENT_NAMES } from "@/components/settings/agentConfig";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useAgentAvailability } from "@/hooks/useAgentAvailability";
import { LOCAL } from "@/lib/transport";
import { cn } from "@/lib/utils";
import type { Harness, SessionStatus } from "@/types/events";
import { AtomConversation } from "@/components/atoms/AtomConversation";
import AgentIcon from "@/components/AgentIcon";
import { acpLabel } from "@/lib/acpAgents";
import { stripTasks } from "@/lib/atomAsks";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import AtomAppearance from "./AtomAppearance";
import AtomAvatar from "./AtomAvatar";
import { atomPresence, type Atom, type AtomInventory, type AtomPresence, type AtomTask } from "./types";

export type AtomsPageProps = {
  sidebarCollapsed: boolean;
  detailsOpen: boolean;
  onToggleDetails: () => void;
  favorites: string[];
  onToggleFavorite: (id: string) => void;
  inventory: AtomInventory | null;
  error: string;
  act: <T>(command: string, args: Record<string, unknown>) => Promise<T>;
  /// The agent a new task would start on, offered first for a new Atom.
  harness: Harness;
  agents: Harness[];
  /// The Atom whose chat is shown; null while a task tab is lit.
  selectedId: string | null;
  onSelect: (id: string) => void;
  tasks: (atom: Atom) => AtomTask[];
  preview?: (sessionId: string) => string | undefined;
  status: (sessionId: string) => SessionStatus;
  thinking: (sessionId: string) => boolean;
  asking: ReadonlySet<string>;
  /// Tasks still waiting on something the chat draws no card for (`uncoveredAsks`).
  uncovered?: ReadonlySet<string>;
  chat: (atom: Atom) => ReactNode;
  composer: (atom: Atom) => ReactNode;
  onOpenSession: (id: string) => void;
};

/// Whether an Atom wants the reader: a card of its own or of a session it
/// started, or a reply nobody has read yet.
export function atomNeedsYou(atom: Atom, tasks: AtomTask[], status: SessionStatus, asking: ReadonlySet<string>) {
  return asking.has(atom.sessionId) || status === "completed" || tasks.some((t) => t.waiting);
}

/// Each Atom with what the list and the chat header draw for it.
function rosterOf(props: AtomsPageProps) {
  return (props.inventory?.atoms ?? []).map((atom) => {
    const tasks = props.tasks(atom);
    const status = props.status(atom.sessionId);
    return {
      atom, tasks,
      needs: atomNeedsYou(atom, tasks, status, props.asking),
      presence: atomPresence(status, props.thinking(atom.sessionId), props.asking.has(atom.sessionId), tasks),
    };
  });
}

/// The Atoms page: the list, the selected Atom's chat, and its panel. A task
/// tab hides the page and shows the task in the session column, with the list
/// (`AtomList`) as that column's sidebar.
export default function AtomsPage({ active = true, fullView = false, mainHost, ...props }: AtomsPageProps & {
  /// A task tab has its own docked list while this one is hidden.
  active?: boolean;
  fullView?: boolean;
  mainHost?: Ref<HTMLDivElement>;
}) {
  const { inventory, error, selectedId } = props;
  const selected = rosterOf(props).find((row) => row.atom.id === selectedId);
  const [creating, setCreating] = useState(false);
  return (
    <main aria-label="Atoms" className="flex min-w-0 flex-1">
      <SlidingSidebar open={!props.sidebarCollapsed} ready>
        <SidebarFrame>
          <AtomList {...props} currentId={selectedId} active={active} />
        </SidebarFrame>
      </SlidingSidebar>
      <div className="content-backdrop flex min-w-0 flex-1 flex-col">
        <div ref={mainHost} className={cn("flex min-h-0 min-w-0 flex-col overflow-hidden", fullView && "flex-1")} />
        {error && !inventory ? (
          <p role="alert" className="m-auto max-w-sm text-center text-ui text-destructive">{error}</p>
        ) : selected ? (
          <AtomView key={selected.atom.id} {...props} atom={selected.atom} childTasks={selected.tasks} presence={selected.presence} visible={!fullView} />
        ) : inventory && !inventory.atoms.length ? (
          <div className="m-auto flex max-w-sm flex-col items-center gap-3 text-center">
            <p className="text-ui text-muted-foreground">
              Atoms are always-on assistants. They answer questions, run work in your projects, and keep watch on it.
            </p>
            <Button size="sm" onClick={() => setCreating(true)}><Plus />New Atom</Button>
          </div>
        ) : null}
      </div>
      {creating && (
        <NewAtomDialog
          {...props}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            props.onSelect(id);
          }}
        />
      )}
    </main>
  );
}

/// The Atoms list with its search and New Atom. On the page's own sidebar for
/// an Atom's chat, and on the session column's for a task tab, so switching
/// between the two never moves the list.
export function AtomList({ active = true, ...props }: AtomsPageProps & {
  /// The Atom lit in the list: the one whose chat is shown, or the one that
  /// started the task on screen.
  currentId: string | null;
  active?: boolean;
}) {
  const { inventory, error, onSelect, currentId } = props;
  const { style, handle } = useSidebarResize({ reserveChatSpace: active && !props.sidebarCollapsed });
  const roster = rosterOf(props);
  const [creating, setCreating] = useState(false);
  const { favorites, onToggleFavorite } = props;
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const searchButton = useRef<HTMLButtonElement>(null);
  const filter = query.trim().toLocaleLowerCase();
  const matches = roster.filter(({ atom }) => (atom.name + " " + atom.role).toLocaleLowerCase().includes(filter));
  const closeSearch = () => {
    setSearching(false);
    setQuery("");
    requestAnimationFrame(() => searchButton.current?.focus());
  };

  function entry({ atom: item, presence, needs }: typeof roster[number], pinned: boolean) {
    return (
      <li key={item.id} className="group/atom relative min-w-0">
        <button type="button" className={pinned ? "atom-tile" : "atom-list-row"}
          aria-current={item.id === currentId ? "page" : undefined} onClick={() => onSelect(item.id)}>
          <span className="relative flex shrink-0">
            <AtomAvatar look={item.look} size={pinned ? 54 : 36} presence={presence} />
            {needs && <span aria-label="Needs you" className="atom-attention" />}
          </span>
          <span className="min-w-0">
            <span className="block truncate">{item.name}</span>
            {!pinned && <span className="block truncate text-xs text-muted-foreground">{props.preview?.(item.sessionId) || item.role || AGENT_NAMES[item.harness]}</span>}
          </span>
        </button>
        {!pinned && <Button variant="ghost" size="icon-xs" type="button" aria-label={`Pin ${item.name} to favorites`}
          className="absolute right-1 top-1/2 -translate-y-1/2 bg-background text-muted-foreground opacity-0 group-hover/atom:opacity-100 focus-visible:opacity-100"
          onClick={() => onToggleFavorite(item.id)}><Star /></Button>}
      </li>
    );
  }
  const pinned = matches.filter(({ atom }) => favorites.includes(atom.id));
  const others = matches.filter(({ atom }) => !favorites.includes(atom.id));
  return (
    <nav aria-label="Atoms list" style={style} className="relative flex min-w-0 shrink-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-1 px-3">
        {searching ? <>
          <Input autoFocus aria-label="Search Atoms" placeholder="Search Atoms" value={query}
            onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Escape") closeSearch(); }}
            className="h-7 min-w-0 flex-1" />
          <HeaderIconButton label="Close search" onClick={closeSearch}><X /></HeaderIconButton>
        </> : <>
          <h1 className="mr-auto text-sm font-medium">Atoms</h1>
          <Button ref={searchButton} variant="ghost" size="icon-sm" aria-label="Search Atoms" onClick={() => setSearching(true)}><Search /></Button>
          <HeaderIconButton label="New Atom" onClick={() => setCreating(true)}><Plus /></HeaderIconButton>
        </>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {pinned.length > 0 && <ul aria-label="Favorite Atoms" className="atom-favorites">{pinned.map(row => entry(row, true))}</ul>}
        {others.length > 0 && <ul aria-label="Other Atoms" className="grid gap-0.5">{others.map(row => entry(row, false))}</ul>}
        {filter && !matches.length && <p role="status" className="px-2 py-2 text-ui text-muted-foreground">No matching Atoms</p>}
        {!inventory && !error && <p className="px-2 py-2 text-ui text-muted-foreground">Loading…</p>}
      </div>
      {handle}
      {creating && (
        <NewAtomDialog
          {...props}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            onSelect(id);
          }}
        />
      )}
    </nav>
  );
}

/// Gives a cut-off label its full text on hover, and a label that fits none,
/// so a title already shown whole grows no tooltip. Read at hover time, since
/// whether it fits moves with the window.
function titleIfTruncated(event: React.PointerEvent<HTMLElement>) {
  const el = event.currentTarget;
  if (el.scrollWidth > el.clientWidth) el.title = el.textContent ?? "";
  else el.removeAttribute("title");
}

function AtomView({ atom, childTasks: tasks, presence, visible, ...props }: AtomsPageProps & {
  atom: Atom; childTasks: AtomTask[]; presence: AtomPresence; visible: boolean;
}) {
  const editor = useRef<HTMLDivElement>(null);
  const conversation = useMemo(() => ({ editor, sessionId: atom.sessionId, look: atom.look, presence }), [atom.sessionId, atom.look, presence]);
  // A task whose every wait is a card in the chat needs no row here. One still
  // waiting on something else — a secret request, or a card in a session the
  // task started, which stays with the task — keeps its row beside its card.
  const waiting = stripTasks(tasks, props.uncovered);
  return (
    <AtomConversation value={conversation}>
      <section aria-label={atom.name} className={cn("atom-conversation min-h-0 min-w-0 flex-1 flex-col", visible ? "flex" : "hidden")}>
        <header className="flex shrink-0 justify-center px-4 py-2">
          <Button type="button" variant="ghost" size="sm" className="atom-identity" aria-expanded={props.detailsOpen}
            aria-controls="atom-details" aria-label={`Toggle details for ${atom.name}`} onClick={props.onToggleDetails}>
            <AtomAvatar look={atom.look} size={24} presence={presence} />
            <span className="truncate">{atom.name}</span>
          </Button>
        </header>
        <div className="flex min-h-0 flex-1 flex-col">{props.chat(atom)}</div>
        {waiting.length > 0 && (
          <div role="status" className="mx-auto mb-2 w-full max-w-3xl px-4">
            <div className="rounded-xl border border-border bg-card px-3 py-2 shadow-(--shadow-card)">
              <p className="mb-1 text-ui font-medium">Waiting on you</p>
              {/* `minmax(0, 1fr)`, not the implicit `auto` track: a nowrap title
                  gives the row a min-content of its full length, and an `auto`
                  track grows to it past the card whatever `truncate` says. */}
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-0.5">
                {waiting.map((t) => (
                  <li key={t.item.sessionId} className="min-w-0">
                    <button
                      type="button"
                      className="flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-ui hover:bg-muted/50"
                      onClick={() => props.onOpenSession(t.item.sessionId)}
                    >
                      <span className="size-1.5 shrink-0 rounded-full bg-accent-command" />
                      <span className="min-w-0 flex-1 truncate" onPointerEnter={titleIfTruncated}>{t.item.title}</span>
                      <span className="shrink-0 text-muted-foreground">Open</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
        <div className="atom-composer shrink-0">{props.composer(atom)}</div>
      </section>
    </AtomConversation>
  );
}

function NewAtomDialog({ act, harness, agents, onClose, onCreated }: AtomsPageProps & {
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const availability = useAgentAvailability(LOCAL);
  const missing = (h: Harness) => availability?.some((a) => a.harness === h && !a.available) ?? false;
  const [name, setName] = useState("");
  const [look, setLook] = useState("carbon-blue");
  const [pick, setPick] = useState(harness);
  const agent = agents.includes(pick) && !missing(pick) ? pick : agents.find(h => !missing(h));
  const agentName = (h: Harness) => AGENT_NAMES[h] ?? acpLabel(h, LOCAL);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const create = async () => {
    if (!name.trim() || !agent || busy) return;
    setBusy(true);
    setError("");
    try {
      onCreated(await act<string>("atom_create", { name: name.trim(), look, harness: agent }));
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-h-[90dvh] max-w-sm overflow-y-auto" dismissible={!busy} showClose={!busy}>
        <DialogTitle>New Atom</DialogTitle>
        <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void create(); }}>
          <fieldset disabled={busy} className="grid min-w-0 gap-4">
            <AtomAppearance look={look} onChange={setLook}>
              <Input required autoFocus aria-label="Atom name" placeholder="Name your Atom" className="text-center"
                value={name} onChange={event => setName(event.target.value)} />
            </AtomAppearance>
            <div className="flex items-center justify-between gap-2">
              <span className="text-ui font-medium">Agent</span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" aria-label={agent ? "Agent: " + agentName(agent) : "Select agent"}>
                    {agent && <AgentIcon harness={agent} brand server={LOCAL} />}
                    {agent ? agentName(agent) : "Select agent"}<ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-max">
                  {agents.map(h => <DropdownMenuItem key={h} disabled={missing(h)} onSelect={() => setPick(h)}>
                    <AgentIcon harness={h} brand server={LOCAL} />{agentName(h)}
                    {missing(h) ? <span className="text-muted-foreground">Not installed</span> : h === agent && <Check className="ml-auto" />}
                  </DropdownMenuItem>)}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </fieldset>
          {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !agent || !name.trim()}>{busy ? "Creating…" : "Create"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
