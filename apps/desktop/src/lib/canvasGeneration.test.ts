import { describe, expect, it, vi } from "vitest";
import { submitCanvasGeneration } from "./canvasGeneration";

describe("explicit canvas generation submission", () => {
  it("submits one normal task after preflight and does not claim a saved image", async () => {
    const preflight = vi.fn().mockResolvedValue({ status: "ready", prompt: "generation task" });
    const send = vi.fn().mockResolvedValue(undefined);
    expect(await submitCanvasGeneration("session", preflight, send)).toEqual({
      status: "submitted", submitted: true, saved: false, sessionId: "session",
    });
    expect(preflight).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledExactlyOnceWith("generation task");
  });
  it("does not send when capability or login preflight fails", async () => {
    const send = vi.fn();
    await expect(submitCanvasGeneration("session", async () => { throw Error("logged out"); }, send)).rejects.toThrow("logged out");
    expect(send).not.toHaveBeenCalled();
  });
  it("rejects stale preflight replies before submission", async () => {
    const send = vi.fn();
    await expect(submitCanvasGeneration("session", async () => ({ status: "saved", prompt: "" }), send)).rejects.toThrow("Update Carbon");
    expect(send).not.toHaveBeenCalled();
  });
  it("does not issue a submitted receipt when sending fails", async () => {
    await expect(submitCanvasGeneration("session", async () => ({ status: "ready", prompt: "task" }), async () => { throw Error("send failed"); })).rejects.toThrow("send failed");
  });
});
