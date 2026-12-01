import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ArrowUpRight, BarChart3, Clock, Pin, Sparkles, Target, TrendingUp } from "lucide-react";
import type { KnowledgeState, LearningGoal, Misconception } from "../../types/learner.js";
import { isReviewDue, masteryBarColor, toneBadgeClass } from "./profile-utils.js";

function PinnedBadge() {
	return (
		<span
			title="概览面板固定在顶部，不支持拖动"
			className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-2 py-0.5 text-xs font-medium text-[var(--inno-text-subtle)]"
		>
			<Pin size={11} aria-hidden="true" />
			<span>已固定</span>
		</span>
	);
}

export function LearnerKpiStrip({
	knowledge,
	goals,
	misconceptions,
	onJumpPanel,
}: {
	knowledge: KnowledgeState[];
	goals: LearningGoal[];
	misconceptions: Misconception[];
	onJumpPanel?: (panel: "knowledge" | "goals" | "misconceptions") => void;
}) {
	const avgMastery = useMemo(() => {
		if (knowledge.length === 0) return 0;
		const sum = knowledge.reduce((acc, k) => acc + k.mastery, 0);
		return Math.round((sum / knowledge.length) * 100);
	}, [knowledge]);

	const dueCount = useMemo(
		() => knowledge.filter((k) => isReviewDue(k.review_due_at)).length,
		[knowledge],
	);
	const activeGoalsCount = useMemo(
		() => goals.filter((g) => g.status === "active").length,
		[goals],
	);
	const openMisconceptionsCount = useMemo(
		() => misconceptions.filter((m) => m.status === "active" || m.status === "repairing").length,
		[misconceptions],
	);
	const masteredCount = useMemo(
		() => knowledge.filter((k) => k.mastery >= 0.8).length,
		[knowledge],
	);

	const cards = [
		{
			id: "mastery",
			target: "knowledge" as const,
			label: "整体掌握度",
			value: `${avgMastery}%`,
			sub: `已掌握 ${masteredCount}/${knowledge.length} 概念`,
			icon: TrendingUp,
			iconBg: "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]",
			cardTint: "border-[color-mix(in_srgb,var(--inno-accent)_22%,var(--inno-border))] bg-[color-mix(in_srgb,var(--inno-accent-soft)_28%,var(--inno-surface))]",
		},
		{
			id: "due",
			target: "knowledge" as const,
			label: "今日待复习",
			value: `${dueCount}`,
			sub: dueCount > 0 ? "建议优先巩固" : "暂无到期概念",
			icon: Clock,
			iconBg: dueCount > 0
				? "bg-[color-mix(in_srgb,var(--inno-warning)_16%,transparent)] text-[var(--inno-warning)]"
				: "bg-[var(--inno-surface-muted)] text-[var(--inno-text-subtle)]",
			cardTint: dueCount > 0
				? "border-[color-mix(in_srgb,var(--inno-warning)_28%,var(--inno-border))] bg-[color-mix(in_srgb,var(--inno-warning)_6%,var(--inno-surface))]"
				: "border-[var(--inno-border)] bg-[var(--inno-surface)]",
		},
		{
			id: "goals",
			target: "goals" as const,
			label: "进行中目标",
			value: `${activeGoalsCount}`,
			sub: goals.length > 0 ? `共 ${goals.length} 个目标` : "点击右上角新建目标",
			icon: Target,
			iconBg: activeGoalsCount > 0
				? "bg-[color-mix(in_srgb,var(--inno-success)_15%,transparent)] text-[var(--inno-success)]"
				: "bg-[var(--inno-surface-muted)] text-[var(--inno-text-subtle)]",
			cardTint: activeGoalsCount > 0
				? "border-[color-mix(in_srgb,var(--inno-success)_26%,var(--inno-border))] bg-[color-mix(in_srgb,var(--inno-success)_6%,var(--inno-surface))]"
				: "border-[var(--inno-border)] bg-[var(--inno-surface)]",
		},
		{
			id: "misconceptions",
			target: "misconceptions" as const,
			label: "待修复易错点",
			value: `${openMisconceptionsCount}`,
			sub: openMisconceptionsCount > 0 ? "需针对性练习" : "状态良好",
			icon: AlertTriangle,
			iconBg: openMisconceptionsCount > 0
				? "bg-[color-mix(in_srgb,var(--inno-danger)_14%,transparent)] text-[var(--inno-danger)]"
				: "bg-[var(--inno-surface-muted)] text-[var(--inno-text-subtle)]",
			cardTint: openMisconceptionsCount > 0
				? "border-[color-mix(in_srgb,var(--inno-danger)_24%,var(--inno-border))] bg-[color-mix(in_srgb,var(--inno-danger)_5%,var(--inno-surface))]"
				: "border-[var(--inno-border)] bg-[var(--inno-surface)]",
		},
	];

	return (
		<div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
			{cards.map((item) => {
				const Icon = item.icon;
				return (
					<button
						key={item.id}
						type="button"
						onClick={() => onJumpPanel?.(item.target)}
						className={`flex items-start justify-between gap-3 rounded-xl border p-4 text-left transition-colors hover:border-[var(--inno-border-strong)] ${item.cardTint}`}
					>
						<div className="min-w-0 space-y-1">
							<div className="text-xs font-medium text-[var(--inno-text-muted)]">{item.label}</div>
							<div className="text-2xl font-semibold leading-none tracking-tight tabular-nums text-[var(--inno-text)]">
								{item.value}
							</div>
							<div className="truncate text-xs text-[var(--inno-text-subtle)]">{item.sub}</div>
						</div>
						<span className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${item.iconBg}`}>
							<Icon size={17} aria-hidden="true" />
						</span>
					</button>
				);
			})}
		</div>
	);
}

export function MasteryCard({
	knowledge,
	selectedDomain,
	onToggleDomain,
}: {
	knowledge: KnowledgeState[];
	selectedDomain: string | null;
	onToggleDomain: (domain: string | null) => void;
}) {
	const { t } = useTranslation();

	const avgMastery = useMemo(() => {
		if (knowledge.length === 0) return 0;
		const sum = knowledge.reduce((acc, k) => acc + k.mastery, 0);
		return Math.round((sum / knowledge.length) * 100);
	}, [knowledge]);

	const domains = useMemo(() => {
		const map = new Map<string, { sum: number; count: number }>();
		for (const k of knowledge) {
			const domain = k.domain?.trim() || k.concept_id;
			const prev = map.get(domain) ?? { sum: 0, count: 0 };
			prev.sum += k.mastery;
			prev.count += 1;
			map.set(domain, prev);
		}
		return [...map.entries()]
			.map(([domain, v]) => ({ domain, avg: v.sum / v.count }))
			.sort((a, b) => a.avg - b.avg)
			.slice(0, 6);
	}, [knowledge]);

	const radius = 46;
	const circumference = 2 * Math.PI * radius;
	const dashOffset = circumference * (1 - avgMastery / 100);

	return (
		<section className="flex flex-col justify-between gap-4 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-5">
			<div className="flex items-center justify-between gap-2">
				<div className="flex items-center gap-2">
					<span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]">
						<BarChart3 size={15} aria-hidden="true" />
					</span>
					<div>
						<h2 className="text-sm font-semibold text-[var(--inno-text)]">{t("profile.overview.byDomain")}</h2>
					</div>
				</div>
				<div className="flex items-center gap-2">
					{selectedDomain ? (
						<button
							type="button"
							className="text-xs font-medium text-[var(--inno-accent)] hover:underline"
							onClick={() => onToggleDomain(null)}
						>
							{t("profile.overview.viewAll")}
						</button>
					) : null}
					<PinnedBadge />
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-6">
				<div className="relative flex h-[120px] w-[120px] shrink-0 items-center justify-center">
					<svg viewBox="0 0 120 120" className="h-full w-full -rotate-90">
						<circle
							cx="60"
							cy="60"
							r={radius}
							fill="none"
							stroke="color-mix(in srgb, var(--inno-text) 8%, transparent)"
							strokeWidth="9"
						/>
						<circle
							cx="60"
							cy="60"
							r={radius}
							fill="none"
							stroke="color-mix(in srgb, var(--inno-accent) 88%, var(--inno-text))"
							strokeWidth="9"
							strokeLinecap="round"
							strokeDasharray={circumference}
							strokeDashoffset={dashOffset}
							style={{ transition: "stroke-dashoffset 300ms ease" }}
						/>
					</svg>
					<div className="absolute inset-0 flex flex-col items-center justify-center text-center">
						<span className="text-2xl font-semibold leading-none tabular-nums text-[var(--inno-text)]">
							{avgMastery}%
						</span>
						<span className="mt-1.5 text-xs text-[var(--inno-text-subtle)]">
							{t("profile.overview.overallMastery")}
						</span>
					</div>
				</div>

				<div className="min-w-44 flex-1 space-y-1.5">
					{domains.length === 0 ? (
						<p className="py-3 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
							{t("profile.overview.noDomainData")}
						</p>
					) : (
						domains.map((d) => {
							const pct = Math.round(d.avg * 100);
							const active = selectedDomain === d.domain;
							return (
								<button
									key={d.domain}
									type="button"
									onClick={() => onToggleDomain(active ? null : d.domain)}
									className={`flex w-full items-center gap-3 rounded-lg border px-2.5 py-1.5 text-left transition-colors ${
										active
											? "border-[color-mix(in_srgb,var(--inno-accent)_40%,var(--inno-border))] bg-[var(--inno-accent-soft)]"
											: "border-transparent hover:bg-[var(--inno-surface-muted)]"
									}`}
								>
									<span
										title={d.domain}
										className={`w-24 shrink-0 truncate text-xs ${
											active ? "font-semibold text-[var(--inno-text)]" : "text-[var(--inno-text-muted)]"
										}`}
									>
										{d.domain}
									</span>
									<div className="h-2 flex-1 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--inno-text)_8%,transparent)]">
										<div
											className="h-full rounded-full transition-all"
											style={{ width: `${pct}%`, background: masteryBarColor(d.avg) }}
										/>
									</div>
									<span className="w-9 shrink-0 text-right text-xs font-medium tabular-nums text-[var(--inno-text-muted)]">
										{pct}%
									</span>
								</button>
							);
						})
					)}
				</div>
			</div>
		</section>
	);
}

export function TodayFocusCard({
	knowledge,
	goals,
	misconceptions,
	onFocusConcept,
	onFocusMisconception,
}: {
	knowledge: KnowledgeState[];
	goals: LearningGoal[];
	misconceptions: Misconception[];
	onFocusConcept: (conceptId: string) => void;
	onFocusMisconception?: (misconceptionId: string) => void;
}) {
	const { t } = useTranslation();
	const focusItems = useMemo(() => {
		const dueList = knowledge
			.filter((k) => isReviewDue(k.review_due_at))
			.map((k) => ({
				id: `due-${k.concept_id}`,
				kind: "review" as const,
				title: k.concept_name,
				sub: t("profile.knowledge.dueNow"),
				onClick: () => onFocusConcept(k.concept_id),
			}));
		const openMisc = misconceptions
			.filter((m) => m.status === "active" || m.status === "repairing")
			.map((m) => ({
				id: `misc-${m.misconception_id}`,
				kind: "pitfall" as const,
				title: m.description,
				sub: m.concept_id,
				onClick: () => (onFocusMisconception ? onFocusMisconception(m.misconception_id) : onFocusConcept(m.concept_id)),
			}));
		return [...dueList, ...openMisc].slice(0, 4);
	}, [knowledge, misconceptions, onFocusConcept, onFocusMisconception, t]);

	const activeGoalsCount = goals.filter((g) => g.status === "active").length;
	const masteredCount = knowledge.filter((k) => k.mastery >= 0.8).length;
	return (
		<section className="flex flex-col justify-between rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-5">
			<div>
				<div className="mb-3.5 flex items-center justify-between gap-2">
					<div className="flex items-center gap-2">
						<span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--inno-warning)_14%,transparent)] text-[var(--inno-warning)]">
							<Sparkles size={15} aria-hidden="true" />
						</span>
						<h2 className="text-sm font-semibold text-[var(--inno-text)]">
							{t("profile.overview.todayFocus")}
						</h2>
						<span className="rounded-full bg-[var(--inno-surface-muted)] px-2 py-0.5 text-xs tabular-nums text-[var(--inno-text-subtle)]">
							{t("profile.overview.focusCount", { count: focusItems.length })}
						</span>
					</div>
					<PinnedBadge />
				</div>
				{focusItems.length === 0 ? (
					<div className="rounded-lg border border-dashed border-[var(--inno-border)] bg-[var(--inno-surface-muted)]/50 px-4 py-6 text-center text-xs leading-relaxed text-[var(--inno-text-subtle)]">
						{t("profile.overview.focusEmpty")}
					</div>
				) : (
					<div className="space-y-2">
						{focusItems.map((item) => (
							<button
								key={item.id}
								type="button"
								onClick={item.onClick}
								className="group flex w-full items-center gap-2.5 rounded-lg border border-transparent bg-[var(--inno-surface-muted)] px-3 py-2 text-left transition-colors hover:border-[var(--inno-border-strong)] hover:bg-[var(--inno-surface-raised)]"
							>
								<span
									className={`shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium ${toneBadgeClass(
										item.kind === "review" ? "warning" : "danger",
									)}`}
								>
									{item.kind === "review"
										? t("profile.overview.reviewTag")
										: t("profile.overview.pitfallTag")}
								</span>
								<span className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--inno-text)]">
									{item.title}
								</span>
								<span className="shrink-0 text-xs text-[var(--inno-text-subtle)]">
									{item.sub}
								</span>
								<ArrowUpRight
									size={13}
									aria-hidden="true"
									className="shrink-0 text-[var(--inno-text-subtle)] opacity-0 transition-opacity group-hover:opacity-100"
								/>
							</button>
						))}
					</div>
				)}
			</div>
			<div className="mt-4 flex items-center justify-between border-t border-[var(--inno-border)] pt-3 text-xs text-[var(--inno-text-subtle)]">
				<span>{t("profile.overview.activeGoalsInline", { count: activeGoalsCount })}</span>
				<span>
					{t("profile.overview.masteredInline", {
						mastered: masteredCount,
						total: knowledge.length,
					})}
				</span>
			</div>
		</section>
	);
}
