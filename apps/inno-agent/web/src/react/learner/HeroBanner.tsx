import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { motion, useReducedMotionConfig } from "motion/react";
import { ChevronDown, ChevronUp, GraduationCap, PencilLine } from "lucide-react";
import type { LearningDirection, LearningGoal } from "../../types/learner.js";
import { AssetIcon, Button, PAGE_BANNER, PAGE_BANNER_WASH } from "../ui/index.js";
import { getLearnerTheme, type LearnerTheme } from "./learner-themes.js";

const DIRECTION_DOT_COLORS = [
	"#5383fb",
	"#9c77f3",
	"#0ab699",
	"#f5a042",
	"#579fde",
	"#f18082",
] as const;

const DOT_GRID_STYLE = {
	backgroundImage:
		"radial-gradient(color-mix(in srgb, var(--inno-accent) 30%, transparent) 0.85px, transparent 1px)",
	backgroundSize: "13px 13px",
	backgroundPosition: "0 3px",
	maskImage: "linear-gradient(90deg, transparent, rgba(0,0,0,0.55) 30%, rgba(0,0,0,0.55))",
	WebkitMaskImage: "linear-gradient(90deg, transparent, rgba(0,0,0,0.55) 30%, rgba(0,0,0,0.55))",
} as const;

export function computeSmartExcerpt(content: string, measure: HTMLElement, maxLines = 2): string {
	const rawLineHeight = Number.parseFloat(getComputedStyle(measure).lineHeight);
	const lineHeight = Number.isFinite(rawLineHeight) && rawLineHeight > 0 ? rawLineHeight : 23;
	const fits = (text: string) => {
		measure.textContent = text;
		return measure.offsetHeight <= lineHeight * maxLines + 1;
	};
	// Guard headless environments (e.g. jsdom) where layout measurement is always 0.
	measure.textContent = content;
	if (measure.offsetHeight === 0 || fits(content)) {
		return content;
	}
	const points = Array.from(content.slice(0, 600));
	let low = 0;
	let high = points.length;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (fits(`${points.slice(0, mid).join("")}…　展开　`)) {
			low = mid;
		} else {
			high = mid - 1;
		}
	}
	const part = points.slice(0, low).join("");
	const sentenceBreak = Math.max(
		...["。", "！", "？", "\n"].map((mark) => part.lastIndexOf(mark)),
	);
	if (sentenceBreak >= Math.min(15, low * 0.5)) {
		return part.slice(0, sentenceBreak + 1).trim();
	}
	const pauseBreak = Math.max(
		...["，", "、", "；", " ", ",", ";"].map((mark) => part.lastIndexOf(mark)),
	);
	const result = `${(pauseBreak > part.length * 0.58 ? part.slice(0, pauseBreak) : part).trimEnd()}…`;
	return result;
}

interface StackedDirectionCard {
	direction: LearningDirection;
	theme: LearnerTheme;
	dotColor: string;
}

function shuffleWithSeed<T>(candidates: readonly T[], seed: number): T[] {
	const arr = [...candidates];
	let state = seed >>> 0;
	for (let i = arr.length - 1; i > 0; i -= 1) {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		const j = state % (i + 1);
		[arr[i], arr[j]] = [arr[j], arr[i]];
	}
	return arr;
}

function renderStackedCardContent(
	card: StackedDirectionCard,
	align: "start" | "end" = "start",
	isPrimary = false,
) {
	return (
		<>
			<span
				aria-hidden="true"
				className={`flex w-full shrink-0 items-center gap-1.5 px-2 pt-1.5 ${
					align === "end" ? "justify-end" : "justify-start"
				}`}
			>
				<span
					className="h-1.5 w-1.5 shrink-0 rounded-full"
					style={{ backgroundColor: card.dotColor }}
				/>
				<span
					className={`min-w-0 truncate text-inno-micro font-medium leading-tight ${
						isPrimary
							? "text-[var(--inno-text)]"
							: "text-[color-mix(in_srgb,var(--inno-text)_82%,var(--inno-text-muted))]"
					}`}
				>
					{card.direction.name}
				</span>
			</span>
			<span className="flex min-h-0 w-full flex-1 items-center justify-center px-1.5 pb-1.5 pt-0.5">
				<img
					src={card.theme.bannerSrc}
					alt=""
					aria-hidden="true"
					className="h-full w-full object-contain"
				/>
			</span>
		</>
	);
}

