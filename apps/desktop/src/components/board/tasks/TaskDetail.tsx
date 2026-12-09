import { useState, type ReactNode } from "react";
import { CircleDashed, Link2, MessageCircle, RotateCcw, Undo2, X } from "lucide-react";

import { CirclePlayOutline12 } from "@/components/icons/nucleo";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { BoardPost, BoardTask } from "@/lib/board/types";
import { relativeTime } from "@/lib/format";
import {
    TASK_STATES, TaskChannel, TaskLabels, TaskLease, TaskPersonIcon, TaskStateIcon, taskNumber, type TaskLooks,
} from "./TaskParts";

export type TaskAction = "release" | "retry" | "unblock";

export type TaskHistory = { task: BoardTask; history: BoardPost[] };

type Props = {
    task: BoardTask;
    tasks: ReadonlyMap<string, BoardTask>;
    looks: TaskLooks;
    now: number;
    history?: BoardPost[];
    historyLoading?: boolean;
    historyError?: string | null;
    onClose: () => void;
    onSelectTask: (id: string) => void;
    onAction: (action: TaskAction, task: BoardTask) => Promise<void>;
    onOpenRun?: (id: string) => void;
    onOpenSession?: (id: string) => void;
};

function Property({ label, children }: { label: string; children: ReactNode }) {
    return <><dt>{label}</dt><dd>{children}</dd></>;
}

function Relations({ ids, tasks, onSelect }: {
    ids: string[];
    tasks: Props["tasks"];
    onSelect: Props["onSelectTask"];
}) {
    if (!ids.length) return <span className="text-muted-foreground">Nothing</span>;
    return (
        <ul className="board-task-relations">
            {ids.map(id => {
                const task = tasks.get(id);
                const label = task ? `${taskNumber(id)} ${task.title}` : taskNumber(id);
                return (
                    <li key={id}>
                        {task
                            ? <button type="button" className="board-task-inline board-task-link" onClick={() => onSelect(id)}>
                                <TaskStateIcon state={task.state} />{label}
                            </button>
                            : <span className="board-task-inline"><Link2 aria-hidden className="board-task-icon" />{label}</span>}
                    </li>
                );
            })}
        </ul>
    );
}

