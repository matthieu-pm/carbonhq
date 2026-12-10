import { useSyncExternalStore } from "react";

import { channel } from "@/lib/channel";
import type { ServerInfo, Stage } from "@/types/events";

/// A machine's wake command: one line this Mac runs through the login shell
/// when a session starts there and the machine does not answer (#416).

/// Under every wake field, in Settings and in Add server.
export const WAKE_HINT =
  "Runs on this Mac when the machine doesn't answer, using the provider CLI's own login. Never put a secret in it.";

export const WAKE_PLACEHOLDER = "boat resume bx_4zkx5a6c";

/// Key-shaped values and secret-carrying flags. Written to over-match, since
/// the command is saved in plain text and a false alarm costs one edit.
const SECRET_SHAPES: RegExp[] = [
  /(?:token|password|passwd|secret|api[_-]?key|access[_-]?key|auth[_-]?token|private[_-]?key)\s*[=:]\s*\S/i,
  /--(?:token|password|passwd|secret|api-?key|access-?key|auth-?token|private-?key)(?:=|\s+)\S/i,
  /\bbearer\s+\S{8,}/i,
  /\b(?:sk|rk)[-_][A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_\w{20,}/,
  /\bxox[abprs]-[\w-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  // A URL's user:password@.
  /:\/\/[^\s/:@]+:[^\s/@]+@/,
];

/// Whether `command` looks like it carries a secret.
export function looksSecret(command: string): boolean {
  return SECRET_SHAPES.some((shape) => shape.test(command));
}

/// What a wake field's text saves as: a trimmed line, `null` to clear, or why
/// it cannot be saved.
export function wakeToSave(text: string): { wake: string | null } | { problem: string } {
  const wake = text.trim();
  if (!wake) return { wake: null };
  if (/[\r\n]/.test(wake)) return { problem: "Use one command line. Join steps with &&." };
  if (looksSecret(wake)) {
    return { problem: "This looks like it holds a secret. Log in with the provider's CLI instead and leave the secret out." };
  }
  return { wake };
}

export const STAGE_LABELS: Record<Stage, string> = {
  connecting: "Connecting…",
  finding: "Finding the server…",
  starting: "Starting the server…",
};

/// Whether a rejected send is a wake that failed or timed out. A wake's
/// failure comes back as the send's rejection alone, never on the row, so
/// these are the sentences `wake.rs` and `servers.rs` word it in.
export function isWakeFailure(message: string): boolean {
  return /wake command|woke, but Carbon could not connect/.test(message);
}

/// The last wake that failed, by server, until that server wakes or connects.
/// Replaced whole on each change, so it is its own `useSyncExternalStore` snapshot.
let failures: Readonly<Record<string, string>> = {};
const failuresChanged = channel<void>();

export function noteWakeFailure(server: string, message: string): void {
  failures = { ...failures, [server]: message };
  failuresChanged.emit();
}

/// A new or cleared command makes the last failure about a command no longer set.
export function forgetWakeFailure(server: string): void {
  if (!(server in failures)) return;
  const { [server]: _gone, ...rest } = failures;
  failures = rest;
  failuresChanged.emit();
}

export const wakeFailures = (): Readonly<Record<string, string>> => failures;

export function useWakeFailures(): Readonly<Record<string, string>> {
  return useSyncExternalStore(failuresChanged.subscribe, wakeFailures, wakeFailures);
}

/// `server`'s last failed wake while it is still down: the one a send here met,
/// else the one the server put on the row — a wake the CLI started included.
export function wakeFailureOf(server: ServerInfo | undefined, seen: Readonly<Record<string, string>>): string | null {
  if (!server || server.status === "connected" || server.status === "waking") return null;
  if (seen[server.id]) return seen[server.id];
  return server.error && isWakeFailure(server.error) ? server.error : null;
}

/// Retires the failures of servers that are waking again or answer now.
export function settleWakeFailures(servers: ServerInfo[]): void {
  const settled = servers.filter((s) => s.id in failures && (s.status === "waking" || s.status === "connected"));
  if (!settled.length) return;
  const next = { ...failures };
  for (const s of settled) delete next[s.id];
  failures = next;
  failuresChanged.emit();
}

/// What a server's Settings row says under its name: where a connect or a
/// wake is, why it failed, or simply how it is reached. `failure` is the
/// machine's last failed wake, which outranks a connect error.
export function serverDetail(server: ServerInfo, failure: string | null = null): string {
  const address = server.beta ? `${server.ssh ?? server.url} · Beta` : (server.ssh ?? server.url);
  if (!server.on) return `Off · ${address}`;
  // The command itself is on the row's own wake line, just below.
  if (server.status === "waking") return "Waking…";
  if (server.status === "connecting" && server.stage) return STAGE_LABELS[server.stage];
  if (server.status !== "connected" && failure) return failure;
  if (server.status === "disconnected" && server.error) return server.error;
  return address;
}

/// Whether a new session can be started on `server` now: it answers, or a
/// send will wake it first.
export function canStartOn(server: ServerInfo | undefined): boolean {
  if (!server?.on) return false;
  return server.status === "connected" || !!server.wake;
}

/// The note beside a machine's name in the project picker, or `null` for one
/// that answers.
export function pickerNote(server: ServerInfo | undefined, failed = false): string | null {
  if (!server) return "disconnected";
  if (!server.on) return "off";
  if (server.status === "connected") return null;
  if (server.status === "waking") return "waking…";
  if (server.wake) return failed ? "wake failed" : "wakes on start";
  return "disconnected";
}

/// The line over the composer while the open session's server cannot answer.
/// `busy` is a wake or reconnect underway, which nothing should interrupt.
export function offlineNotice(
  server: ServerInfo,
  failure: string | null = null,
): { title: string; reason: string | null; busy: boolean } {
  if (server.on && server.status === "waking") {
    return { title: `Waking ${server.name}…`, reason: server.wake, busy: true };
  }
  const connecting = server.on && server.status === "connecting";
  const reason = !server.on ? "turned off" : connecting ? "Reconnecting…" : (failure ?? server.error);
  return { title: `${server.name} is offline`, reason, busy: connecting };
}
