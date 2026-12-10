// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { invoke } from "@/lib/transport";
import { readUserProfile, saveUserProfile, syncOwnerProfile, type UserProfile } from "./userProfile";

vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(),
}));

const PHOTO = "data:image/png;base64,iVBORw0KGgo=";
const mocked = vi.mocked(invoke);
let server: UserProfile;

beforeEach(() => {
  localStorage.clear();
  server = { name: "", avatar: null };
  mocked.mockImplementation(async (cmd, args) => {
    if (cmd === "board_owner_profile") return server;
    if (cmd === "board_owner_profile_set") {
      const next = args as UserProfile;
      server = { name: next.name.trim(), avatar: next.avatar || null };
      return server;
    }
    throw new Error(`unexpected ${cmd}`);
  });
});

afterEach(() => mocked.mockReset());

const sets = () => mocked.mock.calls.filter(([cmd]) => cmd === "board_owner_profile_set");

it("pushes a profile kept only on this device up once", async () => {
  saveUserProfile({ name: "Ada Okafor ", avatar: PHOTO });
  expect(await syncOwnerProfile()).toEqual({ name: "Ada Okafor", avatar: PHOTO });
  expect(sets()).toHaveLength(1);
  expect(readUserProfile()).toEqual({ name: "Ada Okafor", avatar: PHOTO });

  // Cleared on another client later: this device follows rather than pushing its copy back.
  server = { name: "", avatar: null };
  expect(await syncOwnerProfile()).toEqual({ name: "", avatar: null });
  expect(sets()).toHaveLength(1);
  expect(readUserProfile()).toEqual({ name: "", avatar: null });
});

it("takes the server's profile over this device's cache", async () => {
  saveUserProfile({ name: "Old name", avatar: null });
  server = { name: "Ada Okafor", avatar: PHOTO };
  expect(await syncOwnerProfile()).toEqual(server);
  expect(sets()).toHaveLength(0);
  expect(readUserProfile()).toEqual(server);
});

it("pushes nothing when neither side has a profile", async () => {
  expect(await syncOwnerProfile()).toEqual({ name: "", avatar: null });
  expect(sets()).toHaveLength(0);
});

it("keeps the cache when the server cannot answer", async () => {
  saveUserProfile({ name: "Ada Okafor", avatar: null });
  mocked.mockRejectedValue(new Error("unknown command: board_owner_profile"));
  await expect(syncOwnerProfile()).rejects.toThrow("unknown command");
  expect(readUserProfile()).toEqual({ name: "Ada Okafor", avatar: null });
});
