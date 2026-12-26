import { useMemo, useState } from "react";
import { FileText, MessageSquare, Search, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../../stores/app-store.js";
import { useChatStore } from "../../stores/chat-store.js";
import { useNotebookStore } from "../../stores/notebook-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import type { WikiReview } from "../../types/wiki.js";
import {
	Button,
	IconButton,
	Input,
	Tooltip,
	WORKBENCH_PAGE_CONTAINER_CLASS,
	WORKBENCH_PAGE_SCROLL_CLASS,
	WORKBENCH_PAGE_SEARCH_CLASS,
} from "../ui/index.js";

interface ReviewViewProps {
	reviews: WikiReview[];
	onOpenPage: (path: string) => void;
}

type ReviewFilter = "all" | WikiReview["type"];

const REVIEW_FILTER_KEYS: ReviewFilter[] = [
	"all",
	"contradiction",
	"duplicate",
	"missing-page",
	"suggestion",
	"confirm",
];

function reviewTypeBadgeClass(type: WikiReview["type"]): string {
	switch (type) {
		case "contradiction":
			return "bg-[var(--inno-danger-bg)] text-[var(--inno-danger)]";
		case "duplicate":
		case "confirm":
			return "bg-[var(--inno-warning-bg)] text-[var(--inno-warning)]";
		case "missing-page":
			return "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]";
		case "suggestion":
			return "bg-[var(--inno-success-bg)] text-[var(--inno-success)]";
		default:
			return "bg-[var(--inno-surface-muted)] text-[var(--inno-text-muted)]";
	}
}

const OPTION_LABEL_KEYS: Record<string, string> = {
	"create page": "notebook.reviews.options.createPage",
	skip: "notebook.reviews.options.skip",
	merge: "notebook.reviews.options.merge",
	keep: "notebook.reviews.options.keep",
	update: "notebook.reviews.options.update",
	ignore: "notebook.reviews.options.ignore",
	approve: "notebook.reviews.options.approve",
	dismiss: "notebook.reviews.options.dismiss",
};

function getOptionLabelKey(label: string): string | undefined {
	return OPTION_LABEL_KEYS[label.trim().toLowerCase()];
}

export function ReviewView({ reviews, onOpenPage }: ReviewViewProps) {
	const { t } = useTranslation();
	const [filter, setFilter] = useState<ReviewFilter>("all");
	const [query, setQuery] = useState("");
	const [launchingId, setLaunchingId] = useState<string | null>(null);

	const counts = useMemo(() => {
		const map: Record<string, number> = { all: reviews.length };
		for (const item of reviews) {
			map[item.type] = (map[item.type] ?? 0) + 1;
		}
		return map;
	}, [reviews]);

	const filteredReviews = useMemo(() => {
		const q = query.trim().toLowerCase();
		return reviews.filter((review) => {
			if (filter !== "all" && review.type !== filter) return false;
			if (
				q
				&& !review.title.toLowerCase().includes(q)
				&& !review.description.toLowerCase().includes(q)
				&& !review.sourcePath.toLowerCase().includes(q)
			) {
				return false;
			}
			return true;
		});
	}, [reviews, filter, query]);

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
			useAppStore.getState().setPage("chat");
			void useChatStore.getState().send(prompt);
		} finally {
			setLaunchingId(null);
		}
	}

	if (reviews.length === 0) {
		return (
			<div className="flex h-full items-center justify-center p-6 text-sm text-[var(--inno-text-muted)]">
				{t("notebook.reviews.empty")}
			</div>
		);
	}

	return (
		<div className={WORKBENCH_PAGE_SCROLL_CLASS}>
			<div className={WORKBENCH_PAGE_CONTAINER_CLASS}>
				{/* Filter pills + pill search aligned with JobsPanel / SkillsPanel */}
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex flex-wrap items-center gap-1">
						{REVIEW_FILTER_KEYS.map((key) => {
							const count = counts[key] ?? 0;
							if (key !== "all" && count === 0) return null;
							const active = filter === key;
							return (
								<Button
									key={key}
									variant={active ? "secondary" : "ghost"}
									size="xs"
									shape="pill"
									className={`shrink-0 gap-1.5 ${
										active
											? "text-[var(--inno-text)]"
											: "text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
									}`}
									aria-pressed={active}
									onClick={() => setFilter(key)}
								>
									<span>{t(`notebook.reviews.types.${key}`, { defaultValue: key })}</span>
									<span className="tabular-nums text-[var(--inno-text-subtle)]">{count}</span>
								</Button>
							);
						})}
					</div>

					<div className={WORKBENCH_PAGE_SEARCH_CLASS}>
						<Search size={13} aria-hidden="true" className="shrink-0 text-[var(--inno-text-subtle)]" />
						<Input
							variant="bare"
							type="text"
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							placeholder={t("notebook.reviews.searchPlaceholder", "搜索待审阅…")}
							className="min-w-0 flex-1 text-xs"
						/>
						{query ? (
							<IconButton
								size="compact"
								shape="pill"
								aria-label={t("common.clear", "清除")}
								title={t("common.clear", "清除")}
								onClick={() => setQuery("")}
							>
								<X size={12} />
							</IconButton>
						) : null}
					</div>
				</div>

				{filteredReviews.length === 0 ? (
					<div className="rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] py-16 text-center text-sm text-[var(--inno-text-muted)]">
						{t("notebook.reviews.noMatches", "当前筛选条件下暂无待审阅事项。")}
					</div>
				) : (
					<div className="space-y-3">
						{filteredReviews.map((review) => {
							const isBusy = launchingId === review.id;
							return (
								<article
									key={review.id}
									className="rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-4 transition-colors"
								>
									<div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
										<div className="min-w-0 flex-1">
											<div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs">
												<span className={`rounded-md px-2 py-0.5 font-medium ${reviewTypeBadgeClass(review.type)}`}>
													{t(`notebook.reviews.types.${review.type}`, { defaultValue: review.type })}
												</span>
												<span className="truncate text-[var(--inno-text-subtle)]">{review.sourcePath}</span>
											</div>
											<div className="text-sm font-semibold text-[var(--inno-text)]">{review.title}</div>
											<p className="mt-1.5 whitespace-pre-wrap text-sm leading-6 text-[var(--inno-text-muted)]">
												{review.description}
											</p>

											{review.pages?.length ? (
												<div className="mt-3 flex flex-wrap gap-1.5">
													{review.pages.map((path) => (
														<Tooltip key={path} label={path}>
															<Button
																variant="secondary"
																size="xs"
																shape="pill"
																className="max-w-full"
																onClick={() => onOpenPage(path)}
															>
																<FileText size={12} className="shrink-0" />
																<span className="truncate">{path}</span>
															</Button>
														</Tooltip>
													))}
												</div>
											) : null}

											{review.search?.length ? (
												<div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--inno-text-muted)]">
													<Search size={12} className="shrink-0 text-[var(--inno-text-subtle)]" />
													{review.search.map((term) => (
														<button
															key={term}
															type="button"
															className="cursor-pointer rounded-full bg-[var(--inno-surface-muted)] px-2 py-0.5 text-xs text-[var(--inno-text-muted)] transition-colors hover:text-[var(--inno-text)]"
															onClick={() => useNotebookStore.getState().setSearchQuery(term)}
														>
															{term}
														</button>
													))}
												</div>
											) : null}
										</div>

										<div className="flex shrink-0 flex-wrap items-center gap-1.5">
											{review.options?.length ? (
												review.options.map((option, idx) => {
													const key = getOptionLabelKey(option.label);
													const label = key ? t(key, { defaultValue: option.label }) : option.label;
													return (
														<Button
															key={option.label}
															variant={idx === 0 ? "primary" : "secondary"}
															size="xs"
															shape="pill"
															disabled={isBusy}
															onClick={() => void handleResolveInChat(review, option.label)}
														>
															<span>{label}</span>
														</Button>
													);
												})
											) : (
												<Button
													variant="secondary"
													size="xs"
													shape="pill"
													disabled={isBusy}
													onClick={() => void handleResolveInChat(review)}
												>
													<MessageSquare size={12} />
													<span>{t("notebook.reviews.handleInChat", "交由 AI 处理")}</span>
												</Button>
											)}
										</div>
									</div>
								</article>
							);
						})}
					</div>
				)}
			</div>
		</div>
	);
}
