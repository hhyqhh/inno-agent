import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotionConfig } from "motion/react";
import { ChevronDown, ChevronRight, GitBranch } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ChatTraceStep } from "../../types/chat.js";
import type { SubagentChildSummary, SubagentRunGroup, SubagentSessionOverview } from "../../types/subagent.js";
import {
	applyLiveOverviewToGroup,
	buildSubagentRunGroupFromTool,
	formatSubagentDuration,
	isActiveSubagent,
	isRealSubagentRunId,
	isSubagentCardToolName,
} from "../../utils/subagent-projection.js";
import { AssetIcon, Button, cn, Tooltip } from "../ui/index.js";
import { statusTone, StatusProgressBar, subagentStatusLabel, SubagentModeIcon, SubagentRelayMark } from "./SubagentMotionIcons.js";
import { WORKSPACE_TAB_ICONS } from "../workspace-tab-icons.js";
import { CARD_SHEET_DURATION_MS, CARD_SHEET_EASE_CSS, CARD_TITLE_CHEVRON, CARD_TITLE_FEEDBACK, CardCollapseBody } from "../markdown/CardHeader.js";

const CARD_MORPH_EASE = [0.19, 0.78, 0.2, 1] as const;

function isMotionReduced(reducedHook: boolean | null): boolean {
	return Boolean(reducedHook)
		|| (typeof document !== "undefined" && document.documentElement.dataset.effectiveMotion === "reduce");
}

export interface SubagentCardProps {
	group: SubagentRunGroup;
	onInspect?: (target: { runId: string; childId?: string; index?: number; agent: string; label?: string }) => void;
}

// Matched to QuestionCard's press timing/curve. Include `scale` (Tailwind v4 writes the
// standalone CSS property) and gate press scale on `motion-safe:` so `reduce` cannot lose specificity.
const CARD_PRESS_CURVE = "duration-[170ms] ease-[cubic-bezier(0.2,0.78,0.19,1)] motion-reduce:transition-none";
const SUBAGENT_PRESS_FEEDBACK =
	`transition-[background-color,border-color,color,box-shadow,transform,scale] ${CARD_PRESS_CURVE} enabled:active:bg-[color-mix(in_srgb,var(--inno-text)_6%,var(--inno-surface))]`;

export function SubagentProgress({ children }: { children: readonly SubagentChildSummary[] }) {
	return (
		<StatusProgressBar
			items={children.map((child) => ({
				key: `${child.runId}:${child.key}:${child.index}`,
				status: child.status,
			}))}
		/>
	);
}

