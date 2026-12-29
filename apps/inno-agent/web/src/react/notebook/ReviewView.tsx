import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
	ArrowDownWideNarrow,
	ArrowUpNarrowWide,
	Check,
	CheckCircle2,
	ChevronDown,
	Filter,
	Search,
	X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { isMacDesktop } from "../../platform/desktop-bridge.js";
import { useAppStore } from "../../stores/app-store.js";
import { useChatStore } from "../../stores/chat-store.js";
import { useNotebookStore } from "../../stores/notebook-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import type { WikiPageDetail, WikiReview } from "../../types/wiki.js";
import {
	Button,
	cn,
	filterPillClass,
	focusWithoutTooltip,
	hasOpenModalDialog,
	IconButton,
	Input,
	Popover,
	PopoverContent,
	PopoverTrigger,
	Tooltip,
} from "../ui/index.js";
import { ReviewDialogs, type ReviewModalState } from "./ReviewDialogs.js";
import { ReviewItemRow } from "./ReviewItemRow.js";
import { followRowGrowth } from "./review-scroll-follow.js";
import {
	getOptionLabelKey,
	matchesReviewQuery,
	REVIEW_FILTER_KEYS,
	REVIEW_TYPE_ACCENT,
	sortReviews,
	type ReviewFilter,
	type ReviewSortOrder,
} from "./review-meta.js";

export interface ReviewViewProps {
	reviews: WikiReview[];
	onOpenPage: (path: string) => void;
	headerCenterHost?: HTMLDivElement | null;
	headerActionsHost?: HTMLDivElement | null;
}

/**
 * Complementary static container-query classes (relative to Notebook's `@container` topbar)
 * so the Reviews header stays strictly on a single row at every width: inline centered pills
 * when there is room, and a compact filter Popover trigger below the breakpoint.
 */
function getInlineFilterToggleClasses(
	visibleFilterCount: number,
	isEnglish: boolean,
): { inline: string; compact: string } {
	if (isEnglish) {
		if (visibleFilterCount <= 3) {
			return { inline: "@[880px]:flex", compact: "@[880px]:hidden" };
		}
		if (visibleFilterCount === 4) {
			return { inline: "@[980px]:flex", compact: "@[980px]:hidden" };
		}
		if (visibleFilterCount === 5) {
			return { inline: "@[1080px]:flex", compact: "@[1080px]:hidden" };
		}
		return { inline: "@[1180px]:flex", compact: "@[1180px]:hidden" };
	}
	if (visibleFilterCount <= 3) {
		return { inline: "@[820px]:flex", compact: "@[820px]:hidden" };
	}
	if (visibleFilterCount === 4) {
		return { inline: "@[900px]:flex", compact: "@[900px]:hidden" };
	}
	if (visibleFilterCount === 5) {
		return { inline: "@[980px]:flex", compact: "@[980px]:hidden" };
	}
	return { inline: "@[1060px]:flex", compact: "@[1060px]:hidden" };
}

function isEditableElement(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	const tag = target.tagName;
	return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function getShortcutHint(): string {
	if (isMacDesktop()) return "⌘ K";
	if (typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform ?? "")) {
		return "⌘ K";
	}
	return "Ctrl K";
}

