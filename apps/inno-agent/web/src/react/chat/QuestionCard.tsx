import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEventHandler, type MouseEventHandler, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { motion, useReducedMotionConfig } from "motion/react";
import { Check, ChevronDown, ChevronRight, Code2, FileText } from "lucide-react";
import type { QuestionData } from "../../types/chat.js";
import { isLiveLayoutResizing, subscribeLiveLayoutResizeEnd } from "../hooks.js";
import { Button, cn, Collapsible, IconButton, Tabs, TabPanel, Tooltip } from "../ui/index.js";
import { DISCLOSURE_ANIM_END_EVENT, DISCLOSURE_ANIM_START_EVENT } from "./chat-scroll.js";
import { cloneCardGhost, DrawnCheck, MOTION_EASE, MOTION_LEAF_EASE, MOTION_SHEET_EASE_CSS, QUESTION_THEME_VARS, QuestionMeter, resolveQuestionHeader } from "./QuestionPrimitives.js";

interface CardHeightSnapshot {
	height: number;
	width: number;
	ghost: HTMLElement | null;
	scrollTops: number[];
}

const SHEET_HEIGHT_MS = 330;
const SHEET_GHOST_MS = 170;
const SHEET_SUMMARY_MS = 245;
const SHEET_SUMMARY_DELAY_MS = 110;

const BOOK_TAB_CHROME_PX = 40;
const BOOK_TAB_COMPACT_WIDTH_PX = 36;
const BOOK_TAB_MIN_LEGIBLE_TEXT_PX = 44;
const BOOK_TAB_HYSTERESIS_PX = 8;

interface BookTabLeaf {
	left: number;
	width: number;
	instant: boolean;
	measured: boolean;
}

/** Collapse inactive book tabs to numbered seals when narrow panes or long titles
 *  would otherwise crush sibling tabs into unreadable 1–2 character stubs.
 *  Evaluated across every candidate active tab so switching tabs never flips modes. */
function shouldCompactBookTabs(
	stripWidth: number,
	labelWidths: readonly number[],
	currentlyCompact: boolean,
): boolean {
	if (stripWidth <= 0 || labelWidths.length <= 1) return false;
	const fullWidths = labelWidths.map((w) => BOOK_TAB_CHROME_PX + w);
	const totalFullWidth = fullWidths.reduce((sum, w) => sum + w, 0);
	const thresholdWidth = currentlyCompact ? stripWidth - BOOK_TAB_HYSTERESIS_PX : stripWidth;
	if (totalFullWidth <= thresholdWidth) return false;

	for (let activeIdx = 0; activeIdx < fullWidths.length; activeIdx++) {
		const activeWidth = fullWidths[activeIdx]!;
		const remaining = thresholdWidth - activeWidth;
		const inactiveTotal = totalFullWidth - activeWidth;
		if (remaining <= 0 || inactiveTotal <= 0) return true;
		const ratio = Math.min(1, remaining / inactiveTotal);
		for (let j = 0; j < fullWidths.length; j++) {
			if (j === activeIdx) continue;
			const allocated = fullWidths[j]! * ratio;
			const minLegible = BOOK_TAB_CHROME_PX + Math.min(labelWidths[j]!, BOOK_TAB_MIN_LEGIBLE_TEXT_PX);
			if (allocated + 1 < minLegible) return true;
		}
	}
	return false;
}

function TabNumberSeal({
	index,
	selected,
	answered,
}: {
	index: number;
	selected: boolean;
	answered: boolean;
}) {
	const reduced = useReducedMotionConfig();
	const prevAnsweredRef = useRef(answered);
	const justAnswered = !prevAnsweredRef.current && answered;
	useEffect(() => {
		prevAnsweredRef.current = answered;
	}, [answered]);
	return (
		<motion.span
			aria-hidden="true"
			initial={false}
			animate={justAnswered && !reduced ? { scale: [0.88, 1.08, 1] } : { scale: 1 }}
			transition={reduced ? { duration: 0 } : { duration: justAnswered ? 0.275 : 0, ease: MOTION_EASE }}
			className={cn(
				"inline-flex h-[19px] w-[19px] shrink-0 items-center justify-center rounded-full text-[length:var(--inno-font-size-micro)] font-medium leading-none tabular-nums transition-[background-color,color,box-shadow] duration-200",
				selected
					? "bg-[linear-gradient(145deg,#66b0ff_0%,#477cff_50%,#595aed)] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_2px_5px_rgba(71,109,239,0.16)]"
					: answered
						? "bg-[var(--q-green-bg)] text-[var(--q-green)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--q-green)_12%,transparent)]"
						: "text-[var(--q-muted)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--q-muted)_33%,transparent)]",
			)}
		>
			{answered ? <DrawnCheck size={12} strokeWidth={2.6} duration={justAnswered ? 0.31 : 0} /> : index + 1}
		</motion.span>
	);
}