/** The timeline and directory must open exactly the same step, including before a child ID arrives. */
export function SubagentRow({ group, child, onInspect, directory = false }: SubagentCardProps & {
	child: SubagentChildSummary;
	directory?: boolean;
}) {
	const { t } = useTranslation();
	const single = group.children.length === 1;
	const runId = child.runId ?? group.runId;
	const label = child.label || (single ? group.label : undefined);
	const title = label || (!directory && child.taskPreview) || child.agent;
	const status = single && group.status === "failed" ? group.status : child.status;
	const active = isActiveSubagent(status);
	const secondary = child.error || (single && group.error) || (active ? child.progressText || child.currentTool : !directory && child.outputPreview);
	const duration = formatSubagentDuration(child.durationMs ?? (single ? group.durationMs : undefined));
	const inspectable = onInspect && isRealSubagentRunId(runId);
	const standalone = single && !directory;
	const role = title !== child.agent ? child.agent : undefined;
	const preview = secondary && secondary !== title ? secondary : undefined;
	const stats = [
		child.toolCount && !directory ? t("subagent.pane.tools", "{{count}} 次工具调用", { count: child.toolCount }) : "",
		duration,
	].filter(Boolean).join(" · ");
	const className = cn(
		"flex min-w-0 items-center justify-start gap-2 whitespace-normal text-left font-normal leading-normal",
		standalone
			? "w-fit max-w-[min(100%,28rem)] min-h-12 inno-corner-md border border-inno-border bg-inno-surface px-3 py-2"
			: "w-full flex-1 inno-corner-sm px-2 py-2",
		inspectable && CARD_TITLE_FEEDBACK,
		inspectable && SUBAGENT_PRESS_FEEDBACK,
		inspectable && (standalone ? "motion-safe:active:enabled:scale-[0.992]" : "motion-safe:active:enabled:scale-[0.985]"),
		inspectable && (standalone
			? "enabled:hover:border-inno-border-strong enabled:hover:bg-inno-surface"
			: "enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text"),
	);
	const content = (
		<>
			{standalone ? (
				<AssetIcon src={WORKSPACE_TAB_ICONS.subagent} size={24} fallback={<GitBranch size={18} />} />
			) : <SubagentRelayMark status={status} />}
			<span className={cn("flex min-w-0 flex-col gap-0.5", !standalone && "flex-1")}>
				<span className="flex min-w-0 items-center gap-2">
					<Tooltip label={title} onlyWhenTruncated>
						<span className="min-w-0 truncate text-inno-caption font-medium transition-colors duration-[var(--inno-dur-fast)] motion-reduce:transition-none">{title}</span>
					</Tooltip>
					{standalone && role && (
						<span className="max-w-[40%] shrink-0 truncate rounded-md bg-inno-surface-muted px-1.5 py-0.5 text-inno-micro text-inno-text-muted @max-[340px]/subtasks:hidden">{role}</span>
					)}
				</span>
				{(role && !standalone) || stats || preview ? (
					<span className="flex min-w-0 items-center gap-2 text-xs text-inno-text-subtle">
						{!standalone && role ? <span className="max-w-[42%] truncate text-inno-micro">{role}</span> : null}
						{preview ? (
							<Tooltip label={preview} onlyWhenTruncated>
								<span className={cn("min-w-0 truncate", child.error && "text-inno-danger")}>{preview}</span>
							</Tooltip>
						) : null}
						{stats && <span className="min-w-0 truncate">{stats}</span>}
					</span>
				) : null}
			</span>
			<span className={cn("flex shrink-0 items-center gap-1 text-xs", statusTone[status])}>
				{standalone && <SubagentRelayMark status={status} size={15} />}
				{subagentStatusLabel(status, t)}
			</span>
			{inspectable ? <ChevronRight size={13} strokeWidth={1.8} aria-hidden="true" className={cn(CARD_TITLE_CHEVRON, "motion-safe:group-active/card-title:[transform:translateX(2px)]")} /> : null}
		</>
	);
	if (!inspectable) return <div className={className}>{content}</div>;
	return (
		<Button variant="ghost" className={className}
			aria-label={single && !directory ? t("chat.subagent.inspectChild", "查看子代理详情") : undefined}
			aria-description={single && !directory ? title + " · " + subagentStatusLabel(status, t) : undefined}
			onClick={() => onInspect({ runId, childId: child.childId, index: child.index, label, agent: child.agent })}>
			{content}
		</Button>
	);
}

