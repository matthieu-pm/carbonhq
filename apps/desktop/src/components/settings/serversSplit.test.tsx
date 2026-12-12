// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { LOCAL_MACHINE } from "@/lib/platform";
import type { ServerInfo } from "@/types/events";

import ServersSettings from "./ServersSettings";

// The split page (#470): which machine it opens on, what picking one shows,
// each problem's fix, and where Remove leaves the reader.
const { list, calls } = vi.hoisted(() => ({ list: { servers: [] as unknown[] }, calls: [] as { cmd: string; args: unknown }[] }));
vi.mock("@/lib/servers", () => ({ useServers: () => list.servers, useLocalServer: () => null }));
vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  listen: async () => () => {},
  invoke: async (cmd: string, args: unknown) => {
    calls.push({ cmd, args });
    return { on: false, address: null, error: null };
  },
}));

const server = (over: Partial<ServerInfo> & Pick<ServerInfo, "id">): ServerInfo => ({
  name: over.id, named: true, url: "ws://localhost:9000", ssh: null, on: true, status: "connected", stage: null,
  error: null, fix: null, release: "0.14.5", beta: false, latest: null, restarting: false, wake: null, ...over,
});

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

async function mount(servers: ServerInfo[]) {
  list.servers = servers;
  await act(async () => root.render(<TooltipProvider><ServersSettings /></TooltipProvider>));
}

/// The pane's heading: a remote machine's is its rename button, This Mac's a plain heading.
const heading = () => host.querySelector("[data-pane-heading]")?.textContent;
const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const pick = async (id: string) => act(async () => host.querySelector<HTMLButtonElement>(`[data-pick="${id}"]`)!.click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("the machine it opens on", () => {
  it("is the first one failing, ahead of one with an update", async () => {
    await mount([
      server({ id: "behind", latest: "0.15.0" }),
      server({ id: "broken", status: "disconnected", error: "Connection refused." }),
    ]);
    expect(heading()).toBe("broken");
  });

  it("is one with an update when nothing fails", async () => {
    await mount([server({ id: "fine" }), server({ id: "behind", latest: "0.15.0" })]);
    expect(heading()).toBe("behind");
  });

  it("is This Mac when every machine is fine, or switched off", async () => {
    await mount([server({ id: "fine" }), server({ id: "off", on: false, status: "disconnected", error: "Connection refused." })]);
    expect(heading()).toBe(LOCAL_MACHINE);
  });
});

it("shows the picked machine and marks it in the list", async () => {
  await mount([server({ id: "one" }), server({ id: "two" })]);
  await pick("two");
  expect(heading()).toBe("two");
  expect(host.querySelector('[data-pick="two"]')!.getAttribute("aria-current")).toBe("true");
  expect(host.querySelector('[data-pick="one"]')!.hasAttribute("aria-current")).toBe(false);
});

describe("a problem's fix", () => {
  it("retries a refused connect", async () => {
    await mount([server({ id: "box", status: "disconnected", error: "Connection refused." })]);
    expect(host.textContent).toContain("Connection refused.");
    await act(async () => button("Try again")!.click());
    expect(calls).toContainEqual({ cmd: "set_server_on", args: { id: "box", on: true } });
  });

  it("asks about an unknown host key instead of retrying", async () => {
    await mount([
      server({
        id: "box", ssh: "ssh root@box", status: "disconnected", error: "Never connected to box.",
        fix: { kind: "trust_host", host: "box", keyType: "ED25519", fingerprint: "SHA256:abc" },
      }),
    ]);
    expect(button("Check the host key")).toBeDefined();
    expect(button("Try again")).toBeUndefined();
  });

  it("offers to set up Carbon on a login with none", async () => {
    await mount([server({ id: "box", ssh: "ssh root@box", status: "disconnected", error: "Carbon isn't installed.", fix: { kind: "install" } })]);
    expect(button("Set up Carbon there")).toBeDefined();
  });
});

it("goes back to This Mac once a machine is removed", async () => {
  await mount([server({ id: "box" })]);
  await pick("box");
  await act(async () => button("Remove server")!.click());
  await act(async () => button("Remove")!.click());
  expect(calls).toContainEqual({ cmd: "remove_server", args: { id: "box" } });
  expect(heading()).toBe(LOCAL_MACHINE);
});

it("renames from the machine's name", async () => {
  await mount([server({ id: "box" })]);
  await pick("box");
  await act(async () => host.querySelector<HTMLButtonElement>("[data-pane-heading]")!.click());
  expect(host.querySelector('input[aria-label="Rename box"]')).not.toBeNull();
});