function BookTabStrip({
	tabsId,
	labels,
	activeTab,
	isAnswered,
	onTabSelect,
	ariaLabel,
	reduced,
}: {
	tabsId: string;
	labels: readonly string[];
	activeTab: number;
	isAnswered: (index: number) => boolean;
	onTabSelect: (value: string) => void;
	ariaLabel: string;
	reduced: boolean;
}) {
	const stripRef = useRef<HTMLDivElement | null>(null);
	const prevActiveTabRef = useRef(activeTab);
	const measureRef = useRef<(forceInstant: boolean) => void>(() => {});
	const [compactInactive, setCompactInactive] = useState(false);
	const [leaf, setLeaf] = useState<BookTabLeaf>({ left: 0, width: 0, instant: true, measured: false });
	const labelsKey = labels.join("\u0000");

	useLayoutEffect(() => {
		const strip = stripRef.current;
		if (!strip) return;
		const expectedCount = labelsKey.split("\u0000").length;

		const measure = (forceInstant: boolean) => {
			const stripWidth = strip.clientWidth;
			const triggers = Array.from(strip.querySelectorAll<HTMLElement>('[role="tab"]'));
			if (triggers.length !== expectedCount) return;

			if (stripWidth > 0) {
				const labelWidths = triggers.map((trigger) => {
					const labelNode = trigger.querySelector<HTMLElement>("[data-book-tab-label]");
					return labelNode ? Math.ceil(labelNode.scrollWidth) : 0;
				});
				if (labelWidths.some((w) => w > 0)) {
					const nextCompact = shouldCompactBookTabs(stripWidth, labelWidths, compactInactive);
					if (nextCompact !== compactInactive) {
						setCompactInactive(nextCompact);
						// Re-measure leaf geometry once the updated tab layout commits.
						return;
					}
				}
			}

			const activeEl = triggers[activeTab];
			if (!activeEl) return;
			const width = activeEl.offsetWidth;
			const left = activeEl.offsetLeft;
			const activeChanged = prevActiveTabRef.current !== activeTab;
			prevActiveTabRef.current = activeTab;
			if (width <= 0) return;

			const instant = forceInstant || !activeChanged;
			setLeaf((cur) => (
				cur.measured && cur.left === left && cur.width === width
					? cur
					: { left, width, instant, measured: true }
			));
		};

		measureRef.current = measure;
		measure(false);
	}, [activeTab, compactInactive, labelsKey]);

	useEffect(() => {
		const strip = stripRef.current;
		if (!strip || typeof ResizeObserver === "undefined") return;
		let settleTimer = 0;
		let deferred = false;
		const scheduleResizeMeasure = () => {
			if (settleTimer) {
				window.clearTimeout(settleTimer);
				settleTimer = 0;
			}
			if (isLiveLayoutResizing() || strip.closest(".app-layout[data-window-expanding]")) {
				deferred = true;
				settleTimer = window.setTimeout(() => {
					settleTimer = 0;
					deferred = false;
					measureRef.current(true);
				}, 150);
				return;
			}
			deferred = false;
			measureRef.current(true);
		};
		const observer = new ResizeObserver(scheduleResizeMeasure);
		observer.observe(strip);
		const unsubResizeEnd = subscribeLiveLayoutResizeEnd(() => {
			if (!deferred) return;
			if (settleTimer) {
				window.clearTimeout(settleTimer);
				settleTimer = 0;
			}
			deferred = false;
			measureRef.current(true);
		});
		return () => {
			if (settleTimer) window.clearTimeout(settleTimer);
			unsubResizeEnd();
			observer.disconnect();
		};
	}, []);

	const inactiveReserve = Math.max(0, labels.length - 1) * BOOK_TAB_COMPACT_WIDTH_PX;
	const stripStyle = { "--q-book-inactive-reserve": `${inactiveReserve}px` } as CSSProperties;

	return (
		<div
			ref={stripRef}
			data-book-tabs-compact={compactInactive ? "true" : "false"}
			style={stripStyle}
			className="relative isolate h-[42px] [html[data-ui-scale=compact]_&]:h-9 min-w-0 flex-1"
		>
			{/* Keep the sliding leaf sibling outside Tabs so .inno-ui-tabs__label's
			    relative/overflow-hidden never clips the full-height tab or concave fillets. */}
			<motion.span
				data-book-tab-leaf="true"
				aria-hidden="true"
				initial={false}
				animate={leaf.measured ? { x: leaf.left, width: leaf.width } : { x: `${activeTab * 100}%` }}
				transition={reduced || leaf.instant ? { duration: 0 } : { duration: 0.33, ease: MOTION_LEAF_EASE }}
				style={leaf.measured ? undefined : { width: `calc(100% / ${labels.length})` }}
				className="pointer-events-none absolute bottom-[-1px] left-0 top-0 z-0 rounded-t-[14px] bg-[var(--q-paper)] drop-shadow-[0_-1px_1px_rgba(58,89,160,0.04)] before:pointer-events-none before:absolute before:bottom-0 before:right-full before:h-[11px] before:w-[11px] before:content-[''] before:[background:radial-gradient(circle_at_0_0,transparent_10.4px,var(--q-paper)_11px)] after:pointer-events-none after:absolute after:bottom-0 after:left-full after:h-[11px] after:w-[11px] after:scale-x-[-1] after:content-[''] after:[background:radial-gradient(circle_at_0_0,transparent_10.4px,var(--q-paper)_11px)]"
			/>
			<Tabs
				id={tabsId}
				value={String(activeTab)}
				onValueChange={onTabSelect}
				ariaLabel={ariaLabel}
				variant="pill"
				size="compact"
				spacing="compact"
				className="inno-question-book-tabs relative z-10 flex h-full w-full items-stretch gap-0"
				items={labels.map((label, index) => {
					const answered = isAnswered(index);
					const selected = index === activeTab;
					const hideInactiveLabel = compactInactive && !selected;
					return {
						value: String(index),
						ariaLabel: label,
						className: cn(
							"h-full min-h-0 rounded-none rounded-t-[14px] border-0 bg-transparent py-0 text-inno-caption font-medium tracking-[0.006em] text-[var(--q-second)] shadow-none transition-[background-color,color,transform,scale] duration-[170ms] ease-[cubic-bezier(0.2,0.78,0.19,1)] enabled:hover:bg-transparent enabled:hover:text-[var(--q-accent)] motion-safe:active:enabled:scale-[0.985] motion-reduce:transition-none aria-[selected=true]:bg-transparent aria-[selected=true]:text-[var(--q-dark)] aria-[selected=true]:font-medium aria-[selected=true]:enabled:hover:bg-transparent aria-[selected=true]:enabled:hover:text-[var(--q-dark)]",
							hideInactiveLabel
								? "flex-none w-[36px] min-w-[36px] justify-center gap-0 px-0 [&_.inno-ui-tabs__label]:h-full [&_.inno-ui-tabs__label]:w-full [&_.inno-ui-tabs__label]:justify-center [&_.inno-ui-tabs__label]:gap-0"
								: compactInactive
									? "flex-1 min-w-0 justify-start gap-[6px] px-[7px] [&_.inno-ui-tabs__label]:gap-[6px]"
									: selected
										? "flex-[1_0_auto] min-w-0 max-w-[calc(100%-var(--q-book-inactive-reserve))] justify-start gap-[6px] px-[7px] [&_.inno-ui-tabs__label]:gap-[6px]"
										: "flex-[1_1_auto] min-w-0 justify-start gap-[6px] px-[7px] [&_.inno-ui-tabs__label]:gap-[6px]",
						),
						label: hideInactiveLabel ? (
							<>
								<Tooltip label={label} tier="info">
									<span className="inline-flex h-full w-full items-center justify-center">
										<TabNumberSeal index={index} selected={selected} answered={answered} />
									</span>
								</Tooltip>
								<span
									data-book-tab-label=""
									aria-hidden="true"
									className="pointer-events-none w-0 max-w-0 shrink-0 overflow-hidden whitespace-nowrap opacity-0"
								>
									{label}
								</span>
							</>
						) : (
							<>
								<TabNumberSeal index={index} selected={selected} answered={answered} />
								<Tooltip label={label} onlyWhenTruncated>
									<span data-book-tab-label="" className="min-w-0 truncate">{label}</span>
								</Tooltip>
							</>
						),
					};
				})}
			/>
		</div>
	);
}

