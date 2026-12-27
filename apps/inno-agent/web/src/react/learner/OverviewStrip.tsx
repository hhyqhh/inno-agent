import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Info } from "lucide-react";
import type {
	KnowledgeState,
	LearnerReviewQueueItem,
	LearningGoal,
	Misconception,
} from "../../types/learner.js";
import { Button, Spinner, Tooltip } from "../ui/index.js";
import { startConceptReviewInChat } from "./learner-chat-actions.js";
import { formatDomainLabel, isReviewDue, reviewActionTone, toneBadgeClass } from "./profile-utils.js";

export type LearnerKpiAction = "knowledge" | "review" | "goals" | "misconceptions";

/**
 * Editorial 4-column metric strip: pure typography, tabular numerals, and
 * subtle status dots without decorative icon boxes.
 */
export function LearnerKpiStrip({
	knowledge,
	reviewQueue,
	goals,
	misconceptions,
	onAction,
}: {
	knowledge: KnowledgeState[];
	reviewQueue?: LearnerReviewQueueItem[] | null;
	goals: LearningGoal[];
	misconceptions: Misconception[];
	onAction?: (action: LearnerKpiAction) => void;
}) {
	const { t } = useTranslation();

	const avgMastery = useMemo(() => {
		if (knowledge.length === 0) return 0;
		const sum = knowledge.reduce((acc, k) => acc + k.mastery, 0);
		return Math.round((sum / knowledge.length) * 100);
	}, [knowledge]);

	const dueCount = useMemo(
		() => (reviewQueue ? reviewQueue.length : knowledge.filter((k) => isReviewDue(k.review_due_at)).length),
		[knowledge, reviewQueue],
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

	const items: {
		id: LearnerKpiAction;
		label: string;
		value: string;
		sub: string;
		tooltip?: string;
	}[] = [
		{
			id: "knowledge",
			label: t("profile.kpi.avgProficiency"),
			value: `${avgMastery}%`,
			sub: t("profile.kpi.masteredCount", { mastered: masteredCount, total: knowledge.length }),
			tooltip: t("profile.kpi.avgProficiencyHint"),
		},
		{
			id: "review",
			label: t("profile.kpi.dueReview"),
			value: `${dueCount}`,
			sub: dueCount > 0 ? t("profile.kpi.dueReviewSub") : t("profile.kpi.dueReviewEmpty"),
		},
		{
			id: "misconceptions",
			label: t("profile.kpi.openPitfalls"),
			value: `${openMisconceptionsCount}`,
			sub: openMisconceptionsCount > 0 ? t("profile.kpi.openPitfallsSub") : t("profile.kpi.openPitfallsEmpty"),
		},
		{
			id: "goals",
			label: t("profile.kpi.activeGoals"),
			value: `${activeGoalsCount}`,
			sub: goals.length > 0 ? t("profile.kpi.totalGoals", { total: goals.length }) : t("profile.kpi.noGoalsSub"),
		},
	];

	return (
		<div className="grid grid-cols-2 divide-y divide-[var(--inno-border)] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] lg:grid-cols-4 lg:divide-x lg:divide-y-0">
			{items.map((item) => (
				<button
					key={item.id}
					type="button"
					onClick={() => onAction?.(item.id)}
					className="group flex flex-col gap-1.5 px-5 py-4 text-left transition-colors hover:bg-[var(--inno-surface-muted)]/50"
				>
					<div className="flex items-center gap-1.5 text-xs font-medium text-[var(--inno-text-muted)]">
						<span className="truncate">{item.label}</span>
						{item.tooltip ? (
							<Tooltip label={item.label} description={item.tooltip}>
								<span
									className="inline-flex shrink-0 text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
									onClick={(e) => e.stopPropagation()}
								>
									<Info size={12} aria-hidden="true" />
								</span>
							</Tooltip>
						) : null}
					</div>
					<div className="text-2xl font-semibold leading-none tracking-tight tabular-nums text-[var(--inno-text)]">
						{item.value}
					</div>
					<div className="truncate text-xs text-[var(--inno-text-subtle)]">{item.sub}</div>
				</button>
			))}
		</div>
	);
}

/**
 * Clean action queue for concepts due for review today.
 */
export function TodayFocusCard({
	knowledge,
	reviewQueue,
	onInspectConcept,
}: {
	knowledge: KnowledgeState[];
	reviewQueue?: LearnerReviewQueueItem[] | null;
	onInspectConcept: (conceptId: string) => void;
}) {
	const { t, i18n } = useTranslation();
	const [launchingId, setLaunchingId] = useState<string | null>(null);

	const dueConcepts = useMemo(
		() =>
			knowledge
				.filter((k) => isReviewDue(k.review_due_at))
				.sort((a, b) => a.mastery - b.mastery),
		[knowledge],
	);

	const focusEntries = useMemo(() => {
		if (reviewQueue !== undefined && reviewQueue !== null) {
			return reviewQueue.map((item) => {
				const existing = knowledge.find((k) => k.concept_id === item.concept_id);
				const concept: KnowledgeState = existing ?? {
					concept_id: item.concept_id,
					concept_name: item.concept_name,
					domain: item.domain,
					mastery: item.mastery,
					confidence: item.estimate_confidence,
					stability: Math.min(1, item.stability_days / 7),
					retrievability: item.retrievability,
					state_label: item.state_label,
					review_due_at: item.next_review_at,
					evidence_ids: [],
					diagnosis: item.diagnosis,
					next_actions: item.next_actions,
				};
				return {
					concept,
					tagLabel: t(`profile.reviewActions.${item.action}`, { defaultValue: item.action }),
					tagTone: reviewActionTone(item.action),
					reason: item.reason,
					retrievability: item.retrievability,
				};
			});
		}
		return dueConcepts.map((concept) => ({
			concept,
			tagLabel: t("profile.overview.reviewTag"),
			tagTone: "warning" as const,
			reason: concept.diagnosis,
			retrievability: concept.retrievability,
		}));
	}, [dueConcepts, knowledge, reviewQueue, t]);

	async function handleLaunch(concept: KnowledgeState) {
		if (launchingId) return;
		setLaunchingId(concept.concept_id);
		try {
			await startConceptReviewInChat(concept);
		} finally {
			setLaunchingId(null);
		}
	}

	return (
		<section
			data-learner-section="today-focus"
			className="rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-5"
		>
			<div className="mb-3 flex items-baseline justify-between gap-2">
				<div className="flex items-baseline gap-2">
					<h2 className="text-sm font-semibold text-[var(--inno-text)]">
						{t("profile.overview.todayFocus")}
					</h2>
					{focusEntries.length > 0 ? (
						<span className="text-xs tabular-nums text-[var(--inno-text-subtle)]">
							{t("profile.overview.focusCount", { count: focusEntries.length })}
						</span>
					) : null}
				</div>
			</div>

			{focusEntries.length === 0 ? (
				<div className="rounded-xl bg-[var(--inno-surface-muted)]/55 px-4 py-3.5 text-xs text-[var(--inno-text-muted)]">
					{t("profile.overview.focusEmpty")}
				</div>
			) : (
				<div className="divide-y divide-[var(--inno-border)]/80">
					{focusEntries.map((entry) => {
						const { concept } = entry;
						const busy = launchingId === concept.concept_id;
						const pct = Math.round(concept.mastery * 100);
						const recallPct = typeof entry.retrievability === "number"
							? Math.round(entry.retrievability * 100)
							: undefined;
						const domainLabel = concept.domain
							? formatDomainLabel(concept.domain, i18n.language)
							: "";
						return (
							<div
								key={concept.concept_id}
								className="group -mx-2 flex items-center justify-between gap-3 rounded-xl px-2 py-3 first:pt-1 last:pb-0 transition-colors hover:bg-[var(--inno-surface-muted)]/55"
							>
								<button
									type="button"
									onClick={() => onInspectConcept(concept.concept_id)}
									className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
								>
									<span
										className={`shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium ${toneBadgeClass(entry.tagTone)}`}
									>
										{entry.tagLabel}
									</span>
									<div className="min-w-0 flex-1 space-y-0.5">
										<div className="line-clamp-2 text-sm font-medium leading-snug text-[var(--inno-text)]">
											{concept.concept_name}
										</div>
										<div className="text-xs text-[var(--inno-text-subtle)]">
											{domainLabel ? `${domainLabel} · ${pct}%` : `${pct}%`}
											{recallPct !== undefined
												? ` · ${t("profile.knowledge.recallReadiness")} ${recallPct}%`
												: ""}
											{entry.reason ? ` · ${entry.reason}` : ""}
										</div>
									</div>
								</button>

								<Button
									variant="secondary"
									size="xs"
									shape="pill"
									disabled={Boolean(launchingId)}
									onClick={() => void handleLaunch(concept)}
									className="shrink-0"
								>
									{busy ? <Spinner size={12} /> : null}
									<span>{t("profile.actions.startReview")}</span>
									{!busy ? <ArrowUpRight size={13} aria-hidden="true" /> : null}
								</Button>
							</div>
						);
					})}
				</div>
			)}
		</section>
	);
}
