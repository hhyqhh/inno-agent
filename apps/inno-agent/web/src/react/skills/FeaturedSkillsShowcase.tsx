import type { ReactNode, RefObject } from "react";
import { ArrowLeft, ArrowRight, Search, Shuffle, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SkillLibraryItem } from "../../types/skills.js";
import {
	Button,
	IconBadgeFrame,
	IconButton,
	Input,
	PAGE_BANNER,
	PAGE_BANNER_TONE,
	useViewMotion,
	WORKBENCH_PAGE_SEARCH_CLASS,
	WORKBENCH_PAGE_STICKY_TOPBAR_CLASS,
	WorkbenchPageTopBarFade,
} from "../ui/index.js";

const base = import.meta.env?.BASE_URL || "/";
const prefix = base.endsWith("/") ? base : `${base}/`;
const SKILL_PACK_DIR = `${prefix}skill-packs`;

export type SkillPackId =
	| "lessonPrep"
	| "researchPaper"
	| "visualIdeas"
	| "quantAnalysis"
	| "qualResearch"
	| "officeDocs"
	| "assessmentLoop"
	| "mathAndOpt"
	| "devAndAi";

type SkillPackTone = keyof typeof PAGE_BANNER_TONE;

export interface SkillPackDefinition {
	id: SkillPackId;
	iconFile: string;
	tone: SkillPackTone;
	defaultTitle: string;
	defaultSubtitle: string;
	skillIds: readonly string[];
}

export const PACK_BATCH_SIZE = 3;

export const SKILL_PACKS: readonly SkillPackDefinition[] = [
	{
		id: "lessonPrep",
		iconFile: "lesson-prep.svg",
		tone: "accent",
		defaultTitle: "备好一堂课",
		defaultSubtitle: "从教案到课堂练习",
		skillIds: [
			"k12-lesson-planning",
			"courseware-generation",
			"edu-solid-geometry",
			"class-exam-review",
			"backwards-design-unit-planner",
			"differentiation-adapter",
		],
	},
	{
		id: "researchPaper",
		iconFile: "research-paper.svg",
		tone: "violet",
		defaultTitle: "从文献到论文",
		defaultSubtitle: "检索、精读与引用",
		skillIds: [
			"paper-lookup",
			"storm-research",
			"education-literature-map",
			"citation-management",
			"education-evidence-check",
			"education-systematic-review-preparation",
		],
	},
	{
		id: "visualIdeas",
		iconFile: "visual-ideas.svg",
		tone: "gold",
		defaultTitle: "让想法可视化",
		defaultSubtitle: "图解、海报与漫画",
		skillIds: [
			"baoyu-infographic",
			"canvas-design",
			"baoyu-comic",
			"baoyu-slide-deck",
			"algorithmic-art",
			"frontend-design",
		],
	},
	{
		id: "quantAnalysis",
		iconFile: "quant-analysis.svg",
		tone: "mint",
		defaultTitle: "数据与统计",
		defaultSubtitle: "清洗、建模与检验",
		skillIds: [
			"education-quantitative-data-cleaning",
			"education-descriptive-statistics",
			"education-inferential-statistics",
			"education-advanced-quantitative-modeling",
			"education-learning-analytics-modeling",
			"education-meta-analysis-preparation",
		],
	},
	{
		id: "qualResearch",
		iconFile: "qual-research.svg",
		tone: "violet",
		defaultTitle: "质性与问卷",
		defaultSubtitle: "访谈、编码与量表",
		skillIds: [
			"education-qualitative-study-design",
			"education-qualitative-coding-analysis",
			"education-ai-assisted-qualitative-analysis",
			"education-coder-reliability",
			"education-survey-instrument-design",
			"education-validity-reliability-analysis",
		],
	},
	{
		id: "officeDocs",
		iconFile: "office-docs.svg",
		tone: "accent",
		defaultTitle: "办公与文档",
		defaultSubtitle: "撰写、批注与转换",
		skillIds: [
			"docx",
			"comment-on-docx",
			"doc-coauthoring",
			"pdf",
			"markitdown",
			"baoyu-url-to-markdown",
		],
	},
	{
		id: "assessmentLoop",
		iconFile: "assessment-loop.svg",
		tone: "gold",
		defaultTitle: "作业与学情",
		defaultSubtitle: "批改、诊断与反馈",
		skillIds: [
			"homework-grader",
			"Exam2Knowledge",
			"formative-assessment-technique-selector",
			"ketang-choubei-moxie",
			"teacher-parent-report-lite",
			"class-teacher-assistant",
		],
	},
	{
		id: "mathAndOpt",
		iconFile: "math-opt.svg",
		tone: "mint",
		defaultTitle: "建模与证明",
		defaultSubtitle: "数学、求解与形式化",
		skillIds: [
			"math-tutor",
			"edu-analytic-geometry",
			"lean-formalization",
			"linear-programming",
			"second-order-cone-programming",
			"or-solver",
		],
	},
	{
		id: "devAndAi",
		iconFile: "dev-ai.svg",
		tone: "accent",
		defaultTitle: "效率与开发",
		defaultSubtitle: "建站、提示词与工具",
		skillIds: [
			"prompt-engineer",
			"skill-creator",
			"mcp-builder",
			"claude-api",
			"understand",
			"webapp-testing",
		],
	},
];

