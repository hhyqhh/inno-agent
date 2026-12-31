import { memo, useState } from "react";
import { ChevronUp, Square, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SubagentRunStatus } from "../../types/subagent.js";
import { formatSubagentDuration, isActiveSubagent, isRealSubagentRunId, type SubagentPillSummary } from "../../utils/subagent-projection.js";
import { Button, cn, IconButton, Input, Popover, PopoverContent, PopoverTrigger, pushNotice } from "../ui/index.js";
import { SubagentProgress, SubagentRow, type SubagentCardProps } from "./SubagentCard.js";
import { SubagentRelayMark } from "./SubagentMotionIcons.js";

export interface SubagentStatusPillProps {
	summary: SubagentPillSummary;
	onDismissCompleted?: () => void;
	onInspect?: SubagentCardProps["onInspect"];
	onStopRun?: (runId: string, childId?: string) => Promise<boolean> | void;
}

export const SubagentStatusPill = memo(function SubagentStatusPill({
	summary, onDismissCompleted, onInspect, onStopRun,
}: SubagentStatusPillProps) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [pending, setPending] = useState<string[]>([]);
	const [busy, setBusy] = useState(false);
	if (summary.total === 0) return null;

	const { running, waiting, failed, completed, paused, stopped } = summary;
	const active = running + waiting > 0;
	const items = summary.groups.flatMap((group) => group.children.map((child) => {
		const id = child.runId ?? group.runId;
		const runId = isRealSubagentRunId(id) ? id : undefined;
		const childId = child.childId ?? (group.children.length > 1 && child.index !== undefined ? "step:" + child.index : undefined);
		const canStop = onStopRun && runId && child.isAsync && isActiveSubagent(child.status)
			&& (childId ? /^[a-z0-9._:-]{1,128}$/i.test(childId) : group.children.length === 1);
		return { group, child, runId, childId, stopKey: canStop ? runId + "/" + (childId ?? "") : undefined };
	}));
	const targets = new Map(items.flatMap((item) => item.stopKey ? [[item.stopKey, item] as const] : []));
	// Do not include newly started tasks in a confirmation already on screen.
	const confirmed = pending.filter((key) => targets.has(key));
	const onlyQueued = running > 0 && !items.some(({ child }) => child.status === "running");
	const status: SubagentRunStatus = waiting ? "waiting" : onlyQueued ? "queued" : running ? "running"
		: failed ? "failed" : paused ? "paused" : stopped ? "stopped" : "completed";
	const countText = waiting ? t("chat.subagent.pill.waiting", "{{count}} 待回应", { count: waiting })
		: onlyQueued ? t("chat.subagent.pill.queued", "{{count}} 排队中", { count: running })
		: running ? t("chat.subagent.pill.running", "{{count}} 运行中", { count: running })
		: failed ? t("chat.subagent.pill.failed", "{{failed}} 失败 · {{done}} 完成", { failed, done: completed })
		: paused ? t("chat.subagent.pill.paused", "{{count}} 已暂停", { count: paused })
		: stopped ? t("chat.subagent.pill.stopped", "{{count}} 已停止", { count: stopped })
		: t("chat.subagent.pill.completed", "已完成 {{count}}", { count: completed });
	const title = t("chat.subagent.pill.prefix", "子代理");
	const needle = query.trim().toLowerCase();
	const matched = items.filter(({ child }) => !needle || [child.agent, child.label].some((value) => value?.toLowerCase().includes(needle)));
	const live = matched.filter(({ child }) => isActiveSubagent(child.status));
	const suspended = matched.filter(({ child }) => child.status === "paused");
	const ended = matched.filter(({ child }) => !isActiveSubagent(child.status) && child.status !== "paused");
	const sections = [
		{ id: "active", label: t("chat.subagent.group.running", "进行中（{{count}}）", { count: live.length }), rows: live },
		{ id: "paused", label: t("chat.subagent.pill.paused", "{{count}} 已暂停", { count: suspended.length }), rows: suspended },
		{ id: "ended", label: t("chat.subagent.group.ended", "已结束（{{count}}）", { count: ended.length }), rows: ended },
	];
	function changeOpen(value: boolean) {
		setOpen(value);
		setPending([]);
		setQuery("");
	}
	async function confirmStop() {
		if (!onStopRun || busy) return;
		setPending([]);
		setBusy(true);
		const results = await Promise.allSettled(confirmed.map(async (key) => {
			const item = targets.get(key);
			if (item?.runId) return onStopRun(item.runId, item.childId);
		}));
		setBusy(false);
		const errors = results.filter((result) => result.status === "rejected" || result.value === false);
		pushNotice({
			scope: "chat", tone: errors.length ? "danger" : "success",
			title: errors.length ? t("chat.subagent.pill.stopError", "{{count}} 项停止请求失败", { count: errors.length })
				: t("chat.subagent.pill.stopSent", "已请求停止"), duration: 3000,
		});
	}
	return (
		<div className="inno-subagent-pill inline-flex max-w-full items-center rounded-full border border-inno-border bg-inno-surface-raised">
			<Popover open={open} onOpenChange={changeOpen}>
				<PopoverTrigger asChild>
					<Button variant="ghost" size="xs" shape="pill" className="gap-2 px-3 font-normal">
						<SubagentRelayMark status={status} size={15} />
						<span>{title}</span>
						<span aria-live="polite" className="truncate font-medium text-inno-text">{countText}</span>
						{active && summary.total > 1 ? <span className="text-inno-text-subtle">{completed}/{summary.total}</span> : null}
						<ChevronUp size={14} className={cn("shrink-0 motion-safe:transition-transform duration-[var(--inno-dur-ui)]", open && "rotate-180")} />
					</Button>
				</PopoverTrigger>
				<PopoverContent side="top" aria-label={title} className="flex max-h-[min(32rem,var(--radix-popover-content-available-height))] w-[24rem] flex-col overflow-hidden p-0"
					onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement).focus(); }}>
					<div className="space-y-2 border-b border-inno-border px-3 py-2">
						<div className="flex min-h-7 items-center gap-2">
							<span className="text-sm font-semibold">{title}</span>
							<span className="text-xs text-inno-text-subtle">{summary.total}</span>
							<span className="ml-auto text-xs text-inno-text-subtle">{formatSubagentDuration(summary.totalDurationMs)}</span>
							{targets.size > 1 && !needle && !confirmed.length ? (
								<Button variant="ghost" size="xs" disabled={busy} className="enabled:hover:text-inno-danger"
									onClick={() => setPending([...targets.keys()])}>{t("chat.subagent.pill.stopAll", "全部停止")}</Button>
							) : null}
						</div>
						{items.length > 1 ? <SubagentProgress>{items.map(({ child }) => child)}</SubagentProgress> : null}
						{items.length > 6 || query ? (
							<Input value={query} onChange={(event) => setQuery(event.target.value)}
								aria-label={t("chat.subagent.pill.search", "搜索子代理…")} placeholder={t("chat.subagent.pill.search", "搜索子代理…")} />
						) : null}
					</div>
					<div className="inno-stable-scroll min-h-0 flex-1 overflow-y-auto p-1.5">
						{sections.map(({ id, label, rows }) => rows.length ? (
							<section key={id}>
								<h4 className="px-2 py-1.5 text-xs font-medium text-inno-text-subtle">{label}</h4>
								{rows.map(({ group, child, stopKey }) => (
									<div key={group.id + "/" + child.key + "/" + child.index} className="flex items-center gap-1">
										<SubagentRow directory group={group} child={child} onInspect={onInspect && ((target) => {
											changeOpen(false);
											onInspect(target);
										})} />
										{stopKey ? (
											<IconButton size="xs" disabled={busy || confirmed.length > 0} className="enabled:hover:text-inno-danger"
												aria-label={t("chat.subagent.stop", "停止子代理") + " · " + (child.label || child.agent)}
												title={t("chat.subagent.stop", "停止子代理")} onClick={() => setPending([stopKey])}>
												<Square size={12} fill="currentColor" />
											</IconButton>
										) : null}
									</div>
								))}
							</section>
						) : null)}
						{!matched.length ? <p className="py-6 text-center text-xs text-inno-text-subtle">{t("chat.subagent.pill.noMatch", "没有匹配的子代理")}</p> : null}
					</div>
					{confirmed.length ? (
						<div className="flex flex-wrap items-center gap-1 border-t border-inno-border bg-inno-surface-muted px-3 py-2">
							<span role="alert" className="min-w-0 flex-1 text-xs [overflow-wrap:anywhere]">
								{confirmed.length === 1
									? t("chat.subagent.pill.confirmOne", "停止「{{name}}」？", { name: targets.get(confirmed[0])?.child.label || targets.get(confirmed[0])?.child.agent })
									: t("chat.subagent.pill.confirmAll", "停止这 {{count}} 项任务？", { count: confirmed.length })}
							</span>
							<Button variant="ghost" size="xs" onClick={() => setPending([])}>{t("common.cancel", "取消")}</Button>
							<Button variant="danger" size="xs" onClick={confirmStop}>{t("subagent.pane.stopConfirmBtn", "停止")}</Button>
						</div>
					) : onInspect && items.some((item) => item.runId) ? (
						<div className="border-t border-inno-border px-3 py-2 text-xs text-inno-text-subtle">{t("chat.subagent.pill.footerHint", "点击查看执行记录")}</div>
					) : null}
				</PopoverContent>
			</Popover>
			{!active && onDismissCompleted ? (
				<IconButton size="xs" shape="pill" aria-label={t("chat.subagent.dismissPill", "收起子代理状态")} onClick={onDismissCompleted}><X size={13} /></IconButton>
			) : null}
		</div>
	);
});
