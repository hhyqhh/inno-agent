import { memo, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronUp, Link2, X } from "lucide-react";
import type { ChatMessage, ChatToolRecord } from "../../types/chat.js";
import type { SubagentRunStatus } from "../../types/subagent.js";
import { Button, cn, IconButton, Popover, PopoverContent, PopoverTrigger, Tooltip } from "../ui/index.js";
import { StatusProgressBar, statusTone, SubagentRelayMark } from "./SubagentMotionIcons.js";

/* ---------- todo state extraction (from rpiv-todo tool result details) ---------- */

export interface TodoTaskItem {
	id: number;
	subject: string;
	status: "pending" | "in_progress" | "completed" | "deleted";
	activeForm?: string;
	blockedBy?: number[];
}

function parseTasks(value: unknown): TodoTaskItem[] | null {
	if (!Array.isArray(value)) return null;
	const tasks: TodoTaskItem[] = [];
	for (const raw of value) {
		if (!raw || typeof raw !== "object") return null;
		const t = raw as Record<string, unknown>;
		if (typeof t.id !== "number" || typeof t.subject !== "string" || typeof t.status !== "string") return null;
		if (!["pending", "in_progress", "completed", "deleted"].includes(t.status)) return null;
		tasks.push({
			id: t.id,
			subject: t.subject,
			status: t.status as TodoTaskItem["status"],
			activeForm: typeof t.activeForm === "string" ? t.activeForm : undefined,
			blockedBy: Array.isArray(t.blockedBy)
				? t.blockedBy.filter((id): id is number => typeof id === "number")
				: undefined,
		});
	}
	return tasks;
}

/** Every todo tool call's result.details carries a full task-list snapshot;
 *  the latest one wins. Scans history messages, then the in-flight turn's
 *  tool records (completed before active). Returns null when no todo call
 *  has ever produced a snapshot. */
function tasksFromToolRecord(tool: ChatToolRecord): TodoTaskItem[] | null {
	if (tool.toolName !== "todo" || tool.isError) return null;
	// Live SSE tool_end wraps the envelope ({ content, details }); session
	// history stores the details object directly (see parseSessionFile).
	const result = tool.result as { details?: { tasks?: unknown }; tasks?: unknown } | undefined;
	return parseTasks(result?.details?.tasks) ?? parseTasks(result?.tasks);
}

export function extractTodoTasks(chat: {
	messages: ChatMessage[];
	activeTools: ChatToolRecord[];
	completedTools: ChatToolRecord[];
}): TodoTaskItem[] | null {
	let latest: TodoTaskItem[] | null = null;
	// A new user message starts a new turn. Do not carry the previous turn's
	// snapshot into the composer while the next request is being prepared.
	const lastUserMessageIndex = chat.messages.reduce(
		(lastIndex, message, index) => message.role === "user" ? index : lastIndex,
		-1,
	);
	const currentTurnMessages = lastUserMessageIndex >= 0
		? chat.messages.slice(lastUserMessageIndex)
		: chat.messages;
	for (const message of currentTurnMessages) {
		for (const tool of message.tools ?? []) {
			const tasks = tasksFromToolRecord(tool);
			if (tasks) latest = tasks;
		}
	}
	for (const tool of [...chat.completedTools, ...chat.activeTools]) {
		const tasks = tasksFromToolRecord(tool);
		if (tasks) latest = tasks;
	}
	return latest;
}

/* ---------- widget (aligned with SubagentStatusPill) ---------- */

function toRelayStatus(status: Exclude<TodoTaskItem["status"], "deleted">): SubagentRunStatus {
	if (status === "completed") return "completed";
	if (status === "in_progress") return "running";
	return "queued";
}

export interface TodoWidgetProps {
	tasks: TodoTaskItem[];
	onDismissCompleted?: () => void;
}

