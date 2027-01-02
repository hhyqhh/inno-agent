import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import {
	ArrowRight,
	ChevronRight,
	CircleAlert,
	PencilLine,
	Play,
	Plus,
} from "lucide-react";
import type {
	KnowledgeState,
	LearnerPreferences,
	LearnerReviewQueueItem,
	LearningDirection,
	LearningGoal,
	Misconception,
} from "../../types/learner.js";
import { Button, useUITransition } from "../ui/index.js";
import { ConceptTile } from "./ConceptTile.js";
import { GoalRowItem } from "./GoalsCard.js";
import { HeroBanner } from "./HeroBanner.js";
import { resolveConceptVisual } from "./learner-themes.js";
import { MasteryDonut } from "./MasteryDonut.js";
import { PrefCategoryBadge } from "./PreferenceBadge.js";
import {
	formatDomainLabel,
	formatPreferenceLabel,
	getDirectionOverrideKeys,
	hasDirectionPreferenceOverrides,
	isReviewDue,
	PREFERENCE_KEYS,
	resolveEffectivePreferences,
	reviewActionTone,
	toneBadgeClass,
	type MasteryTier,
} from "./profile-utils.js";

export function OverviewView({
	bio,
	heroThemeId,
	isAutoHeroTheme = false,
	directions,
	knowledge,
	reviewQueue,
	misconceptions,
	goals,
	preferences,
	onOpenBioEditor,
	onOpenPreferences,
	onSelectDirection,
	onOpenThemePicker,
	onOpenConcept,
	onLaunchConceptReview,
	onOpenMisconception,
	onToggleGoalDone,
	onEditGoal,
	onNewGoal,
	onNavigateKnowledge,
	onNavigateGoals,
}: {
	bio: string;
	heroThemeId: string;
	isAutoHeroTheme?: boolean;
	directions: LearningDirection[];
	knowledge: KnowledgeState[];
	reviewQueue?: LearnerReviewQueueItem[] | null;
	misconceptions: Misconception[];
	goals: LearningGoal[];
	preferences: LearnerPreferences;
	onOpenBioEditor: () => void;
	onOpenPreferences: (options?: { scopeId?: string; focusKey?: keyof LearnerPreferences }) => void;
	onSelectDirection: (direction: LearningDirection) => void;
	onOpenThemePicker: () => void;
	onOpenConcept: (concept: KnowledgeState) => void;
	onLaunchConceptReview: (concept: KnowledgeState) => void;
	onOpenMisconception: (item: Misconception, conceptLabel?: string) => void;
	onToggleGoalDone: (goal: LearningGoal) => void | Promise<void>;
	onEditGoal: (goal: LearningGoal) => void;
	onNewGoal: () => void;
	onNavigateKnowledge: (filter?: "all" | "due" | "weak" | MasteryTier) => void;
	onNavigateGoals: (status?: "all" | "active") => void;
}) {
	const { t, i18n } = useTranslation();
	const reducedMotion = useReducedMotionConfig();
	const layoutTransition = useUITransition("layout");
	const [showAllMisconceptions, setShowAllMisconceptions] = useState(false);
	const [previewPrefScopeId, setPreviewPrefScopeId] = useState<string>("");

	const activeDirections = useMemo(() => directions.filter((d) => d.active), [directions]);
	const previewDirection = useMemo(
		() => activeDirections.find((d) => d.direction_id === previewPrefScopeId) ?? null,
		[activeDirections, previewPrefScopeId],
	);
	const effectivePreviewPrefs = useMemo(
		() => resolveEffectivePreferences(preferences, previewDirection?.preferences),
		[preferences, previewDirection],
	);
	const previewOverrideKeySet = useMemo(
		() => new Set(getDirectionOverrideKeys(previewDirection?.preferences, preferences)),
		[preferences, previewDirection],
	);

	const conceptNameById = useMemo(
		() => new Map(knowledge.map((k) => [k.concept_id, k.concept_name])),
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
					reason: item.reason || concept.diagnosis,
				};
			});
		}
		return knowledge
			.filter((k) => isReviewDue(k.review_due_at))
			.sort((a, b) => a.mastery - b.mastery)
			.map((concept) => ({
				concept,
				tagLabel: t("profile.overview.reviewTag"),
				tagTone: "warning" as const,
				reason: concept.diagnosis,
			}));
	}, [knowledge, reviewQueue, t]);

	const openMisconceptions = useMemo(
		() => misconceptions.filter((m) => m.status === "active" || m.status === "repairing"),
		[misconceptions],
	);
	const visibleMisconceptions = showAllMisconceptions ? misconceptions : openMisconceptions;
	const activeGoals = useMemo(
		() => goals.filter((g) => g.status === "active").sort((a, b) => b.priority - a.priority),
		[goals],
	);

	const prefLabels = [
		t("profile.preferences.explanationStyle"),
		t("profile.preferences.practiceStyle"),
		t("profile.preferences.feedbackTone"),
		t("profile.preferences.avoid"),
	];

	function scrollToMisconceptions() {
		setShowAllMisconceptions(false);
		document
			.querySelector<HTMLElement>('[data-learner-section="misconceptions"]')
			?.scrollIntoView({ behavior: "smooth", block: "center" });
	}

	return (
		<div className="space-y-7">
			<HeroBanner
				bio={bio}
				heroThemeId={heroThemeId}
				isAutoHeroTheme={isAutoHeroTheme}
				activeDirections={activeDirections}
				activeGoals={activeGoals}
				dueCount={focusEntries.length}
				openMisconceptionsCount={openMisconceptions.length}
				onOpenBioEditor={onOpenBioEditor}
				onOpenThemePicker={onOpenThemePicker}
				onSelectDirection={onSelectDirection}
				onNavigateDue={() => onNavigateKnowledge("due")}
				onScrollMisconceptions={scrollToMisconceptions}
				onNavigateGoals={() => onNavigateGoals("active")}
			/>

			{/* Two-column main content grid */}
			<div className="grid grid-cols-1 items-start gap-8 @3xl:grid-cols-[minmax(0,1.52fr)_minmax(290px,1fr)] @3xl:gap-12">
				{/* Left Column: Today Review + Misconceptions */}
				<div className="min-w-0 space-y-7">
					<section data-learner-section="today-focus" className="space-y-2">
						<div className="flex items-center justify-between gap-2">
							<div className="flex items-center gap-2">
								<h2 className="text-base font-semibold text-[var(--inno-text)]">
									{t("profile.overview.todayFocus")}
								</h2>
								<span className="inline-flex min-w-5 items-center justify-center rounded-md bg-[var(--inno-surface-muted)] px-1.5 py-0.5 text-xs font-medium tabular-nums text-[var(--inno-text-subtle)]">
									{focusEntries.length}
								</span>
							</div>
							<Button
								variant="ghost"
								size="xs"
								shape="pill"
								onClick={() => onNavigateKnowledge("due")}
								className="text-xs text-[var(--inno-text-subtle)]"
							>
								<span>{t("profile.overview.viewDetail")}</span>
								<ChevronRight size={14} aria-hidden="true" />
							</Button>
						</div>

						{focusEntries.length === 0 ? (
							<p className="rounded-xl bg-[var(--inno-surface-muted)]/60 px-4 py-3.5 text-inno-caption text-[var(--inno-text-subtle)]">
								{t("profile.overview.focusEmpty")}
							</p>
						) : (
							<div className="divide-y divide-[var(--inno-border)]">
								{focusEntries.map((entry) => {
									const { concept } = entry;
									const visual = resolveConceptVisual(concept);
									return (
										<div
											key={concept.concept_id}
											className="flex items-center justify-between gap-3 py-3 first:pt-1"
										>
											<Button
												variant="ghost"
												size="md"
												onClick={() => onOpenConcept(concept)}
												className="group -mx-2 h-auto min-w-0 flex-1 justify-start gap-3.5 rounded-xl px-2 py-1 text-left"
											>
												<ConceptTile
													icon={visual.Icon}
													hue={visual.theme.hue}
													size="md"
													className="group-hover:-translate-y-0.5 group-hover:-rotate-3"
												/>
												<span className="min-w-0 flex-1">
													<span className="flex items-center gap-2">
														<span className="truncate text-sm font-medium text-[var(--inno-text)]">
															{concept.concept_name}
														</span>
														<span
															className={`shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium ${toneBadgeClass(entry.tagTone)}`}
														>
															{entry.tagLabel}
														</span>
													</span>
													<span className="mt-0.5 block truncate text-inno-caption font-normal text-[var(--inno-text-subtle)]">
														{entry.reason || formatDomainLabel(concept.domain, i18n.language)}
													</span>
												</span>
											</Button>

											<Button
												variant="secondary"
												size="xs"
												shape="pill"
												onClick={() => onLaunchConceptReview(concept)}
												className="shrink-0 border-transparent bg-[var(--inno-accent-soft)] text-[var(--inno-accent)] enabled:hover:border-transparent enabled:hover:bg-[var(--inno-accent)] enabled:hover:text-[var(--inno-primary-fg)]"
											>
												<Play size={12} className="fill-current" aria-hidden="true" />
												<span>{t("profile.actions.reviewShort")}</span>
											</Button>
										</div>
									);
								})}
							</div>
						)}
					</section>

					<section data-learner-section="misconceptions" className="space-y-2">
						<div className="flex items-center justify-between gap-2">
							<div className="flex items-center gap-2">
								<h2 className="text-base font-semibold text-[var(--inno-text)]">
									{t("profile.sections.misconceptions")}
								</h2>
								<span className="inline-flex min-w-5 items-center justify-center rounded-md bg-[var(--inno-surface-muted)] px-1.5 py-0.5 text-xs font-medium tabular-nums text-[var(--inno-text-subtle)]">
									{visibleMisconceptions.length}
								</span>
							</div>
							{misconceptions.length > 0 ? (
								<Button
									variant="ghost"
									size="xs"
									shape="pill"
									onClick={() => setShowAllMisconceptions((prev) => !prev)}
									className="text-xs text-[var(--inno-text-subtle)]"
								>
									<span>
										{showAllMisconceptions
											? t("profile.misconceptions.showOpenOnly")
											: t("profile.misconceptions.filterAll")}
									</span>
									<ChevronRight size={14} aria-hidden="true" />
								</Button>
							) : null}
						</div>

						{visibleMisconceptions.length === 0 ? (
							<p className="rounded-xl bg-[var(--inno-surface-muted)]/60 px-4 py-3.5 text-inno-caption text-[var(--inno-text-subtle)]">
								{misconceptions.length === 0
									? t("profile.misconceptions.empty")
									: t("profile.misconceptions.allResolved")}
							</p>
						) : (
							<div className="divide-y divide-[var(--inno-border)]/70">
								{visibleMisconceptions.map((item) => {
									const conceptLabel =
										conceptNameById.get(item.concept_id)
										|| formatDomainLabel(item.concept_id, i18n.language);
									return (
										<Button
											key={item.misconception_id}
											variant="ghost"
											size="md"
											data-misconception-id={item.misconception_id}
											onClick={() => onOpenMisconception(item, conceptLabel)}
											className="-mx-2 h-auto w-[calc(100%+16px)] justify-start gap-2.5 rounded-xl px-2 py-3 text-left"
										>
											<CircleAlert
												size={16}
												aria-hidden="true"
												className="shrink-0 text-[var(--inno-warning)]"
											/>
											<span className="min-w-0 flex-1 truncate text-sm font-normal text-[var(--inno-text)]">
												{item.description}
											</span>
											<span className="shrink-0 text-xs text-[var(--inno-text-subtle)]">
												{t(`profile.misconceptions.statusOptions.${item.status}`)}
											</span>
											<ChevronRight
												size={15}
												aria-hidden="true"
												className="shrink-0 text-[var(--inno-text-subtle)]"
											/>
										</Button>
									);
								})}
							</div>
						)}
					</section>
				</div>

				{/* Right Column: Mastery Donut + Active Goals */}
				<div className="min-w-0 space-y-6">
					<section className="space-y-2">
						<div className="flex items-center justify-between gap-2">
							<h2 className="text-base font-semibold text-[var(--inno-text)]">
								{t("profile.sections.knowledge")}
							</h2>
							<Button
								variant="ghost"
								size="xs"
								shape="pill"
								onClick={() => onNavigateKnowledge("all")}
								className="text-xs text-[var(--inno-text-subtle)]"
							>
								<span>{t("profile.overview.allConcepts")}</span>
								<ChevronRight size={14} aria-hidden="true" />
							</Button>
						</div>
						<MasteryDonut
							knowledge={knowledge}
							onSelectTier={(tier) => onNavigateKnowledge(tier)}
							onSelectAll={() => onNavigateKnowledge("all")}
						/>
					</section>

					<section
						data-learner-section="goals"
						className="space-y-2 border-t border-[var(--inno-border)] pt-6"
					>
						<div className="flex items-center justify-between gap-2">
							<div className="flex items-center gap-2">
								<h2 className="text-base font-semibold text-[var(--inno-text)]">
									{t("profile.sections.goals")}
								</h2>
								<span className="inline-flex min-w-5 items-center justify-center rounded-md bg-[var(--inno-surface-muted)] px-1.5 py-0.5 text-xs font-medium tabular-nums text-[var(--inno-text-subtle)]">
									{activeGoals.length}
								</span>
							</div>
							<Button
								variant="ghost"
								size="xs"
								shape="pill"
								onClick={onNewGoal}
								className="text-xs text-[var(--inno-text-subtle)]"
							>
								<Plus size={14} aria-hidden="true" />
								<span>{t("profile.goals.addShort")}</span>
							</Button>
						</div>

						{activeGoals.length === 0 ? (
							<p className="rounded-xl bg-[var(--inno-surface-muted)]/60 px-4 py-3.5 text-inno-caption text-[var(--inno-text-subtle)]">
								{t("profile.goals.emptyActive")}
							</p>
						) : (
							<div className="-mx-3">
								<AnimatePresence initial={false}>
									{activeGoals.slice(0, 3).map((g) => (
										<motion.div
											key={g.goal_id}
											layout={!reducedMotion}
											initial={reducedMotion ? false : { opacity: 0, height: 0 }}
											animate={{ opacity: 1, height: "auto", x: 0 }}
											exit={
												reducedMotion
													? { opacity: 0 }
													: { opacity: 0, height: 0, x: 10, transition: { duration: 0.24, ease: [0.4, 0, 0.2, 1] } }
											}
											transition={layoutTransition}
											className="group/goal-motion overflow-hidden"
										>
											<GoalRowItem
												goal={g}
												onToggleDone={() => onToggleGoalDone(g)}
												onOpen={() => onEditGoal(g)}
											/>
											<div
												aria-hidden="true"
												className="mx-3 border-b border-[var(--inno-border)]/70 group-last/goal-motion:hidden"
											/>
										</motion.div>
									))}
								</AnimatePresence>
							</div>
						)}

						{activeGoals.length > 3 ? (
							<Button
								variant="ghost"
								size="xs"
								shape="pill"
								onClick={() => onNavigateGoals("all")}
								className="text-xs text-[var(--inno-text-subtle)]"
							>
								<span>{t("profile.goals.viewAll")}</span>
								<ArrowRight size={13} aria-hidden="true" />
							</Button>
						) : null}
					</section>
				</div>
			</div>

			{/* Bottom Preferences Strip with Inline Scope Preview */}
			<section
				data-learner-section="preferences"
				className="space-y-3 border-t border-[var(--inno-border)] pt-6"
			>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-2">
						<h2 className="text-base font-semibold text-[var(--inno-text)]">
							{t("profile.sections.preferences")}
						</h2>
						{activeDirections.length > 0 ? (
							<div
								role="tablist"
								aria-label={t("profile.prefDialog.scopeLabel")}
								className="flex flex-wrap items-center gap-1"
							>
								<Button
									role="tab"
									aria-selected={!previewDirection}
									variant="ghost"
									size="compact"
									shape="pill"
									onClick={() => setPreviewPrefScopeId("")}
									className={`h-6 px-2.5 text-xs ${
										!previewDirection
											? "bg-[var(--inno-accent-soft)] font-medium text-[var(--inno-accent)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]"
											: "text-[var(--inno-text-subtle)]"
									}`}
								>
									{t("profile.prefDialog.globalShort")}
								</Button>
								{activeDirections.slice(0, 5).map((dir) => {
									const selected = previewDirection?.direction_id === dir.direction_id;
									const customized = hasDirectionPreferenceOverrides(dir.preferences, preferences);
									return (
										<Button
											key={dir.direction_id}
											role="tab"
											aria-selected={selected}
											variant="ghost"
											size="compact"
											shape="pill"
											onClick={() => setPreviewPrefScopeId(dir.direction_id)}
											className={`h-6 max-w-[130px] gap-1 px-2.5 text-xs ${
												selected
													? "bg-[var(--inno-accent-soft)] font-medium text-[var(--inno-accent)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]"
													: "text-[var(--inno-text-subtle)]"
											}`}
										>
											<span className="truncate">{dir.name}</span>
											{customized ? (
												<span
													aria-label={t("profile.prefDialog.customizedBadge")}
													className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--inno-accent)]"
												/>
											) : null}
										</Button>
									);
								})}
							</div>
						) : null}
					</div>
					<Button
						variant="ghost"
						size="xs"
						shape="pill"
						onClick={() =>
							onOpenPreferences({ scopeId: previewDirection?.direction_id ?? "" })
						}
						className="text-xs text-[var(--inno-text-subtle)]"
					>
						<PencilLine size={13} aria-hidden="true" />
						<span>{t("profile.prefDialog.editAction")}</span>
					</Button>
				</div>

				<div className="grid grid-cols-1 gap-3 @sm:grid-cols-2 @2xl:grid-cols-4">
					{PREFERENCE_KEYS.map((key, idx) => {
						const labels = effectivePreviewPrefs[key].map((v) =>
							formatPreferenceLabel(v, i18n.language),
						);
						const isDirectionOverridden = Boolean(previewDirection) && previewOverrideKeySet.has(key);
						return (
							<Button
								key={key}
								variant="ghost"
								size="md"
								onClick={() =>
									onOpenPreferences({
										scopeId: previewDirection?.direction_id ?? "",
										focusKey: key,
									})
								}
								className="group -mx-2 h-auto flex-col items-start gap-1.5 rounded-xl px-2.5 py-2.5 text-left whitespace-normal"
							>
								<span className="flex w-full items-center gap-2">
									<PrefCategoryBadge index={idx} size="sm" />
									<span className="text-xs font-medium text-[var(--inno-text-muted)]">
										{prefLabels[idx]}
									</span>
									{previewDirection ? (
										<span
											className={`ml-auto rounded px-1.5 py-0.5 text-[11px] leading-none ${
												isDirectionOverridden
													? "bg-[var(--inno-accent-soft)] font-medium text-[var(--inno-accent)]"
													: "bg-[var(--inno-surface-muted)] text-[var(--inno-text-subtle)]"
											}`}
										>
											{isDirectionOverridden
												? t("profile.prefDialog.customizedShort")
												: t("profile.prefDialog.inheritingTag")}
										</span>
									) : null}
								</span>
								<span className="line-clamp-2 text-sm font-normal leading-relaxed text-[var(--inno-text)]">
									{labels.length > 0 ? labels.join(" · ") : t("profile.preferences.unset")}
								</span>
							</Button>
						);
					})}
				</div>
			</section>
		</div>
	);
}
