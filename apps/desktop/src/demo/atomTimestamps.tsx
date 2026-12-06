import React, { useState } from "react";
import ReactDOM from "react-dom/client";

import Chat from "@/components/Chat";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import type { AgentEvent, AgentEventPayload, SessionSnapshot } from "@/types/events";
import "../App.css";

/// The real `Chat` over one conversation spanning a year, drawn as an Atom's
/// (`messages`) beside a task's (`work`), for the time lines between messages
/// (#284). Days are counted back from the real today, so Today and Yesterday
/// read true whenever the page is opened.

const today = new Date();
/// A local time `daysAgo` days back, as an event carries it.
const at = (daysAgo: number, hour: number, minute = 0) =>
  new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo, hour, minute).toISOString();
/// A fixed day well back, for the weekday and other-year forms.
const on = (year: number, month: number, day: number, hour: number, minute = 0) =>
  new Date(year, month, day, hour, minute).toISOString();

let seq = 0;
const event = (ts: string, payload: AgentEventPayload): AgentEvent => {
  seq += 1;
  return { id: `e-${seq}`, sessionId: "atom", harness: "claude_code", seq, ts, turnId: null, subagent: null, payload } as AgentEvent;
};
const prompt = (ts: string, text: string) =>
  event(ts, { type: "user_message", text, images: [], issues: [], mcpServers: [], baseline: null, queued: false, from: null, cwd: null } as AgentEventPayload);
/// A prompt a routine sent, which an Atom chat hides (#286).
const relayed = (ts: string, text: string) =>
  event(ts, { type: "user_message", text, images: [], issues: [], mcpServers: [], baseline: null, queued: false,
    from: { sessionId: "atom", title: "Routine: Morning briefing", machine: null }, cwd: null } as AgentEventPayload);
const say = (ts: string, text: string) => event(ts, { type: "assistant_text", block: null, text } as AgentEventPayload);
let call = 0;
const tool = (ts: string, command: string): AgentEvent[] => {
  call += 1;
  const callId = `c-${call}`;
  return [
    event(ts, { type: "tool_call_started", callId, name: "Bash", toolType: "other", input: { command }, rawInput: null, title: null } as AgentEventPayload),
    event(ts, { type: "tool_call_completed", callId, result: { text: "ok", isError: false, structured: null, exitCode: 0, durationMs: 900, images: [] } } as AgentEventPayload),
  ];
};
const done = (ts: string, finalText: string) =>
  event(ts, { type: "turn_completed", status: "success", stopReason: "end_turn", finalText, usage: null, durationMs: 1000, head: null } as AgentEventPayload);

const events: AgentEvent[] = [
  prompt(on(today.getFullYear() - 1, 10, 3, 8, 30), "Send me a short briefing every morning."),
  say(on(today.getFullYear() - 1, 10, 3, 8, 31), "Will do. First one lands tomorrow at 8."),
  done(on(today.getFullYear() - 1, 10, 3, 8, 31), "Will do. First one lands tomorrow at 8."),

  prompt(at(33, 12, 51), "What changed in the release notes?"),
  ...tool(at(33, 12, 52), "gh release view"),
  say(at(33, 12, 53), "Three fixes and the new updater channel."),
  done(at(33, 12, 53), "Three fixes and the new updater channel."),
  // 29 minutes on: no line.
  prompt(at(33, 13, 22), "Which fix matters most?"),
  say(at(33, 13, 23), "The crash on wake. It hit one in five Macs."),
  done(at(33, 13, 23), "The crash on wake. It hit one in five Macs."),

  prompt(at(1, 15, 20), "Watch the deploy and tell me when it's green."),
  ...tool(at(1, 15, 40), "vercel inspect"),
  ...tool(at(1, 16, 20), "vercel inspect"),
  // Tools ran 40 minutes apart; this reply is 70 minutes after the prompt.
  say(at(1, 16, 30), "Green. Took 70 minutes, mostly the build queue."),
  done(at(1, 16, 30), "Green. Took 70 minutes, mostly the build queue."),

  prompt(at(1, 23, 50), "Anything urgent before I sleep?"),
  ...tool(at(1, 23, 52), "gh issue list"),
  // Fifteen minutes later, but a new day.
  say(at(0, 0, 5), "Nothing urgent. Two new issues, both minor."),
  done(at(0, 0, 5), "Nothing urgent. Two new issues, both minor."),

  // Hidden in the Atom chat, so its line lands on the reply instead.
  relayed(at(0, 7, 0), "Run the morning briefing."),
  ...tool(at(0, 7, 1), "gh pr list"),
  say(at(0, 7, 3), "Briefing: two PRs merged overnight, nothing failing."),
  done(at(0, 7, 3), "Briefing: two PRs merged overnight, nothing failing."),

  prompt(at(0, 9, 0), "Morning. Summarise the night."),
  say(at(0, 9, 2), "Quiet night. I'll check the error logs too."),
  ...tool(at(0, 9, 40), "rg ERROR logs/"),
  ...tool(at(0, 10, 20), "rg ERROR logs/ --stats"),
  say(at(0, 10, 30), "Logs are clean. No errors since midnight."),
  done(at(0, 10, 30), "Logs are clean. No errors since midnight."),
  prompt(at(0, 10, 45), "Thanks."),
  say(at(0, 10, 45), "Any time."),
  done(at(0, 10, 45), "Any time."),
];

const session: SessionSnapshot = {
  events,
  olderBefore: null,
  sessionId: "atom",
  harness: "claude_code",
  cwd: "/Users/me/atoms/briefing",
  projectPath: "/Users/me/atoms/briefing",
  branch: null,
  worktreeName: null,
  worktreeRemoved: false,
  title: "Briefing",
  titleLocked: false,
  model: "claude-opus-5-5",
  effort: null,
  permissionMode: "auto",
  fast: false,
  status: "idle",
  forkFrom: null,
} as unknown as SessionSnapshot;

const noop = () => {};

function Pane({ title, view }: { title: string; view: "messages" | "work" }) {
  return (
    <section className="flex min-w-0 flex-1 flex-col rounded-lg border border-border bg-background">
      <h2 className="border-b border-border px-4 py-2 text-sm font-medium">{title}</h2>
      <div className="h-[46rem]">
        <Chat
          session={session}
          view={view}
          rail={false}
          crowded
          onOpenSubagent={noop}
          onOpenSession={noop}
          onOpenSubagentPanel={noop}
          onOpenPlan={noop}
          onRespondPermission={noop}
          onAnswerQuestions={noop}
        />
      </div>
    </section>
  );
}

function Demo() {
  const [both, setBoth] = useState(true);
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4 p-6">
      <DemoThemeBar />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={both} onChange={(e) => setBoth(e.target.checked)} />
        Show the task chat beside it
      </label>
      <div className="flex gap-4">
        <Pane title="Atom chat (messages)" view="messages" />
        {both && <Pane title="Task chat (work)" view="work" />}
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider>
      <Demo />
    </TooltipProvider>
  </React.StrictMode>,
);
