import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import ComposerToolbar from "./ComposerToolbar";
import { TooltipProvider } from "@/components/ui/tooltip";

vi.mock("./ModelSelector", () => ({ default: () => null }));
vi.mock("./PermissionSelector", () => ({ default: () => null, offersPermissionModes: () => false }));
vi.mock("./ProjectSelector", () => ({ default: () => null }));
vi.mock("@/components/ShortcutKeys", () => ({ default: () => null }));

function toolbar(sessionId: string | null, contextUsage: { used: number; max: number } | null) {
  return renderToStaticMarkup(<TooltipProvider><ComposerToolbar
    server="local" harness="claude_code" models={[]} modelId="opus" effort={null} fast={false}
    fastNote={null} loadingModels={false} permissionMode="auto" projects={[]} projectPath={null}
    branches={null} branch={null} pendingBranch={null} useWorktree={false} busy={true}
    sessionId={sessionId} isNewSession={!sessionId} contextUsage={contextUsage}
    onHarnessChange={vi.fn()} onModelChange={vi.fn()} onFastChange={vi.fn()} onRefreshModels={vi.fn()}
    onReloadModels={vi.fn()} onSeedProvider={vi.fn()} onPermissionModeChange={vi.fn()}
    onSelectProject={vi.fn()} onAttachProject={vi.fn()} onSelectBranch={vi.fn()} onOpenBranches={vi.fn()}
    onConfirmBranchSwitch={vi.fn()} onCancelBranchSwitch={vi.fn()} onToggleWorktree={vi.fn()} onAttach={vi.fn()}
  /></TooltipProvider>);
}

it("keeps the session meter visible before a reading arrives", () => {
  expect(toolbar("running", null)).toContain('aria-label="Context usage unavailable"');
  expect(toolbar("running", { used: 40000, max: 200000 })).toContain('aria-label="Context 20% full"');
  expect(toolbar(null, null)).not.toContain('aria-label="Context usage unavailable"');
});
