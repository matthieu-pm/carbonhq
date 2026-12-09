import { useEffect, useId, useRef, useState } from "react";
import { Check, Hash, X } from "lucide-react";
import { Popover } from "radix-ui";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { cn } from "@/lib/utils";
import { BOARD_FOLLOW_MODES, MAX_FOLLOWS, matchChannels, setFollowMode, toggleFollow, type BoardStep, type NewFollow } from "./newAtomFollows";

/// New Atom's second step: the Board channels the Atom follows besides its
/// own, each with what wakes it there. Never blocks Create.
export default function NewAtomBoardStep({ step, picked, onChange }: {
  step: BoardStep;
  picked: NewFollow[];
  onChange: (picked: NewFollow[]) => void;
}) {
  return (
    <div className="grid min-w-0 gap-3">
      <p className="text-ui text-muted-foreground">
        It always follows its own private channel. Pick other channels to follow, and what wakes it in each.
      </p>
      {step.state === "loading" && <p role="status" className="text-ui text-muted-foreground">Loading Board channels…</p>}
      {(step.state === "unavailable" || step.state === "empty") && (
        <p role="status" className="rounded-lg border border-border bg-card px-3 py-2 text-ui text-muted-foreground">{step.notice}</p>
      )}
      {step.state === "ready" && (
        <>
          <ChannelPicker channels={step.channels} picked={picked} onChange={onChange} />
          {picked.length > 0 && (
            <ul aria-label="Followed channels" className="grid min-w-0 gap-2">
              {picked.map((f) => (
                <li key={f.channel} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1.5 gap-y-1 text-ui">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Hash aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                    <span className="truncate" title={f.channel}>{f.channel}</span>
                  </span>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Don't follow ${f.channel}`}
                    onClick={() => onChange(toggleFollow(picked, f.channel))}><X /></Button>
                  <SelectField
                    label={`Messages that wake this Atom in ${f.channel}`}
                    value={f.mode}
                    options={BOARD_FOLLOW_MODES}
                    onChange={(mode) => onChange(setFollowMode(picked, f.channel, mode))}
                    size="sm"
                    className="col-span-2 w-fit max-w-full gap-2.5 text-ui"
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

/// A searchable multi-select: the list stays open while channels are toggled,
/// the way `TimezoneField` keeps one open for a single pick.
function ChannelPicker({ channels, picked, onChange }: {
  channels: { path: string; shared: boolean }[];
  picked: NewFollow[];
  onChange: (picked: NewFollow[]) => void;
}) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRow = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const matches = matchChannels(channels, query);
  const expanded = open && matches.length > 0;
  const chosen = new Set(picked.map((f) => f.channel));
  const full = picked.length >= MAX_FOLLOWS;
  const activeChannel = active === null ? undefined : matches[active];

  // Clears the search too, so a closed picker shows how many are selected.
  const close = () => {
    setOpen(false);
    setActive(null);
    setQuery("");
  };
  const toggle = (path: string) => {
    if (full && !chosen.has(path)) return;
    onChange(toggleFollow(picked, path));
  };
  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: "nearest" });
  }, [active, expanded]);

  return (
    <div className="grid min-w-0 gap-1">
      <Popover.Root open={expanded} onOpenChange={(next) => next ? setOpen(true) : close()}>
        <Popover.Anchor asChild>
          <Input
            ref={inputRef}
            autoFocus
            role="combobox"
            aria-label="Channels to follow"
            aria-autocomplete="list"
            aria-expanded={expanded}
            aria-controls={expanded ? id : undefined}
            aria-activedescendant={expanded && activeChannel ? `${id}-${active}` : undefined}
            placeholder={picked.length ? `${picked.length} selected · search channels` : "Search channels"}
            value={query}
            onClick={() => setOpen(true)}
            onBlur={close}
            onChange={(event) => {
              setQuery(event.target.value);
              setOpen(true);
              setActive(null);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (matches.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setOpen(true);
                setActive((index) => ((index ?? (step > 0 ? -1 : 0)) + step + matches.length) % matches.length);
              } else if (event.key === "Enter" && expanded) {
                // An open list owns Enter, so a pick never submits the form.
                event.preventDefault();
                if (activeChannel) toggle(activeChannel.path);
              }
            }}
          />
        </Popover.Anchor>
        <Popover.Portal>
          <Popover.Content
            sideOffset={4}
            collisionPadding={8}
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onInteractOutside={(event) => {
              if (event.target === inputRef.current) event.preventDefault();
            }}
            onEscapeKeyDown={(event) => {
              event.preventDefault();
              close();
            }}
            className="z-50 w-(--radix-popover-trigger-width) max-w-(--radix-popover-content-available-width) overflow-hidden rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl"
          >
            <div id={id} role="listbox" aria-label="Board channels" aria-multiselectable="true"
              className="max-h-[min(15rem,var(--radix-popover-content-available-height))] overflow-y-auto p-1">
              {matches.map((channel, index) => {
                const selected = chosen.has(channel.path);
                return (
                  <div
                    key={channel.path}
                    id={`${id}-${index}`}
                    ref={active === index ? activeRow : undefined}
                    role="option"
                    aria-selected={selected}
                    aria-disabled={full && !selected ? true : undefined}
                    data-active={active === index || undefined}
                    className={cn(
                      "flex cursor-default items-center gap-2 rounded-md px-2 py-1 text-ui select-none hover:bg-accent hover:text-accent-foreground data-active:bg-accent data-active:text-accent-foreground",
                      full && !selected && "opacity-50",
                    )}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => toggle(channel.path)}
                  >
                    <Check aria-hidden className={cn("size-3.5 shrink-0", !selected && "invisible")} />
                    <span className="min-w-0 flex-1 break-words">{channel.path}</span>
                    {channel.shared && <span className="shrink-0 text-muted-foreground">Shared</span>}
                  </div>
                );
              })}
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      {open && query && matches.length === 0 && (
        <p role="status" className="px-1 text-ui text-muted-foreground">No channel matches “{query}”.</p>
      )}
      {full && <p role="status" className="px-1 text-ui text-muted-foreground">An Atom follows {MAX_FOLLOWS} channels at most.</p>}
    </div>
  );
}
