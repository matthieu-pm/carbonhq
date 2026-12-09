import type { ReactNode } from "react";

import ShortcutKeys from "@/components/ShortcutKeys";
import { PlusOutline18 } from "@/components/icons/nucleo/PlusOutline18";
import TabStrip from "@/components/layout/TabStrip";
import { ItemTab, type RowSiblings, type SiblingTab } from "@/components/layout/ViewTabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useDragReorder } from "@/hooks/useDragReorder";
import { useDigitHotkey, useHotkey } from "@/hooks/useHotkey";
import { conversationAt } from "@/lib/tabOrder";

/// One entry of a joined row: a page strip's own tab, or an app tab around it.
export type JoinedItem<T> = { key: string; own?: T; sib?: SiblingTab; active: boolean; pick: () => void };

/// A page's own strip joined with the app tabs around it, the way `ViewTabs`
/// takes `siblings`: one row, one drag and one set of chords. ⌘1–⌘9 count
/// everything visible, ⌘⇧[ and ⌘⇧] step through it, and a dragged app tab
/// lands between the others, never inside the page's own block.
export function useJoinedRow<T>({ own, keyOf, isActive, pick, moveOwn, siblings, enabled, page = false }: {
  own: readonly T[];
  keyOf: (item: T) => string;
  isActive: (item: T) => boolean;
  pick: (item: T) => void;
  moveOwn: (item: T, to: number) => void;
  siblings?: RowSiblings;
  enabled: boolean;
  /// Bound as a page's chords, which win over the shell's.
  page?: boolean;
}) {
  const sib = (tab: SiblingTab): JoinedItem<T> => ({ key: `conv:${tab.key}`, sib: tab, active: !!tab.active, pick: tab.pick });
  const before = (siblings?.before ?? []).map(sib);
  const mine = own.map((item): JoinedItem<T> => ({ key: keyOf(item), own: item, active: isActive(item), pick: () => pick(item) }));
  const row = [...before, ...mine, ...(siblings?.after ?? []).map(sib)];
  const drag = useDragReorder(
    row,
    (item) => item.key,
    (item, _delta, to) => {
      if (item.sib) {
        const shape = row.map((r) => ({ key: r.key, sibling: !!r.sib }));
        return siblings?.move(item.sib.key, conversationAt(shape, item.key, to));
      }
      moveOwn(item.own as T, Math.max(0, Math.min(mine.length - 1, to - before.length)));
    },
    "x",
  );
  const pickAt = (i: number) => drag.shown[i]?.pick();
  useDigitHotkey("tab.pick", (slot) => pickAt(slot === 8 ? drag.shown.length - 1 : slot), { enabled, page });
  const step = (delta: number) => {
    const at = drag.shown.findIndex((item) => item.active);
    pickAt((at + delta + drag.shown.length) % drag.shown.length);
  };
  useHotkey("tab.prev", () => step(-1), { enabled, page });
  useHotkey("tab.next", () => step(1), { enabled, page });
  return drag;
}

/// An app tab drawn in a page's row.
export function SiblingItemTab({ tab, active, ...drag }: {
  tab: SiblingTab;
  active: boolean;
  onPointerDown?: (e: React.PointerEvent<HTMLDivElement>) => void;
  transform?: string;
  held?: boolean;
  gliding?: boolean;
}) {
  return <ItemTab icon={tab.icon} label={tab.label} active={active} onPick={tab.pick} onClose={tab.close} {...drag} />;
}

/// + at the row's end: the app's New tab, wherever the row is drawn.
export function NewAppTabButton({ onClick, children }: { onClick: () => void; children?: ReactNode }) {
  return (
    <Tooltip delayDuration={700}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label="New tab"
          onClick={onClick}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
        >
          {children ?? <PlusOutline18 className="size-3.5" />}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        New tab
        <ShortcutKeys ids={["browser.newTab"]} />
      </TooltipContent>
    </Tooltip>
  );
}

/// The row on a page with no strip of its own (Automations, the New tab): the
/// app tabs alone, with + after them.
export function AppTabStrip({ siblings, onNewTab, visible, alignX = 0 }: {
  siblings: RowSiblings;
  onNewTab: () => void;
  visible: boolean;
  alignX?: number;
}) {
  const drag = useJoinedRow<never>({
    own: [], keyOf: () => "", isActive: () => false, pick: () => {}, moveOwn: () => {}, siblings, enabled: visible,
    // Automations suspends the shell's chords; this row is still the row.
    page: true,
  });
  return (
    <TabStrip listRef={drag.list} visible={visible} alignX={alignX} label="Tabs">
      {drag.shown.map((item, i) => (
        <SiblingItemTab key={item.key} tab={item.sib!} active={item.active}
          onPointerDown={(e) => drag.start(e, i)} transform={drag.offset(i)}
          held={drag.drag?.from === i} gliding={!!drag.drag && drag.drag.from !== i} />
      ))}
      <NewAppTabButton onClick={onNewTab} />
    </TabStrip>
  );
}
