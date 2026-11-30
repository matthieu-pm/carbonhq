import { beforeEach, expect, it, vi } from "vitest";
import { useCanvasWindow, type WindowRequest } from "@/lib/canvasWindow";
import { invoke } from "@/lib/transport";
import { useCanvasDesktop } from "./useCanvasDesktop";

vi.mock("@/lib/canvasWindow", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/canvasWindow")>(),
  useCanvasWindow: vi.fn(),
  canvasWindowPart: () => "selected",
}));

vi.mock("@/lib/transport", () => ({ invoke: vi.fn() }));

const active = { project: "/repo", folder: "mobile", name: "checkout" };

beforeEach(() => {
  vi.clearAllMocks();
});

async function request(command: WindowRequest["command"], canvas: string | null = null, session_id?: string) {
  const ui = {
    visible: true,
    library: { active, refresh: vi.fn() },
  } as unknown as Parameters<typeof useCanvasDesktop>[0];
  useCanvasDesktop(ui);
  const [[handle]] = vi.mocked(useCanvasWindow).mock.calls;
  return handle({ project: active.project, folder: "", canvas, command, session_id });
}

it("reports the actual canvas for a session acting on the active editor", async () => {
  const tool = { group: "view", args: { op: "tool", tool: "Pen" } } as const;
  await expect(request(tool, null, "session")).resolves.toEqual({ usedCanvas: active, canvasResult: "selected" });
  await expect(request(tool)).resolves.toBe("selected");
  await expect(request(tool, "missing", "session")).rejects.toThrow("Open the target canvas");
});

it("refreshing the library ignores a supplied canvas name", async () => {
  await expect(request({ group: "view", args: { op: "refresh" } }, "missing", "session")).resolves.toBeUndefined();
});


it("returns a wrapped submitted receipt only after one preflight and one send", async () => {
  vi.mocked(invoke).mockResolvedValue({ status: "ready", prompt: "normal generation task" });
  const send = vi.fn().mockResolvedValue(undefined);
  useCanvasDesktop({
    visible: true, library: { active }, dock: { active: "image-agent" }, send,
  } as unknown as Parameters<typeof useCanvasDesktop>[0]);
  const handle = vi.mocked(useCanvasWindow).mock.calls.at(-1)![0];
  await expect(handle({ project: active.project, folder: active.folder, canvas: active.name,
    session_id: "requester", command: { group: "generate", args: { prompt: "fixture", accept_plan_usage: true, layer: null, fill: null } },
  })).resolves.toEqual({ usedCanvas: active, canvasResult: { status: "submitted", submitted: true, saved: false, sessionId: "image-agent" } });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledExactlyOnceWith("normal generation task");
});

it("does not preflight or send an unacknowledged generation request", async () => {
  const send = vi.fn();
  useCanvasDesktop({ visible: true, library: { active }, dock: { active: "agent" }, send } as unknown as Parameters<typeof useCanvasDesktop>[0]);
  const handle = vi.mocked(useCanvasWindow).mock.calls.at(-1)![0];
  await expect(handle({ project: active.project, folder: active.folder, canvas: active.name,
    command: { group: "generate", args: { prompt: "fixture", accept_plan_usage: false, layer: null, fill: null } },
  })).rejects.toThrow("normal task");
  expect(invoke).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
