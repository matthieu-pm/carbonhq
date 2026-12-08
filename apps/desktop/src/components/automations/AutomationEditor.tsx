import { useEffect, useState, type ReactNode } from "react";
import { Clock3, MessagesSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input, inputClassName } from "@/components/ui/input";
import { AGENT_NAMES } from "@/components/settings/agentConfig";
import { useAgentAvailability } from "@/hooks/useAgentAvailability";
import { displayPath, invoke } from "@/lib/transport";
import { honoursMode } from "@/lib/permission";
import type { Harness, Model, Project } from "@/types/events";
import BoardFields, { useBoardChannel, type ChannelReaders } from "./BoardFields";
import {
  blankBoardTrigger,
  frequencies,
  MAX_INTERVAL,
  MIN_INTERVAL,
  stamp,
  stances,
  weekdays,
  type Automation,
  type Schedule,
  type Spec,
} from "./types";

const timezones = ["UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? [])];

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 gap-1.5 text-ui font-medium">
      {label}
      {children}
    </label>
  );
}

/// Stored in minutes; the unit is only how the reader types it.
function IntervalField({ minutes, onChange }: { minutes: number; onChange: (minutes: number) => void }) {
  const [unit, setUnit] = useState<"minutes" | "hours">(minutes % 60 ? "minutes" : "hours");
  const scale = unit === "hours" ? 60 : 1;
  const [text, setText] = useState(String(minutes / scale));
  const commit = (value: string, nextScale: number) => {
    const n = Math.round(Number(value) * nextScale);
    if (!value.trim() || !Number.isFinite(n)) return undefined;
    const clamped = Math.min(MAX_INTERVAL, Math.max(MIN_INTERVAL, n));
    onChange(clamped);
    return clamped;
  };
  return (
    <Field label="Every">
      <div className="flex gap-2">
        <Input
          type="number"
          required
          min={MIN_INTERVAL / scale}
          step={unit === "hours" ? "any" : 1}
          max={MAX_INTERVAL / scale}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            commit(e.target.value, scale);
          }}
          onBlur={() => setText(String(minutes / scale))}
        />
        <select
          className={inputClassName}
          value={unit}
          onChange={(e) => {
            const next = e.target.value as "minutes" | "hours";
            const nextScale = next === "hours" ? 60 : 1;
            setUnit(next);
            const clamped = commit(text, nextScale);
            if (clamped !== undefined) setText(String(clamped / nextScale));
          }}
        >
          <option value="minutes">minutes</option>
          <option value="hours">hours</option>
        </select>
      </div>
    </Field>
  );
}

