import { Folder, FolderPlus } from "lucide-react";
import { useId, useState } from "react";

import AttachProjectDialog from "@/components/composer/AttachProjectDialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import ShortcutKeys from "@/components/ShortcutKeys";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { focusComposer } from "@/lib/composerFocus";
import { basename } from "@/lib/format";
import { serverName, useServers } from "@/lib/servers";
import { canStartOn, offlineReason, pickerNote } from "@/lib/wake";
import { displayPath, LOCAL, serverOfPath, type ServerId } from "@/lib/transport";
import type { Project } from "@/types/events";

// The headline's project name: dotted at rest, solid while hovered, open or
// focused, since a ring around a word mid-sentence read as a stray box. 1.2px,
// since 1px dots at this size blur into a line.
const HEADLINE_TRIGGER =
  "cursor-pointer underline decoration-dotted decoration-[1.2px] underline-offset-[0.22em] decoration-muted-foreground/60 transition-colors outline-none hover:text-muted-foreground hover:decoration-solid focus-visible:decoration-solid focus-visible:decoration-foreground aria-expanded:text-muted-foreground aria-expanded:decoration-solid";

export default function ProjectSelector({
  projects,
  value,
  onSelect,
  onAttached,
  headline = false,
}: {
  projects: Project[];
  value: string | null;
  onSelect: (path: string) => void;
  onAttached: (server: ServerId, list: Project[]) => void;
  /// Draws the trigger as the project's name inside the new-task headline
  /// rather than as a toolbar button. The menu is the same either way.
  headline?: boolean;
}) {
  const [attaching, setAttaching] = useState(false);
  const onAttach = () => setAttaching(true);
  // Rendered beside whichever trigger is drawn, in the same slot, so it
  // survives the list going from none to one.
  const dialog = (
    <AttachProjectDialog
      open={attaching}
      onClose={() => setAttaching(false)}
      initialServer={value ? serverOfPath(value) : LOCAL}
      projects={projects}
      onAttached={onAttached}
    />
  );

  // Picking a project picks its server, so the menu is grouped by server and
  // there is no server control anywhere else. One server draws no headings,
  // which is every reader who has added none.
  const servers = useServers();
  const info = (id: ServerId) => servers.find((s) => s.id === id);
  const note = (id: ServerId) => (id === LOCAL ? null : pickerNote(info(id)));
  // A failed wake's or a refusal's message, drawn under its server's heading
  // and named by that server's projects. After a failed wake they stay
  // pickable, since a send wakes it again; after a refusal they do not.
  const reason = (id: ServerId) => (id === LOCAL ? null : offlineReason(info(id)));
  const reasonIds = useId();
  const reasonId = (id: ServerId) => `${reasonIds}-${id}`;
  // A machine with a wake command can be picked while asleep: the send wakes it.
  const pickable = (id: ServerId) => id === LOCAL || canStartOn(info(id));
  const groups = new Map<ServerId, Project[]>();
  for (const project of projects) {
    const server = serverOfPath(project.path);
    groups.set(server, [...(groups.get(server) ?? []), project]);
  }
  const grouped = groups.size > 1 || !groups.has(LOCAL);

  // Nothing to choose between yet, so the trigger does the only useful thing
  // rather than opening a menu whose sole item is the same action.
  if (projects.length === 0) {
    return (
      <>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onAttach}
          className="gap-1.5 px-1.5 text-ui text-muted-foreground"
        >
          <FolderPlus className="size-3.5 shrink-0" />
          Attach project
        </Button>
        {dialog}
      </>
    );
  }

  return (
    <>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              {headline ? (
                <button
                  type="button"
                  title={value ? displayPath(value) : undefined}
                  className={HEADLINE_TRIGGER}
                >
                  {value && basename(displayPath(value))}
                  {value && serverOfPath(value) !== LOCAL && (
                    <span className="text-muted-foreground/50">-{serverName(serverOfPath(value))}</span>
                  )}
                </button>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="max-w-40 gap-1.5 px-1.5 text-ui text-muted-foreground"
                >
                  {/* Same slot and same size as the branch picker's glyph beside it —
                      the row reads as one set of controls or as three unrelated ones.
                      Filled, since lucide draws a folder as an outline and at 14px the
                      open shape reads as a shard rather than a folder. */}
                  <Folder className="size-3.5 shrink-0 fill-current" />
                  <span className="truncate">
                    {value ? basename(displayPath(value)) : "Attach project"}
                    {value && serverOfPath(value) !== LOCAL && (
                      <span className="text-muted-foreground/50">-{serverName(serverOfPath(value))}</span>
                    )}
                  </span>
                </Button>
              )}
            </DropdownMenuTrigger>
          </TooltipTrigger>
          {/* The chord steps to the next project rather than opening this menu,
              so it is only worth saying where there is a next one. */}
          {projects.length > 1 && (
            <TooltipContent side="top" className="max-w-none whitespace-nowrap">
              Next project
              <ShortcutKeys ids={["project.next"]} />
            </TooltipContent>
          )}
        </Tooltip>
  
        <DropdownMenuContent
          align="start"
          className="min-w-52"
          // From the headline, a pick is the step before typing, so the caret goes
          // to the composer rather than back to the name (and its tooltip).
          onCloseAutoFocus={headline ? (e) => { e.preventDefault(); focusComposer(); } : undefined}
        >
          <DropdownMenuRadioGroup value={value ?? ""} onValueChange={onSelect}>
            {[...groups].map(([server, list]) => (
              <div key={server} role="group" aria-label={grouped ? serverName(server) : undefined}>
                {grouped && (
                  <DropdownMenuLabel className="flex text-ui font-normal text-muted-foreground">
                    {serverName(server)}
                    {note(server) && <span className="ml-auto pl-3 opacity-70">{note(server)}</span>}
                  </DropdownMenuLabel>
                )}
                {grouped && reason(server) && (
                  <p id={reasonId(server)} className="max-w-72 px-2 pb-1.5 text-ui whitespace-pre-line text-destructive/90">
                    {reason(server)}
                  </p>
                )}
                {list.map((project) => (
                  // Two projects can share a folder name, so the full path is the
                  // tooltip rather than the label. A disconnected server's
                  // projects stay listed and cannot be picked, unless a wake
                  // command can bring it back: otherwise nothing could send.
                  <DropdownMenuRadioItem
                    key={project.path}
                    value={project.path}
                    title={displayPath(project.path)}
                    disabled={!pickable(server)}
                    aria-describedby={grouped && reason(server) ? reasonId(server) : undefined}
                    className="text-ui"
                  >
                    <span className="truncate">{project.name}</span>
                  </DropdownMenuRadioItem>
                ))}
              </div>
            ))}
          </DropdownMenuRadioGroup>
  
          <DropdownMenuItem onSelect={onAttach} className="text-ui">
            <FolderPlus />
            Attach project…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog}
    </>
  );
}
