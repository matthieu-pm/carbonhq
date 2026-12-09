import { useEffect, useEffectEvent, useId, useRef, useState, type KeyboardEvent } from "react";
import { ArrowUp, AtSign, Plus, Tag, X } from "lucide-react";

import AtomAvatar from "@/components/atoms/AtomAvatar";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readDraft, useDraft } from "@/hooks/useDraft";
import { applyMention, mentionSpan } from "@/lib/mention";
import { cn } from "@/lib/utils";
import "./board.css";

export type BoardMention = {
  id: string;
  name: string;
  handle: string;
  role: string;
  wakes: boolean;
  look?: string;
};

const sendingDrafts = new Set<string>();

export function BoardComposer({ placeholder, mentions = [], onSend, disabled, allowLabels, mentionRequest, draftKey }: {
  placeholder: string;
  mentions?: readonly BoardMention[];
  onSend: (text: string, labels?: Record<string, string>) => Promise<void>;
  disabled?: boolean;
  allowLabels?: boolean;
  mentionRequest?: { postId: string };
  draftKey?: string;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const key = draftKey ?? `board-composer:${listId}`;
  const [text, setText] = useDraft(key);
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [mentionOnlyFollowers, setMentionOnlyFollowers] = useState(false);
  const [lit, setLit] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [labelInput, setLabelInput] = useState<string | null>(null);

  function insert(value: string) {
    const field = box.current;
    if (!field) return;
    const start = field.selectionStart;
    const prefix = start && !/\s/.test(text[start - 1]) ? " " : "";
    const head = text.slice(0, start) + prefix + value;
    setText(head + text.slice(field.selectionEnd));
    setCaret(head.length);
    setFocused(true);
    setDismissed(false);
    setLit(0);
    requestAnimationFrame(() => { field.focus(); field.setSelectionRange(head.length, head.length); });
  }

  const wake = useEffectEvent(() => {
    setMentionOnlyFollowers(true);
    insert("@");
  });
  useEffect(() => {
    if (!mentionRequest) return;
    const frame = requestAnimationFrame(() => wake());
    return () => cancelAnimationFrame(frame);
  }, [mentionRequest]);

  const span = focused && !dismissed ? mentionSpan(text, caret) : null;
  const query = span?.query.toLowerCase() ?? "";
  const matches = mentions.filter((atom) => `${atom.name} ${atom.handle}`.toLowerCase().includes(query));
  const followers = matches.filter((atom) => atom.wakes);
  const others = mentionOnlyFollowers ? [] : matches.filter((atom) => !atom.wakes);
  const options = [...followers, ...others];
  const open = !!span && options.length > 0;
  const active = options[lit] ?? options[0];
  const canSend = !disabled && !busy && !!text.trim();

  function pick(atom: BoardMention) {
    if (!span) return;
    const next = applyMention(text, span, atom.handle.replace(/^@/, ""));
    setText(next.text);
    setCaret(next.caret);
    setDismissed(true);
    setMentionOnlyFollowers(false);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(next.caret, next.caret);
    });
  }

  async function send() {
    if (!canSend || sendingDrafts.has(key)) return;
    sendingDrafts.add(key);
    setBusy(true);
    setError("");
    try {
      await onSend(text.trim(), Object.keys(labels).length ? labels : undefined);
      if (readDraft(key) === text) setText("");
      setCaret(0);
      setLabels({});
      setLabelInput(null);
    } catch (reason) {
      setError(String(reason));
    } finally {
      sendingDrafts.delete(key);
      setBusy(false);
    }
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      const next = (options.indexOf(active) + direction + options.length) % options.length;
      setLit(next);
      document.getElementById(`${listId}-${options[next].id}`)?.scrollIntoView({ block: "nearest" });
    } else if (open && event.key === "Escape") {
      event.stopPropagation();
      setDismissed(true);
    } else if (open && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey))) {
      event.preventDefault();
      pick(active);
    } else if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      void send();
    }
  }

  const group = (name: string, atoms: BoardMention[]) => atoms.length > 0 && (
    <div role="group" aria-label={name} className="board-mention-group">
      <div className="board-mention-group-label">{name}</div>
      {atoms.map((atom) => (
        <div key={atom.id} role="option" aria-selected={active?.id === atom.id} id={`${listId}-${atom.id}`}
          className="board-mention-option" onPointerEnter={() => setLit(options.indexOf(atom))}
          onMouseDown={(event) => event.preventDefault()} onClick={() => pick(atom)}>
          <AtomAvatar look={atom.look ?? "molecule"} presence="idle" size={16} />
          <span className="truncate">{atom.name}</span>
          <span className="truncate text-muted-foreground">{atom.handle}</span>
          <span className="ml-auto truncate pl-2 text-muted-foreground">{atom.wakes ? atom.role : "Doesn’t follow this channel"}</span>
        </div>
      ))}
    </div>
  );

  return (
    <form className="board-composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      {open && <div className="board-mention-picker" role="listbox" aria-label="Mention an Atom" id={listId}>
        {group("Wakes and answers here", followers)}
        {group("Mention only, won’t wake", others)}
      </div>}
      <textarea ref={box} aria-label={placeholder} placeholder={placeholder} value={text}
        aria-autocomplete="list" aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active ? `${listId}-${active.id}` : undefined}
        rows={1} disabled={disabled || busy}
        onFocus={(event) => { setFocused(true); setCaret(event.currentTarget.selectionStart); }} onBlur={() => { setFocused(false); setMentionOnlyFollowers(false); }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onChange={(event) => {
          setText(event.currentTarget.value);
          setCaret(event.currentTarget.selectionStart);
          setDismissed(false);
          setLit(0);
        }}
        onKeyDown={keyDown} />
      {error && <p role="alert" className="px-4 pb-1 text-xs text-destructive">{error}</p>}
      {allowLabels && (Object.keys(labels).length > 0 || labelInput !== null) && (
        <div className="flex flex-wrap items-center gap-1 px-4 pb-1 text-xs">
          {Object.entries(labels).map(([key, value]) => (
            <button type="button" className="board-chip" key={key} aria-label={`Remove label ${key}`} onClick={() => {
              const next = { ...labels };
              delete next[key];
              setLabels(next);
            }}>{key}={value}<X className="size-3" /></button>
          ))}
          {labelInput !== null && <Input autoFocus value={labelInput} aria-label="Label key and value" placeholder="key=value"
            className="h-6 w-40"
            onChange={(event) => setLabelInput(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setLabelInput(null);
              if (event.key !== "Enter") return;
              event.preventDefault();
              const separator = labelInput.indexOf("=");
              if (separator <= 0) return;
              const key = labelInput.slice(0, separator).trim();
              const value = labelInput.slice(separator + 1).trim();
              if (!key || !value) return;
              setLabels((current) => ({ ...current, [key]: value }));
              setLabelInput(null);
            }} />}
        </div>
      )}
      <div className="board-composer-actions">
        <HeaderIconButton label="Insert a link" onClick={() => insert("[label](https://)")}>
          <Plus className="size-4" />
        </HeaderIconButton>
        {allowLabels && <Button type="button" size="sm" variant="ghost" className="text-muted-foreground"
          onClick={() => setLabelInput((value) => value === null ? "" : null)}><Tag />Labels</Button>}
        <Button type="button" size="sm" variant="ghost" className={cn("text-muted-foreground", !mentions.length && "hidden")}
          onClick={() => { setMentionOnlyFollowers(false); insert("@"); }}><AtSign />Mention</Button>
        <Button type="submit" size="icon-sm" className="board-send ml-auto rounded-full" aria-label="Send" disabled={!canSend}>
          <ArrowUp className="size-4" />
        </Button>
      </div>
    </form>
  );
}
