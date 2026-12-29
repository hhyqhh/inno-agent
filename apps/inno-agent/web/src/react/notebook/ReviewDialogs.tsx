import { useEffect, useMemo, useState, type MutableRefObject } from "react";
import { AlertCircle, ArrowLeft, BookOpen, ChevronRight, Columns2, Search, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { getWikiPage } from "../../api/wiki.js";
import type { WikiPageDetail, WikiPageSummary, WikiReview } from "../../types/wiki.js";
import { parseFrontmatter } from "../../utils/frontmatter.js";
import { extensionOf, kindFromName } from "../chat/smart-input/kinds.js";
import { FileTypeIcon } from "../FileTypeIcon.js";
import { MarkdownArtifact } from "../MarkdownArtifact.js";
import {
	Button,
	Dialog,
	IconButton,
	Select,
	SelectContent,
	SelectOption,
	SelectTrigger,
	SelectValue,
	Spinner,
} from "../ui/index.js";
import { findPagesForKeyword, resolveReviewPage } from "./review-meta.js";
import { getTypeBadgeStyle, getTypeColor, graphCategory } from "./wiki-type-meta.js";

export type ReviewModalState =
	| { kind: "page"; path: string; backKeyword?: string }
	| { kind: "compare"; pages: readonly string[] }
	| { kind: "keyword"; keyword: string };

interface PageLoadState {
	detail: WikiPageDetail | null;
	loading: boolean;
	error: string | null;
}

function useWikiPageDetail(
	path: string | null,
	cacheRef: MutableRefObject<Map<string, WikiPageDetail>>,
): PageLoadState {
	const [state, setState] = useState<PageLoadState>(() => {
		if (!path) return { detail: null, loading: false, error: null };
		const cached = cacheRef.current.get(path);
		return cached
			? { detail: cached, loading: false, error: null }
			: { detail: null, loading: true, error: null };
	});

	useEffect(() => {
		if (!path) {
			setState({ detail: null, loading: false, error: null });
			return;
		}
		const cached = cacheRef.current.get(path);
		if (cached) {
			setState({ detail: cached, loading: false, error: null });
			return;
		}
		let cancelled = false;
		setState({ detail: null, loading: true, error: null });
		void getWikiPage(path)
			.then((detail) => {
				cacheRef.current.set(path, detail);
				if (!cancelled) {
					setState({ detail, loading: false, error: null });
				}
			})
			.catch((err) => {
				if (!cancelled) {
					setState({
						detail: null,
						loading: false,
						error: err instanceof Error ? err.message : String(err),
					});
				}
			});
		return () => {
			cancelled = true;
		};
	}, [path, cacheRef]);

	return state;
}

function WikiPageBodyPane({
	path,
	pagesByPath,
	cacheRef,
	showTitle = true,
}: {
	path: string;
	pagesByPath: ReadonlyMap<string, WikiPageSummary>;
	cacheRef: MutableRefObject<Map<string, WikiPageDetail>>;
	showTitle?: boolean;
}) {
	const { t } = useTranslation();
	const { detail, loading, error } = useWikiPageDetail(path, cacheRef);
	const resolved = useMemo(() => resolveReviewPage(path, pagesByPath), [path, pagesByPath]);
	const parsed = useMemo(() => (detail ? parseFrontmatter(detail.content) : null), [detail]);

	const displayTitle = parsed?.frontmatter?.title?.trim() || resolved.title;
	const displayType = parsed?.frontmatter?.type ?? resolved.type;
	const typeCat = displayType ? graphCategory(displayType) : undefined;
	const badgeStyle = displayType ? getTypeBadgeStyle(displayType) : undefined;
	const dotColor = displayType ? getTypeColor(displayType) : undefined;

	if (loading) {
		return (
			<div className="flex min-h-[220px] items-center justify-center gap-2 text-xs text-[var(--inno-text-subtle)]">
				<Spinner size={15} />
				<span>{t("notebook.reviews.loadingPage", "正在加载页面…")}</span>
			</div>
		);
	}

	if (error || !parsed) {
		return (
			<div className="flex min-h-[200px] flex-col items-center justify-center gap-2 px-4 text-center">
				<AlertCircle size={18} className="text-[var(--inno-danger)]" />
				<div className="text-sm font-medium text-[var(--inno-text)]">
					{t("notebook.page.loadError", "加载笔记失败")}
				</div>
				<div className="max-w-sm break-all text-xs text-[var(--inno-text-subtle)]">{error || path}</div>
			</div>
		);
	}

	return (
		<div className="min-w-0">
			<div className="mb-4 border-b border-[var(--inno-border)] pb-3.5">
				<div className="flex flex-wrap items-center gap-2">
					{typeCat && badgeStyle ? (
						<span
							className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium"
							style={badgeStyle}
						>
							<span
								aria-hidden="true"
								className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
								style={{ backgroundColor: dotColor }}
							/>
							{t(`notebook.types.${typeCat}`, { defaultValue: typeCat })}
						</span>
					) : null}
					<span className="min-w-0 truncate font-mono text-xs text-[var(--inno-text-subtle)]">
						{path}
					</span>
				</div>
				{showTitle ? (
					<h3 className="mt-2 text-base font-semibold leading-snug text-[var(--inno-text)] [overflow-wrap:anywhere]">
						{displayTitle}
					</h3>
				) : null}
			</div>
			<div className="min-w-0">
				<MarkdownArtifact content={parsed.body} compact />
			</div>
		</div>
	);
}

export interface ReviewDialogsProps {
	modal: ReviewModalState | null;
	allPages: readonly WikiPageSummary[];
	allReviews: readonly WikiReview[];
	pagesByPath: ReadonlyMap<string, WikiPageSummary>;
	pageCacheRef: MutableRefObject<Map<string, WikiPageDetail>>;
	onChangeModal: (next: ReviewModalState | null) => void;
	onOpenPage: (path: string) => void;
	onFilterSidebarKeyword: (keyword: string) => void;
}

export function ReviewDialogs({
	modal,
	allPages,
	allReviews,
	pagesByPath,
	pageCacheRef,
	onChangeModal,
	onOpenPage,
	onFilterSidebarKeyword,
}: ReviewDialogsProps) {
	const { t } = useTranslation();

	if (!modal) return null;

	if (modal.kind === "compare") {
		return (
			<ComparePagesDialog
				pages={modal.pages}
				pagesByPath={pagesByPath}
				pageCacheRef={pageCacheRef}
				onClose={() => onChangeModal(null)}
				onOpenPage={(path) => {
					onChangeModal(null);
					onOpenPage(path);
				}}
			/>
		);
	}

	if (modal.kind === "keyword") {
		const matched = findPagesForKeyword(modal.keyword, allPages, allReviews);
		return (
			<Dialog
				label={t("notebook.reviews.keywordDialogTitle", {
					keyword: modal.keyword,
					defaultValue: `搜索笔记 · ${modal.keyword}`,
				})}
				onClose={() => onChangeModal(null)}
				className="w-[min(560px,94vw)]"
			>
				<div className="flex max-h-[82dvh] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-surface)] shadow-[var(--inno-shadow-panel)]">
					<header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--inno-border)] px-5 py-3.5">
						<div className="flex min-w-0 items-center gap-2">
							<Search size={15} className="shrink-0 text-[var(--inno-accent)]" aria-hidden="true" />
							<h2 className="truncate text-base font-semibold text-[var(--inno-text)]">
								{t("notebook.reviews.keywordDialogTitle", {
									keyword: modal.keyword,
									defaultValue: `搜索笔记 · ${modal.keyword}`,
								})}
							</h2>
							<span className="shrink-0 text-xs text-[var(--inno-text-subtle)]">{matched.length}</span>
						</div>
						<IconButton
							size="xs"
							shape="pill"
							aria-label={t("common.close", "关闭")}
							onClick={() => onChangeModal(null)}
						>
							<X size={15} />
						</IconButton>
					</header>

					<div className="inno-stable-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
						{matched.length === 0 ? (
							<div className="flex min-h-[160px] flex-col items-center justify-center gap-2 text-center text-sm text-[var(--inno-text-muted)]">
								<Search size={20} className="text-[var(--inno-text-subtle)]" aria-hidden="true" />
								<span>{t("notebook.reviews.noKeywordMatches", "未找到包含该关键词的笔记页面")}</span>
							</div>
						) : (
							<div className="flex flex-col gap-1.5">
								{matched.map((page) => {
									const resolved = resolveReviewPage(page.path, pagesByPath);
									const typeCat = resolved.type ? graphCategory(resolved.type) : undefined;
									const dotColor = resolved.type ? getTypeColor(resolved.type) : undefined;
									return (
										<Button
											key={page.path}
											variant="ghost"
											size="sm"
											className="flex h-auto min-h-[44px] w-full items-center justify-start gap-3 rounded-xl px-3 py-2 text-left whitespace-normal"
											onClick={() =>
												onChangeModal({ kind: "page", path: page.path, backKeyword: modal.keyword })
											}
										>
											<FileTypeIcon
												variant="badge"
												kind={kindFromName(page.path)}
												ext={extensionOf(page.path)}
												size={26}
											/>
											<span className="min-w-0 flex-1">
												<span className="block truncate text-sm font-medium leading-[20px] text-[var(--inno-text)]">
													{resolved.title}
												</span>
												{page.bodyPreview ? (
													<span className="mt-0.5 block truncate text-xs font-normal leading-[16px] text-[var(--inno-text-subtle)]">
														{page.bodyPreview}
													</span>
												) : null}
											</span>
											{typeCat ? (
												<span className="inline-flex shrink-0 items-center gap-1 text-xs font-normal text-[var(--inno-text-subtle)]">
													{dotColor ? (
														<span
															aria-hidden="true"
															className="h-1.5 w-1.5 shrink-0 rounded-full"
															style={{ backgroundColor: dotColor }}
														/>
													) : null}
													<span>{t(`notebook.types.${typeCat}`, { defaultValue: typeCat })}</span>
												</span>
											) : null}
											<ChevronRight size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
										</Button>
									);
								})}
							</div>
						)}
					</div>

					<footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--inno-border)] bg-[var(--inno-surface-raised)] px-5 py-3">
						<Button
							variant="ghost"
							size="xs"
							shape="pill"
							onClick={() => {
								onFilterSidebarKeyword(modal.keyword);
								onChangeModal(null);
							}}
						>
							<Search size={12} />
							<span>{t("notebook.reviews.filterInSidebar", "在侧栏筛选")}</span>
						</Button>
						<Button variant="secondary" size="xs" shape="pill" onClick={() => onChangeModal(null)}>
							{t("common.close", "关闭")}
						</Button>
					</footer>
				</div>
			</Dialog>
		);
	}

	// modal.kind === "page"
	const resolved = resolveReviewPage(modal.path, pagesByPath);
	return (
		<Dialog
			label={t("notebook.reviews.pagePreviewTitle", "页面预览")}
			onClose={() => onChangeModal(null)}
			className="w-[min(640px,94vw)]"
		>
			<div className="flex max-h-[84dvh] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-surface)] shadow-[var(--inno-shadow-panel)]">
				<header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--inno-border)] px-5 py-3.5">
					<div className="flex min-w-0 items-center gap-2.5">
						<FileTypeIcon
							variant="badge"
							kind={kindFromName(modal.path)}
							ext={extensionOf(modal.path)}
							size={20}
						/>
						<h2 className="truncate text-base font-semibold text-[var(--inno-text)]">
							{resolved.title}
						</h2>
					</div>
					<IconButton
						size="xs"
						shape="pill"
						aria-label={t("common.close", "关闭")}
						onClick={() => onChangeModal(null)}
					>
						<X size={15} />
					</IconButton>
				</header>

				<div className="inno-stable-scroll min-h-0 flex-1 overflow-y-auto px-5 py-4">
					<WikiPageBodyPane
						path={modal.path}
						pagesByPath={pagesByPath}
						cacheRef={pageCacheRef}
						showTitle={false}
					/>
				</div>

				<footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--inno-border)] bg-[var(--inno-surface-raised)] px-5 py-3">
					<div>
						{modal.backKeyword ? (
							<Button
								variant="ghost"
								size="xs"
								shape="pill"
								onClick={() => onChangeModal({ kind: "keyword", keyword: modal.backKeyword! })}
							>
								<ArrowLeft size={13} />
								<span>{t("notebook.reviews.backToResults", "返回搜索结果")}</span>
							</Button>
						) : null}
					</div>
					<div className="flex items-center gap-2">
						<Button variant="secondary" size="xs" shape="pill" onClick={() => onChangeModal(null)}>
							{t("common.close", "关闭")}
						</Button>
						<Button
							variant="primary"
							size="xs"
							shape="pill"
							onClick={() => {
								onChangeModal(null);
								onOpenPage(modal.path);
							}}
						>
							<BookOpen size={13} />
							<span>{t("notebook.page.openInNotebook", "在笔记本中打开")}</span>
						</Button>
					</div>
				</footer>
			</div>
		</Dialog>
	);
}

