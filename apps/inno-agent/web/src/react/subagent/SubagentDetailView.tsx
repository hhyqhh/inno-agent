import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, Check, ChevronDown, CircleAlert, Copy, Activity, Pause, RefreshCw, Square } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SubagentRunDetail, SubagentTabView, SubagentTranscriptEntry } from "../../types/subagent.js";
import { formatSubagentDuration, isActiveSubagent } from "../../utils/subagent-projection.js";
import { statusTone, subagentStatusLabel, SubagentRelayMark } from "../chat/SubagentMotionIcons.js";
import type { SendKeyBehavior } from "../../types/settings.js";
import { traceIconKind } from "../../utils/trace-summary.js";
import { TraceBody, TraceIcon } from "../chat/TraceTimelinePrimitives.js";
import { UserMessageContent } from "../chat/UserMessageContent.js";
import { TraceCollapsible } from "../chat/trace-motion.js";
import { SubagentComposer, type SendGuidance } from "./SubagentComposer.js";
import { Button, cn, ConfirmCard, IconButton, PromptButton, Spinner, Tooltip, useCopyText } from "../ui/index.js";

export interface SubagentDetailViewProps {
	runId: string;
	agentFallback: string;
	labelFallback?: string;
	detail: SubagentRunDetail | null;
	loading: boolean;
	error: string | null;
	actionBusy: boolean;
	onRefresh: () => void;
	onStop: (interrupt: boolean) => void;
	onSteer?: SendGuidance;
	sendKeyBehavior?: SendKeyBehavior;
	defaultMode?: "steer" | "follow_up";
	initialView?: SubagentTabView;
	onSaveView?: (view: SubagentTabView) => void;
}

function ToolTranscriptRow({ entry }: { entry: SubagentTranscriptEntry }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const id = useId();
	const preview = entry.text.split(/\r?\n/, 1)[0];
	return (
		<div className="inno-trace-row min-w-0">
			<Button variant="ghost" size="xs" aria-expanded={open} aria-controls={id}
				onClick={() => setOpen(!open)} className="inno-trace-row-toggle font-normal enabled:hover:bg-transparent">
				<span className="flex shrink-0"><TraceIcon kind={traceIconKind({ kind: "tool", toolName: entry.toolName })} /></span>
				<span className="max-w-[40%] truncate text-inno-caption">{entry.toolName || t("chat.subagent.toolsUnit", "工具")}</span>
				<span className="min-w-0 flex-1 truncate font-mono text-xs">{preview}</span>
				<ChevronDown size={14} className={cn("inno-trace-chevron shrink-0", !open && "-rotate-90")} aria-hidden="true" />
			</Button>
			<TraceCollapsible open={open} id={id}>
				<pre className="inno-stable-scroll ml-2 max-h-60 overflow-auto whitespace-pre-wrap border-l border-inno-border py-1.5 pl-4 font-mono text-xs leading-relaxed text-inno-text-muted [overflow-wrap:anywhere]">{entry.text}</pre>
			</TraceCollapsible>
		</div>
	);
}

function UserBubble({ text, task, expanded, onToggle }: {
	text: string;
	task?: boolean;
	expanded?: boolean;
	onToggle?: () => void;
}) {
	const { t } = useTranslation();
	const long = task && (text.length > 100 || text.split("\n").length > 3);
	return (
		<div className="ml-auto w-fit max-w-[88%] @min-[680px]/agent:max-w-[70%]">
			{task && <div className="mb-1.5 text-right text-xs text-inno-text-subtle">{t("subagent.pane.delegatedTask", "委派任务")}</div>}
			<div className="inno-message inno-user-message whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-[var(--inno-user-bubble-bg)] px-4 py-3 text-sm leading-[1.75] text-inno-text shadow-none">
				<div className={cn(long && !expanded && "line-clamp-3")}><UserMessageContent content={text} /></div>
				{long && <Button variant="ghost" size="xs" aria-expanded={expanded} className="ml-auto mt-1 flex px-0" onClick={onToggle}>
					{expanded ? t("workspace.collapse", "收起") : t("subagent.pane.expandTask", "展开")}
					<ChevronDown size={13} className={cn(expanded && "rotate-180")} />
				</Button>}
			</div>
		</div>
	);
}

