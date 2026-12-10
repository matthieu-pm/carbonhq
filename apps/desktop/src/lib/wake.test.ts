import { describe, expect, it } from "vitest";

import {
  canStartOn,
  forgetWakeFailure,
  isWakeFailure,
  looksSecret,
  noteWakeFailure,
  offlineNotice,
  pickerNote,
  serverDetail,
  settleWakeFailures,
  wakeFailureOf,
  wakeFailures,
  wakeToSave,
} from "@/lib/wake";
import type { ServerInfo } from "@/types/events";

const boat = (over: Partial<ServerInfo> = {}): ServerInfo => ({
  id: "s1",
  name: "boat",
  named: true,
  url: "ws://127.0.0.1:7318",
  ssh: "ssh root@boat",
  on: true,
  status: "connected",
  stage: null,
  error: null,
  fix: null,
  release: null,
  beta: false,
  latest: null,
  restarting: false,
  wake: null,
  ...over,
});

describe("wakeToSave", () => {
  it("trims a command", () => {
    expect(wakeToSave("  boat resume bx_4zkx5a6c \n")).toEqual({ wake: "boat resume bx_4zkx5a6c" });
  });

  it("clears on empty or blank text", () => {
    expect(wakeToSave("")).toEqual({ wake: null });
    expect(wakeToSave("   ")).toEqual({ wake: null });
  });

  it("refuses more than one line", () => {
    expect(wakeToSave("boat resume a\nboat resume b")).toHaveProperty("problem");
  });

  it("refuses a command carrying a secret", () => {
    const answer = wakeToSave("BOAT_TOKEN=abc123 boat resume bx_1");
    expect(answer).toHaveProperty("problem");
    expect("problem" in answer && answer.problem).toMatch(/secret/);
  });
});

describe("looksSecret", () => {
  it.each([
    "BOAT_TOKEN=abc123 boat resume bx_1",
    "boat resume bx_1 --token abc123",
    "boat resume bx_1 --api-key=abc123",
    "curl -H 'Authorization: Bearer abcdefghijkl' https://x",
    "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrst boat up",
    "gh api -H x ghp_abcdefghijklmnopqrstuvwxyz",
    "curl https://me:hunter2@example.com/wake",
    "AWS_ACCESS_KEY_ID=AKIAABCDEFGHIJKLMNOP aws ec2 start-instances",
  ])("flags %s", (command) => {
    expect(looksSecret(command)).toBe(true);
  });

  it.each([
    "boat resume bx_4zkx5a6c",
    "aws ec2 start-instances --instance-ids i-0abc123",
    "fly machine start 3d8d9 --app my-app",
    "gcloud compute instances start box --zone europe-west1-b",
    "ssh box 'sudo systemctl start carbon'",
  ])("passes %s", (command) => {
    expect(looksSecret(command)).toBe(false);
  });
});

describe("serverDetail", () => {
  it("says waking", () => {
    expect(serverDetail(boat({ status: "waking", wake: "boat resume bx_1" }))).toBe("Waking…");
  });

  it("shows a failed wake's message", () => {
    const error = "boat resume bx_1 exited 1: no such sandbox";
    expect(serverDetail(boat({ status: "disconnected", wake: "boat resume bx_1", error }))).toBe(error);
  });

  it("says off before anything else", () => {
    expect(serverDetail(boat({ on: false, status: "waking", wake: "x" }))).toBe("Off · ssh root@boat");
  });

  it("falls back to the address", () => {
    expect(serverDetail(boat())).toBe("ssh root@boat");
  });
});

describe("starting a session", () => {
  it("allows a connected machine", () => {
    expect(canStartOn(boat())).toBe(true);
    expect(pickerNote(boat())).toBeNull();
  });

  it("allows a sleeping machine with a wake command", () => {
    const asleep = boat({ status: "disconnected", wake: "boat resume bx_1" });
    expect(canStartOn(asleep)).toBe(true);
    expect(pickerNote(asleep)).toBe("wakes on start");
  });

  it("allows a waking machine, which shares the wake", () => {
    const waking = boat({ status: "waking", wake: "boat resume bx_1" });
    expect(canStartOn(waking)).toBe(true);
    expect(pickerNote(waking)).toBe("waking…");
  });

  it("refuses a disconnected machine with no wake command", () => {
    const down = boat({ status: "disconnected" });
    expect(canStartOn(down)).toBe(false);
    expect(pickerNote(down)).toBe("disconnected");
  });

  it("refuses a machine turned off, wake command or not", () => {
    const off = boat({ on: false, status: "disconnected", wake: "boat resume bx_1" });
    expect(canStartOn(off)).toBe(false);
    expect(pickerNote(off)).toBe("off");
  });

  it("refuses a machine it does not know", () => {
    expect(canStartOn(undefined)).toBe(false);
  });
});