/** Curated default ordering used by the "Recommended" sort option. */
export const RECOMMENDED_SKILL_ORDER: readonly string[] = [
	"edu-solid-geometry",
	"storm-research",
	"baoyu-comic",
	"k12-lesson-planning",
	"paper-lookup",
	"canvas-design",
	"courseware-generation",
	"baoyu-infographic",
	"education-literature-map",
	"class-exam-review",
	"frontend-design",
	"tavily-search",
	"baoyu-slide-deck",
	"docx",
	"citation-management",
];

const RECOMMENDED_RANK = new Map(RECOMMENDED_SKILL_ORDER.map((id, index) => [id, index]));

export function getRecommendedRank(skillName: string): number {
	return RECOMMENDED_RANK.get(skillName) ?? Number.MAX_SAFE_INTEGER;
}

export function resolvePackSkills(
	pack: SkillPackDefinition,
	libraryByName: ReadonlyMap<string, SkillLibraryItem>,
): SkillLibraryItem[] {
	const items: SkillLibraryItem[] = [];
	for (const id of pack.skillIds) {
		const found = libraryByName.get(id);
		if (found) items.push(found);
	}
	return items;
}

/**
 * Curated 3-card topic banner row for the Library tab.
 * Cycles through batches of 3 packs so users can explore every curated collection.
 */
export function SkillPackShowcase({
	libraryByName,
	batchIndex,
	onShuffle,
	onSelectPack,
}: {
	libraryByName: ReadonlyMap<string, SkillLibraryItem>;
	batchIndex: number;
	onShuffle: () => void;
	onSelectPack: (packId: SkillPackId) => void;
}) {
	const { t } = useTranslation();

	const batchRef = useViewMotion(batchIndex, "shuffle");
	const availablePacks = SKILL_PACKS
		.map((pack) => ({ pack, count: resolvePackSkills(pack, libraryByName).length }))
		.filter(({ count }) => count > 0);

	if (availablePacks.length === 0) return null;

	const totalBatches = Math.ceil(availablePacks.length / PACK_BATCH_SIZE);
	const safeBatchIndex = ((batchIndex % totalBatches) + totalBatches) % totalBatches;
	const start = safeBatchIndex * PACK_BATCH_SIZE;
	const visiblePacks = availablePacks.slice(start, start + PACK_BATCH_SIZE);

	// Pad partial trailing batches from the start so the 3-column shelf stays balanced.
	if (availablePacks.length >= PACK_BATCH_SIZE && visiblePacks.length < PACK_BATCH_SIZE) {
		for (const candidate of availablePacks) {
			if (visiblePacks.length >= PACK_BATCH_SIZE) break;
			if (!visiblePacks.some((entry) => entry.pack.id === candidate.pack.id)) {
				visiblePacks.push(candidate);
			}
		}
	}

	return (
		<section aria-label={t("skills.packsLabel", "专题合集")} className="mb-5">
			<div className="mb-2.5 flex items-center justify-between gap-2 px-0.5">
				<div className="flex items-baseline gap-2">
					<span className="text-xs font-medium text-[var(--inno-text-subtle)]">
						{t("skills.packsLabel", "专题合集")}
					</span>
					{totalBatches > 1 ? (
						<span className="text-xs tabular-nums text-[var(--inno-text-subtle)]">
							· {safeBatchIndex + 1} / {totalBatches}
						</span>
					) : null}
				</div>
				{totalBatches > 1 ? (
					<Button
						variant="ghost"
						size="compact"
						shape="pill"
						className="text-xs font-normal text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
						onClick={onShuffle}
					>
						<Shuffle size={12} aria-hidden="true" />
						<span>{t("skills.shuffleFeatured", "换一批")}</span>
					</Button>
				) : null}
			</div>

			<div ref={batchRef} className="grid min-w-0 grid-cols-1 gap-3 @[600px]:grid-cols-3 @[920px]:gap-4">
				{visiblePacks.map(({ pack, count }) => {
					const title = t(`skills.packs.${pack.id}.title`, pack.defaultTitle);
					const subtitle = t(`skills.packs.${pack.id}.subtitle`, pack.defaultSubtitle);
					return (
						<button
							key={pack.id}
							type="button"
							onClick={() => onSelectPack(pack.id)}
							className={`${PAGE_BANNER.pack} ${PAGE_BANNER_TONE[pack.tone]} group cursor-pointer items-start text-left focus-visible:outline-2 focus-visible:outline-[var(--inno-accent)] focus-visible:outline-offset-2`}
						>
							<div className="relative z-10 flex min-w-0 max-w-[66%] flex-col gap-1">
								<span className="line-clamp-2 break-words text-base font-semibold leading-snug text-[var(--inno-text)] @[920px]:text-lg">
									{title}
								</span>
								<span className="line-clamp-2 text-xs leading-relaxed text-[var(--inno-text-muted)]">
									{subtitle}
								</span>
							</div>

							<span
								className="relative z-10 mt-auto inline-flex items-center gap-1.5 pt-2 text-xs font-medium text-[var(--inno-accent)]"
							>
								<span className="tabular-nums">
									{t("skills.packCount", { count, defaultValue: `${count} 个技能` })}
								</span>
								<ArrowRight
									size={14}
									aria-hidden="true"
									className="transition-transform duration-[var(--inno-dur-ui)] ease-[var(--inno-ease-out)] group-hover:translate-x-0.5 motion-reduce:transform-none"
								/>
							</span>

							<img
								src={`${SKILL_PACK_DIR}/${pack.iconFile}`}
								alt=""
								aria-hidden="true"
								draggable={false}
								className="pointer-events-none absolute -bottom-1 -right-1 -z-0 h-[88%] w-[42%] select-none object-contain object-right-bottom transition-transform duration-[var(--inno-dur-modal)] ease-[var(--inno-ease-out)] group-hover:-translate-y-1 group-hover:rotate-2 motion-reduce:transform-none dark:brightness-95 dark:saturate-95"
							/>
						</button>
					);
				})}
			</div>
		</section>
	);
}

