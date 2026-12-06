import { describe, expect, it, vi } from "vitest";

import { answerOnce, askClaimed, askClosed } from "@/lib/askClaims";

// Each test takes its own request id: the claim set is module-level by design.
let n = 0;
const fresh = () => `req-${++n}`;

describe("answerOnce", () => {
  it("sends the first answer and claims the ask", async () => {
    const id = fresh();
    const send = vi.fn().mockResolvedValue(undefined);
    expect(await answerOnce("task", id, send)).toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
    expect(askClaimed("task", id)).toBe(true);
  });

  it("sends once when both copies answer at the same moment", async () => {
    const id = fresh();
    let release!: () => void;
    const send = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    const fromAtom = answerOnce("task", id, send);
    const fromTask = answerOnce("task", id, send);
    release();
    expect(await Promise.all([fromAtom, fromTask])).toEqual(["sent", "duplicate"]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("drops a later answer to an ask already answered", async () => {
    const id = fresh();
    const send = vi.fn().mockResolvedValue(undefined);
    await answerOnce("task", id, send);
    expect(await answerOnce("task", id, send)).toBe("duplicate");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keys on the session, so the same request id elsewhere is its own ask", async () => {
    const id = fresh();
    const send = vi.fn().mockResolvedValue(undefined);
    await answerOnce("task", id, send);
    expect(await answerOnce("other", id, send)).toBe("sent");
  });

  it("reads another client's answer as closed, not as an error", async () => {
    const id = fresh();
    const send = vi.fn().mockRejectedValue(`no pending permission request ${id}`);
    expect(await answerOnce("task", id, send)).toBe("closed");
    expect(askClaimed("task", id)).toBe(true);
  });

  it("reads a task that ended first as closed, not as an error", async () => {
    const id = fresh();
    const send = vi.fn().mockRejectedValue(new Error("no running session task"));
    expect(await answerOnce("task", id, send)).toBe("closed");
  });

  it("gives the claim back on a real failure so the reader can retry", async () => {
    const id = fresh();
    const send = vi.fn().mockRejectedValueOnce(new Error("socket closed")).mockResolvedValue(undefined);
    await expect(answerOnce("task", id, send)).rejects.toThrow("socket closed");
    expect(askClaimed("task", id)).toBe(false);
    expect(await answerOnce("task", id, send)).toBe("sent");
  });
});

describe("askClosed", () => {
  it("matches only the server's two closed-request errors", () => {
    expect(askClosed("no pending permission request abc")).toBe(true);
    expect(askClosed(new Error("no running session abc"))).toBe(true);
    expect(askClosed("unknown permission option x")).toBe(false);
  });
});
