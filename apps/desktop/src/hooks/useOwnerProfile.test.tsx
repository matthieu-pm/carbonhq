// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { invoke, listen } from "@/lib/transport";
import { readUserProfile, type UserProfile } from "@/lib/userProfile";
import { useOwnerProfile } from "./useOwnerProfile";

vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(),
  listen: vi.fn(),
}));

const profile = (name: string): UserProfile => ({ name, avatar: null });
/** An answer the test hands back when it chooses. */
function later() {
  let resolve!: (p: UserProfile) => void;
  const promise = new Promise<UserProfile>((done) => { resolve = done; });
  return { promise, resolve };
}

let changed: (event: unknown) => void;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let save: (p: UserProfile) => Promise<void>;

function Probe() {
  const [shown, write] = useOwnerProfile();
  save = write;
  return <span>{shown.name}</span>;
}

const profileChanged = () => act(async () => changed({ server: "local", payload: { channels: [] } }));

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  vi.mocked(listen).mockImplementation((async (event: string, handler: typeof changed) => {
    if (event === "board_changed") changed = handler;
    return () => {};
  }) as never);
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.mocked(invoke).mockReset();
  vi.mocked(listen).mockReset();
  vi.unstubAllGlobals();
});

it("lets only the newest read land, on screen and in the cache alike", async () => {
  const old = later();
  const recent = later();
  vi.mocked(invoke).mockResolvedValueOnce(profile("Initial"))
    .mockReturnValueOnce(old.promise).mockReturnValueOnce(recent.promise);
  await act(async () => root.render(<Probe />));
  expect(container.textContent).toBe("Initial");
  await profileChanged();
  await profileChanged();
  await act(async () => recent.resolve(profile("New")));
  await act(async () => old.resolve(profile("Old")));
  expect(container.textContent).toBe("New");
  expect(readUserProfile().name).toBe("New");
});

it("never lets a read taken during a save undo the saved profile", async () => {
  const accepted = later();
  const stale = later();
  vi.mocked(invoke).mockResolvedValueOnce(profile("Initial"))
    .mockReturnValueOnce(accepted.promise).mockReturnValueOnce(stale.promise);
  await act(async () => root.render(<Probe />));
  await act(async () => { void save(profile("Saved")); });
  await profileChanged();
  await act(async () => accepted.resolve(profile("Saved")));
  expect(container.textContent).toBe("Saved");
  await act(async () => stale.resolve(profile("Initial")));
  expect(container.textContent).toBe("Saved");
  expect(readUserProfile().name).toBe("Saved");
});

it("still takes another client's change made after the save", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(profile("Initial"))
    .mockResolvedValueOnce(profile("Saved"))
    .mockResolvedValueOnce(profile("From another client"));
  await act(async () => root.render(<Probe />));
  await act(async () => save(profile("Saved")));
  await profileChanged();
  expect(container.textContent).toBe("From another client");
  expect(readUserProfile().name).toBe("From another client");
});

it("keeps a save the server accepted when this device's storage is full", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(profile("Initial")).mockResolvedValueOnce(profile("Saved"));
  await act(async () => root.render(<Probe />));
  const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new DOMException("quota", "QuotaExceededError");
  });
  try {
    await act(async () => { await expect(save(profile("Saved"))).resolves.toBeUndefined(); });
    expect(container.textContent).toBe("Saved");
  } finally {
    full.mockRestore();
  }
});

it("still shows the server's profile when the cache cannot be written", async () => {
  const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new DOMException("quota", "QuotaExceededError");
  });
  vi.mocked(invoke).mockResolvedValueOnce(profile("Initial")).mockResolvedValueOnce(profile("From another client"));
  try {
    await act(async () => root.render(<Probe />));
    expect(container.textContent).toBe("Initial");
    await profileChanged();
    expect(container.textContent).toBe("From another client");
  } finally {
    full.mockRestore();
  }
});

it("fails a save only when an old server leaves a full cache as the one copy", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(profile("Initial"))
    .mockRejectedValueOnce(new Error("unknown command: board_owner_profile_set"));
  await act(async () => root.render(<Probe />));
  const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new DOMException("quota", "QuotaExceededError");
  });
  try {
    await act(async () => { await expect(save(profile("Saved"))).rejects.toThrow("storage is full"); });
    expect(container.textContent).toBe("Initial");
  } finally {
    full.mockRestore();
  }
});