/**
 * Single focused header for the pack sub-view, replacing the main Library/Mine
 * tab bar and category filter row so there is no stacked redundant header.
 */
export function SkillPackHeader({
	pack,
	count,
	query,
	searchOpen,
	searchInputRef,
	actions,
	onBack,
	onQueryChange,
	onSearchOpenChange,
}: {
	pack: SkillPackDefinition;
	count: number;
	query: string;
	searchOpen: boolean;
	searchInputRef: RefObject<HTMLInputElement | null>;
	actions: ReactNode;
	onBack: () => void;
	onQueryChange: (next: string) => void;
	onSearchOpenChange: (open: boolean) => void;
}) {
	const { t } = useTranslation();
	const title = t(`skills.packs.${pack.id}.title`, pack.defaultTitle);
	const subtitle = t(`skills.packs.${pack.id}.subtitle`, pack.defaultSubtitle);

	return (
		<div className={WORKBENCH_PAGE_STICKY_TOPBAR_CLASS}>
			<div className="flex min-w-0 items-center gap-2.5">
				<IconButton
					size="sm"
					shape="pill"
					aria-label={t("skills.backToAll", "返回全部")}
					title={t("skills.backToAll", "返回全部")}
					onClick={onBack}
				>
					<ArrowLeft size={16} />
				</IconButton>
				<IconBadgeFrame size="sm" className="hidden sm:flex">
					<img
						data-view-lead=""
						src={`${SKILL_PACK_DIR}/${pack.iconFile}`}
						alt=""
						aria-hidden="true"
						draggable={false}
						className="h-7 w-7 select-none object-contain dark:brightness-95 dark:saturate-95"
					/>
				</IconBadgeFrame>
				<div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
					<h2 className="truncate text-lg font-semibold leading-tight text-[var(--inno-text)]">{title}</h2>
					<span className="truncate text-xs text-[var(--inno-text-subtle)]">{subtitle}</span>
					<span className="shrink-0 text-xs tabular-nums text-[var(--inno-text-subtle)]">
						· {t("skills.packCount", { count, defaultValue: `${count} 个技能` })}
					</span>
				</div>
			</div>

			<div className="ml-auto flex flex-wrap items-center gap-2">
				<div className="flex items-center">
					<div
						className={`${WORKBENCH_PAGE_SEARCH_CLASS} mr-0 w-[200px] transition-colors duration-[var(--inno-dur-ui)] focus-within:border-[var(--inno-border-strong)] ${
							searchOpen ? "flex" : "hidden sm:flex"
						}`}
					>
						<Search size={13} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
						<Input
							ref={searchInputRef}
							type="text"
							variant="bare"
							size="sm"
							value={query}
							onChange={(e) => onQueryChange(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Escape") {
									if (query) onQueryChange("");
									else {
										onSearchOpenChange(false);
										searchInputRef.current?.blur();
									}
								}
							}}
							placeholder={t("skills.searchPlaceholder")}
							aria-label={t("skills.searchPlaceholder", "搜索技能…")}
							className="h-full min-w-0 flex-1 text-xs"
						/>
						{query ? (
							<IconButton
								size="compact"
								aria-label={t("common.clear", "Clear")}
								title={t("common.clear", "Clear")}
								onClick={() => onQueryChange("")}
							>
								<X size={12} />
							</IconButton>
						) : (
							<kbd className="hidden shrink-0 rounded border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-1.5 py-0.5 font-sans text-xs leading-none text-[var(--inno-text-subtle)] sm:inline">
								/
							</kbd>
						)}
					</div>
					{!searchOpen ? (
						<span className="sm:hidden">
							<IconButton
								size="sm"
								shape="pill"
								aria-label={t("skills.searchPlaceholder", "搜索技能…")}
								title={t("skills.searchPlaceholder", "搜索技能…")}
								onClick={() => onSearchOpenChange(true)}
							>
								<Search size={15} />
							</IconButton>
						</span>
					) : null}
				</div>

				{actions}
			</div>
			<WorkbenchPageTopBarFade />
		</div>
	);
}