export const SubagentCard = memo(function SubagentCard({ group, onInspect }: SubagentCardProps) {
	const { t } = useTranslation();
	const reduced = isMotionReduced(useReducedMotionConfig());
	const [open, setOpen] = useState<boolean>();
	const [showAll, setShowAll] = useState(false);
	const bodyId = useId();
	const cardRef = useRef<HTMLDivElement | null>(null);
	const prevTotalRef = useRef<number | null>(null);
	const lastHeightRef = useRef(0);
	const heightAnimRef = useRef<Animation | null>(null);
	const { children, status, mode } = group;
	const total = children.length;
	const prevTotal = prevTotalRef.current;
	const morphDir: "expand" | "collapse" | null = prevTotal === null
		? null
		: prevTotal === 1 && total > 1
			? "expand"
			: prevTotal > 1 && total === 1
				? "collapse"
				: null;

	useLayoutEffect(() => {
		const el = cardRef.current;
		if (!el) return;
		const previousCount = prevTotalRef.current;
		const priorHeight = lastHeightRef.current;
		prevTotalRef.current = total;
		const targetHeight = el.offsetHeight;
		if (previousCount === null || previousCount === total || reduced || typeof el.animate !== "function") {
			heightAnimRef.current?.cancel();
			heightAnimRef.current = null;
			lastHeightRef.current = targetHeight;
			return;
		}
		heightAnimRef.current?.cancel();
		heightAnimRef.current = null;
		if (priorHeight <= 0 || Math.abs(priorHeight - targetHeight) < 2) {
			lastHeightRef.current = targetHeight;
			return;
		}
		// Clip only during the height glide so resting focus rings never clip.
		const prevOverflow = el.style.overflow;
		el.style.overflow = "hidden";
		const anim = el.animate(
			[{ height: `${priorHeight}px` }, { height: `${targetHeight}px` }],
			{ duration: CARD_SHEET_DURATION_MS, easing: CARD_SHEET_EASE_CSS },
		);
		const finish = () => {
			el.style.overflow = prevOverflow;
			if (heightAnimRef.current === anim) heightAnimRef.current = null;
			lastHeightRef.current = el.offsetHeight;
		};
		anim.onfinish = finish;
		anim.oncancel = finish;
		heightAnimRef.current = anim;
		return () => {
			if (heightAnimRef.current === anim) anim.cancel();
		};
	}, [total, reduced]);

	const expanded = open ?? (isActiveSubagent(status) || status === "failed" || status === "paused");
	const done = children.filter((child) => child.status === "completed").length;
	const failed = children.filter((child) => child.status === "failed").length;
	const headline = group.label || (mode === "workflow"
		? t("chat.subagent.workflowSummary", "工作流 · {{count}} 步", { count: total })
		: mode === "chain"
			? t("chat.subagent.chainSummary", "串联子任务 · {{count}} 步", { count: total })
			: t("chat.subagent.parallelSummary", "并行子任务 · {{count}} 项", { count: total }));
	const groupMode = mode === "workflow" || mode === "chain" ? mode : "parallel";
	const folded = total > 6;
	const visible = folded && !showAll ? children.slice(0, 5) : children;
	const summary = failed > 0
		? t("chat.subagent.failedCount", "{{failed}} 失败 · {{done}} 完成", { failed, done })
		: status === "running"
			? t("chat.subagent.progressCount", "已完成 {{done}} / {{total}}", { done, total })
			: subagentStatusLabel(status, t);
	if (!total) return null;
	const animateExpand = morphDir === "expand" && !reduced;
	const animateCollapse = morphDir === "collapse" && !reduced;
	return (
		<div ref={cardRef} className={cn("inno-subagent-card @container/subtasks min-w-0 text-inno-text",
			total > 1 && `max-w-[32rem] overflow-hidden inno-corner-card border border-inno-border bg-inno-surface shadow-inno-card transition-[border-color,box-shadow,transform,scale] ${CARD_PRESS_CURVE} motion-safe:has-[>button:enabled:active]:scale-[0.992]`)} data-status={status}>
			{total === 1 ? (
				<motion.div
					key="single"
					initial={animateCollapse ? { opacity: 0.55 } : false}
					animate={{ opacity: 1 }}
					transition={{ duration: 0.22, ease: CARD_MORPH_EASE }}
				>
					<SubagentRow child={children[0]} group={group} onInspect={onInspect} />
				</motion.div>
			) : (
				<>
					{/* Keep header flush inside the 1px border (no outer p-1) and scale the card via :has(>button:enabled:active)
					    so pressing never opens a white gap between the tinted header and outer frame. */}
					<Button variant="ghost" aria-controls={bodyId} aria-expanded={expanded} onClick={() => setOpen(!expanded)}
						className={cn(
							"group/card-title flex w-full flex-col items-stretch gap-2.5 whitespace-normal border-0 px-3 py-3 leading-normal text-inno-text",
							expanded ? "rounded-none inno-corner-card-t" : "inno-corner-card",
							`transition-[background-color,border-color,color,box-shadow] ${CARD_PRESS_CURVE}`,
							"enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text enabled:active:bg-[color-mix(in_srgb,var(--inno-text)_6%,var(--inno-surface))]",
						)}>
						<motion.span
							initial={animateExpand ? { opacity: 0, y: -4 } : false}
							animate={{ opacity: 1, y: 0 }}
							transition={{ duration: 0.24, ease: CARD_MORPH_EASE }}
							className="flex items-center gap-2"
						>
							<SubagentModeIcon mode={groupMode} size={24} />
							<Tooltip label={headline} onlyWhenTruncated>
								<span className="min-w-0 flex-1 truncate text-left text-inno-caption">{headline}</span>
							</Tooltip>
							<span className={cn("shrink-0 text-xs font-normal", failed ? "text-inno-danger" : statusTone[status])}>{summary}</span>
							<ChevronDown size={13} strokeWidth={1.8} aria-hidden="true" className={cn("shrink-0 text-inno-text-subtle/80 transition-[transform,color] duration-[220ms] [transition-timing-function:cubic-bezier(0.19,0.78,0.2,1)] group-hover/card-title:text-inno-text group-focus-visible/card-title:text-inno-text motion-reduce:transition-none", !expanded && "-rotate-90")} />
						</motion.span>
						<motion.span
							initial={animateExpand ? { opacity: 0, scaleX: 0.25 } : false}
							animate={{ opacity: 1, scaleX: 1 }}
							transition={{ duration: 0.28, ease: CARD_MORPH_EASE }}
							style={{ transformOrigin: "left center" }}
							className="block w-full"
						>
							<SubagentProgress>{children}</SubagentProgress>
						</motion.span>
					</Button>
					<CardCollapseBody id={bodyId} open={expanded}>
						<div className="p-1 pt-0.5">
							{visible.map((child, idx) => (
								<motion.div
									key={child.runId + ":" + child.key + ":" + child.index}
									initial={animateExpand ? { opacity: idx === 0 ? 0.75 : 0, y: idx === 0 ? -2 : -6 } : false}
									animate={{ opacity: 1, y: 0 }}
									transition={{ duration: 0.26, delay: idx === 0 ? 0 : Math.min(idx, 4) * 0.04, ease: CARD_MORPH_EASE }}
								>
									<SubagentRow child={child} group={group} onInspect={onInspect} />
								</motion.div>
							))}
							{folded ? (
								<Button variant="ghost" size="xs" className="w-full" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
									{showAll ? t("workspace.collapse", "收起") : t("chat.subagent.showMoreChildren", "展开其余 {{count}} 个子代理", { count: total - 5 })}
								</Button>
							) : null}
						</div>
					</CardCollapseBody>
				</>
			)}
		</div>
	);
});