function ComparePagesDialog({
	pages,
	pagesByPath,
	pageCacheRef,
	onClose,
	onOpenPage,
}: {
	pages: readonly string[];
	pagesByPath: ReadonlyMap<string, WikiPageSummary>;
	pageCacheRef: MutableRefObject<Map<string, WikiPageDetail>>;
	onClose: () => void;
	onOpenPage: (path: string) => void;
}) {
	const { t } = useTranslation();
	const [selection, setSelection] = useState<[number, number]>(() => [0, Math.min(1, Math.max(0, pages.length - 1))]);

	useEffect(() => {
		setSelection([0, Math.min(1, Math.max(0, pages.length - 1))]);
	}, [pages]);

	const resolvedOptions = useMemo(
		() => pages.map((path) => resolveReviewPage(path, pagesByPath)),
		[pages, pagesByPath],
	);

	function handleSelectPane(paneIndex: 0 | 1, nextIndex: number) {
		setSelection((prev) => {
			const otherIndex: 0 | 1 = paneIndex === 0 ? 1 : 0;
			const next: [number, number] = [prev[0], prev[1]];
			if (prev[otherIndex] === nextIndex) {
				next[otherIndex] = prev[paneIndex];
			}
			next[paneIndex] = nextIndex;
			return next;
		});
	}

	return (
		<Dialog
			label={t("notebook.reviews.compareDialogTitle", "对照相关页面")}
			onClose={onClose}
			className="w-[min(920px,94vw)]"
		>
			<div className="@container/review-compare flex h-[min(78dvh,720px)] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-surface)] shadow-[var(--inno-shadow-panel)]">
				<header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--inno-border)] px-5 py-3.5">
					<div className="flex min-w-0 items-center gap-2">
						<Columns2 size={16} className="shrink-0 text-[var(--inno-accent)]" aria-hidden="true" />
						<h2 className="truncate text-base font-semibold text-[var(--inno-text)]">
							{t("notebook.reviews.compareDialogTitle", "对照相关页面")}
						</h2>
					</div>
					<IconButton
						size="xs"
						shape="pill"
						aria-label={t("common.close", "关闭")}
						onClick={onClose}
					>
						<X size={15} />
					</IconButton>
				</header>

				<div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[var(--inno-border)] overflow-hidden @[640px]/review-compare:grid-cols-2 @[640px]/review-compare:divide-x @[640px]/review-compare:divide-y-0">
					{([0, 1] as const).map((paneIndex) => {
						const selectedIndex = selection[paneIndex];
						const activePath = pages[selectedIndex];
						if (!activePath) return null;
						const paneLabel =
							paneIndex === 0
								? t("notebook.reviews.compareLeftPane", "左侧页面")
								: t("notebook.reviews.compareRightPane", "右侧页面");
						return (
							<section key={paneIndex} className="flex min-h-0 min-w-0 flex-col overflow-hidden">
								<div className="flex shrink-0 items-center gap-2 border-b border-[var(--inno-border)] bg-[var(--inno-surface-raised)] px-4 py-2.5">
									<div className="min-w-0 flex-1">
										<Select
											value={String(selectedIndex)}
											onValueChange={(value) => handleSelectPane(paneIndex, Number(value))}
										>
											<SelectTrigger
												aria-label={paneLabel}
												className="h-8 w-full text-xs"
											>
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{resolvedOptions.map((item, idx) => (
													<SelectOption
														key={item.path}
														value={String(idx)}
														label={item.title}
													/>
												))}
											</SelectContent>
										</Select>
									</div>
									<IconButton
										size="xs"
										shape="pill"
										title={t("notebook.page.openInNotebook", "在笔记本中打开")}
										aria-label={t("notebook.page.openInNotebook", "在笔记本中打开")}
										onClick={() => onOpenPage(activePath)}
									>
										<BookOpen size={14} />
									</IconButton>
								</div>

								<div className="inno-stable-scroll min-h-0 flex-1 overflow-y-auto px-5 py-4">
									<WikiPageBodyPane
										path={activePath}
										pagesByPath={pagesByPath}
										cacheRef={pageCacheRef}
									/>
								</div>
							</section>
						);
					})}
				</div>
			</div>
		</Dialog>
	);
}
