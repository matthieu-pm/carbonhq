import { Plus } from "lucide-react";

import { spaceTabIcon, spaceTabTitle } from "@/components/spaces/sections";
import { NewAppTabButton, SiblingItemTab, useJoinedRow } from "@/components/layout/JoinedRow";
import { ItemTab, type RowSiblings } from "@/components/layout/ViewTabs";
import TabStrip from "@/components/layout/TabStrip";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  activateSpaceTab,
  addSpaceTab,
  editSpaceTabs,
  moveSpaceTab,
  newSpaceTabId,
  type SpaceTabsState,
} from "@/lib/spaceTabs";
import type { Project } from "@/types/events";

const MARK = "size-3.5 shrink-0 text-muted-foreground";

/// The Spaces page's titlebar strip: one tab per list or Page, + for a fresh
/// All. Closing goes through `onClose` so the page can flush an open editor
/// first. Lines up with the sheet the way the issues strip does.
export default function SpaceTabs({ state, projects, active, onClose, alignX = 0, siblings, onNewTab }: {
  state: SpaceTabsState;
  projects: Project[];
  /// The page is on screen, so its chords answer; Spaces suspends the shell's.
  active: boolean;
  onClose: (id: string) => void;
  alignX?: number;
  /// The app tabs around this page's, sharing the row (`useJoinedRow`).
  siblings?: RowSiblings;
  onNewTab?: () => void;
}) {
  const { tabs } = state;
  const pick = (id: string) => editSpaceTabs((s) => activateSpaceTab(s, id));
  const drag = useJoinedRow({
    own: tabs,
    keyOf: (tab) => tab.id,
    isActive: (tab) => tab.id === state.active,
    pick: (tab) => pick(tab.id),
    moveOwn: (tab, to) => editSpaceTabs((s) => moveSpaceTab(s, tab.id, to)),
    siblings,
    enabled: active,
    page: true,
  });

  const lone = tabs.length === 1;

  return (
    <TabStrip listRef={drag.list} visible={active} alignX={alignX}>
      {drag.shown.map((item, i) => {
        const gesture = {
          onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => drag.start(e, i),
          transform: drag.offset(i),
          held: drag.drag?.from === i,
          gliding: !!drag.drag && drag.drag.from !== i,
        };
        if (item.sib) return <SiblingItemTab key={item.key} tab={item.sib} active={item.active} {...gesture} />;
        const tab = item.own!;
        const Icon = spaceTabIcon(tab);
        return (
          <ItemTab
            key={tab.id}
            icon={<Icon className={MARK} />}
            label={spaceTabTitle(tab, projects)}
            active={item.active}
            onPick={item.pick}
            onClose={lone ? undefined : () => onClose(tab.id)}
            {...gesture}
          />
        );
      })}
      <Tooltip delayDuration={700}>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label="New Spaces tab"
            onClick={() => editSpaceTabs((s) => addSpaceTab(s, newSpaceTabId()))}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
          >
            <Plus className="size-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">New Spaces tab</TooltipContent>
      </Tooltip>
      {onNewTab && <NewAppTabButton onClick={onNewTab} />}
    </TabStrip>
  );
}