export const TodoWidget = memo(function TodoWidget({ tasks, onDismissCompleted }: TodoWidgetProps) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);

	const visible = useMemo(
		() => tasks.filter((task): task is TodoTaskItem & { status: Exclude<TodoTaskItem["status"], "deleted"> } => task.status !== "deleted"),
		[tasks],
	);

	if (visible.length === 0) return null;

	const completed = visible.filter((task) => task.status === "completed").length;
	const inProgressCount = visible.filter((task) => task.status === "in_progress").length;
	const total = visible.length;
	const allDone = completed === total;
	const active = !allDone && inProgressCount > 0;
	const overallStatus: SubagentRunStatus = allDone ? "completed" : active ? "running" : "queued";
	const title = t("chat.todo.title", "任务");
	const summaryText = allDone
		? t("chat.todo.completed", "已完成 {{count}}", { count: completed })
		: active
			? t("chat.todo.running", "进行中")
			: t("chat.todo.pending", "待开始");

	return (
		<div className="inno-todo-widget inline-flex max-w-full items-center rounded-full border border-inno-border bg-inno-surface-raised">
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger asChild>
					<Button variant="ghost" size="xs" shape="pill" className="gap-2 px-3 font-normal">
						<SubagentRelayMark status={overallStatus} size={15} />
						<span>{title}</span>
						<span aria-live="polite" className="truncate font-medium text-inno-text">{summaryText}</span>
						{!allDone && total > 1 ? <span className="tabular-nums text-inno-text-subtle">{completed}/{total}</span> : null}
						<ChevronUp size={14} className={cn("shrink-0 motion-safe:transition-transform duration-[var(--inno-dur-ui)]", open && "rotate-180")} aria-hidden="true" />
					</Button>
				</PopoverTrigger>
				<PopoverContent
					side="top"
					aria-label={title}
					className="flex max-h-[min(32rem,var(--radix-popover-content-available-height))] w-[24rem] max-w-[calc(100vw-2rem)] flex-col overflow-hidden p-0"
					onOpenAutoFocus={(event) => {
						event.preventDefault();
						(event.currentTarget as HTMLElement).focus();
					}}
				>
					<div className="space-y-2 border-b border-inno-border px-3 py-2">
						<div className="flex min-h-7 items-center gap-2">
							<span className="text-sm font-semibold">{title}</span>
							<span className="tabular-nums text-xs text-inno-text-subtle">{total}</span>
							{!allDone ? (
								<span className="ml-auto tabular-nums text-xs text-inno-text-subtle">{completed}/{total}</span>
							) : null}
						</div>
						{total > 1 ? (
							<StatusProgressBar
								items={visible.map((task) => ({ key: task.id, status: toRelayStatus(task.status) }))}
							/>
						) : null}
					</div>
					<div className="inno-stable-scroll min-h-0 flex-1 overflow-y-auto p-1.5">
						{visible.map((task) => {
							const relayStatus = toRelayStatus(task.status);
							const statusLabel = task.status === "completed"
								? t("chat.todo.status.completed", "已完成")
								: task.status === "in_progress"
									? t("chat.todo.status.in_progress", "进行中")
									: t("chat.todo.status.pending", "待开始");
							const hasBlockedBy = task.status === "pending" && Boolean(task.blockedBy?.length);
							const hasMeta = (task.status === "in_progress" && Boolean(task.activeForm)) || hasBlockedBy;
							return (
								<div key={task.id} className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-2">
									<SubagentRelayMark status={relayStatus} />
									<div className="flex min-w-0 flex-1 flex-col gap-0.5">
										<Tooltip label={task.subject} onlyWhenTruncated>
											<span className={cn(
												"min-w-0 break-words text-inno-caption font-medium leading-snug",
												task.status === "completed" ? "text-inno-text-muted" : "text-inno-text",
											)}>
												{task.subject}
											</span>
										</Tooltip>
										{hasMeta ? (
											<span className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-inno-text-subtle">
												{task.status === "in_progress" && task.activeForm ? (
													<span className="min-w-0 break-words">{task.activeForm}…</span>
												) : null}
												{hasBlockedBy ? (
													<span className="inline-flex items-center gap-1">
														<Link2 size={11} aria-hidden="true" />
														<span>{t("chat.todo.blockedBy", "等待 {{ids}}", { ids: task.blockedBy!.map((id) => `#${id}`).join(", ") })}</span>
													</span>
												) : null}
											</span>
										) : null}
									</div>
									<span className={cn("shrink-0 text-xs", statusTone[relayStatus])}>{statusLabel}</span>
								</div>
							);
						})}
					</div>
				</PopoverContent>
			</Popover>
			{allDone && onDismissCompleted ? (
				<IconButton size="xs" shape="pill" aria-label={t("chat.todo.dismiss", "收起任务状态")} onClick={onDismissCompleted}>
					<X size={13} />
				</IconButton>
			) : null}
		</div>
	);
});
