// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";

import ServersSettings from "./ServersSettings";

// Reviewie's reproduction for #424, through the real Settings page: two saved
// machines, and a wake save that is still out when another editor opens.
const { saved, setWake } = vi.hoisted(() => ({
  saved: ["Alpha", "Beta"].map((name) => ({
    id: name,
    name,
    named: true,
    url: "ws://localhost:9000",
    ssh: null,
    on: true,
    status: "disconnected",
    stage: null,
    error: null,
    fix: null,
    release: null,
    beta: false,
    latest: null,
    restarting: false,
    wake: "printf old" as string | null,
  })),
  setWake: vi.fn(),
}));
vi.mock("@/lib/servers", () => ({ useServers: () => saved, useLocalServer: () => null }));
vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  listen: async () => () => {},
  invoke: async (cmd: string, args: unknown) =>
    cmd === "set_server_wake" ? setWake(args) : { on: false, address: null, error: null },
}));

/// What React hears when a person types: the native setter, then `input`.
const type = (input: HTMLInputElement, text: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let finishSave: () => void;
let failSave: (why: string) => void;
const edits = () => [...host.querySelectorAll("button")].filter((b) => b.textContent === "Edit");
const field = () => host.querySelector<HTMLInputElement>('input[aria-label="Wake command"]');

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setWake.mockReset().mockImplementation(
    () =>
      new Promise<void>((done, fail) => {
        finishSave = done;
        failSave = fail;
      }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<TooltipProvider><ServersSettings /></TooltipProvider>));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/// Opens Alpha's editor and saves `printf alpha`, leaving the save pending.
async function startAlphaSave() {
  await act(async () => edits()[0].click());
  await act(async () => type(field()!, "printf alpha"));
  await act(async () => field()!.closest("form")!.requestSubmit());
  expect(setWake).toHaveBeenCalledWith({ id: "Alpha", wake: "printf alpha" });
}

it("locks the field while its own save runs", async () => {
  await startAlphaSave();
  expect(field()!.readOnly).toBe(true);
  await act(async () => finishSave());
  expect(field()).toBeNull();
});

it("keeps Beta's unsaved edit when Alpha's earlier save finishes", async () => {
  await startAlphaSave();
  // Alpha's row is the field now, so the one Edit left is Beta's.
  await act(async () => edits()[0].click());
  await act(async () => type(field()!, "printf beta"));
  expect(field()?.value).toBe("printf beta");
  await act(async () => finishSave());
  expect(field()?.value).toBe("printf beta");
  expect(field()!.readOnly).toBe(false);
});

const cancel = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!;

it("keeps Alpha's reopened editor when its dismissed save finishes", async () => {
  await startAlphaSave();
  expect(cancel().disabled).toBe(false);
  await act(async () => field()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(field()).toBeNull();
  // Alpha's Edit comes first again.
  await act(async () => edits()[0].click());
  await act(async () => type(field()!, "printf again"));
  await act(async () => finishSave());
  expect(field()?.value).toBe("printf again");
  expect(field()!.readOnly).toBe(false);
});

it("keeps Alpha's editor opened after Beta's when its first save finishes", async () => {
  await startAlphaSave();
  await act(async () => edits()[0].click());
  expect(field()?.value).toBe("printf old");
  // Beta's row is the field now, so the one Edit left is Alpha's.
  await act(async () => edits()[0].click());
  await act(async () => type(field()!, "printf alpha again"));
  await act(async () => finishSave());
  expect(field()?.value).toBe("printf alpha again");
  expect(field()!.readOnly).toBe(false);
});

const escape = () => field()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
const alerts = () => [...host.querySelectorAll('[role="alert"]')].map((el) => el.textContent).filter(Boolean);
const FAILED = "Couldn't save the wake command: Alpha is not connected";

it("keeps a dismissed save's failure on its row", async () => {
  await startAlphaSave();
  await act(async () => escape());
  await act(async () => failSave("Alpha is not connected"));
  expect(field()).toBeNull();
  expect(alerts()).toEqual([FAILED]);
  // Opening the editor again is the retry, so the old failure goes.
  await act(async () => edits()[0].click());
  expect(alerts()).toEqual([]);
});

it("shows Alpha's failed save on its row while Beta's editor is open", async () => {
  await startAlphaSave();
  await act(async () => edits()[0].click());
  await act(async () => failSave("Alpha is not connected"));
  expect(alerts()).toEqual([FAILED]);
  expect(field()?.value).toBe("printf old");
});

describe("focus after the editor closes", () => {
  const editOf = (id: string) => host.querySelector(`[data-wake-edit="${id}"]`);

  it("goes back to Edit after Save", async () => {
    await startAlphaSave();
    await act(async () => finishSave());
    expect(document.activeElement).toBe(editOf("Alpha"));
  });

  it("goes back to Edit after Escape and Cancel", async () => {
    await act(async () => edits()[0].click());
    await act(async () => escape());
    expect(document.activeElement).toBe(editOf("Alpha"));
    await act(async () => edits()[0].click());
    await act(async () => cancel().click());
    expect(document.activeElement).toBe(editOf("Alpha"));
  });

  it("goes to the row's menu after Clear, since Edit is gone", async () => {
    await act(async () => edits()[0].click());
    const clear = [...host.querySelectorAll("button")].find((b) => b.textContent === "Clear")!;
    await act(async () => clear.click());
    expect(setWake).toHaveBeenCalledWith({ id: "Alpha", wake: null });
    saved[0].wake = null;
    try {
      await act(async () => finishSave());
      expect(editOf("Alpha")).toBeNull();
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Alpha options");
    } finally {
      saved[0].wake = "printf old";
    }
  });
});
