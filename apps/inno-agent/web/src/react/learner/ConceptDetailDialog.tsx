import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	ArrowLeft,
	BookOpen,
	Check,
	ChevronRight,
	Clock3,
	PencilLine,
	Play,
	Target,
	X,
} from "lucide-react";
import { getConceptEvidence, getConceptPrerequisites } from "../../api/learner.js";
import { useLearnerStore } from "../../stores/learner-store.js";
import type {
	ConceptEvidenceTimelineEntry,
	DerivedKnowledgeStateView,
	KnowledgeState,
	PrerequisiteEdgeView,
} from "../../types/learner.js";
import {
	Button,
	ConfirmCard,
	Dialog,
	IconButton,
	PromptButton,
	pushNotice,
	Spinner,
	Textarea,
} from "../ui/index.js";
import { ConceptTile } from "./ConceptTile.js";
import { resolveConceptVisual } from "./learner-themes.js";
import {
	closestMasteryTier,
	formatDate,
	formatDomainLabel,
	isReviewDue,
	MASTERY_LEVELS,
	stateLabelTone,
	toneBadgeClass,
	type MasteryTier,
} from "./profile-utils.js";

export function ConceptDetailDialog({
	concept,
	allKnowledge,
	dynamicStates,
	trail,
	onDrillConcept,
	onBackTrail,
	onLaunchReview,
	onClose,
}: {
	concept: KnowledgeState;
	allKnowledge: KnowledgeState[];
	dynamicStates?: Record<string, DerivedKnowledgeStateView>;
	trail: string[];
	onDrillConcept: (nextConcept: KnowledgeState) => void;
	onBackTrail: () => void;
	onLaunchReview: (concept: KnowledgeState) => void;
	onClose: () => void;
}) {
	const { t, i18n } = useTranslation();
	const uid = useId().replace(/:/g, "");
	const [editingNotes, setEditingNotes] = useState(false);
	const [savingTier, setSavingTier] = useState<MasteryTier | null>(null);
	const [diagnosis, setDiagnosis] = useState(concept.diagnosis);
	const [nextActions, setNextActions] = useState(concept.next_actions.join("\n"));
	const [savingNotes, setSavingNotes] = useState(false);
	const [confirmDiscardNotes, setConfirmDiscardNotes] = useState(false);

	const [evidence, setEvidence] = useState<ConceptEvidenceTimelineEntry[] | null>(null);
	const [prereqs, setPrereqs] = useState<PrerequisiteEdgeView[]>([]);
	const [loadingMeta, setLoadingMeta] = useState(true);

	const derived = dynamicStates?.[concept.concept_id];
	const stateLabel = derived?.state_label ?? concept.state_label;
	const dueAt = derived?.next_review_at ?? concept.review_due_at;
	const due = stateLabel === "review_due" || isReviewDue(dueAt);
	const domainLabel = concept.domain ? formatDomainLabel(concept.domain, i18n.language) : "";
	const visual = useMemo(() => resolveConceptVisual(concept), [concept]);

	const currentTier = closestMasteryTier(concept.mastery);
	const displayedTier = savingTier ?? currentTier;
	const displayedPct = savingTier
		? Math.round((MASTERY_LEVELS.find((l) => l.id === savingTier)?.value ?? concept.mastery) * 100)
		: Math.round(concept.mastery * 100);

	const backConcept = useMemo(() => {
		const prevId = trail.at(-1);
		if (!prevId) return null;
		return allKnowledge.find((k) => k.concept_id === prevId) ?? null;
	}, [allKnowledge, trail]);

	const knowledgeById = useMemo(
		() => new Map(allKnowledge.map((k) => [k.concept_id, k])),
		[allKnowledge],
	);

	useEffect(() => {
		setEditingNotes(false);
		setSavingTier(null);
		setConfirmDiscardNotes(false);
		setDiagnosis(concept.diagnosis);
		setNextActions(concept.next_actions.join("\n"));
	}, [concept.concept_id, concept.mastery, concept.diagnosis, concept.next_actions]);

	useEffect(() => {
		let cancelled = false;
		setLoadingMeta(true);
		Promise.allSettled([
			getConceptEvidence(concept.concept_id, 8),
			getConceptPrerequisites(concept.concept_id),
		]).then(([evdRes, preRes]) => {
			if (cancelled) return;
			if (evdRes.status === "fulfilled" && Array.isArray(evdRes.value?.items)) {
				setEvidence(evdRes.value.items);
			} else {
				setEvidence([]);
			}
			if (preRes.status === "fulfilled" && Array.isArray(preRes.value?.edges)) {
				setPrereqs(preRes.value.edges);
			} else {
				setPrereqs([]);
			}
			setLoadingMeta(false);
		});
		return () => {
			cancelled = true;
		};
	}, [concept.concept_id, concept.mastery, concept.evidence_ids.length]);

	const isNotesDirty =
		editingNotes
		&& (diagnosis.trim() !== concept.diagnosis.trim()
			|| nextActions.trim() !== concept.next_actions.join("\n").trim());

	function cancelEditNotes() {
		setEditingNotes(false);
		setConfirmDiscardNotes(false);
		setDiagnosis(concept.diagnosis);
		setNextActions(concept.next_actions.join("\n"));
	}

	function handleRequestClose() {
		if (savingNotes) return;
		if (isNotesDirty) {
			setConfirmDiscardNotes(true);
			return;
		}
		onClose();
	}

	async function handleSelectTier(tier: MasteryTier) {
		if (savingTier || tier === currentTier) return;
		const target = MASTERY_LEVELS.find((l) => l.id === tier);
		if (!target) return;
		setSavingTier(tier);
		try {
			await useLearnerStore.getState().patchKnowledge(concept.concept_id, { mastery: target.value });
			pushNotice({
				tone: "success",
				title: t("profile.knowledge.masteryUpdated", {
					level: t(`profile.knowledge.levels.${tier}`),
				}),
			});
		} finally {
			setSavingTier(null);
		}
	}

	async function handleCommitNotes() {
		setSavingNotes(true);
		try {
			await useLearnerStore.getState().patchKnowledge(concept.concept_id, {
				diagnosis: diagnosis.trim(),
				next_actions: nextActions
					.split("\n")
					.map((line) => line.trim())
					.filter(Boolean),
			});
			setEditingNotes(false);
			setConfirmDiscardNotes(false);
		} finally {
			setSavingNotes(false);
		}
	}

	const blurId = `cd-blur-${uid}`;
	const sunId = `cd-sun-${uid}`;
	const pearlId = `cd-pearl-${uid}`;
	const visitedIds = new Set([...trail, concept.concept_id]);

	return (
		<>
		<Dialog
			label={`${concept.concept_name} · ${t("profile.knowledge.detailTitle")}`}
			onClose={handleRequestClose}
			className="m-auto flex max-h-[min(90vh,740px)] w-[min(576px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			{/* Hero Banner (kept outside the scroll container so scrollbar-gutter never leaves a blank right strip) */}
			<section
				className="relative isolate shrink-0 overflow-hidden px-7 pb-6 pt-5"
				style={{
					background:
						"linear-gradient(125deg, color-mix(in srgb, var(--inno-accent) 9%, var(--inno-surface)) 0%, color-mix(in srgb, var(--inno-surface-muted) 65%, var(--inno-surface)) 54%, color-mix(in srgb, var(--inno-brand-2) 10%, var(--inno-surface)) 100%)",
				}}
			>
					<div className="flex items-center justify-between gap-3">
						{backConcept && !editingNotes ? (
							<Button
								variant="ghost"
								size="xs"
								shape="pill"
								onClick={onBackTrail}
								className="-ml-2 text-inno-caption text-[var(--inno-text-muted)]"
							>
								<ArrowLeft size={15} aria-hidden="true" />
								<span className="max-w-[260px] truncate">{backConcept.concept_name}</span>
							</Button>
						) : (
							<span className="inline-flex items-center gap-1.5 text-inno-caption leading-5 text-[var(--inno-text-subtle)]">
								<BookOpen size={15} aria-hidden="true" />
								<span>{domainLabel || t("profile.knowledge.domain")}</span>
							</span>
						)}
						<IconButton
							aria-label={t("common.close")}
							title={t("common.close")}
							size="xs"
							shape="pill"
							onClick={handleRequestClose}
						>
							<X size={16} />
						</IconButton>
					</div>

					{/* Decorative orbital backdrop + 3D ConceptTile */}
					<div
						aria-hidden="true"
						className="pointer-events-none absolute bottom-1.5 right-10 -z-[1] hidden h-[116px] w-[200px] place-items-center sm:grid"
					>
						<svg viewBox="-6 -4 222 136" className="absolute inset-0 h-full w-full overflow-visible">
							<defs>
								<radialGradient id={blurId}>
									<stop stopColor="var(--inno-accent)" stopOpacity=".24" />
									<stop offset="1" stopColor="var(--inno-accent)" stopOpacity="0" />
								</radialGradient>
								<linearGradient id={sunId} x2=".55" y2="1">
									<stop stopColor="#fff19c" />
									<stop offset=".48" stopColor="#ffca4e" />
									<stop offset="1" stopColor="#ff8034" />
								</linearGradient>
								<radialGradient id={pearlId} cx=".31" cy=".18" r=".77">
									<stop stopColor="#fff" />
									<stop offset=".46" stopColor="#9ae4ff" />
									<stop offset="1" stopColor="#5579ff" />
								</radialGradient>
							</defs>
							<ellipse cx="105" cy="112" rx="70" ry="12" fill={`url(#${blurId})`} />
							<g transform="rotate(-18 105 66)" opacity=".6">
								<ellipse
									cx="105"
									cy="66"
									rx="92"
									ry="27"
									stroke="var(--inno-accent)"
									strokeOpacity=".42"
									strokeDasharray="3 4"
									fill="none"
								/>
								<ellipse
									cx="105"
									cy="66"
									rx="82"
									ry="20"
									stroke="var(--inno-border-strong)"
									strokeOpacity=".65"
									fill="none"
								/>
							</g>
							<path
								d="M38 25 Q39 35 48 36 Q39 37 38 47 Q37 37 28 36 Q37 35 38 25"
								fill={`url(#${sunId})`}
							/>
							<path
								d="M168 70 Q168.7 77 175 77.7 Q168.7 78.4 168 85.4 Q167.3 78.4 161 77.7 Q167.3 77 168 70"
								fill="#9e86ff"
							/>
							<circle cx="34" cy="92" r="4.5" fill={`url(#${pearlId})`} />
							<circle cx="163" cy="24" r="6" fill={`url(#${pearlId})`} />
						</svg>
						<ConceptTile icon={visual.Icon} hue={visual.theme.hue} size="lg" />
					</div>

					<h2 className="mt-2.5 max-w-full break-words text-xl font-semibold text-[var(--inno-text)] sm:max-w-[65%]">
						{concept.concept_name}
					</h2>

					{/* Direct 1-click Mastery Bar + 4-step Tier Selector (zero extra expand/save steps).
					    Keep integer px line-heights and an even bar height so dialog entrance compositing
					    never introduces a 0.5px subpixel snap when the modal animation finishes. */}
					<div className="mt-3 max-w-full space-y-2.5 sm:max-w-[65%]">
						<div className="flex items-center gap-2.5 text-inno-caption leading-5 text-[var(--inno-text-muted)]">
							<span className="h-2 w-[112px] overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--inno-text)_12%,transparent)]">
								<span
									className="block h-full rounded-full transition-[width] duration-[var(--inno-dur-modal)]"
									style={{
										width: `${Math.max(displayedPct, 4)}%`,
										background: "linear-gradient(90deg, var(--inno-brand-1), var(--inno-accent), var(--inno-brand-2))",
									}}
								/>
							</span>
							<span className="font-semibold tabular-nums text-[var(--inno-accent)]">
								{displayedPct}%
							</span>
							{savingTier ? <Spinner size={12} /> : null}
						</div>

						<div
							role="radiogroup"
							aria-label={t("profile.knowledge.selfAssess")}
							className="flex flex-wrap items-center gap-1"
						>
							{MASTERY_LEVELS.map((lv) => {
								const active = displayedTier === lv.id;
								return (
									<Button
										key={lv.id}
										variant="ghost"
										size="compact"
										shape="pill"
										role="radio"
										aria-checked={active}
										disabled={Boolean(savingTier)}
										onClick={() => void handleSelectTier(lv.id)}
										className={`h-6 px-2.5 text-xs leading-4 ${
											active
												? "bg-[var(--inno-surface)] font-medium text-[var(--inno-accent)] shadow-2xs enabled:hover:bg-[var(--inno-surface)] enabled:hover:text-[var(--inno-accent)]"
												: "text-[var(--inno-text-muted)] enabled:hover:bg-[var(--inno-surface)]/70"
										}`}
									>
										{t(`profile.knowledge.levels.${lv.id}`)}
									</Button>
								);
							})}
						</div>
					</div>
				</section>

			{/* Article Body */}
			<div className="inno-stable-scroll min-h-0 flex-1 overflow-y-auto">
				<div className="space-y-6 px-7 py-5">
					{/* Review Focus: Diagnosis + Next Practice Card */}
					<section className="space-y-3">
						<div className="flex items-center justify-between gap-2">
							<div className="flex flex-wrap items-center gap-2">
								<h3 className="text-sm font-semibold text-[var(--inno-text)]">
									{t("profile.knowledge.reviewFocus")}
								</h3>
								{stateLabel ? (
									<span
										className={`inline-flex rounded-md px-2 py-0.5 text-xs font-medium ${toneBadgeClass(stateLabelTone(stateLabel))}`}
									>
										{t(`profile.stateLabels.${stateLabel}`, { defaultValue: stateLabel })}
									</span>
								) : due ? (
									<span
										className={`inline-flex rounded-md px-2 py-0.5 text-xs font-medium ${toneBadgeClass("warning")}`}
									>
										{t("profile.knowledge.dueNow")}
									</span>
								) : null}
							</div>
							{!editingNotes ? (
								<Button
									variant="ghost"
									size="xs"
									shape="pill"
									onClick={() => setEditingNotes(true)}
								>
									<PencilLine size={13} aria-hidden="true" />
									<span>{t("common.edit")}</span>
								</Button>
							) : null}
						</div>

						{editingNotes ? (
							<div className="space-y-3 border-b border-[var(--inno-border)] pb-5">
								<label className="block space-y-1.5">
									<span className="text-xs font-medium text-[var(--inno-text-muted)]">
										{t("profile.knowledge.diagnosis")}
									</span>
									<Textarea
										rows={3}
										placeholder={t("profile.knowledge.diagnosisPlaceholder")}
										value={diagnosis}
										onChange={(e) => setDiagnosis(e.target.value)}
									/>
								</label>
								<label className="block space-y-1.5">
									<span className="text-xs font-medium text-[var(--inno-text-muted)]">
										{t("profile.knowledge.nextActions")}
									</span>
									<Textarea
										rows={3}
										placeholder={t("profile.knowledge.nextActionsPlaceholder")}
										value={nextActions}
										onChange={(e) => setNextActions(e.target.value)}
									/>
								</label>
								<div className="flex items-center justify-end gap-2">
									<Button variant="secondary" size="xs" shape="pill" onClick={cancelEditNotes} disabled={savingNotes}>
										{t("common.cancel")}
									</Button>
									<Button
										variant="primary"
										size="xs"
										shape="pill"
										disabled={savingNotes}
										onClick={() => void handleCommitNotes()}
									>
										{savingNotes ? <Spinner size={12} /> : <Check size={13} aria-hidden="true" />}
										<span>{t("common.save")}</span>
									</Button>
								</div>
							</div>
						) : (
							<>
								<p className="whitespace-pre-line text-sm leading-relaxed text-[var(--inno-text-muted)]">
									{concept.diagnosis || t("profile.knowledge.noDiagnosis")}
								</p>

								<div
									className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--inno-border)] px-4 py-3.5"
									style={{
										background:
											"linear-gradient(112deg, var(--inno-surface-muted), color-mix(in srgb, var(--inno-accent-soft) 55%, var(--inno-surface)))",
									}}
								>
									<div className="min-w-0 flex-1 space-y-1">
										<div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--inno-accent)]">
											<Target size={14} aria-hidden="true" />
											<span>{t("profile.knowledge.nextPractice")}</span>
										</div>
										<p className="whitespace-pre-line text-inno-caption leading-relaxed text-[var(--inno-text)]">
											{concept.next_actions.length > 0
												? concept.next_actions.join("\n")
												: t("profile.knowledge.defaultPracticeHint")}
										</p>
									</div>
									<Button
										variant="primary"
										size="sm"
										shape="pill"
										disabled={editingNotes}
										onClick={() => onLaunchReview(concept)}
										className="shrink-0"
									>
										<Play size={13} className="fill-current" aria-hidden="true" />
										<span>{t("profile.actions.startReview")}</span>
									</Button>
								</div>
							</>
						)}
					</section>

					{/* Simplified Learning Evidence Timeline (hides raw weights / stability metrics per product decision) */}
					<section className="space-y-2.5" data-learner-section="evidence-timeline">
						<h3 className="text-sm font-semibold text-[var(--inno-text)]">
							{t("profile.knowledge.trajectoryTitle")}
						</h3>
						{loadingMeta && evidence === null ? (
							<div
								style={
									concept.evidence_ids.length > 0
										? { minHeight: `${Math.min(concept.evidence_ids.length, 8) * 58}px` }
										: undefined
								}
							>
								<p className="text-xs text-[var(--inno-text-subtle)]">
									{t("profile.knowledge.evidenceLoading")}
								</p>
							</div>
						) : !evidence || evidence.length === 0 ? (
							<p className="text-xs text-[var(--inno-text-subtle)]">
								{t("profile.knowledge.evidenceEmpty")}
							</p>
						) : (
							<ol className="space-y-0">
								{evidence.map((entry, idx) => {
									const passed = entry.result === "correct";
									const isLast = idx === evidence.length - 1;
									const kindLabel = t(`profile.knowledge.evidenceKinds.${entry.kind}`, {
										defaultValue: entry.kind,
									});
									const resultLabel = t(`profile.knowledge.evidenceResults.${entry.result}`, {
										defaultValue: entry.result,
									});
									return (
										<li key={entry.evidence_id} className="relative flex items-start gap-3 py-2">
											{!isLast ? (
												<span
													aria-hidden="true"
													className="absolute bottom-[-2px] left-[11px] top-[34px] border-l border-dashed border-[var(--inno-border-strong)]"
												/>
											) : null}
											<span
												aria-hidden="true"
												className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${
													passed
														? "bg-[color-mix(in_srgb,var(--inno-success)_14%,var(--inno-surface))] text-[var(--inno-success)]"
														: "bg-[color-mix(in_srgb,var(--inno-warning)_14%,var(--inno-surface))] text-[var(--inno-warning)]"
												}`}
											>
												{passed ? <Check size={13} strokeWidth={2.5} /> : <Clock3 size={13} />}
											</span>
											<div className="min-w-0 flex-1">
												<div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
													<span className="text-sm font-medium text-[var(--inno-text)]">
														{resultLabel}
													</span>
													<time
														dateTime={entry.occurred_at}
														className="text-xs tabular-nums text-[var(--inno-text-subtle)]"
													>
														{formatDate(entry.occurred_at)}
													</time>
												</div>
												<p className="mt-0.5 text-inno-caption text-[var(--inno-text-subtle)]">
													{kindLabel}
													{entry.hint_level > 0
														? ` · ${t("profile.knowledge.hintLevel", { level: entry.hint_level })}`
														: ""}
												</p>
											</div>
										</li>
									);
								})}
							</ol>
						)}
					</section>

					{/* Multiple Prerequisites with cycle-safe drilldown */}
					{prereqs.length > 0 ? (
						<section className="space-y-2.5 border-t border-[var(--inno-border)] pt-4">
							<h3 className="text-sm font-semibold text-[var(--inno-text)]">
								{t("profile.knowledge.prerequisitesTitle")}
							</h3>
							<div className="space-y-1">
								{prereqs.map((edge) => {
									const linked = knowledgeById.get(edge.prerequisite_concept_id);
									const canDrill = Boolean(linked && !visitedIds.has(linked.concept_id) && !editingNotes);
									const label = linked?.concept_name ?? formatDomainLabel(edge.prerequisite_concept_id, i18n.language);
									const linkedVisual = resolveConceptVisual({
										concept_name: label,
										domain: linked?.domain,
										concept_id: edge.prerequisite_concept_id,
									});
									const pct = linked ? Math.round(linked.mastery * 100) : null;
									const tierLabel = linked ? t(`profile.knowledge.levels.${closestMasteryTier(linked.mastery)}`) : null;
									return (
										<Button
											key={`${edge.prerequisite_concept_id}-${edge.scope ?? "all"}`}
											variant="ghost"
											size="sm"
											disabled={!canDrill}
											title={edge.rationale || undefined}
											onClick={() => {
												if (linked && canDrill) onDrillConcept(linked);
											}}
											className="h-auto w-full justify-start gap-2.5 rounded-xl px-2 py-2 text-left"
										>
											<ConceptTile icon={linkedVisual.Icon} hue={linkedVisual.theme.hue} size="sm" />
											<span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--inno-text)]">
												{label}
											</span>
											{pct !== null && tierLabel ? (
												<span className="shrink-0 text-xs tabular-nums text-[var(--inno-text-subtle)]">
													{pct}% · {tierLabel}
												</span>
											) : null}
											{canDrill ? (
												<ChevronRight size={15} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
											) : null}
										</Button>
									);
								})}
							</div>
						</section>
					) : null}
				</div>
			</div>
		</Dialog>

		{confirmDiscardNotes ? (
			<Dialog
				role="alertdialog"
				label={t("profile.bioEditor.discardConfirm")}
				className="inno-prompt-dialog"
				onClose={() => {
					if (!savingNotes) setConfirmDiscardNotes(false);
				}}
			>
				<ConfirmCard
					className="w-[min(420px,88vw)]"
					title={t("profile.bioEditor.discardConfirm")}
					description={t("profile.bioEditor.discardDesc")}
					actions={
						<>
							<PromptButton
								variant="ghost-danger"
								className="mr-auto"
								disabled={savingNotes}
								onClick={onClose}
							>
								{t("profile.bioEditor.discard")}
							</PromptButton>
							<PromptButton
								variant="secondary"
								disabled={savingNotes}
								onClick={() => setConfirmDiscardNotes(false)}
							>
								{t("profile.bioEditor.keepEditing")}
							</PromptButton>
							<PromptButton
								variant="primary"
								disabled={savingNotes}
								onClick={async () => {
									await handleCommitNotes();
									onClose();
								}}
							>
								{savingNotes ? <Spinner size={13} /> : null}
								<span>{t("profile.bioEditor.saveAndClose")}</span>
							</PromptButton>
						</>
					}
				/>
			</Dialog>
		) : null}
		</>
	);
}
