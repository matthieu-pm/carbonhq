import type { ApprovalPolicy, Harness } from "@/types/events";

export type Schedule = {
  frequency: "once" | "daily" | "weekdays" | "weekly" | "interval";
  time: string;
  timezone: string;
  date: string | null;
  weekday: number | null;
  /** Minutes between runs, for `interval`. */
  every?: number | null;
};

export type Spec = {
  name: string;
  prompt: string;
  project: string;
  harness: Harness;
  model: string;
  schedule: Schedule;
  stance: ApprovalPolicy;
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

export const frequencies = {
  once: "Once",
  interval: "Repeating",
  daily: "Daily",
  weekdays: "Weekdays",
  weekly: "Weekly",
};

/// Labels match the composer's picker; `dontAsk` stays out there too.
export const stances: { id: ApprovalPolicy; label: string }[] = [
  { id: "manual", label: "Ask every time" },
  { id: "auto", label: "Auto" },
  { id: "plan", label: "Plan" },
  { id: "bypassPermissions", label: "Bypass permissions" },
];

export const MIN_INTERVAL = 5;
export const MAX_INTERVAL = 12 * 60;

export function duration(minutes: number) {
  return minutes % 60 ? `${minutes} min` : `${minutes / 60}h`;
}

export function cadence(schedule: Schedule) {
  if (schedule.frequency === "interval")
    return `Every ${duration(schedule.every ?? 60)} from ${schedule.time.slice(0, 5)}`;
  return frequencies[schedule.frequency];
}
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
