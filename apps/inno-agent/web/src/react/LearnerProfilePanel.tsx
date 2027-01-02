import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	Ellipsis,
	History,
	PencilLine,
	Plus,
	RefreshCw,
	RotateCcw,
	Shapes,
	SlidersHorizontal,
} from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useLearnerStore } from "../stores/learner-store.js";
import type {
	KnowledgeState,
	LearnerPreferences,
	LearningGoal,
	Misconception,
} from "../types/learner.js";
import {
	Button,
	cn,
	DropdownMenu,
	DropdownMenuActionItem,
	DropdownMenuContent,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	IconButton,
	LearnerBodySkeleton,
	pushNotice,
	useViewMotion,
	WORKBENCH_PAGE_ACTIONS_CLASS,
	WORKBENCH_PAGE_SCROLL_CLASS,
	WORKBENCH_PAGE_STICKY_CONTAINER_CLASS,
	WORKBENCH_PAGE_STICKY_TOPBAR_CLASS,
	workbenchPageTabClass,
	WorkbenchPageTabCount,
	WorkbenchPageTopBarFade,
} from "./ui/index.js";
import { BioEditorDialog } from "./learner/BioEditorDialog.js";
import { ConceptDetailDialog } from "./learner/ConceptDetailDialog.js";
import { GoalsTabView, NewGoalDialog, type GoalStatusFilter } from "./learner/GoalsCard.js";
import {
	ALL_DOMAINS_VALUE,
	KnowledgeListView,
	type KnowledgeListFilter,
} from "./learner/KnowledgeListView.js";
import { PreferencesDialog } from "./learner/PreferencesDialog.js";
import {
	LaunchWorkspaceDialog,
	type LearnerLaunchTarget,
} from "./learner/LaunchWorkspaceDialog.js";
import {
	buildConceptReviewPrompt,
	buildMisconceptionRepairPrompt,
	launchLearnerPromptInWorkspace,
} from "./learner/learner-chat-actions.js";
import { matchThemeId, pickRandomHeroTheme } from "./learner/learner-themes.js";
import { MisconceptionDetailDialog } from "./learner/MisconceptionDetailDialog.js";
import { OverviewView } from "./learner/OverviewView.js";
import {
	deriveEffectiveDirections,
	formatDomainLabel,
	splitProfileSummary,
} from "./learner/profile-utils.js";
import { RecentRecordsDialog } from "./learner/RecentRecordsDialog.js";
import { ThemePickerDialog } from "./learner/ThemePickerDialog.js";

type LearnerTab = "overview" | "knowledge" | "goals";

// Remember the last auto-selected hero theme across mounts so re-entering the
// learner page avoids showing the same illustration twice in a row.
let lastAutoHeroThemeId: string | null = null;