/// The schedule half of the editor, shared with Atom routines.
export function ScheduleFields({ schedule, onChange: scheduleChange }: {
  schedule: Schedule;
  onChange: (patch: Partial<Schedule>) => void;
}) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3 border-t border-border pt-4">
        <Field label="Schedule">
          <select
            className={inputClassName}
            value={schedule.frequency}
            onChange={(e) => {
              const frequency = e.target.value as Schedule["frequency"];
              scheduleChange({
                frequency,
                date: frequency === "once" ? schedule.date : null,
                weekday: frequency === "weekly" ? (schedule.weekday ?? 0) : null,
                every: frequency === "interval" ? (schedule.every ?? 360) : null,
              });
            }}
          >
            {Object.entries(frequencies).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        {schedule.frequency === "interval" && (
          <IntervalField minutes={schedule.every ?? 360} onChange={(every) => scheduleChange({ every })} />
        )}
        <Field label={schedule.frequency === "interval" ? "Starting at" : "Time"}>
          <Input
            type="time"
            required
            value={schedule.time.slice(0, 5)}
            onChange={(e) => scheduleChange({ time: e.target.value && e.target.value + ":00" })}
          />
        </Field>
        {schedule.frequency === "once" && (
          <Field label="Date">
            <Input
              type="date"
              required
              value={schedule.date ?? ""}
              onChange={(e) => scheduleChange({ date: e.target.value || null })}
            />
          </Field>
        )}
        {schedule.frequency === "weekly" && (
          <Field label="Day">
            <select
              className={inputClassName}
              value={schedule.weekday ?? 0}
              onChange={(e) => scheduleChange({ weekday: Number(e.target.value) })}
            >
              {weekdays.map((day, i) => (
                <option key={day} value={i}>
                  {day}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Timezone">
          <Input
            list="automation-timezones"
            required
            value={schedule.timezone}
            onChange={(e) => scheduleChange({ timezone: e.target.value })}
          />
        </Field>
      </div>
      <datalist id="automation-timezones">
        {timezones.map((zone) => (
          <option value={zone} key={zone} />
        ))}
      </datalist>
    </>
  );
}

const defaultSchedule = (): Schedule => ({
  frequency: "daily",
  time: "09:00:00",
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  date: null,
  weekday: null,
  every: null,
});

/// Whether this trigger, as typed, can post where it listens without an opt-in still to give.
function postsUnchecked(spec: Spec, readers: ChannelReaders | undefined, allow: boolean) {
  const board = spec.board;
  if (!board || !(board.reply || board.mode === "worker")) return false;
  if (!readers) return true;
  return !readers.private && !readers.allowed && !allow;
}

export default function AutomationEditor({
  automation,
  server,
  projects,
  agents,
  onClose,
  onSaved,
}: {
  automation: Automation | null;
  server: string;
  projects: Project[];
  agents: Harness[];
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const availability = useAgentAvailability(server);
  const missing = (h: Harness) => availability?.some((agent) => agent.harness === h && !agent.available);
  const [spec, setSpec] = useState<Spec>(
    () =>
      automation?.spec ?? {
        name: "",
        prompt: "",
        project: displayPath(projects[0]?.path ?? ""),
        harness: agents.find((agent) => !missing(agent)) ?? agents[0],
        model: "",
        stance: "manual",
        schedule: defaultSchedule(),
        board: null,
      },
  );
  const board = spec.board ?? null;
  const readers = useBoardChannel(board?.channel ?? "", server);
  const [allow, setAllow] = useState(false);
  const offered = stances.filter((s) => spec.harness && honoursMode(spec.harness, s.id));
  const [models, setModels] = useState<Model[]>([]);
  const [modelError, setModelError] = useState("");
  const [preview, setPreview] = useState<{ schedule: Schedule; at?: string; error?: string }>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const schedule = spec.schedule;
  const fromBoard = !!automation?.spec.board;
  const update = (patch: Partial<Spec>) => setSpec((s) => ({ ...s, ...patch }));
  const scheduleChange = (patch: Partial<Schedule>) => update({ schedule: { ...schedule, ...patch } });
  useEffect(() => {
    let current = true;
    setModels([]);
    setModelError("");
    if (spec.harness)
      void invoke<Model[]>("list_models", { harness: spec.harness }, server).then(
        (rows) => {
          if (current) setModels(rows);
        },
        (e) => {
          if (current) setModelError(String(e));
        },
      );
    return () => {
      current = false;
    };
  }, [spec.harness, server]);
  useEffect(() => {
    if (board) return;
    let current = true;
    const timeout = window.setTimeout(() => {
      void invoke<string>("preview_automation", { schedule }, server).then(
        (at) => {
          if (current) setPreview({ schedule, at });
        },
        (e) => {
          if (current) setPreview({ schedule, error: String(e) });
        },
      );
    }, 120);
    return () => {
      current = false;
      window.clearTimeout(timeout);
    };
  }, [schedule, server, board]);
  const unchanged = automation && JSON.stringify(schedule) === JSON.stringify(automation.spec.schedule);
  const finished = unchanged && schedule.frequency === "once" && !automation.nextRun;
  const next = !finished && preview?.schedule === schedule ? preview.at : null;
  const expiredWhilePaused = unchanged && schedule.frequency === "once" && !automation.enabled
    && automation.nextRun && new Date(automation.nextRun).getTime() <= Date.now();
  const valid = board
    ? readers.connected === true && !!board.channel.trim() && (board.mode !== "worker" || board.labels.length > 0) && !postsUnchecked(spec, readers.value, allow)
    : !!unchanged || !!next;
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (saving || !valid) return;
    setSaving(true);
    setError("");
    try {
      if (board && allow && readers.value && !readers.value.private)
        await invoke("board_allow_channel", { channel: board.channel, allowed: true }, server);
      onSaved(await invoke<string>("save_automation", { id: automation?.id, spec }, server));
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent
        dismissible={!saving}
        showClose={!saving}
        aria-describedby={undefined}
        className="max-h-[90vh] max-w-lg overflow-y-auto"
      >
        <DialogTitle>{automation ? "Edit automation" : "New automation"}</DialogTitle>
        <form className="grid gap-4" onSubmit={submit}>
          <Field label="Name">
            <Input autoFocus required value={spec.name} onChange={(e) => update({ name: e.target.value })} />
          </Field>
          <Field label="Prompt">
            <textarea
              required
              rows={3}
              className={inputClassName + " h-auto resize-y"}
              value={spec.prompt}
              onChange={(e) => update({ prompt: e.target.value })}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Project">
              <select
                required
                className={inputClassName}
                value={spec.project}
                onChange={(e) => update({ project: e.target.value })}
              >
                {spec.project && !projects.some((p) => displayPath(p.path) === spec.project) && (
                  <option value={spec.project} disabled>{spec.project} (unavailable)</option>
                )}
                {!spec.project && <option value="">{projects.length ? "Choose a project" : "Attach a project first"}</option>}
                {projects.map((p) => (
                  <option key={p.path} value={displayPath(p.path)}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Agent">
              <select
                required
                className={inputClassName}
                value={spec.harness ?? ""}
                onChange={(e) => {
                  const harness = e.target.value as Harness;
                  update({ harness, model: "", stance: honoursMode(harness, spec.stance) ? spec.stance : "manual" });
                }}
              >
                {!agents.length && <option value="">Enable an agent with manual approvals</option>}
                {spec.harness && !agents.includes(spec.harness) && (
                  <option value={spec.harness} disabled>{AGENT_NAMES[spec.harness]} (disabled)</option>
                )}
                {agents.map((h) => (
                  <option key={h} value={h} disabled={missing(h)}>
                    {AGENT_NAMES[h]}{missing(h) ? " (not installed)" : ""}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {(models.length > 0 || spec.model) && (
            <Field label="Model">
              <select className={inputClassName} value={spec.model} onChange={(e) => update({ model: e.target.value })}>
                <option value="">Agent default</option>
                {spec.model && !models.some((m) => m.id === spec.model) && (
                  <option value={spec.model}>{spec.model}</option>
                )}
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {modelError && <p role="alert">{modelError}</p>}
          <Field label="Permissions">
            <select
              className={inputClassName}
              value={spec.stance}
              onChange={(e) => update({ stance: e.target.value as Spec["stance"] })}
            >
              {offered.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </Field>
          {spec.stance === "bypassPermissions" && (
            <p className="text-ui text-muted-foreground">
              Runs every command and edit without asking. Nobody is there to stop it, so keep the prompt narrow.
            </p>
          )}
          <div className="grid gap-1.5 border-t border-border pt-4 text-ui font-medium">
            Starts on
            <div role="radiogroup" aria-label="Starts on" className="grid grid-cols-2 gap-2">
              {([
                [false, Clock3, "A schedule"],
                [true, MessagesSquare, "Board messages"],
              ] as const).map(([onBoard, Icon, label]) => (
                <button
                  key={label}
                  type="button"
                  role="radio"
                  aria-checked={!!board === onBoard}
                  className={
                    "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-left " +
                    (!!board === onBoard ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40")
                  }
                  onClick={() => {
                    if (onBoard === !!board) return;
                    // A Board automation's own schedule is parked in the past, so it starts over.
                    update(
                      onBoard
                        ? { board: automation?.spec.board ?? blankBoardTrigger() }
                        : { board: null, schedule: fromBoard ? defaultSchedule() : schedule },
                    );
                  }}
                >
                  <Icon className="size-4 shrink-0 text-muted-foreground" />
                  {label}
                </button>
              ))}
            </div>
          </div>
          {board ? (
            <BoardFields
              trigger={board}
              readers={readers}
              allow={allow}
              bypass={spec.stance === "bypassPermissions"}
              onAllow={setAllow}
              onChange={(patch) => update({ board: { ...board, ...patch } })}
            />
          ) : (
            <>
              <ScheduleFields schedule={schedule} onChange={scheduleChange} />
              <p aria-live="polite" className="flex items-center gap-2 text-ui text-muted-foreground">
                <Clock3 className="size-4 shrink-0" />
                {next
                  ? (automation && !automation.enabled ? "When resumed · " : "Next run · ") + stamp(next, schedule.timezone)
                  : finished
                    ? "Schedule finished"
                    : expiredWhilePaused
                      ? "The scheduled time has passed. Resuming will mark this run as skipped."
                      : (preview?.schedule === schedule && preview.error) || "Checking schedule…"}
              </p>
            </>
          )}
          {error && (
            <p role="alert" className="text-ui text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={
                !valid ||
                saving ||
                missing(spec.harness) ||
                !agents.includes(spec.harness) ||
                !projects.some((p) => displayPath(p.path) === spec.project)
              }
            >
              {automation ? "Save changes" : "Create automation"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
