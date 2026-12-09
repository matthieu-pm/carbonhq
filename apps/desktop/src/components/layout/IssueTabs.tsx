import type { ReactNode } from "react";
import { CircleDot, Plus } from "lucide-react";

import GitHubIcon from "@/components/GitHubIcon";
import LinearIcon from "@/components/LinearIcon";
import ShortcutKeys from "@/components/ShortcutKeys";
import { NewAppTabButton, SiblingItemTab, useJoinedRow } from "@/components/layout/JoinedRow";
import { ItemTab, type RowSiblings } from "@/components/layout/ViewTabs";
import TabStrip from "@/components/layout/TabStrip";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ShortcutId } from "@/lib/shortcuts";
import { readIssueTracker } from "@/lib/issueTracker";
import {
  activateIssueTab,
  addListTab,
  closeIssueTab,
  editIssueTabs,
  moveIssueTab,
  newListTabId,
  tabTitle,
  updateListTab,
  type AnyIssueTab,
  type IssueTabsState,
} from "@/lib/issueTabs";

const MARK = "size-3.5 shrink-0 text-muted-foreground";

/// The issues page's titlebar strip: list tabs and issue tabs in one row the
/// reader arranges, + at the end for another list. Lines up with the sheet the
/// way the session's view tabs do.
export default function IssueTabs({ state, alignX = 0, visible = true, siblings, onNewTab }: {
  state: IssueTabsState;
  alignX?: number;
  visible?: boolean;
  /// The app tabs around this page's, sharing the row (`useJoinedRow`).
  siblings?: RowSiblings;
  onNewTab?: () => void;
}) {
  const { tabs, active } = state;
  const pick = (id: string) => { editIssueTabs((s) => activateIssueTab(s, id)); };
  const drag = useJoinedRow({
    own: tabs,
    keyOf: (tab) => tab.id,
    isActive: (tab) => tab.id === active,
    pick: (tab) => pick(tab.id),
    moveOwn: (tab, to) => editIssueTabs((s) => moveIssueTab(s, tab.id, to)),
    siblings,
    enabled: visible,
  });

  // On the reader's latest pick, which every list's switch writes through to.
  const newList = () => { editIssueTabs((s) => addListTab(s, newListTabId(), readIssueTracker())); };
  const lone = tabs.length === 1;

  return (
    <TabStrip listRef={drag.list} visible={visible} alignX={alignX}>
      {drag.shown.map((item, i) => {
        const gesture = {
          onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => drag.start(e, i),
          transform: drag.offset(i),
          held: drag.drag?.from === i,
          gliding: !!drag.drag && drag.drag.from !== i,
        };
        if (item.sib) return <SiblingItemTab key={item.key} tab={item.sib} active={item.active} {...gesture} />;
        const tab = item.own!;
        return (
          <ItemTab
            key={tab.id}
            icon={tabIcon(tab)}
            label={tabTitle(tab)}
            active={item.active}
            onPick={item.pick}
            onClose={lone ? undefined : () => { editIssueTabs((s) => closeIssueTab(s, tab.id)); }}
            rename={
              tab.kind === "list"
                ? {
                    title: tabTitle(tab),
                    // Cleared, the tab goes back to being named by its filters.
                    save: (name) => editIssueTabs((s) => updateListTab(s, tab.id, { name: name.trim() || null })),
                  }
                : undefined
            }
            {...gesture}
          />
        );
      })}
      <Tooltip delayDuration={700}>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label="New list"
            onClick={newList}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
          >
            <Plus className="size-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">New list</TooltipContent>
      </Tooltip>
      {onNewTab && <NewAppTabButton onClick={onNewTab} />}
    </TabStrip>
  );
}

function tabIcon(tab: AnyIssueTab) {
  if (tab.kind === "list") return <CircleDot className={MARK} />;
  return tab.ref.tracker === "github" ? <GitHubIcon className={MARK} /> : <LinearIcon className={MARK} />;
}

/// A titlebar icon button with its name, and chord where it has one, in a real
/// tooltip. Chrome, so held back until hovered.
export function HeaderIconButton({
  label,
  shortcut,
  size = "icon-sm",
  disabled,
  expanded,
  onClick,
  children,
}: {
  label: string;
  shortcut?: ShortcutId;
  size?: "icon-sm" | "icon-xs";
  disabled?: boolean;
  expanded?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={size}
          aria-label={label}
          disabled={disabled}
          aria-expanded={expanded}
          onClick={onClick}
          className="shrink-0 text-muted-foreground transition-colors hover:text-foreground active:not-aria-[haspopup]:translate-y-0"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {label}
        {shortcut && <ShortcutKeys ids={[shortcut]} />}
      </TooltipContent>
    </Tooltip>
  );
}
