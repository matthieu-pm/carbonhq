import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Plus, Search, Star, X } from "lucide-react";

import { HeaderIconButton } from "@/components/layout/IssueTabs";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import "./atoms-workspace.css";
import { SidebarFrame, SlidingSidebar } from "@/components/layout/AppShell";
import { useSidebarResize } from "@/components/ResizeHandle";
import { AGENT_NAMES } from "@/components/settings/agentConfig";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input, inputClassName } from "@/components/ui/input";
import { useAgentAvailability } from "@/hooks/useAgentAvailability";
import { LOCAL } from "@/lib/transport";
import { cn } from "@/lib/utils";
import type { Harness, SessionStatus } from "@/types/events";
import { AtomConversation } from "@/components/atoms/AtomConversation";
import AtomAvatar from "./AtomAvatar";
import AtomLookPicker from "./AtomLookPicker";
import { atomPresence, TEMPLATES, type Atom, type AtomInventory, type AtomPresence, type AtomTask } from "./types";

export type AtomsPageProps = {
  sidebarCollapsed: boolean;
  inventory: AtomInventory | null;
  error: string;
  act: <T>(command: string, args: Record<string, unknown>) => Promise<T>;
  timezone: () => string;
  /// The agent a new task would start on, offered first for a new Atom.
  harness: Harness;
  agents: Harness[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  tasks: (atom: Atom) => AtomTask[];
  preview?: (sessionId: string) => string | undefined;
  status: (sessionId: string) => SessionStatus;
  thinking: (sessionId: string) => boolean;
  asking: ReadonlySet<string>;
  chat: (atom: Atom) => ReactNode;
  composer: (atom: Atom) => ReactNode;
  onOpenSession: (id: string) => void;
};

/// Whether an Atom wants the reader: a card of its own or of a session it
/// started, or a reply nobody has read yet.
export function atomNeedsYou(atom: Atom, tasks: AtomTask[], status: SessionStatus, asking: ReadonlySet<string>) {
  return asking.has(atom.sessionId) || status === "completed" || tasks.some((t) => t.waiting);
}

/// The Atoms page: the list, the selected Atom's chat, and its panel.
export default function AtomsPage(props: AtomsPageProps) {
  const { inventory, error, selectedId, onSelect } = props;
  const { style, handle } = useSidebarResize({ reserveChatSpace: !props.sidebarCollapsed });
  const atoms = inventory?.atoms ?? [];
  const roster = atoms.map((atom) => {
    const tasks = props.tasks(atom);
    const status = props.status(atom.sessionId);
    return {
      atom, tasks,
      needs: atomNeedsYou(atom, tasks, status, props.asking),
      presence: atomPresence(status, props.thinking(atom.sessionId), props.asking.has(atom.sessionId), tasks),
    };
  });
  const selected = roster.find((row) => row.atom.id === selectedId) ?? roster[0];
  const atom = selected?.atom;
  const [creating, setCreating] = useState(false);
  const [favorites, setFavorites] = useLocalStorage<string[]>("carbon.atoms.favorites", []);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const searchButton = useRef<HTMLButtonElement>(null);
  const filter = query.trim().toLocaleLowerCase();
  const matches = roster.filter(({ atom }) => (atom.name + " " + atom.role).toLocaleLowerCase().includes(filter));
  const toggleFavorite = (id: string) => setFavorites(ids => ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id]);
  const closeSearch = () => {
    setSearching(false);
    setQuery("");
    requestAnimationFrame(() => searchButton.current?.focus());
  };

  function entry({ atom: item, presence, needs }: typeof roster[number], pinned: boolean) {
    return (
      <li key={item.id} className="group/atom relative min-w-0">
        <button type="button" className={pinned ? "atom-tile" : "atom-list-row"}
          aria-current={item.id === atom?.id ? "page" : undefined} onClick={() => onSelect(item.id)}>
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
          onClick={() => toggleFavorite(item.id)}><Star /></Button>}
      </li>
    );
  }
  const pinned = matches.filter(({ atom }) => favorites.includes(atom.id));
  const others = matches.filter(({ atom }) => !favorites.includes(atom.id));
  useEffect(() => {
    if (atom && atom.id !== selectedId) onSelect(atom.id);
  }, [atom, selectedId, onSelect]);
  return (
    <main aria-label="Atoms" className="flex min-w-0 flex-1">
      <SlidingSidebar open={!props.sidebarCollapsed} ready>
        <SidebarFrame>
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
          </nav>
        </SidebarFrame>
      </SlidingSidebar>
      <div className="content-backdrop flex min-w-0 flex-1">
        {error && !inventory ? (
          <p role="alert" className="m-auto max-w-sm text-center text-ui text-destructive">{error}</p>
        ) : selected ? (
          <AtomView key={selected.atom.id} {...props} atom={selected.atom} childTasks={selected.tasks} presence={selected.presence}
            favorite={favorites.includes(selected.atom.id)} onToggleFavorite={() => toggleFavorite(selected.atom.id)} />
        ) : inventory ? (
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
            onSelect(id);
          }}
        />
      )}
    </main>
  );
}