export function ReviewView({
	reviews,
	onOpenPage,
	headerCenterHost = null,
	headerActionsHost = null,
}: ReviewViewProps) {
	const { t, i18n } = useTranslation();
	const allPages = useNotebookStore((s) => s.pages);
	const [filter, setFilter] = useState<ReviewFilter>("all");
	const [query, setQuery] = useState("");
	const [sortOrder, setSortOrder] = useState<ReviewSortOrder>("newest");
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [launchingId, setLaunchingId] = useState<string | null>(null);
	const [sentIds, setSentIds] = useState<ReadonlySet<string>>(() => new Set());
	const [modal, setModal] = useState<ReviewModalState | null>(null);
	const [filterMenuOpen, setFilterMenuOpen] = useState(false);
	const [narrowSearchOpen, setNarrowSearchOpen] = useState(false);

	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const searchWrapRef = useRef<HTMLDivElement | null>(null);
	const scrollContainerRef = useRef<HTMLDivElement | null>(null);
	const triggerRefs = useRef(new Map<string, HTMLButtonElement>());
	const articleRefs = useRef(new Map<string, HTMLElement>());
	const pageCacheRef = useRef(new Map<string, WikiPageDetail>());

	const pagesByPath = useMemo(() => new Map(allPages.map((page) => [page.path, page])), [allPages]);

	const counts = useMemo(() => {
		const map: Record<string, number> = { all: reviews.length };
		for (const item of reviews) {
			map[item.type] = (map[item.type] ?? 0) + 1;
		}
		return map;
	}, [reviews]);

	const filteredReviews = useMemo(() => {
		const normalizedQuery = query.trim().toLowerCase();
		const filtered = reviews.filter((review) => {
			if (filter !== "all" && review.type !== filter) return false;
			return matchesReviewQuery(review, normalizedQuery, pagesByPath);
		});
		return sortReviews(filtered, sortOrder);
	}, [reviews, filter, query, sortOrder, pagesByPath]);

	const expandedId = useMemo<string | null>(() => {
		if (!selectedId || filteredReviews.length === 0) return null;
		return filteredReviews.some((item) => item.id === selectedId) ? selectedId : null;
	}, [filteredReviews, selectedId]);

	// Reset active filter if that review category becomes empty after data refresh.
	useEffect(() => {
		if (filter !== "all" && (counts[filter] ?? 0) === 0) {
			setFilter("all");
		}
	}, [filter, counts]);

	// Anchor the toggled row while its height animates (prototype keeps scrollTop in sync with the motion).
	const followRef = useRef<{ id: string; startTop: number; opening: boolean } | null>(null);
	const stopFollowRef = useRef<(() => void) | null>(null);

	const beginFollow = useCallback((reviewId: string, opening: boolean) => {
		const article = articleRefs.current.get(reviewId);
		if (!article) return;
		followRef.current = { id: reviewId, startTop: article.getBoundingClientRect().top, opening };
	}, []);

	useLayoutEffect(() => {
		const pending = followRef.current;
		if (!pending) return;
		followRef.current = null;
		stopFollowRef.current?.();
		const container = scrollContainerRef.current;
		const article = articleRefs.current.get(pending.id);
		if (!container || !article) return;
		stopFollowRef.current = followRowGrowth({
			container,
			article,
			startTop: pending.startTop,
			opening: pending.opening,
		});
	}, [expandedId]);

	useEffect(() => () => stopFollowRef.current?.(), []);

	const expandById = useCallback(
		(reviewId: string, options: { focus?: boolean; scroll?: boolean } = {}) => {
			if (options.scroll && reviewId !== expandedId) beginFollow(reviewId, true);
			setSelectedId(reviewId);
			if (options.focus) {
				window.requestAnimationFrame(() => {
					const trigger = triggerRefs.current.get(reviewId);
					if (trigger) focusWithoutTooltip(trigger);
				});
			}
		},
		[beginFollow, expandedId],
	);

	const handleToggleItem = useCallback(
		(reviewId: string) => {
			const opening = expandedId !== reviewId;
			beginFollow(reviewId, opening);
			setSelectedId(opening ? reviewId : null);
		},
		[beginFollow, expandedId],
	);

	const handleFilterChange = useCallback((nextFilter: ReviewFilter) => {
		setFilter(nextFilter);
		setSelectedId(null);
		if (scrollContainerRef.current) {
			scrollContainerRef.current.scrollTop = 0;
		}
	}, []);

	const handleQueryChange = useCallback((nextQuery: string) => {
		setQuery(nextQuery);
		setSelectedId(null);
		if (scrollContainerRef.current) {
			scrollContainerRef.current.scrollTop = 0;
		}
	}, []);

	const handleToggleSort = useCallback(() => {
		setSortOrder((prev) => (prev === "newest" ? "oldest" : "newest"));
		setSelectedId(null);
		if (scrollContainerRef.current) {
			scrollContainerRef.current.scrollTop = 0;
		}
	}, []);

	const handleResetFilters = useCallback(() => {
		setFilter("all");
		setQuery("");
		setSelectedId(null);
	}, []);

	// Keyboard triage navigation: Cmd/Ctrl+K to search, ArrowUp/ArrowDown to step, Escape to clear/collapse.
	useEffect(() => {
		if (reviews.length === 0) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.isComposing || modal !== null || hasOpenModalDialog()) return;

			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
				const input = searchInputRef.current;
				if (!input) return;
				event.preventDefault();
				setNarrowSearchOpen(true);
				window.requestAnimationFrame(() => {
					searchInputRef.current?.focus();
					searchInputRef.current?.select();
				});
				return;
			}

			if (event.key === "Escape") {
				if (document.activeElement === searchInputRef.current || narrowSearchOpen) {
					event.preventDefault();
					handleQueryChange("");
					setNarrowSearchOpen(false);
					searchInputRef.current?.blur();
					return;
				}
				if (expandedId) {
					event.preventDefault();
					const closingId = expandedId;
					beginFollow(closingId, false);
					setSelectedId(null);
					const trigger = triggerRefs.current.get(closingId);
					if (trigger) focusWithoutTooltip(trigger);
				}
				return;
			}

			if (isEditableElement(document.activeElement)) return;
			if (event.metaKey || event.ctrlKey || event.altKey) return;

			if (event.key === "ArrowDown" || event.key === "ArrowUp") {
				if (filteredReviews.length === 0) return;
				event.preventDefault();
				const delta = event.key === "ArrowDown" ? 1 : -1;
				const currentIndex = expandedId
					? filteredReviews.findIndex((item) => item.id === expandedId)
					: -1;
				const nextIndex = currentIndex < 0
					? (delta > 0 ? 0 : filteredReviews.length - 1)
					: currentIndex + delta;
				const target = filteredReviews[nextIndex];
				if (target) {
					expandById(target.id, { focus: true, scroll: true });
				}
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [reviews.length, modal, expandedId, narrowSearchOpen, filteredReviews, beginFollow, expandById, handleQueryChange]);

	async function handleResolveInChat(review: WikiReview, optionLabel?: string) {
		if (launchingId || useChatStore.getState().isSending) return;
		setLaunchingId(review.id);
		try {
			if (!useSessionsStore.getState().currentSessionId) {
				await useSessionsStore.getState().createSessionWith();
			}
			if (!useSessionsStore.getState().currentSessionId) return;
			const optionKey = optionLabel ? getOptionLabelKey(optionLabel) : undefined;
			const localizedAction = optionLabel
				? (optionKey ? t(optionKey, { defaultValue: optionLabel }) : optionLabel)
				: "";
			const pageRefs = review.pages?.length ? review.pages.join(", ") : "";
			const prompt = localizedAction
				? t("notebook.reviews.chatPrompt", {
					action: localizedAction,
					type: t(`notebook.reviews.types.${review.type}`, { defaultValue: review.type }),
					title: review.title,
					description: review.description,
					pages: pageRefs,
					defaultValue: `请帮我处理笔记本中的这条待审阅事项（${localizedAction}）：\n- 类型：${review.type}\n- 标题：${review.title}\n- 说明：${review.description}${pageRefs ? `\n- 相关页面：${pageRefs}` : ""}`,
				})
				: t("notebook.reviews.chatPromptDefault", {
					type: t(`notebook.reviews.types.${review.type}`, { defaultValue: review.type }),
					title: review.title,
					description: review.description,
					pages: pageRefs,
					defaultValue: `请帮我处理笔记本中的这条待审阅事项：\n- 类型：${review.type}\n- 标题：${review.title}\n- 说明：${review.description}${pageRefs ? `\n- 相关页面：${pageRefs}` : ""}`,
				});
			setSentIds((prev) => {
				const next = new Set(prev);
				next.add(review.id);
				return next;
			});
			useAppStore.getState().setPage("chat");
			void useChatStore.getState().send(prompt);
		} finally {
			setLaunchingId(null);
		}
	}

	if (reviews.length === 0) {
		return (
			<div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
				<span className="grid h-11 w-11 place-items-center rounded-2xl bg-[var(--inno-surface-muted)] text-[var(--inno-text-subtle)]">
					<CheckCircle2 size={20} aria-hidden="true" />
				</span>
				<p className="text-sm text-[var(--inno-text-muted)]">{t("notebook.reviews.empty")}</p>
			</div>
		);
	}

	const visibleFilterKeys = useMemo(
		() => REVIEW_FILTER_KEYS.filter((key) => key === "all" || (counts[key] ?? 0) > 0),
		[counts],
	);

	const isEnglish = Boolean(i18n.resolvedLanguage?.toLowerCase().startsWith("en"));
	const filterToggleClasses = getInlineFilterToggleClasses(visibleFilterKeys.length, isEnglish);
	const shortcutHint = getShortcutHint();
	const sortLabel = sortOrder === "newest"
		? t("notebook.reviews.sortNewest", "最新优先")
		: t("notebook.reviews.sortOldest", "最早优先");
	const searchPlaceholder = t("notebook.reviews.searchPlaceholder", "搜索待审阅…");
	const activeFilterLabel = filter === "all"
		? t("notebook.graph.filterButton", "筛选")
		: t(`notebook.reviews.types.${filter}`, { defaultValue: filter });
	const activeFilterCount = counts[filter] ?? 0;
	const activeFilterDot = filter === "all" ? null : REVIEW_TYPE_ACCENT[filter].dot;
	const useTopbarPortal = Boolean(headerActionsHost);
	const searchExpanded = narrowSearchOpen || query.length > 0;

	const openNarrowSearch = () => {
		setNarrowSearchOpen(true);
		window.requestAnimationFrame(() => {
			searchInputRef.current?.focus();
		});
	};

	const closeNarrowSearch = () => {
		handleQueryChange("");
		setNarrowSearchOpen(false);
		searchInputRef.current?.blur();
	};

	const searchControl = (
		<>
			{/* Narrow-screen search trigger (< 680px in portaled topbar); expands cleanly over the same single row */}
			{useTopbarPortal ? (
				<Tooltip label={searchPlaceholder} side="bottom">
					<IconButton
						size="sm"
						shape="pill"
						aria-label={searchPlaceholder}
						onClick={openNarrowSearch}
						className={cn(
							"h-8 w-8 shrink-0 border border-[var(--inno-border)] bg-[var(--inno-surface-muted)]/75 text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)] @[680px]:hidden",
							searchExpanded && "hidden",
						)}
					>
						<Search size={14} aria-hidden="true" />
					</IconButton>
				</Tooltip>
			) : null}

			<div
				ref={searchWrapRef}
				onBlur={(event) => {
					if (!useTopbarPortal || query.length > 0) return;
					if (event.relatedTarget && searchWrapRef.current?.contains(event.relatedTarget)) return;
					setNarrowSearchOpen(false);
				}}
				className={cn(
					"items-center @[680px]:static @[680px]:z-auto @[680px]:flex @[680px]:bg-transparent @[680px]:px-0",
					useTopbarPortal
						? searchExpanded
							? "absolute inset-0 z-10 flex bg-[var(--inno-chat-bg)] px-5"
							: "hidden"
						: "flex",
				)}
			>
				<div
					className={cn(
						"flex h-8 items-center gap-1.5 rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface-muted)]/75 px-3 transition-[background-color,border-color] duration-[var(--inno-dur-ui)] focus-within:border-[var(--inno-border-strong)] focus-within:bg-[var(--inno-surface)]",
						useTopbarPortal
							? "w-full @[680px]:w-[clamp(140px,15vw,210px)]"
							: "w-[clamp(148px,20vw,220px)] max-w-full",
					)}
				>
					<Search size={13} aria-hidden="true" className="shrink-0 text-[var(--inno-text-subtle)]" />
					<Input
						ref={searchInputRef}
						variant="bare"
						type="text"
						value={query}
						aria-label={searchPlaceholder}
						placeholder={searchPlaceholder}
						onChange={(event) => handleQueryChange(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && filteredReviews.length > 0) {
								event.preventDefault();
								searchInputRef.current?.blur();
								expandById(filteredReviews[0].id, { focus: true, scroll: true });
							}
						}}
						className="min-w-0 flex-1 text-xs"
					/>
					{query ? (
						<IconButton
							size="compact"
							shape="pill"
							aria-label={t("common.clear", "清除")}
							title={t("common.clear", "清除")}
							onClick={() => {
								handleQueryChange("");
								searchInputRef.current?.focus();
							}}
						>
							<X size={12} />
						</IconButton>
					) : narrowSearchOpen && useTopbarPortal ? (
						<IconButton
							size="compact"
							shape="pill"
							aria-label={t("common.close", "关闭")}
							title={t("common.close", "关闭")}
							onClick={closeNarrowSearch}
							className="@[680px]:hidden"
						>
							<X size={12} />
						</IconButton>
					) : (
						<kbd className="pointer-events-none hidden shrink-0 font-sans text-[length:var(--inno-font-size-2xs)] leading-none text-[var(--inno-text-subtle)] @[820px]:inline">
							{shortcutHint}
						</kbd>
					)}
				</div>
			</div>
		</>
	);

	const filterNav = (portaled: boolean) => (
		<nav
			aria-label={t("notebook.reviews.filterAriaLabel", "审阅类型")}
			className={
				portaled
					? `order-2 hidden min-w-0 flex-1 flex-nowrap items-center justify-center gap-0.5 ${filterToggleClasses.inline}`
					: "flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto"
			}
		>
			{visibleFilterKeys.map((key) => {
				const count = counts[key] ?? 0;
				const active = filter === key;
				const dotColor = key === "all" ? null : REVIEW_TYPE_ACCENT[key].dot;
				return (
					<Button
						key={key}
						variant="ghost"
						size="xs"
						shape="pill"
						aria-pressed={active}
						onClick={() => handleFilterChange(key)}
						className={`shrink-0 gap-1 px-2 ${filterPillClass(active)}`}
					>
						{dotColor ? (
							<span
								aria-hidden="true"
								className="h-[7px] w-[7px] shrink-0 rounded-full"
								style={{ backgroundColor: dotColor }}
							/>
						) : null}
						<span>{t(`notebook.reviews.types.${key}`, { defaultValue: key })}</span>
						<span className={active ? "opacity-80" : "text-[var(--inno-text-subtle)]"}>
							{count}
						</span>
					</Button>
				);
			})}
		</nav>
	);

	const compactFilterTrigger = (
		<Popover open={filterMenuOpen} onOpenChange={setFilterMenuOpen}>
			<PopoverTrigger asChild>
				<Button
					variant="ghost"
					size="xs"
					shape="pill"
					aria-label={
						filter === "all"
							? t("notebook.graph.filterButton", "筛选")
							: `${activeFilterLabel} ${activeFilterCount}`
					}
					title={
						filter === "all"
							? t("notebook.reviews.filterAriaLabel", "审阅类型")
							: `${activeFilterLabel} (${activeFilterCount})`
					}
					className={cn(
						"h-8 w-8 shrink-0 justify-center gap-1.5 border px-0 text-xs @[520px]:w-auto @[520px]:px-2.5",
						filterToggleClasses.compact,
						filter === "all"
							? "border-[var(--inno-border)] bg-[var(--inno-surface-muted)]/75 text-[var(--inno-text-muted)] enabled:hover:text-[var(--inno-text)]"
							: "border-[color-mix(in_srgb,var(--inno-accent)_28%,transparent)] bg-[var(--inno-accent-soft)] font-medium text-[var(--inno-accent)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]",
					)}
				>
					{activeFilterDot ? (
						<span
							aria-hidden="true"
							className="h-[7px] w-[7px] shrink-0 rounded-full"
							style={{ backgroundColor: activeFilterDot }}
						/>
					) : (
						<Filter size={13} aria-hidden="true" className="shrink-0 text-[var(--inno-text-subtle)]" />
					)}
					<span className="hidden max-w-[84px] truncate @[520px]:inline">
						{activeFilterLabel}
					</span>
					{filter !== "all" ? (
						<span className="hidden opacity-80 tabular-nums @[520px]:inline">
							{activeFilterCount}
						</span>
					) : null}
					<ChevronDown size={12} aria-hidden="true" className="hidden shrink-0 opacity-70 @[520px]:inline" />
				</Button>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-52 p-1.5">
				<div className="px-2.5 pt-1 pb-1.5 text-xs font-medium text-[var(--inno-text-subtle)]">
					{t("notebook.reviews.filterAriaLabel", "审阅类型")}
				</div>
				<div className="space-y-0.5">
					{visibleFilterKeys.map((key) => {
						const count = counts[key] ?? 0;
						const active = filter === key;
						const dotColor = key === "all" ? null : REVIEW_TYPE_ACCENT[key].dot;
						return (
							<Button
								key={key}
								variant="ghost"
								size="sm"
								aria-pressed={active}
								onClick={() => {
									handleFilterChange(key);
									setFilterMenuOpen(false);
								}}
								className={cn(
									"h-8 w-full justify-between rounded-lg px-2.5 text-xs",
									active
										? "bg-[var(--inno-surface-muted)]/70 font-medium text-[var(--inno-text)]"
										: "font-normal text-[var(--inno-text-muted)]",
								)}
							>
								<span className="flex min-w-0 items-center gap-2">
									{dotColor ? (
										<span
											aria-hidden="true"
											className="h-2 w-2 shrink-0 rounded-full"
											style={{ backgroundColor: dotColor }}
										/>
									) : (
										<span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-[var(--inno-text-subtle)]/40" />
									)}
									<span className="truncate">{t(`notebook.reviews.types.${key}`, { defaultValue: key })}</span>
								</span>
								<span className="flex shrink-0 items-center gap-1.5 tabular-nums text-[var(--inno-text-subtle)]">
									<span>{count}</span>
									<Check
										size={13}
										aria-hidden="true"
										className={active ? "text-[var(--inno-text)] opacity-100" : "opacity-0"}
									/>
								</span>
							</Button>
						);
					})}
				</div>
			</PopoverContent>
		</Popover>
	);

	const rightControls = (
		<div className="flex shrink-0 flex-nowrap items-center gap-1.5">
			{useTopbarPortal && headerCenterHost ? compactFilterTrigger : null}
			<Tooltip label={sortLabel} side="bottom">
				<Button
					variant="ghost"
					size="xs"
					shape="pill"
					aria-label={sortLabel}
					onClick={handleToggleSort}
					className={cn(
						"h-8 shrink-0 gap-1 text-xs text-[var(--inno-text-subtle)] enabled:hover:text-[var(--inno-text)]",
						useTopbarPortal
							? "w-8 justify-center px-0 @[800px]:w-auto @[800px]:px-2"
							: "px-2",
					)}
				>
					{sortOrder === "newest" ? (
						<ArrowDownWideNarrow size={14} aria-hidden="true" />
					) : (
						<ArrowUpNarrowWide size={14} aria-hidden="true" />
					)}
					<span className={useTopbarPortal ? "hidden @[800px]:inline" : undefined}>
						{sortLabel}
					</span>
				</Button>
			</Tooltip>
			{searchControl}
		</div>
	);

	return (
		<div className="@container/review-stream flex h-full min-h-0 flex-col bg-[var(--inno-chat-bg)]">
			{headerCenterHost ? createPortal(filterNav(true), headerCenterHost) : null}
			{headerActionsHost
				? createPortal(
					headerCenterHost ? rightControls : (
						<div className="flex min-w-0 flex-1 flex-nowrap items-center justify-between gap-2">
							{filterNav(false)}
							{rightControls}
						</div>
					),
					headerActionsHost,
				)
				: null}

			{/* Standalone fallback bar when rendered without Notebook's topbar host */}
			{!useTopbarPortal ? (
				<div className="relative z-10 shrink-0 bg-[var(--inno-chat-bg)]">
					<div className="mx-auto flex w-full max-w-[1040px] flex-nowrap items-center justify-between gap-2.5 px-5 pt-2 pb-2.5 @[640px]/review-stream:px-6">
						{filterNav(false)}
						{rightControls}
					</div>
					<div
						aria-hidden="true"
						className="pointer-events-none absolute inset-x-0 top-full h-6"
						style={{
							background: "linear-gradient(to bottom, var(--inno-chat-bg) 0%, color-mix(in srgb, var(--inno-chat-bg) 72%, transparent) 40%, transparent 100%)",
						}}
					/>
				</div>
			) : null}

			{/* Dedicated scrollable single-focus review stream */}
			<div
				ref={scrollContainerRef}
				className="inno-centered-scroll min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] [scroll-padding-block:20px]"
			>
				<div className="mx-auto w-full max-w-[1040px] px-5 pt-5 pb-14 @[640px]/review-stream:px-6">
					{filteredReviews.length === 0 ? (
						<div className="flex min-h-[240px] flex-col items-center justify-center gap-3 text-center">
							<span className="grid h-10 w-10 place-items-center rounded-2xl bg-[var(--inno-surface-muted)] text-[var(--inno-text-subtle)]">
								<Search size={18} aria-hidden="true" />
							</span>
							<p className="text-sm text-[var(--inno-text-muted)]">
								{t("notebook.reviews.noMatches", "当前筛选条件下暂无待审阅事项。")}
							</p>
							<Button variant="link" size="xs" onClick={handleResetFilters}>
								{t("notebook.reviews.resetFilters", "清空筛选")}
							</Button>
						</div>
					) : (
						<div>
							{filteredReviews.map((review) => (
								<ReviewItemRow
									key={review.id}
									review={review}
									expanded={expandedId === review.id}
									isBusy={launchingId === review.id}
									sent={sentIds.has(review.id)}
									pagesByPath={pagesByPath}
									onToggle={() => handleToggleItem(review.id)}
									onPreviewPage={(path) => setModal({ kind: "page", path })}
									onComparePages={(pages) => setModal({ kind: "compare", pages })}
									onSearchKeyword={(keyword) => setModal({ kind: "keyword", keyword })}
									onResolve={(optionLabel) => void handleResolveInChat(review, optionLabel)}
									registerTriggerRef={(node) => {
										if (node) triggerRefs.current.set(review.id, node);
										else triggerRefs.current.delete(review.id);
									}}
									registerArticleRef={(node) => {
										if (node) articleRefs.current.set(review.id, node);
										else articleRefs.current.delete(review.id);
									}}
								/>
							))}
						</div>
					)}
				</div>
			</div>

			<ReviewDialogs
				modal={modal}
				allPages={allPages}
				allReviews={reviews}
				pagesByPath={pagesByPath}
				pageCacheRef={pageCacheRef}
				onChangeModal={setModal}
				onOpenPage={onOpenPage}
				onFilterSidebarKeyword={(keyword) => useNotebookStore.getState().setSearchQuery(keyword)}
			/>
		</div>
	);
}
