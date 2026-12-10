// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { UserProfile } from "@/lib/userProfile";
import { ProfileEditor } from "./ProfilePage";

vi.mock("@/lib/transport", async (original) => ({
  ...await original<typeof import("@/lib/transport")>(),
  invoke: vi.fn(async () => null),
  listen: vi.fn(async () => () => {}),
}));

const PHOTO = "data:image/png;base64,iVBORw0KGgo=";
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;

it("locks editing while a save is pending, so no later edit is dropped", async () => {
  let finish!: () => void;
  const saved: UserProfile[] = [];
  const onSave = vi.fn((profile: UserProfile) => {
    saved.push(profile);
    return new Promise<void>((done) => { finish = done; });
  });
  await act(async () => root.render(<ProfileEditor profile={{ name: "Ada", avatar: PHOTO }} onSave={onSave} onCancel={() => {}} />));
  const name = host.querySelector<HTMLInputElement>("input[autocomplete=name]")!;
  await act(async () => type(name, "Bea"));
  await act(async () => { host.querySelector("form")!.requestSubmit(); });

  expect(button("Saving…").disabled).toBe(true);
  expect(name.disabled).toBe(true);
  expect(button("Change photo").disabled).toBe(true);
  expect(button("Remove").disabled).toBe(true);
  // An edit attempted now goes nowhere, and the save carries what was shown when it began.
  await act(async () => type(name, "Cy"));
  await act(async () => { finish(); });
  expect(saved).toEqual([{ name: "Bea", avatar: PHOTO }]);
  expect(onSave).toHaveBeenCalledTimes(1);
});

it("unlocks editing when a save fails", async () => {
  const onSave = vi.fn(async () => { throw new Error("offline"); });
  await act(async () => root.render(<ProfileEditor profile={{ name: "Ada", avatar: null }} onSave={onSave} onCancel={() => {}} />));
  const name = host.querySelector<HTMLInputElement>("input[autocomplete=name]")!;
  await act(async () => type(name, "Bea"));
  await act(async () => { host.querySelector("form")!.requestSubmit(); });
  expect(name.disabled).toBe(false);
  expect(host.querySelector("[role=alert]")?.textContent).toContain("offline");
});