export function LearnerProfilePanel() {
	const { t, i18n } = useTranslation();
	const state = useLearnerStore(
		useShallow((s) => ({
			profile: s.profile,
			reviewQueue: s.reviewQueue,
			dynamicStates: s.dynamicStates,
			isLoading: s.isLoading,
			isRebuilding: s.isRebuilding,
			error: s.error,
		})),
	);

	const scrollRef = useRef<HTMLDivElement>(null);
	const [activeTab, setActiveTab] = useState<LearnerTab>("overview");
	const tabRef = useViewMotion(activeTab, "tab");
	const [knowledgeFilter, setKnowledgeFilter] = useState<KnowledgeListFilter>("all");
	const [knowledgeScope, setKnowledgeScope] = useState<string>(ALL_DOMAINS_VALUE);
	const [goalFilter, setGoalFilter] = useState<GoalStatusFilter>("all");

	// null closes the editor, "" selects the general bio, and an ID selects a direction.
	const [bioScope, setBioScope] = useState<string | null>(null);
	const currentDirectionId = activeTab === "knowledge" && knowledgeScope.startsWith("dir:")
		? knowledgeScope.slice(4)
		: "";
	const [prefDialogOptions, setPrefDialogOptions] = useState<{
		scopeId?: string;
		focusKey?: keyof LearnerPreferences;
	} | null>(null);
	const [showThemePicker, setShowThemePicker] = useState(false);
	const [showRecordsDialog, setShowRecordsDialog] = useState(false);
	const [goalDialogTarget, setGoalDialogTarget] = useState<{ mode: "new" } | { mode: "edit"; goal: LearningGoal } | null>(null);
	const [activeConceptId, setActiveConceptId] = useState<string | null>(null);
	const [conceptTrail, setConceptTrail] = useState<string[]>([]);
	const [activeMisconception, setActiveMisconception] = useState<{ item: Misconception; conceptLabel?: string } | null>(null);
	const [launchTarget, setLaunchTarget] = useState<LearnerLaunchTarget | null>(null);

	useEffect(() => {
		void useLearnerStore.getState().load();
	}, []);

	const profile = state.profile;
	const { bio, records, rawRecordLines } = useMemo(
		() => splitProfileSummary(profile?.profile_summary ?? ""),
		[profile?.profile_summary],
	);

	const [prevAutoTheme, setPrevAutoTheme] = useState<string | null>(() => lastAutoHeroThemeId);
	const [visitRoll, setVisitRoll] = useState<number>(() => Math.random());

	const effectiveDirections = useMemo(
		() => (profile ? deriveEffectiveDirections(profile, matchThemeId, i18n.language) : []),
		[profile, i18n.language],
	);

	const activeThemePool = useMemo(() => {
		const raw = effectiveDirections.filter((d) => d.active).map((d) => d.theme_id);
		const unique = Array.from(new Set(raw.filter(Boolean)));
		const specific = unique.filter((id) => id !== "general");
		return specific.length > 0 ? specific : unique;
	}, [effectiveDirections]);

	const autoHeroThemeId = useMemo(
		() => pickRandomHeroTheme(activeThemePool, prevAutoTheme, () => visitRoll),
		[activeThemePool, prevAutoTheme, visitRoll],
	);

	const isAutoHeroTheme = !profile?.hero_theme_id || profile.hero_theme_id === "auto";
	const resolvedHeroThemeId = isAutoHeroTheme ? autoHeroThemeId : (profile.hero_theme_id ?? autoHeroThemeId);

	useEffect(() => {
		if (isAutoHeroTheme && activeThemePool.length > 0) {
			lastAutoHeroThemeId = autoHeroThemeId;
		}
	}, [isAutoHeroTheme, autoHeroThemeId, activeThemePool.length]);

	const activeConcept = useMemo(() => {
		if (!activeConceptId || !profile) return null;
		return profile.knowledge_states.find((k) => k.concept_id === activeConceptId) ?? null;
	}, [activeConceptId, profile]);

	const activeGoalsCount = useMemo(
		() => profile?.goals.filter((g) => g.status === "active").length ?? 0,
		[profile?.goals],
	);

	function switchTab(next: LearnerTab) {
		setActiveTab(next);
		scrollRef.current?.scrollTo({ top: 0 });
	}

	function handleOpenConcept(concept: KnowledgeState) {
		setConceptTrail([]);
		setActiveConceptId(concept.concept_id);
	}

	function handleDrillConcept(nextConcept: KnowledgeState) {
		if (activeConceptId) {
			setConceptTrail((prev) => [...prev, activeConceptId]);
		}
		setActiveConceptId(nextConcept.concept_id);
	}

	function handleBackTrail() {
		setConceptTrail((prev) => {
			const target = prev.at(-1) ?? null;
			setActiveConceptId(target);
			return prev.slice(0, -1);
		});
	}

	function requestConceptReview(concept: KnowledgeState) {
		setActiveConceptId(null);
		setConceptTrail([]);
		const domainLabel = concept.domain ? formatDomainLabel(concept.domain, i18n.language) : undefined;
		setLaunchTarget({
			kind: "review",
			title: concept.concept_name,
			subtitle: domainLabel,
			prompt: buildConceptReviewPrompt(concept),
			domainHint: domainLabel || concept.domain,
		});
	}

	function requestMisconceptionRepair(item: Misconception, conceptLabel?: string) {
		setActiveMisconception(null);
		setLaunchTarget({
			kind: "repair",
			title: item.description,
			subtitle: conceptLabel,
			prompt: buildMisconceptionRepairPrompt(item, conceptLabel),
			domainHint: conceptLabel,
		});
	}

	async function handleToggleGoalDone(goal: LearningGoal) {
		try {
			await useLearnerStore.getState().patchGoal(goal.goal_id, {
				status: goal.status === "completed" ? "active" : "completed",
			});
		} catch (err) {
			pushNotice({
				tone: "danger",
				title: err instanceof Error ? err.message : t("common.error"),
			});
			throw err;
		}
	}

	async function handleRebuild() {
		try {
			await useLearnerStore.getState().rebuild();
			pushNotice({
				tone: "success",
				title: t("profile.actions.rebuildDone"),
			});
		} catch (err) {
			pushNotice({
				tone: "danger",
				title: err instanceof Error ? err.message : t("common.error"),
			});
		}
	}

	async function handleRefresh() {
		await useLearnerStore.getState().load();
		pushNotice({
			tone: "neutral",
			title: t("profile.actions.refreshed"),
		});
	}

	const tabs: Array<{ id: LearnerTab; label: string; count?: number }> = [
		{ id: "overview", label: t("profile.tabs.overview") },
		{ id: "knowledge", label: t("profile.tabs.knowledge"), count: profile?.knowledge_states.length },
		{ id: "goals", label: t("profile.tabs.goals"), count: activeGoalsCount },
	];

	return (
		<div ref={scrollRef} className={WORKBENCH_PAGE_SCROLL_CLASS}>
			<div className={`@container ${WORKBENCH_PAGE_STICKY_CONTAINER_CLASS}`}>
				{/* Sticky topbar aligned pixel-for-pixel with SkillsPanel / PluginsPanel / JobsPanel */}
				<header className={WORKBENCH_PAGE_STICKY_TOPBAR_CLASS}>
					<div role="tablist" aria-label={t("profile.title")} className="flex items-center gap-6">
						{tabs.map((tab) => {
							const active = activeTab === tab.id;
							return (
								<Button
									key={tab.id}
									id={`learner-tab-${tab.id}`}
									variant="ghost"
									size="sm"
									role="tab"
									aria-selected={active}
									aria-controls={`learner-tabpanel-${tab.id}`}
									onClick={() => switchTab(tab.id)}
									className={cn(
										workbenchPageTabClass(active),
										"h-auto min-h-0 rounded-none border-0 px-0 enabled:hover:bg-transparent",
									)}
								>
									<span>{tab.label}</span>
									<WorkbenchPageTabCount count={tab.count} />
								</Button>
							);
						})}
					</div>

					<div className={WORKBENCH_PAGE_ACTIONS_CLASS}>
						<Button
							variant="secondary"
							size="sm"
							shape="pill"
							onClick={() => setShowRecordsDialog(true)}
						>
							<History size={14} aria-hidden="true" />
							<span>{t("profile.recentRecords")}</span>
							{records.length > 0 ? (
								<span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--inno-surface-muted)] px-1 text-xs leading-none tabular-nums text-[var(--inno-text-muted)]">
									{records.length}
								</span>
							) : null}
						</Button>

						<Button
							variant="primary"
							size="sm"
							shape="pill"
							onClick={() => setGoalDialogTarget({ mode: "new" })}
						>
							<Plus size={14} aria-hidden="true" />
							<span>{t("profile.goals.addNew")}</span>
						</Button>

						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<IconButton
									size="sm"
									shape="pill"
									aria-label={t("profile.goals.moreActions")}
									title={t("profile.goals.moreActions")}
								>
									<Ellipsis size={16} />
								</IconButton>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end">
								<DropdownMenuActionItem
									icon={<PencilLine size={14} aria-hidden="true" />}
									label={t("profile.bioEditor.dialogTitle")}
									onSelect={() => setBioScope(currentDirectionId)}
								/>
								<DropdownMenuActionItem
									icon={<SlidersHorizontal size={14} aria-hidden="true" />}
									label={t("profile.prefDialog.editAction")}
									onSelect={() => setPrefDialogOptions({ scopeId: currentDirectionId })}
								/>
								<DropdownMenuActionItem
									icon={<Shapes size={14} aria-hidden="true" />}
									label={t("profile.themePicker.switchAction")}
									onSelect={() => setShowThemePicker(true)}
								/>
								<DropdownMenuSeparator />
								<DropdownMenuActionItem
									icon={<RefreshCw size={14} aria-hidden="true" />}
									label={t("profile.refresh")}
									onSelect={() => void handleRefresh()}
								/>
								<DropdownMenuActionItem
									icon={
										<RotateCcw
											size={14}
											aria-hidden="true"
											className={state.isRebuilding ? "animate-spin" : undefined}
										/>
									}
									label={state.isRebuilding ? t("profile.actions.rebuilding") : t("profile.actions.rebuild")}
									disabled={state.isRebuilding}
									onSelect={() => void handleRebuild()}
								/>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
					<WorkbenchPageTopBarFade />
				</header>

				{state.isLoading && !profile ? <LearnerBodySkeleton /> : null}

				{state.error ? (
					<div className="rounded-xl bg-[var(--inno-danger-bg)] px-4 py-3 text-sm text-[var(--inno-danger)]">
						{state.error}
					</div>
				) : null}

				{profile ? (
					activeTab === "overview" ? (
						<div
							ref={tabRef}
							id="learner-tabpanel-overview"
							role="tabpanel"
							aria-labelledby="learner-tab-overview"
						>
							<OverviewView
								bio={bio}
								heroThemeId={resolvedHeroThemeId}
								isAutoHeroTheme={isAutoHeroTheme}
								directions={effectiveDirections}
								knowledge={profile.knowledge_states}
								reviewQueue={state.reviewQueue}
								misconceptions={profile.misconceptions}
								goals={profile.goals}
								preferences={profile.preferences}
								onOpenBioEditor={() => setBioScope("")}
								onOpenPreferences={(opts) => setPrefDialogOptions(opts ?? {})}
								onSelectDirection={(dir) => {
									setKnowledgeFilter("all");
									setKnowledgeScope(`dir:${dir.direction_id}`);
									switchTab("knowledge");
								}}
								onOpenThemePicker={() => setShowThemePicker(true)}
								onOpenConcept={handleOpenConcept}
								onLaunchConceptReview={requestConceptReview}
								onOpenMisconception={(item, conceptLabel) =>
									setActiveMisconception({ item, conceptLabel })
								}
								onToggleGoalDone={handleToggleGoalDone}
								onEditGoal={(g) => setGoalDialogTarget({ mode: "edit", goal: g })}
								onNewGoal={() => setGoalDialogTarget({ mode: "new" })}
								onNavigateKnowledge={(nextFilter = "all") => {
									setKnowledgeFilter(nextFilter);
									setKnowledgeScope(ALL_DOMAINS_VALUE);
									switchTab("knowledge");
								}}
								onNavigateGoals={(nextStatus = "all") => {
									setGoalFilter(nextStatus);
									switchTab("goals");
								}}
							/>
						</div>
					) : activeTab === "knowledge" ? (
						<div
							ref={tabRef}
							id="learner-tabpanel-knowledge"
							role="tabpanel"
							aria-labelledby="learner-tab-knowledge"
						>
							<KnowledgeListView
								knowledge={profile.knowledge_states}
								dynamicStates={state.dynamicStates}
								directions={effectiveDirections}
								filter={knowledgeFilter}
								onFilterChange={setKnowledgeFilter}
								selectedScope={knowledgeScope}
								onScopeChange={setKnowledgeScope}
								onEditDirection={setBioScope}
								onOpenConcept={handleOpenConcept}
								onLaunchReview={requestConceptReview}
							/>
						</div>
					) : (
						<div
							ref={tabRef}
							id="learner-tabpanel-goals"
							role="tabpanel"
							aria-labelledby="learner-tab-goals"
						>
							<GoalsTabView
								goals={profile.goals}
								filter={goalFilter}
								onFilterChange={setGoalFilter}
								onToggleDone={handleToggleGoalDone}
								onEditGoal={(g) => setGoalDialogTarget({ mode: "edit", goal: g })}
								onCreateNew={() => setGoalDialogTarget({ mode: "new" })}
							/>
						</div>
					)
				) : null}

				{/* Dialogs */}
				{bioScope !== null && profile ? (
					<BioEditorDialog
						initialScopeId={bioScope}
						bio={bio}
						rawRecordLines={rawRecordLines}
						directions={effectiveDirections}
						onSave={async (patch) => {
							await useLearnerStore.getState().patchProfile(patch);
							if (patch.directions && !patch.directions.some((dir) => dir.active && `dir:${dir.direction_id}` === knowledgeScope)
								&& knowledgeScope.startsWith("dir:")) {
								setKnowledgeScope(ALL_DOMAINS_VALUE);
							}
							pushNotice({ tone: "success", title: t("profile.bioEditor.savedNotice") });
						}}
						onClose={() => setBioScope(null)}
					/>
				) : null}

				{prefDialogOptions && profile ? (
					<PreferencesDialog
						preferences={profile.preferences}
						directions={effectiveDirections}
						initialScopeId={prefDialogOptions.scopeId}
						initialFocusKey={prefDialogOptions.focusKey}
						onSave={async (patch) => {
							await useLearnerStore.getState().patchProfile(patch);
							pushNotice({ tone: "success", title: t("profile.prefDialog.savedNotice") });
						}}
						onClose={() => setPrefDialogOptions(null)}
					/>
				) : null}

				{showThemePicker && profile ? (
					<ThemePickerDialog
						currentThemeId={resolvedHeroThemeId}
						isAutoMode={isAutoHeroTheme}
						activeThemeIds={activeThemePool}
						onSelect={(themeId) => {
							if (!themeId) {
								setPrevAutoTheme(resolvedHeroThemeId);
								setVisitRoll(Math.random());
							}
							void useLearnerStore.getState().patchHeroTheme(themeId);
						}}
						onClose={() => setShowThemePicker(false)}
					/>
				) : null}

				{activeConcept && profile ? (
					<ConceptDetailDialog
						concept={activeConcept}
						allKnowledge={profile.knowledge_states}
						dynamicStates={state.dynamicStates}
						trail={conceptTrail}
						onDrillConcept={handleDrillConcept}
						onBackTrail={handleBackTrail}
						onLaunchReview={requestConceptReview}
						onClose={() => {
							setActiveConceptId(null);
							setConceptTrail([]);
						}}
					/>
				) : null}

				{activeMisconception ? (
					<MisconceptionDetailDialog
						item={activeMisconception.item}
						conceptLabel={activeMisconception.conceptLabel}
						onLaunchRepair={requestMisconceptionRepair}
						onClose={() => setActiveMisconception(null)}
					/>
				) : null}

				{goalDialogTarget ? (
					<NewGoalDialog
						initialGoal={goalDialogTarget.mode === "edit" ? goalDialogTarget.goal : undefined}
						onClose={() => setGoalDialogTarget(null)}
						onSubmit={async (input) => {
							if (goalDialogTarget.mode === "edit") {
								await useLearnerStore.getState().patchGoal(goalDialogTarget.goal.goal_id, input);
							} else {
								await useLearnerStore.getState().addGoal(input);
							}
						}}
						onDelete={
							goalDialogTarget.mode === "edit"
								? async (goalId) => {
									await useLearnerStore.getState().deleteGoal(goalId);
								}
								: undefined
						}
					/>
				) : null}

				{showRecordsDialog ? (
					<RecentRecordsDialog
						records={records}
						onClose={() => setShowRecordsDialog(false)}
					/>
				) : null}

				{launchTarget ? (
					<LaunchWorkspaceDialog
						target={launchTarget}
						onClose={() => setLaunchTarget(null)}
						onConfirm={async (workspaceId) => {
							await launchLearnerPromptInWorkspace(launchTarget.prompt, workspaceId);
						}}
					/>
				) : null}
			</div>
		</div>
	);
}
