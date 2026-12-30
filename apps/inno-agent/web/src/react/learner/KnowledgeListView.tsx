import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, PencilLine, Play, Plus, Search } from "lucide-react";
import type {
	DerivedKnowledgeStateView,
	KnowledgeState,
	LearningDirection,
} from "../../types/learner.js";
import {
	Button,
	filterPillClass,
	Input,
	PAGE_BANNER_WASH,
	Select,
	SelectContent,
	SelectOption,
	SelectTrigger,
	SelectValue,
} from "../ui/index.js";
import { ConceptTile } from "./ConceptTile.js";
import { getLearnerTheme, resolveConceptVisual } from "./learner-themes.js";
import {
	closestMasteryTier,
	formatDomainLabel,
	isReviewDue,
	MASTERY_LEVELS,
	masteryBarColor,
	matchesDirection,
	stateLabelTone,
	toneBadgeClass,
	type MasteryTier,
} from "./profile-utils.js";

export type KnowledgeListFilter = "all" | "due" | "weak" | MasteryTier;

export const ALL_DOMAINS_VALUE = "__all__";

export function KnowledgeListView({
	knowledge,
	dynamicStates,
	directions,
	filter,
	onFilterChange,
	selectedScope: controlledScope,
	onScopeChange,
	onEditDirection,
	onOpenConcept,
	onLaunchReview,
}: {
	knowledge: KnowledgeState[];
	dynamicStates?: Record<string, DerivedKnowledgeStateView>;
	directions: LearningDirection[];
	filter: KnowledgeListFilter;
	onFilterChange: (next: KnowledgeListFilter) => void;
	selectedScope?: string;
	onScopeChange?: (next: string) => void;
	onEditDirection: (id: string) => void;
	onOpenConcept: (concept: KnowledgeState) => void;
	onLaunchReview: (concept: KnowledgeState) => void;
}) {
	const { t, i18n } = useTranslation();
	const [query, setQuery] = useState("");
	const [internalScope, setInternalScope] = useState<string>(ALL_DOMAINS_VALUE);
	const selectedScope = controlledScope ?? internalScope;
	const setSelectedScope = (next: string) => {
		if (onScopeChange) onScopeChange(next);
		else setInternalScope(next);
	};

	const scopeOptions = useMemo(() => {
		const options: Array<{ value: string; label: string; kind: "direction" | "domain"; direction?: LearningDirection }> = [];
		const activeDirs = directions.filter((d) => d.active);
		const coveredDomains = new Set<string>();
		for (const dir of activeDirs) {
			options.push({
				value: `dir:${dir.direction_id}`,
				label: dir.name,
				kind: "direction",
				direction: dir,
			});
			for (const dk of dir.domain_keys ?? []) coveredDomains.add(dk.toLowerCase());
			coveredDomains.add(dir.name.toLowerCase());
		}
		const seenDomains = new Set<string>();
		for (const k of knowledge) {
			const domain = (k.domain ?? "").trim();
			if (!domain) continue;
			const label = formatDomainLabel(domain, i18n.language) || domain;
			if (coveredDomains.has(domain.toLowerCase()) || coveredDomains.has(label.toLowerCase())) continue;
			if (seenDomains.has(domain.toLowerCase())) continue;
			seenDomains.add(domain.toLowerCase());
			options.push({
				value: `dom:${domain}`,
				label,
				kind: "domain",
			});
		}
		return options;
	}, [directions, knowledge, i18n.language]);

	const activeScope = scopeOptions.find((opt) => opt.value === selectedScope);
	const direction = activeScope?.direction;
	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return knowledge
			.filter((k) => {
				if (activeScope) {
					if (activeScope.kind === "direction" && activeScope.direction) {
						if (!matchesDirection(k, activeScope.direction, i18n.language)) return false;
					} else if (activeScope.kind === "domain") {
						const rawDom = activeScope.value.slice(4);
						if ((k.domain ?? "").trim() !== rawDom) return false;
					}
				}
				const derived = dynamicStates?.[k.concept_id];
				const stateLabel = derived?.state_label ?? k.state_label;
				const due = stateLabel === "review_due" || isReviewDue(derived?.next_review_at ?? k.review_due_at);
				if (filter === "due" && !due) return false;
				if (filter === "weak" && k.mastery >= 0.6) return false;
				if (filter !== "all" && filter !== "due" && filter !== "weak") {
					if (closestMasteryTier(k.mastery) !== filter) return false;
				}
				if (q) {
					const domainLabel = formatDomainLabel(k.domain, i18n.language).toLowerCase();
					const hay = `${k.concept_name} ${k.domain} ${domainLabel}`.toLowerCase();
					if (!hay.includes(q)) return false;
				}
				return true;
			})
			.sort((a, b) => {
				const aDerived = dynamicStates?.[a.concept_id];
				const bDerived = dynamicStates?.[b.concept_id];
				const aDue = Number((aDerived?.state_label ?? a.state_label) === "review_due" || isReviewDue(aDerived?.next_review_at ?? a.review_due_at));
				const bDue = Number((bDerived?.state_label ?? b.state_label) === "review_due" || isReviewDue(bDerived?.next_review_at ?? b.review_due_at));
				if (bDue !== aDue) return bDue - aDue;
				return b.mastery - a.mastery;
			});
	}, [dynamicStates, filter, i18n.language, knowledge, query, activeScope]);

	const filterOptions: Array<{ value: KnowledgeListFilter; label: string }> = [
		{ value: "all", label: t("profile.knowledge.filterAll") },
		{ value: "due", label: t("profile.knowledge.filterDue") },
		{ value: "weak", label: t("profile.knowledge.filterWeak") },
		...MASTERY_LEVELS.map((lv) => ({
			value: lv.id,
			label: t(`profile.knowledge.levels.${lv.id}`),
		})),
	];

	function handleReset() {
		setQuery("");
		setSelectedScope(ALL_DOMAINS_VALUE);
		onFilterChange("all");
	}

	return (
		<section data-learner-section="knowledge" className="space-y-4">
			{/* Search + Domain Selector Toolbar */}
			<div className="flex flex-wrap items-center gap-3">
				<div className="relative min-w-[200px] flex-1">
					<Search
						size={15}
						aria-hidden="true"
						className="pointer-events-none absolute left-3 top-1/2 z-[1] -translate-y-1/2 text-[var(--inno-text-subtle)]"
					/>
					<Input
						size="md"
						hasLeadingAdornment
						placeholder={t("profile.knowledge.searchPlaceholder")}
						value={query}
						onChange={(e) => setQuery(e.target.value)}
					/>
				</div>

				{scopeOptions.length > 0 ? (
					<div className="w-[180px] shrink-0">
						<Select value={selectedScope} onValueChange={setSelectedScope}>
							<SelectTrigger className="min-h-9 w-full rounded-lg px-3 text-inno-caption">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectOption value={ALL_DOMAINS_VALUE} label={t("profile.knowledge.allDomains")} />
								{scopeOptions.map((opt) => (
									<SelectOption key={opt.value} value={opt.value} label={opt.label} />
								))}
							</SelectContent>
						</Select>
					</div>
				) : null}
			</div>

			{direction && (
				<div className={`${PAGE_BANNER_WASH} flex items-center gap-3 rounded-2xl border border-inno-border px-4 py-3`}>
					<img
						src={getLearnerTheme(direction.theme_id).bannerSrc}
						alt=""
						className="hidden h-14 w-24 shrink-0 object-contain @[520px]:block"
					/>
					<div className="min-w-0 flex-1">
						<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
							<h3 className="min-w-0 break-words text-sm font-semibold">{direction.name}</h3>
							<Button
								variant="ghost"
								size="xs"
								shape="pill"
								onClick={() => onEditDirection(direction.direction_id)}
								className="shrink-0 text-inno-accent enabled:hover:bg-inno-surface enabled:hover:text-inno-accent"
							>
								{direction.summary ? <PencilLine size={13} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
								{t(direction.summary ? "profile.bioEditor.editDirection" : "profile.bioEditor.addDirection")}
							</Button>
						</div>
						<p className="mt-1 whitespace-pre-line break-words text-inno-caption leading-relaxed text-inno-text-muted">
							{direction.summary || t("profile.bioEditor.emptyDirection")}
						</p>
					</div>
				</div>
			)}

			{/* Filter Pills + Result Count */}
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div
					role="group"
					aria-label={t("profile.sections.knowledge")}
					className="flex flex-wrap items-center gap-1.5"
				>
					{filterOptions.map((opt) => {
						const active = filter === opt.value;
						return (
							<Button
								key={opt.value}
								variant="ghost"
								size="xs"
								shape="pill"
								aria-pressed={active}
								onClick={() => onFilterChange(opt.value)}
								className={filterPillClass(active)}
							>
								{opt.label}
							</Button>
						);
					})}
				</div>
				<span className="text-xs tabular-nums text-[var(--inno-text-subtle)]">
					{t("profile.knowledge.countSummary", { count: filtered.length })}
				</span>
			</div>

			{/* Concept Rows */}
			{knowledge.length === 0 ? (
				<div className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--inno-border)] bg-[var(--inno-surface)] px-6 py-14 text-center">
					<p className="text-sm font-medium text-[var(--inno-text)]">{t("profile.knowledge.empty")}</p>
					<p className="max-w-sm text-xs text-[var(--inno-text-subtle)]">
						{t("profile.overview.noDomainData")}
					</p>
				</div>
			) : filtered.length === 0 ? (
				<div className="flex flex-col items-center justify-center gap-2.5 py-14 text-center">
					<p className="text-sm text-[var(--inno-text-subtle)]">
						{t("profile.knowledge.emptyFiltered")}
					</p>
					<Button variant="link" size="xs" onClick={handleReset}>
						{t("profile.knowledge.clearFilters")}
					</Button>
				</div>
			) : (
				<div className="divide-y divide-[var(--inno-border)]">
					{filtered.map((item) => {
						const derived = dynamicStates?.[item.concept_id];
						const stateLabel = derived?.state_label ?? item.state_label;
						const pct = Math.round(item.mastery * 100);
						const tier = closestMasteryTier(item.mastery);
						const due = stateLabel === "review_due" || isReviewDue(derived?.next_review_at ?? item.review_due_at);
						const domainLabel = item.domain ? formatDomainLabel(item.domain, i18n.language) : "";
						const visual = resolveConceptVisual(item);
						return (
							<div
								key={item.concept_id}
								data-concept-id={item.concept_id}
								className="flex items-center justify-between gap-4 py-3"
							>
								<Button
									variant="ghost"
									size="md"
									onClick={() => onOpenConcept(item)}
									className="group -mx-2 h-auto min-w-0 flex-1 justify-start gap-3.5 rounded-xl px-2 py-1 text-left"
								>
									<ConceptTile
										icon={visual.Icon}
										hue={visual.theme.hue}
										size="md"
										className="hidden @sm:grid group-hover:-translate-y-0.5 group-hover:-rotate-3"
									/>
									<span className="min-w-0 flex-1">
										<span className="flex items-center gap-2">
											<span className="truncate text-sm font-medium text-[var(--inno-text)]">
												{item.concept_name}
											</span>
											{stateLabel ? (
												<span
													className={`shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium ${toneBadgeClass(stateLabelTone(stateLabel))}`}
												>
													{t(`profile.stateLabels.${stateLabel}`, { defaultValue: stateLabel })}
												</span>
											) : null}
										</span>
										<span className="mt-0.5 block truncate text-xs font-normal text-[var(--inno-text-subtle)]">
											{domainLabel}
											{due && stateLabel !== "review_due"
												? `${domainLabel ? " · " : ""}${t("profile.knowledge.dueNow")}`
												: ""}
										</span>
									</span>

									{/* Mastery Bar */}
									<span
										aria-hidden="true"
										className="hidden h-1.5 w-[20%] max-w-[140px] shrink-0 overflow-hidden rounded-full bg-[var(--inno-surface-muted)] @xl:block"
									>
										<span
											className="block h-full rounded-full transition-[width] duration-[var(--inno-dur-ui)]"
											style={{
												width: `${Math.max(pct, 5)}%`,
												background: masteryBarColor(item.mastery),
											}}
										/>
									</span>

									<span className="w-10 shrink-0 text-right text-sm font-medium tabular-nums text-[var(--inno-text)]">
										{pct}%
									</span>
									<span className="hidden w-16 shrink-0 text-right text-xs font-normal text-[var(--inno-text-subtle)] @md:inline">
										{t(`profile.knowledge.levels.${tier}`)}
									</span>
									<ChevronRight
										size={15}
										aria-hidden="true"
										className="shrink-0 text-[var(--inno-text-subtle)]"
									/>
								</Button>

								<Button
									variant="secondary"
									size="xs"
									shape="pill"
									onClick={() => onLaunchReview(item)}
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
	);
}
