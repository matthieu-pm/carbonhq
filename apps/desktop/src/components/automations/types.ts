import type { Harness } from "@/types/events";

export type Schedule = {
  frequency: "once" | "daily" | "weekdays" | "weekly";
  time: string;
  timezone: string;
  date: string | null;
  weekday: number | null;
};

export type Spec = {
  name: string;
  prompt: string;
  project: string;
  harness: Harness;
  model: string;
  schedule: Schedule;
};
export type Automation = { id: string; spec: Spec; enabled: boolean; nextRun: string | null };
export type Run = {
  id: string;
  automationId: string;
  sessionId: string | null;
  scheduledFor: string | null;
  at: string;
  status: "running" | "needs_approval" | "succeeded" | "failed" | "skipped" | "interrupted";
  detail: string | null;
};
export type Inventory = { automations: Automation[]; runs: Run[] };

export const frequencies = { once: "Once", daily: "Daily", weekdays: "Weekdays", weekly: "Weekly" };
export const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function stamp(instant: string, timeZone: string) {
  const date = new Date(instant);
  try {
    return date.toLocaleString(undefined, { timeZone, dateStyle: "medium", timeStyle: "short" });
  } catch {
    // The server can have newer IANA zone data than the webview.
    return date.toISOString();
  }
}
