import { useId, useMemo, useState } from "react";
import {
	Check,
	ChevronDown,
	ChevronRight,
	Columns2,
	FolderOpen,
	MessageSquare,
	Paperclip,
	Search,
	Sparkles,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { WikiPageSummary, WikiReview } from "../../types/wiki.js";
import { extensionOf, kindFromName } from "../chat/smart-input/kinds.js";
import { FileTypeIcon } from "../FileTypeIcon.js";
import { Button, cn, Collapsible, Spinner } from "../ui/index.js";
import {
	formatReviewSourceName,
	getOptionLabelKey,
	REVIEW_TYPE_ACCENT,
	REVIEW_TYPE_ICONS,
	resolveReviewPage,
} from "./review-meta.js";
import { getTypeColor, graphCategory } from "./wiki-type-meta.js";

const PRIMARY_ACTION_GRADIENT_CLASS =
	"border-0 bg-[linear-gradient(112deg,#4285ff,#4465f9)] text-white shadow-[0_3px_10px_rgba(64,110,255,0.22)] enabled:hover:bg-[linear-gradient(112deg,#5191ff,#4f6eff)] enabled:hover:text-white enabled:hover:shadow-[0_4px_14px_rgba(64,110,255,0.34)]";

/**
 * Motion shared with the Inno-Review prototype (`#motion`): one decelerating curve, a slower open
 * (≈310ms, kept under Collapsible's 320ms settle fallback) and a snappier close (235ms).
 * Opacity of the Collapsible itself stays 1 — only the track height animates — so Chromium never
 * promotes/demotes an opacity layer and snaps icons at transitionend.
 */
const MOTION_EASE = "cubic-bezier(.25,.75,.2,1)";
const COLLAPSIBLE_MOTION_CLASS = `!opacity-100 data-[state=open]:[transition:grid-template-rows_310ms_${MOTION_EASE}]! data-[state=closed]:[transition:grid-template-rows_235ms_${MOTION_EASE}]!`;
/** Detail content fades out fast (130ms) and fades in after a short head start (70ms delay, 180ms). */
const DETAIL_FADE_CLASS =
	"opacity-0 transition-opacity duration-[130ms] ease-out motion-reduce:transition-none [.inno-ui-collapsible[data-state=open]_&]:opacity-100 [.inno-ui-collapsible[data-state=open]_&]:delay-[70ms] [.inno-ui-collapsible[data-state=open]_&]:duration-[180ms]";

export interface ReviewItemRowProps {
	review: WikiReview;
	expanded: boolean;
	isBusy: boolean;
	sent: boolean;
	pagesByPath: ReadonlyMap<string, WikiPageSummary>;
	onToggle: () => void;
	onPreviewPage: (path: string) => void;
	onComparePages: (pages: readonly string[]) => void;
	onSearchKeyword: (keyword: string) => void;
	onResolve: (optionLabel?: string) => void;
	registerTriggerRef?: (node: HTMLButtonElement | null) => void;
	registerArticleRef?: (node: HTMLElement | null) => void;
}

export function ReviewItemRow({
	review,
	expanded,
	isBusy,
	sent,
	pagesByPath,
	onToggle,
	onPreviewPage,
	onComparePages,
	onSearchKeyword,
	onResolve,
	registerTriggerRef,
	registerArticleRef,
}: ReviewItemRowProps) {
	const { t } = useTranslation();
	const detailId = useId();
	const [showFullPath, setShowFullPath] = useState(false);

	const accent = REVIEW_TYPE_ACCENT[review.type];
	const typeLabel = t(`notebook.reviews.types.${review.type}`, { defaultValue: review.type });
	const description = review.description.trim();
	const sourceLabel = useMemo(() => formatReviewSourceName(review.sourcePath), [review.sourcePath]);
	const resolvedPages = useMemo(
		() => (review.pages ?? []).map((path) => resolveReviewPage(path, pagesByPath)),
		[review.pages, pagesByPath],
	);

	// Order options so secondary actions sit on the left and the primary action sits on the far right.
	const renderedOptions = useMemo(() => {
		if (!review.options?.length) {
			return [
				{
					key: "__default__",
					rawLabel: undefined as string | undefined,
					label: t("notebook.reviews.handleInChat", "交由 AI 处理"),
					isPrimary: true,
				},
			];
		}
		return review.options
			.map((option, index) => {
				const i18nKey = getOptionLabelKey(option.label);
				const label = i18nKey ? t(i18nKey, { defaultValue: option.label }) : option.label;
				return {
					key: `${option.action}:${option.label}:${index}`,
					rawLabel: option.label,
					label,
					isPrimary: index === 0,
				};
			})
			.reverse();
	}, [review.options, t]);

	return (
		<div
			className={cn(
				"border-b transition-colors duration-[210ms] motion-reduce:transition-none",
				expanded
					? "inno-review-row-expanded border-b-transparent"
					: "border-b-[var(--inno-border)] [&:has(+.inno-review-row-expanded)]:border-b-transparent",
			)}
		>
			<article
				ref={registerArticleRef}
				data-review-id={review.id}
				data-expanded={expanded ? "true" : "false"}
				className={cn(
					"relative isolate my-1 overflow-hidden rounded-2xl border transition-[border-color,box-shadow] duration-[230ms] motion-reduce:transition-none",
					expanded
						? "border-[color-mix(in_srgb,var(--inno-accent)_26%,var(--inno-border))] shadow-[0_6px_22px_color-mix(in_srgb,var(--inno-accent)_6%,rgba(15,23,42,0.06))]"
						: "border-transparent shadow-[0_6px_22px_transparent]",
				)}
			>
				{/* Gradient wash cross-fades via opacity (gradients themselves cannot be transitioned). */}
				<span
					aria-hidden="true"
					className={cn(
						"pointer-events-none absolute inset-0 -z-10 bg-[linear-gradient(170deg,color-mix(in_srgb,var(--inno-accent-soft)_62%,var(--inno-surface)),var(--inno-surface)_38%)] transition-opacity duration-[220ms] motion-reduce:transition-none",
						expanded ? "opacity-100" : "opacity-0",
					)}
				/>

				<Button
					ref={registerTriggerRef}
					variant="ghost"
					size="sm"
					aria-expanded={expanded}
					aria-controls={detailId}
					onClick={onToggle}
					className={cn(
						"group/review-summary flex h-auto w-full items-start justify-start gap-3.5 rounded-none px-4 py-3.5 text-left whitespace-normal leading-[22px] @[640px]/review-stream:px-5",
						expanded
							? "enabled:hover:bg-transparent"
							: "enabled:hover:bg-[var(--inno-surface-muted)]/60",
					)}
				>
					<img
						src={REVIEW_TYPE_ICONS[review.type]}
						alt=""
						width={26}
						height={26}
						draggable={false}
						aria-hidden="true"
						className="mt-0.5 h-[26px] w-[26px] shrink-0 select-none object-contain drop-shadow-[0_2px_4px_rgba(30,52,85,0.12)]"
					/>

					<span className="min-w-0 flex-1">
						<span className="flex min-h-[24px] flex-wrap items-baseline gap-x-2.5 gap-y-0.5 @[520px]/review-stream:flex-nowrap">
							<span className={cn("shrink-0 text-xs font-medium leading-[16px]", accent.labelClass)}>
								{typeLabel}
							</span>
							<span
								className={cn(
									"min-w-0 text-sm font-medium leading-[22px] text-[var(--inno-text)] transition-colors duration-[240ms] [overflow-wrap:anywhere] [html[data-ui-scale=compact]_&]:leading-[20px] motion-reduce:transition-none",
									!expanded && "group-hover/review-summary:text-[var(--inno-accent)]",
								)}
							>
								{review.title}
							</span>
						</span>

						{/* One element morphs between a single clamped line and the full description:
						    its height animates 24px ↔ auto so the summary grows in place (prototype `.excerpt`). */}
						{description ? (
							<span
								className={cn(
									"mt-1 block overflow-hidden whitespace-pre-line text-inno-caption font-normal leading-[24px] [interpolate-size:allow-keywords] [overflow-wrap:anywhere] transition-[height,color] ease-[cubic-bezier(.25,.75,.2,1)] motion-reduce:transition-none",
									expanded
										? "h-auto text-[var(--inno-text)] duration-[310ms] [mask-image:none]"
										: "h-[24px] text-[var(--inno-text-muted)] duration-[235ms] [mask-image:linear-gradient(90deg,black_calc(100%-32px),transparent)]",
								)}
							>
								{description}
							</span>
						) : null}
					</span>

					<span className="mt-1 flex shrink-0 items-center gap-2.5 text-xs leading-[16px] text-[var(--inno-text-subtle)]">
						{sent ? (
							<span className="inline-flex items-center gap-1 rounded-full bg-[var(--inno-success-bg)] px-2 py-0.5 text-inno-micro font-medium text-[var(--inno-success)]">
								<Check size={11} aria-hidden="true" />
								<span className="hidden @[520px]/review-stream:inline">
									{t("notebook.reviews.sentShort", "已发送")}
								</span>
							</span>
						) : null}
						{resolvedPages.length > 0 ? (
							<span className="hidden items-center gap-1 font-normal @[520px]/review-stream:inline-flex">
								<Paperclip size={13} aria-hidden="true" />
								<span>{resolvedPages.length}</span>
							</span>
						) : null}
						<ChevronDown
							size={16}
							aria-hidden="true"
							className={cn(
								"transition-[transform,color] duration-300 ease-[cubic-bezier(.25,.75,.2,1)] motion-reduce:transition-none",
								expanded ? "rotate-180 text-[var(--inno-accent)]" : "text-[var(--inno-text-subtle)]",
							)}
						/>
					</span>
				</Button>

				<Collapsible id={detailId} open={expanded} duration="modal" className={COLLAPSIBLE_MOTION_CLASS}>
					<div>
						<div className={DETAIL_FADE_CLASS}>
							<div className="px-4 pb-4 @[640px]/review-stream:pl-[60px] @[640px]/review-stream:pr-6">
								{review.sourcePath ? (
									<div>
										<Button
											variant="ghost"
											size="compact"
											aria-expanded={showFullPath}
											title={review.sourcePath}
											onClick={() => setShowFullPath((prev) => !prev)}
											className="-ml-1.5 max-w-full justify-start gap-1.5 rounded-lg px-1.5 text-xs font-normal leading-[16px] text-[var(--inno-text-subtle)] enabled:hover:text-[var(--inno-text)]"
										>
											<FolderOpen size={13} className="shrink-0" aria-hidden="true" />
											<span className="truncate">
												{t("notebook.reviews.sourcePrefix", "来源")} · {sourceLabel}
											</span>
											<ChevronDown
												size={12}
												aria-hidden="true"
												className={cn(
													"shrink-0 transition-transform duration-[var(--inno-dur-fast)] motion-reduce:transition-none",
													showFullPath && "rotate-180",
												)}
											/>
										</Button>
										{showFullPath ? (
											<div className="mt-1.5 rounded-lg bg-[var(--inno-surface-muted)] px-3 py-1.5 font-mono text-xs leading-[18px] text-[var(--inno-text-muted)] [overflow-wrap:anywhere]">
												{review.sourcePath}
											</div>
										) : null}
									</div>
								) : null}

								{resolvedPages.length > 0 ? (
									<div className="mt-3">
										<div className="mb-2 flex items-center justify-between gap-2">
											<h3 className="flex items-center gap-1.5 text-inno-caption font-semibold leading-[20px] text-[var(--inno-text)]">
												<span>{t("notebook.reviews.relatedPages", "相关页面")}</span>
												<span className="text-xs font-normal text-[var(--inno-text-subtle)]">
													{resolvedPages.length}
												</span>
											</h3>
											{resolvedPages.length > 1 ? (
												<Button
													variant="link"
													size="xs"
													onClick={() => onComparePages(review.pages ?? [])}
													className="gap-1.5 text-xs font-medium leading-[16px]"
												>
													<Columns2 size={14} aria-hidden="true" />
													<span>{t("notebook.reviews.comparePages", "对照查看")}</span>
												</Button>
											) : null}
										</div>

										<div className="grid grid-cols-1 gap-2 @[520px]/review-stream:grid-cols-2">
											{resolvedPages.map((page) => {
												const typeCat = page.type ? graphCategory(page.type) : undefined;
												const dotColor = page.type ? getTypeColor(page.type) : undefined;
												return (
													<Button
														key={page.path}
														variant="ghost"
														size="sm"
														title={page.path}
														onClick={() => onPreviewPage(page.path)}
														className="flex h-auto min-h-[44px] w-full items-center justify-start gap-2.5 rounded-xl bg-[var(--inno-surface-muted)]/75 px-3 py-2 text-left whitespace-normal enabled:hover:bg-[var(--inno-accent-soft)]/70"
													>
														<FileTypeIcon
															variant="badge"
															kind={kindFromName(page.path)}
															ext={extensionOf(page.path)}
															size={26}
														/>
														<span className="min-w-0 flex-1 text-inno-caption font-medium leading-[18px] text-[var(--inno-text)] [overflow-wrap:anywhere]">
															{page.title}
														</span>
														{typeCat ? (
															<span className="hidden shrink-0 items-center gap-1 text-inno-micro font-normal leading-[16px] text-[var(--inno-text-subtle)] @[760px]/review-stream:inline-flex">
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
														<ChevronRight
															size={14}
															aria-hidden="true"
															className="shrink-0 text-[var(--inno-text-subtle)]"
														/>
													</Button>
												);
											})}
										</div>
									</div>
								) : null}

								{review.search?.length ? (
									<div className="mt-3.5 flex flex-wrap items-center gap-1.5 text-xs leading-[16px] text-[var(--inno-text-subtle)]">
										<Search size={13} className="mr-0.5 shrink-0" aria-hidden="true" />
										{review.search.map((term) => (
											<Button
												key={term}
												variant="ghost"
												size="compact"
												shape="pill"
												onClick={() => onSearchKeyword(term)}
												className="bg-[var(--inno-surface-muted)]/60 px-2.5 text-xs font-normal text-[var(--inno-text-muted)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]"
											>
												{term}
											</Button>
										))}
									</div>
								) : null}
							</div>

							<footer className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--inno-border)] bg-[var(--inno-surface-raised)]/85 px-4 py-3 @[640px]/review-stream:pl-[60px] @[640px]/review-stream:pr-6">
								<span className="flex items-center gap-1.5 text-xs leading-[16px] text-[var(--inno-text-subtle)]">
									{sent ? (
										<>
											<Check size={13} className="shrink-0 text-[var(--inno-success)]" aria-hidden="true" />
											<span className="text-[var(--inno-success)]">
												{t("notebook.reviews.sentToChat", "已发送至对话处理")}
											</span>
										</>
									) : (
										<>
											<MessageSquare size={13} className="shrink-0" aria-hidden="true" />
											<span>{t("notebook.reviews.resolveViaChatHint", "通过对话处理")}</span>
										</>
									)}
								</span>

								<div className="flex flex-wrap items-center justify-end gap-2">
									{renderedOptions.map((option) => (
										<Button
											key={option.key}
											variant={option.isPrimary ? "primary" : "secondary"}
											size="sm"
											shape="pill"
											disabled={isBusy}
											className={option.isPrimary ? cn("px-4", PRIMARY_ACTION_GRADIENT_CLASS) : "px-3.5"}
											onClick={() => onResolve(option.rawLabel)}
										>
											{option.isPrimary ? (
												isBusy ? <Spinner size={13} /> : <Sparkles size={14} aria-hidden="true" />
											) : null}
											<span>{option.label}</span>
										</Button>
									))}
								</div>
							</footer>
						</div>
					</div>
				</Collapsible>
			</article>
		</div>
	);
}