function AtomView({ atom, childTasks: tasks, presence, favorite, onToggleFavorite, ...props }: AtomsPageProps & {
  atom: Atom; childTasks: AtomTask[]; presence: AtomPresence; favorite: boolean; onToggleFavorite: () => void;
}) {
  const editor = useRef<HTMLDivElement>(null);
  const conversation = useMemo(() => ({ editor, sessionId: atom.sessionId, look: atom.look, presence }), [atom.sessionId, atom.look, presence]);
  const waiting = tasks.filter((t) => t.waiting);
  const [confirm, setConfirm] = useState<{ kind: "reset" | "delete"; harness?: Harness } | null>(null);
  const [choosingLook, setChoosingLook] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [error, setError] = useState("");
  const run = async (command: string, args: Record<string, unknown>) => {
    setError("");
    try {
      await props.act(command, args);
    } catch (e) {
      setError(String(e));
    }
  };
  return (
    <AtomConversation value={conversation}>
      <section aria-label={atom.name} className="atom-conversation flex min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 justify-center px-4 py-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="atom-identity" aria-label={`Actions for ${atom.name}`}>
                <AtomAvatar look={atom.look} size={24} presence={presence} />
                <span className="truncate">{atom.name}</span><ChevronDown className="size-3 text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" className="w-max min-w-0 max-w-(--radix-dropdown-menu-content-available-width)">
              <DropdownMenuItem onSelect={onToggleFavorite}><Star className={favorite ? "fill-current" : undefined} />{favorite ? "Remove from favorites" : "Pin to favorites"}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setRenaming(true)}>Rename…</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setChoosingLook(true)}>Choose look…</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setConfirm({ kind: "reset" })}>Reset chat…</DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>Switch agent</DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-max min-w-0">
                  {props.agents.filter((h) => h !== atom.harness).map((h) => (
                    <DropdownMenuItem key={h} onSelect={() => setConfirm({ kind: "reset", harness: h })}>
                      {AGENT_NAMES[h] ?? h}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setConfirm({ kind: "delete" })}>
                Delete…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>
        {error && <p role="alert" className="px-4 pt-2 text-ui text-destructive">{error}</p>}
        <div className="flex min-h-0 flex-1 flex-col">{props.chat(atom)}</div>
        {waiting.length > 0 && (
          <div role="status" className="mx-auto mb-2 w-full max-w-3xl px-4">
            <div className="rounded-xl border border-border bg-card px-3 py-2 shadow-(--shadow-card)">
              <p className="mb-1 text-ui font-medium">Waiting on you</p>
              <ul className="grid gap-0.5">
                {waiting.map((t) => (
                  <li key={t.item.sessionId}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-ui hover:bg-muted/50"
                      onClick={() => props.onOpenSession(t.item.sessionId)}
                    >
                      <span className="size-1.5 shrink-0 rounded-full bg-accent-command" />
                      <span className="min-w-0 flex-1 truncate">{t.item.title}</span>
                      <span className="text-muted-foreground">Open</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
        <div className="atom-composer shrink-0">{props.composer(atom)}</div>
      </section>
      {choosingLook && (
        <AtomLookPicker look={atom.look} onClose={() => setChoosingLook(false)}
          onPick={(look) => props.act<void>("atom_set_look", { id: atom.id, look })} />
      )}
      {renaming && (
        <RenameDialog
          name={atom.name}
          onClose={() => setRenaming(false)}
          onSave={async (name) => {
            await props.act("atom_rename", { id: atom.id, name });
            setRenaming(false);
          }}
        />
      )}
      <AlertDialog open={!!confirm} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirm?.kind === "delete"
                ? `Delete ${atom.name}?`
                : confirm?.harness
                  ? `Move ${atom.name} to ${AGENT_NAMES[confirm.harness] ?? confirm.harness}?`
                  : `Reset ${atom.name}'s chat?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.kind === "delete"
                ? "Its chat, role, memory and routines are deleted. Sessions it started stay."
                : "The chat starts over and the old transcript is deleted. Its role, memory, routines and the sessions it started stay."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              destructive={confirm?.kind === "delete"}
              onClick={() => {
                if (!confirm) return;
                void run(
                  confirm.kind === "delete" ? "atom_delete" : "atom_reset",
                  confirm.kind === "delete" ? { id: atom.id } : { id: atom.id, harness: confirm.harness ?? null },
                );
              }}
            >
              {confirm?.kind === "delete" ? "Delete" : confirm?.harness ? "Move" : "Reset"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AtomConversation>
  );
}

function RenameDialog({ name, onClose, onSave }: {
  name: string;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
}) {
  const [value, setValue] = useState(name);
  const [error, setError] = useState("");
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-w-sm">
        <DialogTitle>Rename</DialogTitle>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            onSave(value).catch((err) => setError(String(err)));
          }}
        >
          <Input autoFocus required value={value} onChange={(e) => setValue(e.target.value)} />
          {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button disabled={!value.trim()}>Save</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function NewAtomDialog({ act, timezone, harness, agents, onClose, onCreated }: AtomsPageProps & {
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const availability = useAgentAvailability(LOCAL);
  const missing = (h: Harness) => availability?.some((a) => a.harness === h && !a.available) ?? false;
  const [template, setTemplate] = useState<string>("blank");
  const [agent, setAgent] = useState<Harness>(agents.includes(harness) ? harness : agents[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const create = async () => {
    setBusy(true);
    setError("");
    try {
      onCreated(await act<string>("atom_create", { template, harness: agent, timezone: timezone() }));
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-w-lg" dismissible={!busy} showClose={!busy}>
        <DialogTitle>New Atom</DialogTitle>
        <div role="radiogroup" aria-label="Template" className="grid grid-cols-2 gap-2">
          {TEMPLATES.map((t) => (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={template === t.id}
              onClick={() => setTemplate(t.id)}
              className={cn(
                "rounded-md border border-border px-3 py-2 text-left hover:bg-muted/40",
                template === t.id && "border-ring bg-muted/40",
              )}
            >
              <span className="block text-sm font-medium">{t.name}</span>
              <span className="block text-ui text-muted-foreground">{t.blurb}</span>
            </button>
          ))}
        </div>
        <label className="grid gap-1.5 text-ui font-medium">
          Agent
          <select className={inputClassName} value={agent} onChange={(e) => setAgent(e.target.value as Harness)}>
            {agents.map((h) => (
              <option key={h} value={h} disabled={missing(h)}>
                {AGENT_NAMES[h] ?? h}{missing(h) ? " (not installed)" : ""}
              </option>
            ))}
          </select>
        </label>
        {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={busy || !agent || missing(agent)} onClick={() => void create()}>
            {busy ? "Starting…" : "Create"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