export const SubagentDetailView = memo(function SubagentDetailView({
	agentFallback, labelFallback, detail, loading, error, actionBusy, onRefresh, onStop, onSteer,
	initialView, onSaveView, sendKeyBehavior = "enter", defaultMode = "steer",
}: SubagentDetailViewProps) {
	const { t } = useTranslation();
	const { copied, copyText } = useCopyText();
	const historyId = useId();
	const [confirm, setConfirm] = useState<"pause" | "stop" | null>(null);
	const view = useRef<SubagentTabView>({ ...initialView }).current;
	const [taskExpanded, setTaskExpanded] = useState(view.taskExpanded ?? false);
	const [showHistory, setHistoryOpen] = useState(view.historyOpen);
	const scroll = useRef<HTMLDivElement>(null);
	const [following, setFollowing] = useState(view.following ?? true);
	useLayoutEffect(() => {
		Object.assign(view, { taskExpanded, historyOpen: showHistory, following });
	}, [view, taskExpanded, showHistory, following]);
	useLayoutEffect(() => {
		const el = scroll.current;
		if (!el) return;
		if (view.scrollTop) el.scrollTop = view.scrollTop;
		// Only publish geometry when leaving the tab, never during scroll.
		return () => onSaveView?.({ ...view, scrollTop: el.scrollTop });
	}, [view, onSaveView]);
	const agent = detail?.agent || agentFallback;
	const title = detail?.label && detail.label !== agent ? detail.label : labelFallback || agent;
	const status = detail?.status;
	const missing = detail?.notFound;
	const active = !missing && isActiveSubagent(status);
	const steps = detail?.steps ?? [];
	const multi = steps.length > 1 || detail?.mode === "parallel" || detail?.mode === "chain" || detail?.mode === "workflow";
	const model = detail?.resolvedModel?.model;
	const modelLabel = model ? [detail.resolvedModel?.provider, model].filter(Boolean).join("/")
		: detail?.requestedModel ? t("subagent.pane.requestedModel", "请求模型：{{model}}", { model: detail.requestedModel }) : "";
	const entries = detail?.entries ?? [];
	const output = status === "completed" ? detail?.finalOutput : undefined;
	const history = output && entries.at(-1)?.role === "assistant" && entries.at(-1)?.text === output ? entries.slice(0, -1) : entries;
	const historyOpen = showHistory ?? (!output || history.length < 4);
	const stats = [
		typeof detail?.turns === "number" && t("subagent.pane.turns", "{{count}} 轮", { count: detail.turns }),
		typeof detail?.toolCount === "number" && t("subagent.pane.tools", "{{count}} 次工具调用", { count: detail.toolCount }),
		detail?.tokensText || (detail?.tokens?.total ? detail.tokens.total.toLocaleString() + " tok" : ""),
		formatSubagentDuration(detail?.durationMs),
	].filter(Boolean);
	const refresh = t("subagent.pane.refresh", "刷新子代理状态");
	const pause = multi ? t("subagent.pane.pauseGroup", "暂停整组任务") : t("subagent.pane.pause", "暂停（可继续）");
	const stop = t("subagent.pane.stop", "停止运行");
	const visibleError = error || (!missing && detail?.error);
	const lastEntry = entries.at(-1)?.text ?? detail?.text;
	useEffect(() => {
		if (!active || error) setConfirm(null);
	}, [active, error]);
	useEffect(() => {
		// Keep the reader's position when they scroll back, even across a large incoming entry.
		if (active && following && scroll.current && lastEntry) scroll.current.scrollTop = scroll.current.scrollHeight;
	}, [active, following, lastEntry]);

	return (
		<div className="@container/agent flex h-full min-h-0 min-w-0 flex-col bg-inno-chat text-inno-text">
			<header className="shrink-0 space-y-1.5 border-b border-inno-border px-3 py-3 @min-[400px]/agent:px-5">
				<div className="flex items-center gap-2">
					{status ? <SubagentRelayMark status={status} size={22} /> : loading ? <Spinner /> : <CircleAlert size={16} className="text-inno-warning" />}
					<Tooltip label={title} onlyWhenTruncated>
						<h3 className="min-w-0 flex-1 truncate text-sm font-semibold @min-[440px]/agent:text-base">{title}</h3>
					</Tooltip>
					<IconButton size="xs" aria-label={refresh} title={refresh} disabled={loading || actionBusy} onClick={onRefresh}>
						<RefreshCw size={14} className={loading && !detail ? "motion-safe:animate-spin" : ""} />
					</IconButton>
					{active && !error && (
						<>
							<IconButton size="xs" aria-label={pause} title={pause} disabled={actionBusy} onClick={() => multi ? setConfirm("pause") : onStop(true)}><Pause size={15} /></IconButton>
							<IconButton size="xs" aria-label={stop} title={stop} disabled={actionBusy} onClick={() => setConfirm("stop")} className="enabled:hover:text-inno-danger"><Square size={12} fill="currentColor" /></IconButton>
						</>
					)}
				</div>
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-inno-text-subtle">
					{status ? <span role="status" className={cn("font-medium", statusTone[status])}>{subagentStatusLabel(status, t)}</span>
						: !loading && <span>{t("subagent.pane.unavailable", "状态暂不可用")}</span>}
					{agent !== title && <span className="max-w-full truncate rounded-md bg-inno-surface-muted px-1.5 py-0.5 font-mono text-inno-micro">{agent}</span>}
					{modelLabel && <Tooltip label={modelLabel} onlyWhenTruncated><span className="min-w-0 truncate">{modelLabel}</span></Tooltip>}
					{detail?.thinking && <span>{detail.thinking}</span>}
					{stats.map((stat) => <span key={String(stat)}>{stat}</span>)}
				</div>
			</header>
			<div className="relative flex min-h-0 flex-1 flex-col">
				<div ref={scroll}
					className="inno-stable-scroll min-h-0 flex-1 overflow-y-auto px-3 py-5 @min-[400px]/agent:px-5 [overflow-wrap:anywhere]"
					onScroll={(event) => {
						const el = event.currentTarget;
						if (active) setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 64);
					}}>
					<div className="mx-auto w-full max-w-[720px] space-y-4">
					{visibleError && (
						<div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-inno-danger-bg px-3 py-2 text-xs text-inno-danger">
							<span className="min-w-0 flex-1">{visibleError}</span>
							{error && <Button size="xs" onClick={onRefresh} disabled={loading}>{t("common.retry", "重试")}</Button>}
						</div>
					)}
					{missing ? (
						<p className="px-3 py-10 text-center text-inno-caption leading-relaxed text-inno-text-subtle">{t("subagent.pane.notFound", "该子代理已停止或记录已不可用，请回到主对话查看结果或重新委派。")}</p>
					) : !detail ? (
						loading && <p role="status" className="flex items-center justify-center gap-2 py-10 text-xs text-inno-text-subtle"><Spinner />{t("subagent.pane.loading", "正在加载子代理记录…")}</p>
					) : (
						<>
							{detail.task ? (
								<UserBubble text={detail.task} task expanded={taskExpanded} onToggle={() => setTaskExpanded(!taskExpanded)} />
							) : detail.context === "fork" && <p className="text-xs text-inno-text-subtle">{t("subagent.pane.taskUnavailable", "任务说明不可用或该子代理继承自主对话分支。")}</p>}
							{detail.truncated && <p className="text-xs text-inno-text-subtle">{t("subagent.pane.truncatedNotice", "内容较长，仅显示最近的记录片段。")}</p>}
							<div className="inno-message inno-assistant-message inno-trace-timeline">
								{history.length > 0 && (
									<>
										<Button size="xs" variant="ghost" aria-controls={historyId} aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}
											className="mb-1 gap-2 px-0 text-inno-caption font-normal text-inno-text-subtle enabled:hover:bg-transparent">
											<Activity size={16} aria-hidden="true" />
											{t("subagent.pane.history", "执行记录")}<span>{history.length}</span>
											<ChevronDown size={14} className={cn("motion-safe:transition-transform duration-[var(--inno-dur-ui)]", !historyOpen && "-rotate-90")} />
										</Button>
										<TraceCollapsible id={historyId} open={historyOpen}>
											<div className="inno-trace-flow">
												{history.map((entry, i) => {
													const key = (entry.timestamp ?? i) + ":" + entry.role + ":" + i;
													if (entry.role === "tool") return <ToolTranscriptRow key={key} entry={entry} />;
													if (entry.role === "user") return <div key={key} className="my-4"><UserBubble text={entry.text} /></div>;
													if (entry.role === "system") return <p key={key} className="my-2 text-xs text-inno-text-subtle">{entry.text}</p>;
													return <TraceBody key={key} content={entry.text} />;
												})}
											</div>
										</TraceCollapsible>
									</>
								)}
								{output ? (
									<section className="mt-3" aria-label={t("subagent.pane.result", "任务结果")}>
										<TraceBody content={output} />
										<IconButton variant="ghost" size="xs" aria-label={t("subagent.pane.copyResult", "复制结果")}
											title={t("subagent.pane.copyResult", "复制结果")} onClick={() => void copyText(output)}>
											{copied ? <Check size={15} /> : <Copy size={15} />}
										</IconButton>
									</section>
								) : !history.length && (detail.finalOutput || detail.text
									? <TraceBody content={detail.finalOutput || detail.text} />
									: !visibleError && <p className="flex items-center gap-2 py-4 text-inno-caption text-inno-text-subtle">
										{active && status && <SubagentRelayMark status={status} />}
										{active ? t("subagent.pane.waiting", "正在等待子代理输出…") : t("subagent.pane.emptyTranscript", "暂无可展示的执行记录。")}
									</p>)}
							</div>
						</>
					)}
					</div>
				</div>
				{active && !following && <Button variant="secondary" size="xs" shape="pill" className="absolute bottom-3 left-1/2 -translate-x-1/2 shadow-inno-soft" onClick={() => setFollowing(true)}>
					<ArrowDown size={14} />{t("subagent.pane.latest", "回到最新记录")}
				</Button>}
			</div>
			{confirm && active && !error && (
				<ConfirmCard role="alertdialog" ariaLabel={confirm === "pause" ? pause : stop} className="inno-stable-scroll max-h-[55%] w-full overflow-y-auto p-4"
					title={confirm === "pause" ? pause : t("subagent.pane.confirmStopTitle", "停止子代理")}
					description={confirm === "pause" ? t("subagent.pane.confirmPause", "暂停会影响同组的其他任务。确定暂停整组任务吗？") : t("subagent.pane.confirmStop", "确定停止该子代理吗？停止后无法恢复，仅可重新委派。")}
					actions={<>
						<PromptButton disabled={actionBusy} onClick={() => setConfirm(null)}>{t("common.cancel", "取消")}</PromptButton>
						<PromptButton variant={confirm === "pause" ? "primary" : "danger"} disabled={actionBusy} onClick={() => { setConfirm(null); onStop(confirm === "pause"); }}>
							{confirm === "pause" ? t("subagent.pane.pauseConfirm", "暂停") : t("subagent.pane.stopConfirmBtn", "停止")}
						</PromptButton>
					</>} />
			)}
			{active && onSteer && <div hidden={Boolean(confirm)} className="shrink-0">
				<SubagentComposer agent={agent} view={view} onSteer={onSteer} busy={actionBusy} disabled={Boolean(error)}
					sendKeyBehavior={sendKeyBehavior} defaultMode={defaultMode} />
			</div>}
			{status === "paused" && <p className="border-t border-inno-border p-3 text-center text-xs text-inno-text-subtle">{t("subagent.pane.pausedHint", "可在主对话中让 Inno Agent 继续这项任务。")}</p>}
		</div>
	);
});
