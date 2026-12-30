import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { BookOpen, Check, ChevronDown, ChevronRight, ChevronUp, LayoutGrid, PencilLine, Play, Plus, Search } from "lucide-react";
import type {
	DerivedKnowledgeStateView,
	KnowledgeState,
	LearningDirection,
} from "../../types/learner.js";
import {
	AssetIcon,
	Button,
	cn,
	filterPillClass,
	Input,
} from "../ui/index.js";
import { ConceptTile } from "./ConceptTile.js";
import { getLearnerTheme, matchThemeId, resolveConceptVisual } from "./learner-themes.js";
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

const COLLAPSED_SCOPE_COUNT = 4;

interface KnowledgeScope {
	value: string;
	label: string;
	artwork?: string;
	direction?: LearningDirection;
	items: KnowledgeState[];
}

function DirectionCards({
	scopes,
	active,
	onSelect,
}: {
	scopes: KnowledgeScope[];
	active: KnowledgeScope;
	onSelect: (value: string) => void;
}) {
	const { t } = useTranslation();
	const [expanded, setExpanded] = useState(false);
	const visible = scopes.slice(0, expanded ? scopes.length : COLLAPSED_SCOPE_COUNT);
	// A direction opened from the overview must stay visible even in the collapsed grid.
	if (!visible.includes(active)) visible[visible.length - 1] = active;

	return (
		<div className="space-y-2.5">
			<div className="flex items-center justify-between gap-2">
				<h2 className="text-base font-semibold text-inno-text">{t("profile.knowledge.directions")}</h2>
				{scopes.length > COLLAPSED_SCOPE_COUNT && (
					<Button variant="ghost" size="xs" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
						{expanded ? t("profile.knowledge.collapseScopes") : t("profile.knowledge.showScopes", { count: scopes.length - 1 })}
						{expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
					</Button>
				)}
			</div>
			<div
				role="group"
				aria-label={t("profile.knowledge.directions")}
				className={cn(
					"grid grid-cols-1 gap-2 @[300px]:grid-cols-2 @[560px]:gap-3",
					visible.length === 3 && "@[580px]:grid-cols-3",
					visible.length >= 4 && "@[780px]:grid-cols-4",
				)}
			>
				{visible.map((scope) => {
					const selected = scope === active;
					const all = scope.value === ALL_DOMAINS_VALUE;
					return (
						<Button
							key={scope.value}
							aria-pressed={selected}
							onClick={() => onSelect(scope.value)}
							className={cn(
								"@container/card justify-between gap-1 rounded-xl px-3 py-2.5 text-left whitespace-normal @[580px]:px-4",
								selected
									? "border-inno-accent bg-inno-accent-soft text-inno-accent enabled:hover:border-inno-accent enabled:hover:bg-inno-accent-soft enabled:hover:text-inno-accent"
									: "text-inno-text",
							)}
						>
							<span className="min-w-0 flex-1">
								<span className="flex items-center gap-1.5 text-sm font-semibold leading-snug">
									<span className="min-w-0 text-balance [overflow-wrap:anywhere]">{scope.label}</span>
									<Check size={15} strokeWidth={2.5} className={cn("shrink-0", !selected && "invisible")} aria-hidden="true" />
								</span>
								<span className="mt-1 block text-xs font-normal leading-normal text-inno-text-subtle">
									{!all && !scope.direction && `${t("profile.knowledge.domain")} · `}
									{t("profile.knowledge.countSummary", { count: scope.items.length })}
								</span>
							</span>
							<span className="hidden h-12 w-16 shrink-0 items-center justify-center @[164px]/card:flex">
								{all ? (
									<LayoutGrid size={26} strokeWidth={1.6} aria-hidden="true" />
								) : (
									<AssetIcon
										src={scope.artwork}
										size={68}
										fallback={<BookOpen size={24} aria-hidden="true" />}
									/>
								)}
							</span>
						</Button>
					);
				})}
			</div>
		</div>
	);
}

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
		const options: KnowledgeScope[] = [
			{ value: ALL_DOMAINS_VALUE, label: t("profile.bioEditor.allDirections"), items: knowledge },
		];
		const coveredDomains = new Set<string>();
		for (const dir of directions) {
			if (!dir.active) continue;
			options.push({
				value: `dir:${dir.direction_id}`,
				label: dir.name,
				artwork: getLearnerTheme(dir.theme_id).bannerSrc,
				direction: dir,
				items: knowledge.filter((item) => matchesDirection(item, dir, i18n.language)),
			});
			for (const key of dir.domain_keys ?? []) coveredDomains.add(key.trim().toLowerCase());
			coveredDomains.add(dir.name.trim().toLowerCase());
		}
		const domains = new Map<string, KnowledgeScope>();
		for (const item of knowledge) {
			const domain = (item.domain ?? "").trim();
			const key = domain.toLowerCase();
			if (!key || coveredDomains.has(key)) continue;
			let scope = domains.get(key);
			if (!scope) {
				const label = formatDomainLabel(domain, i18n.language) || domain;
				if (coveredDomains.has(label.toLowerCase())) continue;
				// Unassigned domains have no saved theme. Match the raw key as well as the localized label.
				const themeId = matchThemeId(domain);
				const theme = getLearnerTheme(themeId === "general" ? matchThemeId(label) : themeId);
				scope = { value: `dom:${domain}`, label, artwork: theme.bannerSrc, items: [] };
				domains.set(key, scope);
				options.push(scope);
			}
			scope.items.push(item);
		}
		return options;
	}, [directions, knowledge, i18n.language, t]);

	const activeScope = scopeOptions.find((opt) => opt.value === selectedScope) ?? scopeOptions[0];
	const direction = activeScope.direction;
	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return activeScope.items
			.filter((k) => {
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
	}, [dynamicStates, filter, i18n.language, query, activeScope.items]);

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
			{scopeOptions.length > 1 && (
				<DirectionCards scopes={scopeOptions} active={activeScope} onSelect={setSelectedScope} />
			)}
			{direction && (
				<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
					<p className="min-w-0 flex-1 basis-48 whitespace-pre-line text-inno-caption leading-relaxed text-inno-text-muted [overflow-wrap:anywhere]">
						{direction.summary || t("profile.bioEditor.emptyDirection", { name: direction.name })}
					</p>
					<Button
						variant="ghost"
						size="xs"
						shape="pill"
						onClick={() => onEditDirection(direction.direction_id)}
						className="shrink-0 text-inno-accent enabled:hover:text-inno-accent"
					>
						{direction.summary ? <PencilLine size={13} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
						{t(direction.summary ? "profile.bioEditor.editDirection" : "profile.bioEditor.addDirection")}
					</Button>
				</div>
			)}

			<div className="flex flex-col gap-2 @[820px]:flex-row @[820px]:items-center @[820px]:justify-between">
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
				<div className="flex items-center gap-3 @[820px]:w-72 @[820px]:shrink-0 @[920px]:w-80">
					<span aria-live="polite" className="shrink-0 text-xs text-inno-text-subtle">
						{t("profile.knowledge.countSummary", { count: filtered.length })}
					</span>
					<div className="relative min-w-0 flex-1">
						<Search
							size={15}
							aria-hidden="true"
							className="pointer-events-none absolute left-3 top-1/2 z-[1] -translate-y-1/2 text-inno-text-subtle"
						/>
						<Input
							size="md"
							hasLeadingAdornment
							aria-label={t("profile.knowledge.searchPlaceholder")}
							placeholder={t("profile.knowledge.searchPlaceholder")}
							value={query}
							onChange={(e) => setQuery(e.target.value)}
						/>
					</div>
				</div>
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
						{direction && activeScope.items.length === 0
							? t("profile.knowledge.emptyDirection", { name: direction.name })
							: t("profile.knowledge.emptyFiltered")}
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