/**
 * Narrative Hero banner modeled after the Inno-Learner `#long` prototype:
 * - Minimalist headline ("正在学习 N 个方向")
 * - 2-line semantic excerpt with animated inline expand / collapse
 * - Single-row dynamic direction chips with 6-color dots and overflow `+N`
 * - Right illustration stage with dot-grid texture, subtle float, and
 *   layered card fan stacking when multiple active subjects are in auto mode.
 */
export function HeroBanner({
	bio,
	heroThemeId,
	isAutoHeroTheme,
	activeDirections,
	activeGoals,
	dueCount,
	openMisconceptionsCount,
	onOpenBioEditor,
	onOpenThemePicker,
	onSelectDirection,
	onNavigateDue,
	onScrollMisconceptions,
	onNavigateGoals,
}: {
	bio: string;
	heroThemeId: string;
	isAutoHeroTheme: boolean;
	activeDirections: LearningDirection[];
	activeGoals: LearningGoal[];
	dueCount: number;
	openMisconceptionsCount: number;
	onOpenBioEditor: () => void;
	onOpenThemePicker: () => void;
	onSelectDirection: (direction: LearningDirection) => void;
	onNavigateDue: () => void;
	onScrollMisconceptions: () => void;
	onNavigateGoals: () => void;
}) {
	const { t } = useTranslation();
	const reducedMotion = useReducedMotionConfig();
	const [expanded, setExpanded] = useState(false);
	// Fixed per mount so secondary cards randomize on each page visit without flickering on re-renders.
	const [stackSeed] = useState(() => Math.floor(Math.random() * 0x7fffffff));
	const [layoutInfo, setLayoutInfo] = useState<{ short: string; visible: number | null }>({
		short: "",
		visible: null,
	});

	const introRef = useRef<HTMLDivElement>(null);
	const meterRef = useRef<HTMLParagraphElement>(null);
	const tagRowRef = useRef<HTMLDivElement>(null);
	const shortReadRef = useRef<HTMLDivElement>(null);

	const displayBio = useMemo(() => bio.trim().replace(/\r?\n\s*\r?\n+/g, "\n"), [bio]);
	const content = displayBio || t("profile.summary.emptyCompact");

	const heroHeadline = useMemo(() => {
		if (activeDirections.length > 1) {
			return t("profile.overview.heroStudyingCount", { count: activeDirections.length });
		}
		if (activeDirections.length === 1) {
			const only = activeDirections[0].name;
			if (only.length <= 17) {
				return t("profile.overview.heroStudyingSingle", { name: only });
			}
			return t("profile.overview.heroStudyingCount", { count: 1 });
		}
		if (activeGoals.length > 0) {
			return activeGoals[0].title;
		}
		return t("profile.bioEditor.defaultHeadline");
	}, [activeDirections, activeGoals, t]);

	const primaryTheme = useMemo(() => getLearnerTheme(heroThemeId), [heroThemeId]);

	// Build up to 3 direction cards for auto-mode multi-direction stacking.
	// Stack by active directions rather than deduplicated theme_id so directions
	// sharing the same artwork (e.g. Python + 前端 -> "code") still render distinct
	// labeled cards, while preferring diverse non-general themes when 3+ exist.
	const stackedCards = useMemo<StackedDirectionCard[]>(() => {
		if (!isAutoHeroTheme || activeDirections.length <= 1) return [];
		const indexed: StackedDirectionCard[] = activeDirections.map((direction, idx) => ({
			direction,
			theme: getLearnerTheme(direction.theme_id),
			dotColor: DIRECTION_DOT_COLORS[idx % DIRECTION_DOT_COLORS.length],
		}));
		const primaryCard =
			indexed.find((item) => item.theme.id === primaryTheme.id) ?? indexed[0];
		const rest = shuffleWithSeed(
			indexed.filter((item) => item.direction.direction_id !== primaryCard.direction.direction_id),
			stackSeed,
		);
		const targetExtras = Math.min(2, rest.length);
		const extras: StackedDirectionCard[] = [];
		const pickedIds = new Set<string>([primaryCard.direction.direction_id]);
		const usedThemeIds = new Set<string>([primaryCard.theme.id]);

		const pickWhere = (predicate: (item: StackedDirectionCard) => boolean) => {
			for (const item of rest) {
				if (extras.length >= targetExtras) break;
				if (pickedIds.has(item.direction.direction_id) || !predicate(item)) continue;
				extras.push(item);
				pickedIds.add(item.direction.direction_id);
				usedThemeIds.add(item.theme.id);
			}
		};

		pickWhere((item) => item.theme.id !== "general" && !usedThemeIds.has(item.theme.id));
		pickWhere((item) => !usedThemeIds.has(item.theme.id));
		pickWhere(() => true);

		return [primaryCard, ...extras];
	}, [activeDirections, isAutoHeroTheme, primaryTheme.id, stackSeed]);

	const isStacked = stackedCards.length > 1;
	const dirKey = activeDirections.map((d) => d.name).join("|");

	useLayoutEffect(() => {
		const node = introRef.current;
		const measure = meterRef.current;
		const row = tagRowRef.current;
		if (!node || !measure) return;

		function measureLayout() {
			if (!measure) return;
			const shortText = computeSmartExcerpt(content, measure, 2);
			// Clear the hidden probe text after measuring so DOM queries and assistive tech stay clean.
			measure.textContent = "";

			let visible: number | null = activeDirections.length;
			if (row && activeDirections.length > 0) {
				const maxWidth = row.clientWidth;
				if (maxWidth > 0) {
					const items = Array.from(row.children) as HTMLElement[];
					const overflowBtn = items.at(-1);
					const overflowWidth = overflowBtn ? overflowBtn.offsetWidth : 0;
					const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
					let used = 0;
					for (let i = 0; i < activeDirections.length; i += 1) {
						const itemWidth = items[i]?.offsetWidth ?? 0;
						const reserve = i < activeDirections.length - 1 ? gap + overflowWidth : 0;
						if (used + itemWidth + reserve > maxWidth) {
							visible = i;
							break;
						}
						used += itemWidth + gap;
					}
				} else {
					visible = null;
				}
			}

			setLayoutInfo((prev) =>
				prev.short === shortText && prev.visible === visible
					? prev
					: { short: shortText, visible },
			);
		}

		measureLayout();
		if (typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(measureLayout);
		ro.observe(node);
		return () => ro.disconnect();
	}, [content, dirKey, activeDirections.length]);

	const shortText = layoutInfo.short || content;
	const isOverflowing = shortText !== content;
	const visibleDirs =
		layoutInfo.visible === null ? activeDirections : activeDirections.slice(0, layoutInfo.visible);
	const hiddenDirCount = Math.max(0, activeDirections.length - visibleDirs.length);

	function handleToggleExpand() {
		const el = shortReadRef.current;
		const startHeight = el?.offsetHeight ?? 0;
		const nextExpanded = !expanded;
		setExpanded(nextExpanded);
		if (!el || reducedMotion || typeof el.animate !== "function") return;
		requestAnimationFrame(() => {
			if (!el.isConnected) return;
			for (const anim of el.getAnimations()) anim.cancel();
			el.animate(
				[{ height: `${startHeight}px` }, { height: `${el.scrollHeight}px` }],
				{
					duration: nextExpanded ? 285 : 205,
					easing: "cubic-bezier(.25,.72,.23,1)",
				},
			);
		});
	}

	function renderDirectionTag(dir: LearningDirection, idx: number, ghost = false) {
		const dotColor = DIRECTION_DOT_COLORS[idx % DIRECTION_DOT_COLORS.length];
		return (
			<Button
				key={dir.direction_id}
				variant="ghost"
				size="compact"
				shape="pill"
				tabIndex={ghost ? -1 : 0}
				title={dir.name}
				onClick={ghost ? undefined : () => onSelectDirection(dir)}
				className="h-auto max-w-[145px] shrink-0 gap-1.5 rounded-full border-0 bg-[color-mix(in_srgb,var(--inno-surface)_84%,transparent)] px-2.5 pb-[4px] pt-[3px] text-xs font-normal text-[color-mix(in_srgb,var(--inno-text)_68%,var(--inno-text-muted))] enabled:hover:bg-[var(--inno-surface)] enabled:hover:text-[var(--inno-accent)]"
			>
				<span
					aria-hidden="true"
					className="h-1.5 w-1.5 shrink-0 rounded-full"
					style={{ backgroundColor: dotColor }}
				/>
				<span className="truncate">{dir.name}</span>
			</Button>
		);
	}

	const floatAnimate = reducedMotion ? undefined : { y: [0, -4, 0] };
	const floatTransition = { duration: 6, repeat: Number.POSITIVE_INFINITY, ease: "easeInOut" as const };

	return (
		<section
			data-learner-section="summary"
			className={`${PAGE_BANNER.overview} ${PAGE_BANNER_WASH}`}
		>
			{/* Right Interactive Illustration Stage (dot-grid backdrop + single or stacked cards) */}
			<Button
				variant="ghost"
				size="sm"
				aria-label={t("profile.themePicker.switchAction")}
				title={t("profile.themePicker.switchAction")}
				onClick={onOpenThemePicker}
				className="group absolute right-[2%] top-1/2 z-0 hidden h-full max-h-[236px] w-[33%] -translate-y-1/2 items-center justify-center rounded-none border-0 p-2 @[620px]:flex @[840px]:w-[38%] enabled:hover:bg-transparent"
			>
				<span aria-hidden="true" className="pointer-events-none absolute inset-0" style={DOT_GRID_STYLE} />

				{isStacked ? (
					<div
						data-hero-stack={stackedCards.length}
						className="relative flex h-full w-full items-center justify-center"
					>
						{/* Foreground primary spotlight card (index 0 first in DOM) */}
						<motion.div
							data-hero-stack-card={stackedCards[0].direction.direction_id}
							animate={floatAnimate}
							transition={floatTransition}
							className={`relative z-[3] flex aspect-[10/7] flex-col overflow-hidden inno-corner-md border border-[color-mix(in_srgb,var(--inno-border)_58%,var(--inno-surface))] bg-[color-mix(in_srgb,var(--inno-surface)_95%,transparent)] shadow-[0_14px_30px_-14px_color-mix(in_srgb,var(--inno-accent)_34%,rgba(16,32,72,0.18))] transition-transform duration-[var(--inno-dur-modal)] group-hover:scale-[1.03] ${
								stackedCards[2]
									? "w-[54%] max-w-[172px] translate-y-[15%]"
									: "w-[58%] max-w-[184px] translate-x-[20%] translate-y-[12%] rotate-[3deg] group-hover:translate-x-[24%] group-hover:rotate-[5deg]"
							}`}
						>
							{renderStackedCardContent(stackedCards[0], "start", true)}
						</motion.div>

						{/* Secondary back-left card (peeks clearly out to show its label and artwork) */}
						<span
							aria-hidden="true"
							data-hero-stack-card={stackedCards[1].direction.direction_id}
							className={`pointer-events-none absolute z-[2] flex aspect-[10/7] flex-col overflow-hidden inno-corner-md border border-[color-mix(in_srgb,var(--inno-border)_55%,var(--inno-surface))] bg-[color-mix(in_srgb,var(--inno-surface)_90%,transparent)] shadow-[0_10px_24px_-12px_rgba(16,32,72,0.22)] transition-transform duration-[var(--inno-dur-modal)] ${
								stackedCards[2]
									? "w-[46%] max-w-[148px] -translate-x-[58%] -translate-y-[19%] -rotate-[10deg] opacity-95 group-hover:-translate-x-[66%] group-hover:-translate-y-[24%] group-hover:-rotate-[13deg]"
									: "w-[52%] max-w-[164px] -translate-x-[38%] -translate-y-[16%] -rotate-[8deg] opacity-95 group-hover:-translate-x-[45%] group-hover:-translate-y-[22%] group-hover:-rotate-[11deg]"
							}`}
						>
							{renderStackedCardContent(stackedCards[1], "start")}
						</span>

						{/* Optional third back-right card */}
						{stackedCards[2] ? (
							<span
								aria-hidden="true"
								data-hero-stack-card={stackedCards[2].direction.direction_id}
								className="pointer-events-none absolute z-[1] flex aspect-[10/7] w-[46%] max-w-[146px] translate-x-[56%] -translate-y-[20%] rotate-[10deg] flex-col overflow-hidden inno-corner-md border border-[color-mix(in_srgb,var(--inno-border)_50%,var(--inno-surface))] bg-[color-mix(in_srgb,var(--inno-surface)_88%,transparent)] opacity-92 shadow-[0_10px_24px_-12px_rgba(16,32,72,0.2)] transition-transform duration-[var(--inno-dur-modal)] group-hover:translate-x-[64%] group-hover:-translate-y-[25%] group-hover:rotate-[13deg]"
							>
								{renderStackedCardContent(stackedCards[2], "end")}
							</span>
						) : null}
					</div>
				) : (
					<motion.img
						src={primaryTheme.bannerSrc}
						alt=""
						aria-hidden="true"
						animate={floatAnimate}
						transition={floatTransition}
						className="relative z-[1] h-[89%] w-full object-contain transition-transform duration-[var(--inno-dur-modal)] group-hover:scale-[1.025]"
					/>
				)}

				<span className="pointer-events-none absolute bottom-3 right-3 z-[4] rounded-[10px] border border-[var(--inno-border)]/70 bg-[var(--inno-surface)]/95 px-2.5 py-1 text-xs font-medium text-[var(--inno-accent)] opacity-0 shadow-xs transition-opacity duration-[var(--inno-dur-ui)] group-hover:opacity-100 group-focus-visible:opacity-100">
					{t("profile.themePicker.switchShort")}
				</span>
			</Button>

			{/* Left Narrative Column */}
			<div
				ref={introRef}
				className="pointer-events-none relative z-[1] w-full min-w-0 @[620px]:w-[66%] @[840px]:w-[61%]"
			>
				<Button
					variant="ghost"
					size="compact"
					shape="pill"
					onClick={onOpenBioEditor}
					className="pointer-events-auto -ml-2 h-7 gap-1.5 px-2.5 text-inno-caption font-medium text-[var(--inno-accent)] enabled:hover:bg-[var(--inno-surface)]/85 enabled:hover:text-[var(--inno-accent)]"
				>
					<AssetIcon
						src="/skill-icons/tutor.svg"
						size={18}
						fallback={<GraduationCap size={16} aria-hidden="true" />}
					/>
					<span>{t("profile.title")}</span>
					<PencilLine size={12} className="opacity-70" aria-hidden="true" />
				</Button>

				<h1
					title={heroHeadline}
					className="mt-2 mb-1 text-balance break-words text-xl @[840px]:text-2xl font-semibold leading-snug text-[var(--inno-text)]"
				>
					{heroHeadline}
				</h1>

				{/* Hidden measurement layer for 2-line semantic excerpt & single-row chip overflow */}
				<div
					aria-hidden="true"
					className="pointer-events-none invisible absolute left-0 right-0 top-0 h-0 overflow-hidden"
				>
					<p
						ref={meterRef}
						className="whitespace-pre-line break-words text-sm leading-[23px]"
					/>
					<div ref={tagRowRef} className="mt-3 flex flex-nowrap items-center gap-2 overflow-hidden">
						{activeDirections.map((dir, i) => renderDirectionTag(dir, i, true))}
						<Button
							variant="ghost"
							size="compact"
							shape="pill"
							tabIndex={-1}
							className="h-auto shrink-0 rounded-full border-0 px-2.5 pb-[4px] pt-[3px] text-xs font-normal"
						>
							+{activeDirections.length}
						</Button>
					</div>
				</div>

				{/* 2-line semantic excerpt with inline expand / collapse */}
				<div ref={shortReadRef} className="overflow-hidden">
					<p
						title={expanded || !isOverflowing ? undefined : content}
						className="whitespace-pre-line break-words text-sm leading-[23px] text-[var(--inno-text-muted)]"
					>
						{expanded ? content : shortText}
						{isOverflowing ? (
							<Button
								variant="ghost"
								size="compact"
								shape="pill"
								aria-expanded={expanded}
								onClick={handleToggleExpand}
								className="pointer-events-auto ml-2 inline-flex h-auto items-center gap-0.5 whitespace-nowrap rounded-md px-1 py-0 align-baseline text-inno-caption font-medium leading-[23px] text-[var(--inno-accent)] enabled:hover:bg-[var(--inno-surface)]/70 enabled:hover:text-[var(--inno-accent)]"
							>
								<span>
									{expanded
										? t("profile.overview.collapseBio")
										: t("profile.overview.expandBio")}
								</span>
								{expanded ? (
									<ChevronUp size={13} aria-hidden="true" />
								) : (
									<ChevronDown size={13} aria-hidden="true" />
								)}
							</Button>
						) : null}
					</p>
				</div>

				{/* Single-row active direction chips with dynamic `+N` overflow */}
				{activeDirections.length > 0 ? (
					<div className="pointer-events-auto mt-3 flex flex-nowrap items-center gap-2 overflow-hidden">
						{visibleDirs.map((dir, i) => renderDirectionTag(dir, i))}
						{hiddenDirCount > 0 ? (
							<Button
								variant="ghost"
								size="compact"
								shape="pill"
								aria-label={t("profile.overview.viewAllDirections")}
								onClick={onOpenBioEditor}
								className="h-auto shrink-0 rounded-full border-0 bg-[color-mix(in_srgb,var(--inno-surface)_84%,transparent)] px-2.5 pb-[4px] pt-[3px] text-xs font-normal tabular-nums text-[var(--inno-text-subtle)] enabled:hover:bg-[var(--inno-surface)] enabled:hover:text-[var(--inno-accent)]"
							>
								+{hiddenDirCount}
							</Button>
						) : null}
					</div>
				) : null}

				{/* 3 Inline Interactive Metrics */}
				<div className="pointer-events-auto mt-3.5 flex flex-wrap items-center gap-y-2">
					<Button
						variant="ghost"
						size="xs"
						onClick={onNavigateDue}
						className="-ml-2 h-auto gap-1.5 px-2 py-1 text-xs font-normal text-[var(--inno-text-muted)] @[840px]:gap-2 @[840px]:text-inno-caption enabled:hover:bg-transparent enabled:hover:text-[var(--inno-accent)]"
					>
						<strong className="text-xl font-semibold leading-none tabular-nums text-[var(--inno-text)]">
							{dueCount}
						</strong>
						<span>{t("profile.kpi.dueReview")}</span>
					</Button>
					<span aria-hidden="true" className="mx-2 h-4 w-px bg-[var(--inno-border-strong)] @[840px]:mx-3" />
					<Button
						variant="ghost"
						size="xs"
						onClick={onScrollMisconceptions}
						className="h-auto gap-1.5 px-2 py-1 text-xs font-normal text-[var(--inno-text-muted)] @[840px]:gap-2 @[840px]:text-inno-caption enabled:hover:bg-transparent enabled:hover:text-[var(--inno-accent)]"
					>
						<strong className="text-xl font-semibold leading-none tabular-nums text-[var(--inno-text)]">
							{openMisconceptionsCount}
						</strong>
						<span>{t("profile.sections.misconceptions")}</span>
					</Button>
					<span aria-hidden="true" className="mx-2 h-4 w-px bg-[var(--inno-border-strong)] @[840px]:mx-3" />
					<Button
						variant="ghost"
						size="xs"
						onClick={onNavigateGoals}
						className="h-auto gap-1.5 px-2 py-1 text-xs font-normal text-[var(--inno-text-muted)] @[840px]:gap-2 @[840px]:text-inno-caption enabled:hover:bg-transparent enabled:hover:text-[var(--inno-accent)]"
					>
						<strong className="text-xl font-semibold leading-none tabular-nums text-[var(--inno-text)]">
							{activeGoals.length}
						</strong>
						<span>{t("profile.kpi.activeGoals")}</span>
					</Button>
				</div>
			</div>
		</section>
	);
}
