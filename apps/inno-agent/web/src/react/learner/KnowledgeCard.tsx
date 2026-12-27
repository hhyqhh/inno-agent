import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Check, Pencil, Search, X } from "lucide-react";
import { useLearnerStore } from "../../stores/learner-store.js";
import type { DerivedKnowledgeStateView, KnowledgeState } from "../../types/learner.js";
import { Button, Input, Spinner, Textarea, Tooltip } from "../ui/index.js";
import { ConceptEvidenceSection } from "./ConceptEvidenceSection.js";
import { startConceptReviewInChat } from "./learner-chat-actions.js";
import {
	closestMasteryTier,
	formatDate,
	formatDomainLabel,
	isReviewDue,
	MASTERY_LEVELS,
	masteryBarColor,
	stateLabelTone,
	toneBadgeClass,
	type MasteryTier,
} from "./profile-utils.js";

type KnowledgeFilter = "all" | "due" | "weak";

/**
 * Master-Detail knowledge explorer:
 * 1. Top compact domain strip (no outer mega-card, no redundant donut chart)
 * 2. Left 5-col concept index with aligned metrics + right 7-col live detail
 *    canvas featuring a 4-step Mastery Stepper (replacing SegmentedControl and
 *    accordion expanders completely).
 */
export function KnowledgeCard({
	knowledge,
	dynamicStates,
	selectedDomain,
	onSelectDomain,
	expandedId,
	onToggleExpand,
}: {
	knowledge: KnowledgeState[];
	dynamicStates?: Record<string, DerivedKnowledgeStateView>;
	selectedDomain: string | null;
	onSelectDomain: (domain: string | null) => void;
	expandedId: string | null;
	onToggleExpand: (id: string) => void;
}) {
	const { t, i18n } = useTranslation();
	const [filter, setFilter] = useState<KnowledgeFilter>("all");
	const [query, setQuery] = useState("");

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
			.map(([domain, v]) => ({
				domain,
				label: formatDomainLabel(domain, i18n.language),
				avg: v.sum / v.count,
				count: v.count,
			}))
			.sort((a, b) => b.avg - a.avg);
	}, [knowledge, i18n.language]);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return knowledge
			.filter((k) => {
				const domain = k.domain?.trim() || k.concept_id;
				const domainLabel = formatDomainLabel(domain, i18n.language).toLowerCase();
				if (selectedDomain && domain !== selectedDomain) return false;
				if (
					q &&
					!k.concept_name.toLowerCase().includes(q) &&
					!domain.toLowerCase().includes(q) &&
					!domainLabel.includes(q)
				) {
					return false;
				}
				if (filter === "due") return isReviewDue(k.review_due_at);
				if (filter === "weak") return k.mastery < 0.5;
				return true;
			})
			.sort((a, b) => {
				const dueDiff = Number(isReviewDue(b.review_due_at)) - Number(isReviewDue(a.review_due_at));
				if (dueDiff !== 0) return dueDiff;
				return b.mastery - a.mastery;
			});
	}, [knowledge, selectedDomain, query, filter, i18n.language]);

	const activeConcept = useMemo(() => {
		if (filtered.length === 0) return null;
		if (expandedId) {
			const matched = filtered.find((k) => k.concept_id === expandedId);
			if (matched) return matched;
		}
		return filtered[0];
	}, [filtered, expandedId]);

	const dueCount = useMemo(
		() => knowledge.filter((k) => isReviewDue(k.review_due_at)).length,
		[knowledge],
	);
	const weakCount = useMemo(
		() => knowledge.filter((k) => k.mastery < 0.5).length,
		[knowledge],
	);

	if (knowledge.length === 0) {
		return (
			<section
				data-learner-section="knowledge"
				className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--inno-border)] bg-[var(--inno-surface)] px-6 py-12 text-center"
			>
				<p className="text-sm font-medium text-[var(--inno-text)]">{t("profile.knowledge.empty")}</p>
				<p className="max-w-sm text-xs text-[var(--inno-text-subtle)]">
					{t("profile.overview.noDomainData")}
				</p>
			</section>
		);
	}

	return (
		<section data-learner-section="knowledge" className="space-y-4">
			{/* Domain pill strip — crisp horizontal overview + filter */}
			{domains.length > 0 ? (
				<div className="space-y-2">
					<div className="flex items-center justify-between gap-2">
						<span className="text-xs font-medium tracking-wide text-[var(--inno-text-subtle)]">
							{t("profile.overview.byDomain")}
						</span>
						{selectedDomain ? (
							<button
								type="button"
								onClick={() => onSelectDomain(null)}
								className="inline-flex items-center gap-1 text-xs font-medium text-[var(--inno-accent)] hover:underline"
							>
								<span>{t("profile.overview.viewAll")}</span>
								<X size={12} aria-hidden="true" />
							</button>
						) : null}
					</div>
					<div className="flex flex-wrap gap-2">
						{domains.map((d) => {
							const pct = Math.round(d.avg * 100);
							const active = selectedDomain === d.domain;
							const barColor = masteryBarColor(d.avg);
							return (
								<Tooltip
									key={d.domain}
									label={d.label}
									description={d.domain !== d.label ? `${d.domain} · ${d.count} 个概念` : `${d.count} 个概念`}
								>
									<button
										type="button"
										aria-pressed={active}
										onClick={() => onSelectDomain(active ? null : d.domain)}
										className={`group relative overflow-hidden rounded-xl border px-3.5 py-2 text-left transition-all ${
											active
												? "border-[var(--inno-accent)] bg-[var(--inno-accent-soft)] shadow-xs"
												: "border-[var(--inno-border)] bg-[var(--inno-surface)] hover:border-[var(--inno-border-strong)] hover:bg-[var(--inno-surface-raised)]"
										}`}
									>
										<div className="flex items-baseline gap-2.5">
											<span
												className={`text-xs font-medium ${
													active ? "text-[var(--inno-accent)]" : "text-[var(--inno-text)]"
												}`}
											>
												{d.label}
											</span>
											<span className="text-xs font-semibold tabular-nums text-[var(--inno-text-muted)]">
												{pct}%
											</span>
										</div>
										<div className="mt-1.5 h-1 w-full min-w-[84px] overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--inno-text)_8%,transparent)]">
											<div
												className="h-full rounded-full transition-all"
												style={{ width: `${Math.max(pct, 6)}%`, background: barColor }}
											/>
										</div>
									</button>
								</Tooltip>
							);
						})}
					</div>
				</div>
			) : null}

			{/* Unified Split-Pane Workbench: fixed desktop height prevents layout jump when filtering or switching concepts */}
			<div className="grid grid-cols-1 overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] lg:h-[460px] lg:grid-cols-12">
				{/* Left 5-col: Concept index */}
				<div className="flex min-h-0 flex-col border-b border-[var(--inno-border)] lg:col-span-5 lg:border-b-0 lg:border-r">
					<div className="shrink-0 space-y-2.5 border-b border-[var(--inno-border)] p-3.5">
						<div className="relative">
							<Search
								size={14}
								className="inno-ui-input-leading-adornment pointer-events-none absolute left-2 top-1/2 z-[1] -translate-y-1/2 text-inno-text-subtle"
							/>
							<Input
								size="sm"
								hasLeadingAdornment
								placeholder={t("profile.knowledge.searchPlaceholder") ?? ""}
								value={query}
								onChange={(e) => setQuery(e.target.value)}
							/>
						</div>
						<div role="group" aria-label={t("profile.sections.knowledge")} className="flex flex-wrap items-center gap-1">
							{(
								[
									{ value: "all", label: t("profile.knowledge.filterAll"), count: knowledge.length },
									{ value: "due", label: t("profile.knowledge.filterDue"), count: dueCount },
									{ value: "weak", label: t("profile.knowledge.filterWeak"), count: weakCount },
								] as const
							).map((opt) => {
								const active = filter === opt.value;
								return (
									<Button
										key={opt.value}
										variant={active ? "secondary" : "ghost"}
										size="xs"
										shape="pill"
										aria-pressed={active}
										onClick={() => setFilter(opt.value)}
										className={`gap-1 ${
											active
												? "text-[var(--inno-text)]"
												: "text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
										}`}
									>
										<span>{opt.label}</span>
										<span className="tabular-nums text-[var(--inno-text-subtle)]">{opt.count}</span>
									</Button>
								);
							})}
						</div>
					</div>

					{filtered.length === 0 ? (
						<p className="px-4 py-10 text-center text-xs text-[var(--inno-text-subtle)]">
							{t("profile.knowledge.emptyFiltered")}
						</p>
					) : (
						<div className="inno-stable-scroll min-h-0 flex-1 divide-y divide-[var(--inno-border)]/70 overflow-y-auto">
							{filtered.map((item) => {
								const selected = activeConcept?.concept_id === item.concept_id;
								const derived = dynamicStates?.[item.concept_id];
								const stateLabel = derived?.state_label ?? item.state_label;
								const pct = Math.round(item.mastery * 100);
								const due = stateLabel === "review_due" || isReviewDue(derived?.next_review_at ?? item.review_due_at);
								const domainLabel = item.domain ? formatDomainLabel(item.domain, i18n.language) : "";
								return (
									<button
										key={item.concept_id}
										type="button"
										data-concept-id={item.concept_id}
										aria-current={selected ? "true" : undefined}
										onClick={() => onToggleExpand(item.concept_id)}
										className={`flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--inno-accent)] ${
											selected
												? "bg-[var(--inno-accent-soft)]/55"
												: "hover:bg-[var(--inno-surface-muted)]/60"
										}`}
									>
										<div className="min-w-0 flex-1 space-y-1">
											<div className="flex items-center gap-2">
												<span
													className="truncate text-sm font-medium text-[var(--inno-text)]"
												>
													{item.concept_name}
												</span>
												{stateLabel ? (
													<span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${toneBadgeClass(stateLabelTone(stateLabel))}`}>
														{t(`profile.stateLabels.${stateLabel}`, { defaultValue: stateLabel })}
													</span>
												) : null}
											</div>
											<div className="flex items-center gap-2 text-xs text-[var(--inno-text-subtle)]">
												{domainLabel ? <span className="truncate">{domainLabel}</span> : null}
												{due && stateLabel !== "review_due" ? (
													<>
														{domainLabel ? <span>·</span> : null}
														<span className="shrink-0 font-medium text-[var(--inno-warning)]">
															{t("profile.knowledge.dueNow")}
														</span>
													</>
												) : null}
											</div>
										</div>

										<div className="flex shrink-0 flex-col items-end gap-1">
											<span className="text-xs font-semibold tabular-nums text-[var(--inno-text)]">
												{pct}%
											</span>
											<div className="h-1.5 w-14 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--inno-text)_8%,transparent)]">
												<div
													className="h-full rounded-full transition-all"
													style={{ width: `${Math.max(pct, 6)}%`, background: masteryBarColor(item.mastery) }}
												/>
											</div>
										</div>
									</button>
								);
							})}
						</div>
					)}
				</div>

				{/* Right 7-col: Concept insight canvas */}
				<div className="flex min-h-0 flex-col lg:col-span-7">
					{activeConcept ? (
						<ConceptDetailCanvas
							item={activeConcept}
							derived={dynamicStates?.[activeConcept.concept_id]}
						/>
					) : (
						<div className="flex flex-1 items-center justify-center p-8 text-center text-xs text-[var(--inno-text-subtle)]">
							{t("profile.knowledge.emptyFiltered")}
						</div>
					)}
				</div>
			</div>
		</section>
	);
}

function ConceptDetailCanvas({
	item,
	derived,
}: {
	item: KnowledgeState;
	derived?: DerivedKnowledgeStateView;
}) {
	const { t, i18n } = useTranslation();
	const [editingNotes, setEditingNotes] = useState(false);
	const [diagnosis, setDiagnosis] = useState(item.diagnosis);
	const [nextActions, setNextActions] = useState(item.next_actions.join("\n"));
	const [saving, setSaving] = useState(false);
	const [launching, setLaunching] = useState(false);

	useEffect(() => {
		setEditingNotes(false);
		setDiagnosis(item.diagnosis);
		setNextActions(item.next_actions.join("\n"));
	}, [item.concept_id, item.diagnosis, item.next_actions]);

	const stateLabel = derived?.state_label ?? item.state_label;
	const dueAt = derived?.next_review_at ?? item.review_due_at;
	const pct = Math.round(item.mastery * 100);
	const due = stateLabel === "review_due" || isReviewDue(dueAt);
	const curTier = closestMasteryTier(item.mastery);
	const curTierIndex = Math.max(
		0,
		MASTERY_LEVELS.findIndex((lv) => lv.id === curTier),
	);
	const domainLabel = item.domain ? formatDomainLabel(item.domain, i18n.language) : "";
	const barColor = masteryBarColor(item.mastery);

	async function handleSelectTier(tier: MasteryTier) {
		const target = MASTERY_LEVELS.find((l) => l.id === tier);
		if (!target || tier === curTier) return;
		setSaving(true);
		try {
			await useLearnerStore.getState().patchKnowledge(item.concept_id, { mastery: target.value });
		} finally {
			setSaving(false);
		}
	}

	async function handleSaveNotes() {
		setSaving(true);
		try {
			await useLearnerStore.getState().patchKnowledge(item.concept_id, {
				diagnosis,
				next_actions: nextActions
					.split("\n")
					.map((s) => s.trim())
					.filter(Boolean),
			});
			setEditingNotes(false);
		} finally {
			setSaving(false);
		}
	}

	async function handleStartReview() {
		if (launching) return;
		setLaunching(true);
		try {
			await startConceptReviewInChat(item);
		} finally {
			setLaunching(false);
		}
	}

	return (
		<article className="flex min-h-0 flex-1 flex-col">
			{/* Top Hero Header */}
			<div className="shrink-0 space-y-4 border-b border-[var(--inno-border)] p-6">
				<div className="flex flex-wrap items-center justify-between gap-4">
					<div className="min-w-0 flex-1 space-y-2">
						<div className="flex flex-wrap items-center gap-2">
							{domainLabel ? (
								<span className="rounded-md bg-[var(--inno-surface-muted)] px-2 py-0.5 text-xs font-medium text-[var(--inno-text-muted)]">
									{domainLabel}
								</span>
							) : null}
							{stateLabel ? (
								<span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ${toneBadgeClass(stateLabelTone(stateLabel))}`}>
									{t(`profile.stateLabels.${stateLabel}`, { defaultValue: stateLabel })}
								</span>
							) : null}
							{due && stateLabel !== "review_due" ? (
								<span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ${toneBadgeClass("warning")}`}>
									{t("profile.knowledge.dueNow")}
								</span>
							) : dueAt ? (
								<span className="text-xs text-[var(--inno-text-subtle)]">
									下次复习 {formatDate(dueAt)}
								</span>
							) : null}
						</div>
						<h3 className="text-lg font-semibold leading-snug text-[var(--inno-text)]">
							{item.concept_name}
						</h3>
					</div>

					<Button
						variant="primary"
						size="sm"
						shape="pill"
						disabled={launching}
						onClick={() => void handleStartReview()}
						className="shrink-0"
					>
						{launching ? <Spinner size={13} /> : null}
						<span>{t("profile.actions.startReview")}</span>
						{!launching ? <ArrowUpRight size={14} aria-hidden="true" /> : null}
					</Button>
				</div>

				{/* 4-Step Mastery Stepper (replaces SegmentedControl & narrow Slider) */}
				<div className="space-y-2 pt-1">
					<div className="flex items-baseline justify-between gap-2">
						<span className="text-xs font-medium text-[var(--inno-text-muted)]">
							{t("profile.knowledge.selfAssess")}
						</span>
						<span className="text-xs font-semibold tabular-nums text-[var(--inno-text)]">
							{pct}% · {t(`profile.knowledge.levels.${curTier}`)}
						</span>
					</div>
					<div
						role="radiogroup"
						aria-label={t("profile.knowledge.selfAssess")}
						className="grid grid-cols-4 gap-2"
					>
						{MASTERY_LEVELS.map((lv, idx) => {
							const reached = idx <= curTierIndex;
							const current = lv.id === curTier;
							return (
								<button
									key={lv.id}
									type="button"
									role="radio"
									aria-checked={current}
									disabled={saving}
									onClick={() => void handleSelectTier(lv.id)}
									className="group flex flex-col gap-1.5 rounded-lg py-1 text-left transition-opacity disabled:opacity-60"
								>
									<span
										className="block h-2 w-full rounded-full transition-all"
										style={{
											background: reached
												? barColor
												: "color-mix(in srgb, var(--inno-text) 9%, transparent)",
											opacity: reached ? (current ? 1 : 0.72) : 1,
										}}
									/>
									<span
										className={`inline-flex items-center gap-1 text-xs font-medium transition-colors ${
											current
												? "text-[var(--inno-text)]"
												: "text-[var(--inno-text-subtle)] group-hover:text-[var(--inno-text)]"
										}`}
									>
										{current ? <Check size={11} strokeWidth={2.5} aria-hidden="true" /> : null}
										<span className="truncate">{t(`profile.knowledge.levels.${lv.id}`)}</span>
									</span>
								</button>
							);
						})}
					</div>
				</div>
			</div>

			{/* Diagnosis & Next Actions Body */}
			<div className="inno-stable-scroll min-h-0 flex-1 space-y-5 overflow-y-auto p-6">
				{!editingNotes ? (
					<>
						<div className="space-y-2">
							<div className="flex items-center justify-between gap-2">
								<span className="text-xs font-medium text-[var(--inno-text-subtle)]">
									{t("profile.knowledge.diagnosis")}
								</span>
								<Button variant="ghost" size="xs" shape="pill" onClick={() => setEditingNotes(true)}>
									<Pencil size={12} aria-hidden="true" />
									<span>{t("profile.knowledge.editNotes")}</span>
								</Button>
							</div>
							{item.diagnosis ? (
								<p className="border-l-2 border-[var(--inno-accent)]/45 pl-3.5 text-sm leading-6 text-[var(--inno-text)]">
									{item.diagnosis}
								</p>
							) : (
								<p className="text-xs text-[var(--inno-text-subtle)]">
									{t("profile.knowledge.noDiagnosis")}
								</p>
							)}
						</div>

						{item.next_actions.length > 0 ? (
							<div className="space-y-2.5">
								<div className="text-xs font-medium text-[var(--inno-text-subtle)]">
									{t("profile.knowledge.nextActions")}
								</div>
								<ol className="space-y-2">
									{item.next_actions.map((act, idx) => (
										<li
											key={act}
											className="flex items-start gap-2.5 rounded-xl bg-[var(--inno-surface-muted)]/60 px-3.5 py-2.5 text-sm leading-relaxed text-[var(--inno-text)]"
										>
											<span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--inno-surface)] text-xs font-semibold tabular-nums text-[var(--inno-text-muted)]">
												{idx + 1}
											</span>
											<span className="min-w-0 flex-1">{act}</span>
										</li>
									))}
								</ol>
							</div>
						) : null}

						<ConceptEvidenceSection item={item} derived={derived} />
					</>
				) : (
					<div className="space-y-3.5">
						<label className="block space-y-1.5">
							<span className="text-xs font-medium text-[var(--inno-text)]">
								{t("profile.knowledge.diagnosis")}
							</span>
							<Textarea
								rows={3}
								placeholder={t("profile.knowledge.diagnosisPlaceholder") ?? ""}
								value={diagnosis}
								onChange={(e) => setDiagnosis(e.target.value)}
							/>
						</label>
						<label className="block space-y-1.5">
							<span className="text-xs font-medium text-[var(--inno-text)]">
								{t("profile.knowledge.nextActions")}
							</span>
							<Textarea
								rows={3}
								placeholder={t("profile.knowledge.nextActionsPlaceholder") ?? ""}
								value={nextActions}
								onChange={(e) => setNextActions(e.target.value)}
							/>
						</label>
						<div className="flex justify-end gap-2">
							<Button variant="secondary" size="xs" shape="pill" onClick={() => setEditingNotes(false)}>
								{t("common.cancel")}
							</Button>
							<Button
								variant="primary"
								size="xs"
								shape="pill"
								disabled={saving}
								onClick={() => void handleSaveNotes()}
							>
								{saving ? t("common.saving") : t("common.save")}
							</Button>
						</div>
					</div>
				)}
			</div>
		</article>
	);
}
