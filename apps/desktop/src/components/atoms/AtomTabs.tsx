import { ChatBubbleOvalLeftIcon } from "@heroicons/react/16/solid";

import Orb from "@/components/Orb";
import ShortcutKeys from "@/components/ShortcutKeys";
import { ItemTab } from "@/components/layout/ViewTabs";
import TabStrip from "@/components/layout/TabStrip";
import { useDragReorder } from "@/hooks/useDragReorder";
import { useDigitHotkey, useHotkey } from "@/hooks/useHotkey";
import { editAtomTabs, moveAtomTab, type AtomTab, type AtomTabsState } from "@/lib/atomTabs";
import type { SessionIndexItem } from "@/types/events";
import AtomAvatar from "./AtomAvatar";
import type { Atom, AtomPresence } from "./types";

const MARK = "size-4 shrink-0 text-muted-foreground";

/// The Atoms page's titlebar strip: the one Atom tab and the tasks Atoms
/// started, one row the reader arranges. Picking and closing go through `App`,
/// which has to move the session column along with the tab. Lines up with the
/// sheet the way the other page strips do.
export default function AtomTabs({ state, atoms, items, presence, running, visible, onPick, onClose, alignX = 0, fit = false }: {
  state: AtomTabsState;
  atoms: readonly Atom[];
  /// Where a task tab reads its title, so a rename shows without a reload.
  items: readonly SessionIndexItem[];
  presence: (atom: Atom) => AtomPresence;
  running: (sessionId: string) => boolean;
  /// The page is on screen, so its chords answer. Page chords, since an Atom's
  /// chat suspends the shell's.
  visible: boolean;
  onPick: (tab: AtomTab) => void;
  onClose: (tab: AtomTab) => void;
  alignX?: number;
  /// The lit conversation's own view tabs follow in the same row, so the strip
  /// takes only its tabs' width and leaves the chord hint to them.
  fit?: boolean;
}) {
  const drag = useDragReorder(
    state.tabs,
    (tab) => tab.id,
    (tab, _delta, to) => editAtomTabs((s) => moveAtomTab(s, tab.id, to)),
    "x",
  );
  const pickAt = (i: number) => drag.shown[i] && onPick(drag.shown[i]);
  useDigitHotkey("tab.pick", (slot) => pickAt(slot === 8 ? drag.shown.length - 1 : slot), { enabled: visible, page: true });
  const step = (delta: number) => {
    const at = drag.shown.findIndex((tab) => tab.id === state.active);
    pickAt((at + delta + drag.shown.length) % drag.shown.length);
  };
  useHotkey("tab.prev", () => step(-1), { enabled: visible, page: true });
  useHotkey("tab.next", () => step(1), { enabled: visible, page: true });

  const atomOf = (id: string) => atoms.find((a) => a.id === id);

  return (
    <TabStrip listRef={drag.list} visible={visible} alignX={alignX} fit={fit ? state.tabs.length : undefined} label="Atom conversations">
      {drag.shown.map((tab, i) => {
        const atom = tab.kind === "atom" ? atomOf(tab.atomId) : undefined;
        // Before the roster or the index is read, a restored tab has no name
        // yet; it draws as its kind until then.
        const label = tab.kind === "atom"
          ? atom?.name ?? "Atom"
          : items.find((item) => item.sessionId === tab.sessionId)?.title || "Task";
        const icon = atom
          ? <AtomAvatar look={atom.look} presence={presence(atom)} size={16} />
          : tab.kind === "task" && running(tab.sessionId)
            ? <Orb state="working" label="Working" size={16} />
            : <ChatBubbleOvalLeftIcon className={MARK} />;
        return (
          <ItemTab
            key={tab.id}
            icon={icon}
            label={label}
            active={tab.id === state.active}
            onPick={() => onPick(tab)}
            // The Atom tab never closes: another Atom replaces it instead.
            onClose={tab.kind === "task" ? () => onClose(tab) : undefined}
            onPointerDown={(e) => drag.start(e, i)}
            transform={drag.offset(i)}
            held={drag.drag?.from === i}
            gliding={!!drag.drag && drag.drag.from !== i}
          />
        );
      })}
      {state.tabs.length > 1 && !fit && (
        <span className="flex h-7 min-w-0 flex-1 flex-wrap items-center overflow-hidden">
          <span aria-hidden className="h-7" />
          <span className="flex whitespace-nowrap pl-2 opacity-50">
            <ShortcutKeys ids={["tab.prev", "tab.next"]} />
          </span>
        </span>
      )}
    </TabStrip>
  );
}