const SubagentStepCard = memo(function SubagentStepCard({
	step,
	onInspect,
	overview,
}: {
	step: ChatTraceStep;
	onInspect?: SubagentCardProps["onInspect"];
	overview?: SubagentSessionOverview | null;
}) {
	const isError = step.status === "error";
	const isRunning = step.status === "running";
	const base = useMemo(
		() => buildSubagentRunGroupFromTool(
			{
				toolCallId: step.toolCallId || step.id,
				toolName: step.toolName || "subagent",
				args: step.args,
				partialResult: step.partialResult,
				result: step.result,
				isError,
			},
			isRunning,
		),
		[step.toolCallId, step.id, step.toolName, step.args, step.partialResult, step.result, isError, isRunning],
	);
	const group = useMemo(() => (base ? applyLiveOverviewToGroup(base, overview) : null), [base, overview]);
	if (!group) return null;
	return (
		<div className="inno-trace-subagent min-w-0 mt-1.5 mb-2.5">
			<SubagentCard group={group} onInspect={onInspect} />
		</div>
	);
});

/** Render an anchored `SubagentCard` slot for a delegation trace step, synced with live overview when provided. */
export function renderSubagentStepCard(
	step: ChatTraceStep,
	showText: boolean,
	onInspect?: SubagentCardProps["onInspect"],
	overview?: SubagentSessionOverview | null,
) {
	if (!showText || step.kind !== "tool" || !isSubagentCardToolName(step.toolName)) return null;
	return <SubagentStepCard step={step} onInspect={onInspect} overview={overview} />;
}