export default function TaskDetail({
    task, tasks, looks, now, history, historyLoading, historyError,
    onClose, onSelectTask, onAction, onOpenRun, onOpenSession,
}: Props) {
    const [pending, setPending] = useState<TaskAction | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [completedAction, setCompletedAction] = useState<{ action: TaskAction; task: BoardTask } | null>(null);
    const held = task.state === "blocked" && !!task.heldReason;
    const claim = task.state === "claimed" ? task.claim : undefined;
    const runId = task.runId;
    const sessionId = task.sessionId;
    const by = task.createdBy;

    const act = async (action: TaskAction) => {
        if (pending) return;
        setPending(action);
        setActionError(null);
        try {
            await onAction(action, task);
            setCompletedAction({ action, task });
        } catch (error) {
            setActionError(String(error instanceof Error ? error.message : error));
        } finally {
            setPending(null);
        }
    };
    const locked = pending !== null || (
        completedAction?.task.state === task.state &&
        completedAction.task.heldReason === task.heldReason &&
        completedAction.task.runId === runId &&
        completedAction.task.claim?.actor === task.claim?.actor &&
        completedAction.task.claim?.leaseEndsAt === task.claim?.leaseEndsAt
    );

    return (
        <aside className="board-task-detail" aria-label="Task detail">
            <div className="board-task-detail-kicker">
                <TaskChannel channel={task.channel} looks={looks} />
                <span className="shrink-0">Task {taskNumber(task.id)}</span>
                <Tooltip>
                    <TooltipTrigger asChild>
                        <Button type="button" size="icon-xs" variant="ghost" aria-label="Close task detail" className="ml-auto" onClick={onClose}>
                            <X />
                        </Button>
                    </TooltipTrigger>
                    <TooltipContent>Close task detail</TooltipContent>
                </Tooltip>
            </div>
            <h2>{task.title}</h2>
            <div className="board-task-actions">
                {claim && (
                    <Button type="button" size="sm" variant="outline" disabled={locked} onClick={() => void act("release")}>
                        <Undo2 />Release
                    </Button>
                )}
                {held && (
                    <>
                        {runId && <Button type="button" size="sm" disabled={locked} onClick={() => void act("retry")}>
                            <RotateCcw />Retry task
                        </Button>}
                        <Button type="button" size="sm" variant="outline" disabled={locked} onClick={() => void act("unblock")}>Unblock</Button>
                    </>
                )}
                {runId && onOpenRun && (
                    <Button type="button" size="sm" variant="ghost" onClick={() => onOpenRun(runId)}>
                        <CirclePlayOutline12 />Open run
                    </Button>
                )}
                {sessionId && onOpenSession && (
                    <Button type="button" size="sm" variant="ghost" onClick={() => onOpenSession(sessionId)}>
                        <MessageCircle />Open session
                    </Button>
                )}
            </div>
            {actionError && <p role="alert" className="text-destructive">{actionError}</p>}
            {held && (
                <div className="board-task-notice">
                    <TaskStateIcon state="blocked" />
                    <p>{runId ? "Stop held this task so nobody redoes it. Retry gives it back to the next free worker." : "This task is held. Unblock it to make it available to workers again."}</p>
                </div>
            )}
            <dl className="board-task-properties">
                <Property label="State">
                    <span className="board-task-chip board-task-inline"><TaskStateIcon state={task.state} />{TASK_STATES[task.state]}</span>
                    {held && <span className="ml-2 text-muted-foreground">Held until you {runId ? "retry it" : "unblock it"}</span>}
                </Property>
                {claim && (
                    <>
                        <Property label="Claimed by">
                            <span className="board-task-inline">
                                <TaskPersonIcon name={claim.name} look={looks.get(claim.actor)} />
                                {claim.name}
                            </span>
                        </Property>
                        <Property label="Lease"><TaskLease endsAt={claim.leaseEndsAt} now={now} /></Property>
                    </>
                )}
                {held && <Property label="Reason">{task.heldReason}</Property>}
                <Property label="Depends on"><Relations ids={task.blockedBy} tasks={tasks} onSelect={onSelectTask} /></Property>
                <Property label="Blocks"><Relations ids={task.blocks} tasks={tasks} onSelect={onSelectTask} /></Property>
                <Property label="Labels">
                    {Object.keys(task.labels).length
                        ? <TaskLabels labels={task.labels} />
                        : <span className="text-muted-foreground">None</span>}
                </Property>
                <Property label="Created">
                    <span className="board-task-inline">
                        <TaskPersonIcon name={by.name} look={looks.get(by.id)} />
                        {by.name} · <time dateTime={task.createdAt}>{relativeTime(task.createdAt)} ago</time>
                    </span>
                </Property>
            </dl>
            {task.text !== task.title && task.text.trim() !== task.title && (
                <section className="board-task-detail-section">
                    <h3>Description</h3>
                    <p className="board-task-prose">{task.text.startsWith(task.title + "\n") ? task.text.slice(task.title.length).trim() : task.text}</p>
                </section>
            )}
            <section className="board-task-detail-section">
                <h3>Result</h3>
                {task.result
                    ? <p className="board-task-prose">{task.result}</p>
                    : <p className="text-muted-foreground">{held
                        ? "No result. The run was stopped before it finished."
                        : "No result yet."}</p>}
            </section>
            <section className="board-task-detail-section">
                <h3>History</h3>
                {historyError && <p role="alert" className="text-destructive">{historyError}</p>}
                {historyLoading && !history && <p role="status" className="text-muted-foreground">Loading history…</p>}
                <ol className="board-task-history">
                    <li>
                        <TaskStateIcon state="ready" />
                        <span>Created by {by.name}</span>
                        <time dateTime={task.createdAt}>{relativeTime(task.createdAt)}</time>
                    </li>
                    {history?.map(post => (
                        <li key={post.id}>
                            <CircleDashed aria-hidden className="board-task-icon text-muted-foreground" />
                            <span className="board-task-prose">{post.text}</span>
                            <time dateTime={post.createdAt}>{relativeTime(post.createdAt)}</time>
                        </li>
                    ))}
                </ol>
            </section>
        </aside>
    );
}