/** Pending and archived questionnaires share one width, header and panel layout. */
export function QuestionCard({
	questions,
	activeTab,
	onTabChange,
	isAnswered,
	answeredCount,
	completed = false,
	cancelled = false,
	restored = false,
	createdAt,
	embedded = false,
	wide = false,
	hasPreview = false,
	open,
	onOpenChange,
	transitionKey,
	collapsedSummary,
	expandedHeader,
	overviewContent,
	bodyClassName,
	cardRef,
	onKeyDown,
	children,
	footer,
}: {
	questions: QuestionData[];
	activeTab: number;
	onTabChange: (index: number) => void;
	isAnswered: (index: number) => boolean;
	answeredCount?: number;
	completed?: boolean;
	cancelled?: boolean;
	restored?: boolean;
	createdAt?: string;
	embedded?: boolean;
	wide?: boolean;
	hasPreview?: boolean;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	/** Triggers a single-sheet WAAPI height glide when inner accordion content swaps. */
	transitionKey?: string | number | null;
	collapsedSummary?: ReactNode;
	/** Custom single-row expanded header rendered inside `.inno-question-card-header`. */
	expandedHeader?: ReactNode;
	/** Optional inline overview drawer toggled by the multi-question progress meter. */
	overviewContent?: ReactNode;
	bodyClassName?: string;
	cardRef?: RefObject<HTMLDivElement | null>;
	onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
	children: ReactNode;
	footer?: ReactNode;
}) {
	const { t, i18n } = useTranslation();
	const reduced = useReducedMotionConfig();
	const tabsId = useId();
	const collapseId = useId();
	const overviewId = useId();
	const [overviewOpen, setOverviewOpen] = useState(false);
	const isCollapsible = open !== undefined;
	const internalCardRef = useRef<HTMLDivElement | null>(null);
	const hasMountedRef = useRef(false);
	const hasEverOpenedRef = useRef(Boolean(open));
	const lastStableHeightRef = useRef<number | null>(null);
	const pendingSnapshotRef = useRef<CardHeightSnapshot | null>(null);
	const snapshotDiscardTimerRef = useRef<number | null>(null);
	const activeAnimsRef = useRef<{ cancel: () => void } | null>(null);

	const clearPendingSnapshot = () => {
		if (snapshotDiscardTimerRef.current !== null) {
			window.clearTimeout(snapshotDiscardTimerRef.current);
			snapshotDiscardTimerRef.current = null;
		}
		pendingSnapshotRef.current = null;
	};

	if (open) {
		hasEverOpenedRef.current = true;
	}

	const setCardRef = (node: HTMLDivElement | null) => {
		internalCardRef.current = node;
		if (cardRef) {
			cardRef.current = node;
		}
	};

	const captureSnapshot = (captureGhost: boolean) => {
		if (!isCollapsible || embedded || reduced) return;
		const cardEl = internalCardRef.current;
		if (!cardEl || typeof cardEl.animate !== "function") return;
		const rect = cardEl.getBoundingClientRect();
		if (rect.height <= 0) return;
		let ghost: HTMLElement | null = null;
		const scrollTops: number[] = [];
		if (captureGhost) {
			ghost = cloneCardGhost(cardEl);
			cardEl.querySelectorAll<HTMLElement>(".overflow-y-auto").forEach((node) => {
				scrollTops.push(node.scrollTop);
			});
		}
		const entry: CardHeightSnapshot = {
			height: rect.height,
			width: rect.width,
			ghost,
			scrollTops,
		};
		clearPendingSnapshot();
		pendingSnapshotRef.current = entry;
		// Auto-discard unconsumed snapshots after React's microtask commit window
		// so an intercepted click never retains a detached cloned DOM tree.
		snapshotDiscardTimerRef.current = window.setTimeout(() => {
			if (pendingSnapshotRef.current === entry) {
				pendingSnapshotRef.current = null;
			}
			snapshotDiscardTimerRef.current = null;
		}, 0);
	};

	const handleClickCapture: MouseEventHandler<HTMLDivElement> = (event) => {
		if (!isCollapsible || embedded) return;
		const trigger = event.target instanceof Element ? event.target.closest("button[aria-expanded]") : null;
		if (!trigger) return;
		const isHeaderCollapse = Boolean(open && trigger.getAttribute("aria-expanded") === "true" && trigger.closest(".inno-question-card-header"));
		captureSnapshot(isHeaderCollapse);
	};

	const handleKeyDownCapture: KeyboardEventHandler<HTMLDivElement> = (event) => {
		if (isCollapsible && !embedded && open && event.key === "Escape") {
			captureSnapshot(true);
		}
	};

	useEffect(() => {
		return () => {
			clearPendingSnapshot();
			activeAnimsRef.current?.cancel();
			activeAnimsRef.current = null;
		};
	}, []);

	useLayoutEffect(() => {
		if (!isCollapsible || embedded) return;
		const cardEl = internalCardRef.current;
		if (!cardEl) return;

		if (!hasMountedRef.current) {
			hasMountedRef.current = true;
			lastStableHeightRef.current = cardEl.offsetHeight;
			return;
		}

		const snapshot = pendingSnapshotRef.current;
		clearPendingSnapshot();

		if (reduced || typeof cardEl.animate !== "function") {
			activeAnimsRef.current?.cancel();
			activeAnimsRef.current = null;
			lastStableHeightRef.current = cardEl.offsetHeight;
			return;
		}

		const priorHeight = snapshot?.height ?? lastStableHeightRef.current ?? 0;
		activeAnimsRef.current?.cancel();
		activeAnimsRef.current = null;

		const targetHeight = cardEl.offsetHeight;
		if (priorHeight <= 0 || Math.abs(priorHeight - targetHeight) < 2) {
			lastStableHeightRef.current = targetHeight;
			return;
		}

		const isCollapsing = open === false;
		const heightAnim = cardEl.animate(
			[{ height: `${priorHeight}px` }, { height: `${targetHeight}px` }],
			{ duration: SHEET_HEIGHT_MS, easing: MOTION_SHEET_EASE_CSS },
		);
		cardEl.dispatchEvent(
			new CustomEvent(DISCLOSURE_ANIM_START_EVENT, {
				bubbles: true,
				detail: { collapsing: isCollapsing },
			}),
		);

		let ghost: HTMLElement | null = null;
		let ghostAnim: Animation | null = null;
		if (isCollapsing && snapshot?.ghost) {
			ghost = snapshot.ghost;
			ghost.style.position = "absolute";
			ghost.style.top = "0";
			ghost.style.left = "0";
			ghost.style.width = `${snapshot.width}px`;
			ghost.style.height = `${snapshot.height}px`;
			ghost.style.zIndex = "10";
			ghost.style.border = "0";
			ghost.style.boxShadow = "none";
			ghost.style.background = "transparent";
			cardEl.append(ghost);
			if (snapshot.scrollTops.length > 0) {
				ghost.querySelectorAll<HTMLElement>(".overflow-y-auto").forEach((node, idx) => {
					node.scrollTop = snapshot.scrollTops[idx] ?? 0;
				});
			}
			ghostAnim = ghost.animate(
				[
					{ opacity: 1, transform: "translateY(0) scale(1)" },
					{ opacity: 0, transform: "translateY(-13px) scale(0.982)" },
				],
				{ duration: SHEET_GHOST_MS, easing: MOTION_SHEET_EASE_CSS },
			);
		}

		let summaryAnim: Animation | null = null;
		if (isCollapsing) {
			const summaryTrigger = cardEl.querySelector<HTMLElement>(":scope > button[aria-expanded='false']");
			if (summaryTrigger && typeof summaryTrigger.animate === "function") {
				summaryAnim = summaryTrigger.animate(
					[
						{ opacity: 0, transform: "translateY(-4px)" },
						{ opacity: 1, transform: "translateY(0)" },
					],
					{ duration: SHEET_SUMMARY_MS, delay: SHEET_SUMMARY_DELAY_MS, fill: "backwards", easing: MOTION_SHEET_EASE_CSS },
				);
			}
		}

		let settled = false;
		const cleanup = () => {
			if (settled) return;
			settled = true;
			ghost?.remove();
			cardEl.dispatchEvent(new Event(DISCLOSURE_ANIM_END_EVENT, { bubbles: true }));
			if (activeAnimsRef.current === controller) {
				activeAnimsRef.current = null;
			}
			lastStableHeightRef.current = cardEl.offsetHeight;
		};
		const controller = {
			cancel: () => {
				heightAnim.cancel();
				ghostAnim?.cancel();
				summaryAnim?.cancel();
				cleanup();
			},
		};
		activeAnimsRef.current = controller;
		if (ghostAnim) {
			ghostAnim.onfinish = () => ghost?.remove();
			ghostAnim.oncancel = () => ghost?.remove();
		}
		heightAnim.onfinish = cleanup;
		heightAnim.oncancel = cleanup;
	}, [isCollapsible, embedded, open, transitionKey, reduced]);
	const askedAt = createdAt ? new Date(createdAt) : undefined;
	const askedTime = askedAt && Number.isFinite(askedAt.getTime())
		? new Intl.DateTimeFormat(i18n?.language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(askedAt)
		: undefined;
	const resolvedCount = answeredCount ?? questions.reduce((acc, _, idx) => acc + (isAnswered(idx) ? 1 : 0), 0);
	const isBookTabStrip = !isCollapsible && questions.length > 1 && !embedded;
	const headerLabel = (index: number) => resolveQuestionHeader(
		questions[index]?.header ?? "",
		t("question.shortTab", { index: index + 1 }),
	);
	const body = (
		<div className={cn("space-y-2.5 p-3", isBookTabStrip && "pt-2", bodyClassName)}>
			<TabPanel
				id={`${tabsId}-panel`}
				labelledBy={!expandedHeader && questions.length > 1 ? `${tabsId}-tab-${activeTab}` : undefined}
				aria-label={questions.length === 1 || expandedHeader ? headerLabel(activeTab) : undefined}
				className="min-w-0"
			>
				{children}
			</TabPanel>
			{footer}
		</div>
	);
	const showHeader = isCollapsible ? open : (!embedded || questions.length > 1);
	const isCollapsedCompact = isCollapsible && !open;
	const showTopTint = !isCollapsible && !isBookTabStrip && !embedded;
	const statusMeta = (
		<>
			{askedTime ? (
				<time dateTime={createdAt} className="text-[var(--inno-text-subtle)]">
					{restored && !completed && !cancelled ? t("question.previouslyAskedAt", { time: askedTime }) : askedTime}
				</time>
			) : null}
			{completed ? (
				<span className="inline-flex items-center gap-1 text-[var(--inno-text-subtle)]">
					<Check size={12} strokeWidth={2} aria-hidden="true" />
					{t(restored ? "question.submitted" : "question.answered")}
				</span>
			) : cancelled ? (
				<span className="text-[var(--inno-text-muted)]">{t("question.cancelled")}</span>
			) : restored ? <span className="text-[var(--inno-text-muted)]">{t("question.waitingForAnswer")}</span> : null}
			{!isCollapsible && !overviewContent && questions.length > 1 ? (
				<span className="tabular-nums text-[var(--inno-text-subtle)]">{activeTab + 1} / {questions.length}</span>
			) : null}
		</>
	);
	const handleTabSelect = (value: string) => {
		if (overviewOpen) setOverviewOpen(false);
		onTabChange(Number(value));
	};
	return (
		<div
			ref={embedded ? undefined : setCardRef}
			onClickCapture={embedded ? undefined : handleClickCapture}
			onKeyDownCapture={embedded ? undefined : handleKeyDownCapture}
			onKeyDown={embedded ? undefined : onKeyDown}
			className={embedded ? undefined : cn(
				"inno-question-card @container relative w-full min-w-0 overflow-hidden bg-[var(--q-paper)] text-[var(--q-dark)]",
				!isCollapsedCompact && "isolate",
				isCollapsible
					? "transition-[border-color,box-shadow,transform,scale] duration-[170ms] ease-[cubic-bezier(0.2,0.78,0.19,1)] motion-safe:has-[>button:enabled:active]:scale-[0.992] motion-safe:has-[>.inno-question-card-header>button:enabled:active]:scale-[0.992] motion-reduce:transition-none"
					: !isCollapsedCompact && "transition-[border-color,box-shadow] duration-200",
				QUESTION_THEME_VARS,
				wide ? "max-w-[44rem]" : questions.length >= 4 ? "max-w-[34rem]" : "max-w-[28rem]",
				isCollapsedCompact
					? "inno-corner-card border border-[var(--q-line)] shadow-inno-card"
					: isBookTabStrip
						? "inno-corner-card border border-[var(--q-line)] shadow-inno-card"
						: "inno-corner-card border border-[color-mix(in_srgb,var(--q-line)_87%,var(--q-accent)_13%)] shadow-inno-card",
			)}
		>
			{showTopTint ? (
				<div
					aria-hidden="true"
					className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-24 [background:var(--inno-focus-card-wash)]"
				/>
			) : null}
			{isCollapsedCompact ? (
				<Button
					variant="ghost"
					size="sm"
					className="min-h-[52px] [html[data-ui-scale=compact]_&]:min-h-10 w-full justify-start gap-2.5 border-0 inno-corner-card px-4 py-[11px] text-[var(--q-dark)] transition-[background-color,border-color,color,box-shadow] duration-[170ms] ease-[cubic-bezier(0.2,0.78,0.19,1)] enabled:hover:bg-[var(--q-hover)] enabled:hover:text-[var(--q-dark)] enabled:active:bg-[color-mix(in_srgb,var(--q-dark)_6%,var(--q-paper))] motion-reduce:transition-none"
					aria-expanded={false}
					aria-controls={collapseId}
					onClick={() => onOpenChange?.(true)}
				>
					{collapsedSummary}
				</Button>
			) : null}
			{showHeader ? (
				isCollapsible && expandedHeader ? (
					<div className="inno-question-card-header inno-question-card-header--collapsible min-h-[52px] [html[data-ui-scale=compact]_&]:min-h-10 inno-corner-card-t border-b border-[var(--q-line)]">
						{expandedHeader}
					</div>
				) : isCollapsible && questions.length === 1 && onOpenChange ? (
					<div className="inno-question-card-header inno-question-card-header--collapsible min-h-9 [html[data-ui-scale=compact]_&]:min-h-8 inno-corner-card-t border-b border-[var(--q-line)]">
						<Button
							variant="ghost"
							size="sm"
							className="w-full min-h-9 [html[data-ui-scale=compact]_&]:min-h-8 justify-start gap-2 border-0 rounded-none inno-corner-card-t transition-[background-color,border-color,color,box-shadow] duration-[170ms] ease-[cubic-bezier(0.2,0.78,0.19,1)] enabled:hover:bg-[var(--q-hover)] enabled:active:bg-[color-mix(in_srgb,var(--q-dark)_6%,var(--q-paper))] motion-reduce:transition-none"
							aria-expanded={true}
							aria-controls={collapseId}
							aria-label={t("question.collapse", "收起问卷")}
							onClick={() => onOpenChange(false)}
						>
							<ChevronRight size={14} className="shrink-0 rotate-90 transition-transform duration-[220ms] [transition-timing-function:cubic-bezier(0.19,0.78,0.2,1)] motion-reduce:transition-none" aria-hidden="true" />
							<span className="min-w-0 truncate text-xs font-medium text-[var(--q-muted)]">{headerLabel(activeTab)}</span>
							<span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-normal">{statusMeta}</span>
						</Button>
					</div>
				) : isCollapsible && onOpenChange ? (
					<div
						className="inno-question-card-header inno-question-card-header--collapsible flex min-h-9 [html[data-ui-scale=compact]_&]:min-h-8 min-w-0 cursor-pointer items-center gap-2 inno-corner-card-t border-b border-[var(--q-line)] px-4 py-1.5 transition-colors hover:bg-[var(--q-wash)]"
						onClick={(event) => {
							if (event.target instanceof Element && event.target.closest('[role="tab"]')) return;
							onOpenChange(false);
						}}
					>
						<IconButton
							size="compact"
							variant="ghost"
							shape="pill"
							className="inno-question-collapse-icon shrink-0 w-5 min-w-5 h-5 min-h-5 p-0 border-0 rounded-full bg-transparent text-inno-text-subtle shadow-none enabled:hover:bg-transparent enabled:hover:text-inno-text enabled:active:bg-transparent [&[aria-expanded=true]:not([aria-pressed=true])]:bg-transparent [&[aria-expanded=true]:not([aria-pressed=true])]:text-inno-text-subtle [&[aria-expanded=true]:not([aria-pressed=true])]:enabled:hover:text-inno-text"
							aria-expanded={true}
							aria-controls={collapseId}
							aria-label={t("question.collapse", "收起问卷")}
							onClick={(event) => {
								event.stopPropagation();
								onOpenChange(false);
							}}
						>
							<ChevronRight size={14} className="rotate-90 transition-transform" aria-hidden="true" />
						</IconButton>
						<span className="min-w-0 truncate text-xs font-medium text-[var(--q-muted)]">{headerLabel(activeTab)}</span>
						<div className="ml-auto flex shrink-0 items-center gap-2 text-xs">
							{statusMeta}
							{questions.length > 1 ? (
								<Tabs
									id={tabsId}
									value={String(activeTab)}
									onValueChange={handleTabSelect}
									ariaLabel={t("question.questions")}
									variant="pill"
									size="compact"
									spacing="compact"
									className="inno-question-index-tabs shrink-0"
									items={questions.map((_, index) => ({
										value: String(index),
										ariaLabel: headerLabel(index),
										label: String(index + 1),
										// Steady font-medium avoids tab-width jitter when switching questions.
										className: "min-w-5 min-h-5 px-[5px] py-0 justify-center rounded-md bg-transparent text-inno-text-subtle text-xs font-medium leading-5 tabular-nums transition-[background-color,color,transform,scale] duration-[170ms] ease-[cubic-bezier(0.2,0.78,0.19,1)] enabled:hover:bg-transparent enabled:hover:text-inno-text motion-safe:active:enabled:scale-[0.97] motion-reduce:transition-none aria-[selected=true]:bg-inno-surface-muted aria-[selected=true]:text-inno-text aria-[selected=true]:font-medium aria-[selected=true]:enabled:hover:bg-inno-surface-muted aria-[selected=true]:enabled:hover:text-inno-text",
									}))}
								/>
							) : null}
						</div>
					</div>
				) : questions.length > 1 ? (
					<div className="inno-question-card-header mb-[9px]">
						<div
							className="flex min-w-0 items-end gap-1.5 pl-[11px] pr-[7px] pt-[7px] [background:linear-gradient(115deg,color-mix(in_srgb,var(--q-paper),#628cf0_10%),color-mix(in_srgb,var(--q-paper),#8c83e4_8%))]"
						>
							<BookTabStrip
								tabsId={tabsId}
								labels={questions.map((_, index) => headerLabel(index))}
								activeTab={activeTab}
								isAnswered={isAnswered}
								onTabSelect={handleTabSelect}
								ariaLabel={t("question.questions")}
								reduced={Boolean(reduced)}
							/>
							{overviewContent ? (
								<Button
									variant="ghost"
									size="compact"
									shape="pill"
									aria-expanded={overviewOpen}
									aria-controls={overviewId}
									aria-label={t(overviewOpen ? "question.hideProgress" : "question.viewProgress", {
										answered: resolvedCount,
										total: questions.length,
									})}
									onClick={() => setOverviewOpen((prev) => !prev)}
									className="mb-[5px] h-[31px] shrink-0 gap-[3px] px-[9px] text-xs font-medium text-[var(--q-muted)] tabular-nums transition-[background-color,border-color,color,box-shadow,transform,translate] duration-[170ms] ease-[cubic-bezier(0.2,0.78,0.19,1)] enabled:hover:bg-[color-mix(in_srgb,var(--q-paper)_80%,transparent)] enabled:hover:text-[var(--q-accent)] motion-safe:active:enabled:translate-y-px motion-reduce:transition-none aria-[expanded=true]:bg-[color-mix(in_srgb,var(--q-paper)_80%,transparent)] aria-[expanded=true]:text-[var(--q-accent)]"
								>
									<QuestionMeter count={resolvedCount} total={questions.length} className="mr-[3px]" />
									<span className={cn("font-semibold", resolvedCount === questions.length ? "text-[var(--q-green)]" : "text-[var(--q-second)]")}>
										{resolvedCount}
									</span>
									<span className="opacity-62">/</span>
									<span>{questions.length}</span>
									<ChevronDown size={13} className={cn("ml-[1px] shrink-0 transition-transform duration-200", overviewOpen && "rotate-180")} aria-hidden="true" />
								</Button>
							) : (
								<div className="mb-2 flex shrink-0 items-center gap-1.5 px-1 text-xs">{statusMeta}</div>
							)}
						</div>
						{overviewContent ? (
							<Collapsible id={overviewId} open={overviewOpen} duration="ui">
								<div
									className="mx-[15px] border-b border-[var(--q-line)] py-[9px]"
									onClick={(event) => {
										if (event.target instanceof Element && event.target.closest("[data-overview-jump]")) {
											setOverviewOpen(false);
										}
									}}
								>
									{overviewContent}
								</div>
							</Collapsible>
						) : null}
					</div>
				) : (
					<div className="inno-question-card-header flex h-[54px] [html[data-ui-scale=compact]_&]:h-11 min-w-0 items-center gap-[7px] px-[19px]">
						{hasPreview
							? <Code2 size={15} className="shrink-0 text-[var(--q-accent)]" aria-hidden="true" />
							: <FileText size={15} className="shrink-0 text-[var(--q-accent)]" aria-hidden="true" />}
						<Tooltip label={headerLabel(activeTab)} onlyWhenTruncated>
							<span className="min-w-0 truncate text-inno-caption font-medium text-[var(--q-accent)]">{headerLabel(activeTab)}</span>
						</Tooltip>
						<div className="ml-auto flex shrink-0 items-center gap-1.5 text-xs">{statusMeta}</div>
					</div>
				)
			) : null}
			{isCollapsible ? (
				open || hasEverOpenedRef.current ? (
					<div
						id={collapseId}
						className={cn("inno-ui-collapsible", !open && "pointer-events-none")}
						data-state={open ? "open" : "closed"}
						data-settled={open ? "true" : undefined}
						aria-hidden={!open || undefined}
						inert={!open || undefined}
						style={{ transition: "none" }}
					>
						<div className="inno-ui-collapsible-inner">
							{open ? body : null}
						</div>
					</div>
				) : null
			) : body}
		</div>
	);
}