describe("offlineNotice", () => {
  it("shows progress while waking", () => {
    expect(offlineNotice(boat({ status: "waking", wake: "boat resume bx_1" }))).toEqual({
      title: "Waking boat…",
      reason: "boat resume bx_1",
      busy: true,
    });
  });

  it("shows a wake timeout as the reason", () => {
    const error = "boat did not answer 180 s after boat resume bx_1";
    expect(offlineNotice(boat({ status: "disconnected", wake: "boat resume bx_1", error }))).toEqual({
      title: "boat is offline",
      reason: error,
      busy: false,
    });
  });

  it("keeps reconnecting and off as they were", () => {
    expect(offlineNotice(boat({ status: "connecting" }))).toMatchObject({ reason: "Reconnecting…", busy: true });
    expect(offlineNotice(boat({ on: false, status: "disconnected" }))).toMatchObject({ reason: "turned off", busy: false });
  });
});

// The sentences wake.rs and servers.rs reject a new-session send with.
const EXITED = "The wake command for boat, `boat resume bx_1`, exited with code 2:\nerror: no sandbox bx_1";
const TIMED_OUT = "boat did not answer within 180 s of running its wake command `boat resume bx_1`.";
const STILL_RUNNING = "The wake command for boat, `boat resume bx_1`, was still running after 180 s.";
const NO_CONNECT = "boat woke, but Carbon could not connect to it: wrong token";

describe("wake failures", () => {
  it.each([EXITED, TIMED_OUT, STILL_RUNNING, NO_CONNECT])("recognises %s", (message) => {
    expect(isWakeFailure(message)).toBe(true);
  });

  it("leaves other send errors alone", () => {
    expect(isWakeFailure("boat is not connected")).toBe(false);
    expect(isWakeFailure("Claude Code is not installed on boat")).toBe(false);
  });

  it("shows the failure on the row, over a stale connect error", () => {
    const down = boat({ status: "disconnected", wake: "boat resume bx_1", error: "connection refused" });
    expect(serverDetail(down, EXITED)).toBe(EXITED);
    expect(serverDetail({ ...down, status: "waking" }, EXITED)).toBe("Waking…");
    expect(serverDetail({ ...down, status: "connected" }, EXITED)).toBe("ssh root@boat");
  });

  it("marks the picker and the composer notice", () => {
    const down = boat({ status: "disconnected", wake: "boat resume bx_1" });
    expect(pickerNote(down, true)).toBe("wake failed");
    expect(canStartOn(down)).toBe(true);
    expect(offlineNotice(down, TIMED_OUT)).toEqual({ title: "boat is offline", reason: TIMED_OUT, busy: false });
  });

  it("is kept until the machine wakes again or connects", () => {
    noteWakeFailure("s1", EXITED);
    noteWakeFailure("s2", TIMED_OUT);
    const before = wakeFailures();
    settleWakeFailures([boat({ status: "disconnected" }), boat({ id: "s2", status: "disconnected" })]);
    expect(wakeFailures()).toBe(before);

    settleWakeFailures([boat({ status: "waking" }), boat({ id: "s2", status: "disconnected" })]);
    expect(wakeFailures()).toEqual({ s2: TIMED_OUT });

    settleWakeFailures([boat({ id: "s2", status: "connected" })]);
    expect(wakeFailures()).toEqual({});
  });

  it("reads one the server put on the row, a CLI wake's included", () => {
    const down = boat({ status: "disconnected", wake: "boat resume bx_1", error: TIMED_OUT });
    expect(wakeFailureOf(down, {})).toBe(TIMED_OUT);
    expect(wakeFailureOf({ ...down, error: "connection refused" }, {})).toBeNull();
    expect(wakeFailureOf({ ...down, error: "connection refused" }, { s1: EXITED })).toBe(EXITED);
    expect(wakeFailureOf({ ...down, status: "waking" }, { s1: EXITED })).toBeNull();
    expect(wakeFailureOf(undefined, {})).toBeNull();
  });

  it("is dropped when the command changes", () => {
    noteWakeFailure("s1", EXITED);
    forgetWakeFailure("s1");
    expect(wakeFailures()).toEqual({});
    const before = wakeFailures();
    forgetWakeFailure("s1");
    expect(wakeFailures()).toBe(before);
  });
});
