import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useChatStore } from "../../stores/chat-store.js";
import type { PendingQuestion } from "../../types/chat.js";
import { isReducedMotionPreferred } from "../../utils/reduce-motion.js";
import {
	DISCLOSURE_ANIM_END_EVENT,
	DISCLOSURE_ANIM_START_EVENT,
	DISCLOSURE_TOP_GUTTER_PX,
	STICK_TO_BOTTOM_THRESHOLD_PX,
	clampPinToDisclosureAnchor,
	computeExpandDownScrollTop,
	distanceFromScrollBottom,
	findConversationDisclosureAnchorTarget,
	isUserScrollGestureActive,
	resolveChatScrollUpdate,
} from "./chat-scroll.js";
import { observeConversationLayout } from "./conversation-layout.js";

export interface UseChatScrollParams {
	currentSessionId: string | null;
	isWelcome: boolean;
	isLoadingHistory: boolean;
	messageCount: number;
	pendingQuestion: PendingQuestion | null;
	onSessionChange?: () => void;
}

/**
 * Owns conversation bottom-pinning, ResizeObserver rAF coalescing, disclosure
 * ceiling clamping, question-card swap scroll compensation, and composer
 * clearance CSS variable synchronization.
 */
export function useChatScroll({
	currentSessionId,
	isWelcome,
	isLoadingHistory,
	messageCount,
	pendingQuestion,
	onSessionChange,
}: UseChatScrollParams) {
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const shouldStickToBottomRef = useRef(true);
	const [showLatestButton, setShowLatestButton] = useState(false);

	const stickToBottomFrameRef = useRef<number | null>(null);
	const disclosureAnchorRef = useRef<{
		mode: "pin-bottom" | "expand-down";
		element: Element;
		minTopOffset: number;
		bottomInset: number;
		initialTopOffset: number;
		initialScrollHeight: number;
		lastScrollHeight: number;
	} | null>(null);
	const disclosureAnchorTimerRef = useRef<number | null>(null);
	const activeDisclosureTransitionsRef = useRef<Set<Element>>(new Set());
	const disclosureAnimatingTimerRef = useRef<number | null>(null);
	const pendingQuestionIdRef = useRef<string | null>(null);
	pendingQuestionIdRef.current = pendingQuestion?.questionId ?? null;
	const prevPendingQuestionIdRef = useRef<string | null>(null);
	const pendingQuestionAnchorRef = useRef<{ questionId: string; cardIndex: number; topOffset: number } | null>(null);
	const lastUserScrollGestureRef = useRef(0);
	const previousScrollTopRef = useRef(0);
	const lastScrollHeightRef = useRef(0);
	const isLoadingHistoryRef = useRef(isLoadingHistory);
	isLoadingHistoryRef.current = isLoadingHistory;
	const disclosureGestureCutoffRef = useRef(0);
	const scrollbarDragRef = useRef(false);

	const capturePendingQuestionAnchor = useCallback(() => {
		const questionId = pendingQuestionIdRef.current;
		const scroll = scrollRef.current;
		const content = scroll?.querySelector<HTMLElement>("[data-conversation-content]");
		if (!questionId || !scroll || !content) return;
		const pendingEl = Array.from(content.querySelectorAll<HTMLElement>("[data-pending-question]"))
			.find((node) => node.dataset.pendingQuestion === questionId);
		const pendingCard = pendingEl?.querySelector<HTMLElement>(".inno-question-card") ?? pendingEl;
		if (!pendingCard) return;
		const cards = Array.from(content.querySelectorAll<HTMLElement>(".inno-question-card"));
		const cardIndex = cards.indexOf(pendingCard);
		if (cardIndex < 0) return;
		pendingQuestionAnchorRef.current = {
			questionId,
			cardIndex,
			topOffset: pendingCard.getBoundingClientRect().top - scroll.getBoundingClientRect().top,
		};
	}, []);

	const clearDisclosureAnchor = useCallback(() => {
		disclosureAnchorRef.current = null;
		if (disclosureAnchorTimerRef.current !== null) {
			window.clearTimeout(disclosureAnchorTimerRef.current);
			disclosureAnchorTimerRef.current = null;
		}
	}, []);

	const clearDisclosureAnimating = useCallback((scroll = scrollRef.current) => {
		activeDisclosureTransitionsRef.current.clear();
		if (disclosureAnimatingTimerRef.current !== null) {
			window.clearTimeout(disclosureAnimatingTimerRef.current);
			disclosureAnimatingTimerRef.current = null;
		}
		scroll?.removeAttribute("data-disclosure-animating");
	}, []);

	const pinBottomWithinDisclosureCeiling = useCallback((scroll: HTMLElement) => {
		const scrollHeight = scroll.scrollHeight;
		// Pin on any positive bottom gap (> 0) so small per-frame increments
		// (<= 1px during Collapsible transitions) don't let prose drop 1px and
		// snap back on the next frame.
		if (scrollHeight - scroll.scrollTop - scroll.clientHeight > 0) {
			scroll.scrollTop = scrollHeight;
		}
		lastScrollHeightRef.current = scrollHeight;
		const anchor = disclosureAnchorRef.current;
		if (!anchor || anchor.mode !== "pin-bottom" || !anchor.element.isConnected) return;
		// Skip the two synchronous getBoundingClientRect() reads right after
		// writing scrollTop while scrollHeight grows monotonically and the
		// lower-bound header offset stays safely below the top gutter.
		const grown = scrollHeight - anchor.initialScrollHeight;
		const canSkipMeasure = scrollHeight >= anchor.lastScrollHeight
			&& anchor.initialTopOffset - grown > anchor.minTopOffset + 1;
		anchor.lastScrollHeight = scrollHeight;
		if (canSkipMeasure) return;
		const anchorTopOffset = anchor.element.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
		const clamped = clampPinToDisclosureAnchor({
			scrollTop: scroll.scrollTop,
			anchorTopOffset,
			minAnchorTopOffset: anchor.minTopOffset,
		});
		if (!clamped.clamped) return;
		scroll.scrollTop = clamped.nextScrollTop;
		shouldStickToBottomRef.current = false;
		clearDisclosureAnchor();
		setShowLatestButton(distanceFromScrollBottom(scroll) >= STICK_TO_BOTTOM_THRESHOLD_PX);
	}, [clearDisclosureAnchor]);

	const stickToBottomNow = useCallback(() => {
		const { isLoadingHistory: loadingHistory, isRestoringQuestionTurn } = useChatStore.getState();
		if (loadingHistory || isRestoringQuestionTurn || !shouldStickToBottomRef.current) return;
		const scroll = scrollRef.current;
		if (scroll) pinBottomWithinDisclosureCeiling(scroll);
	}, [pinBottomWithinDisclosureCeiling]);

	const syncBottomState = useCallback(() => {
		if (isLoadingHistory) return;
		const scroll = scrollRef.current;
		if (!scroll) return;
		if (shouldStickToBottomRef.current) {
			pinBottomWithinDisclosureCeiling(scroll);
			return;
		}
		setShowLatestButton(distanceFromScrollBottom(scroll) >= STICK_TO_BOTTOM_THRESHOLD_PX);
	}, [isLoadingHistory, pinBottomWithinDisclosureCeiling]);

	const reconcileExpandDownDisclosure = useCallback((): boolean => {
		const scroll = scrollRef.current;
		const anchor = disclosureAnchorRef.current;
		if (!scroll || !anchor || anchor.mode !== "expand-down" || !anchor.element.isConnected) {
			return false;
		}
		const scrollRect = scroll.getBoundingClientRect();
		const cardRect = anchor.element.getBoundingClientRect();
		const next = computeExpandDownScrollTop({
			scrollTop: scroll.scrollTop,
			anchorTopOffset: cardRect.top - scrollRect.top,
			anchorBottomOffset: cardRect.bottom - scrollRect.top,
			minAnchorTopOffset: anchor.minTopOffset,
			visibleBottomOffset: scroll.clientHeight - anchor.bottomInset,
		});
		if (next.scrolled) {
			scroll.scrollTop = next.nextScrollTop;
		}
		lastScrollHeightRef.current = scroll.scrollHeight;
		setShowLatestButton(distanceFromScrollBottom(scroll) >= STICK_TO_BOTTOM_THRESHOLD_PX);
		return true;
	}, []);

	const syncLatestButton = useCallback(() => {
		const scroll = scrollRef.current;
		if (!scroll) return;
		lastScrollHeightRef.current = scroll.scrollHeight;
		if (isLoadingHistory || shouldStickToBottomRef.current) return;
		setShowLatestButton(distanceFromScrollBottom(scroll) >= STICK_TO_BOTTOM_THRESHOLD_PX);
	}, [isLoadingHistory]);

	const handleFollowBottom = useCallback(() => {
		capturePendingQuestionAnchor();
		if (isLoadingHistory) return;
		syncBottomState();
	}, [capturePendingQuestionAnchor, isLoadingHistory, syncBottomState]);

	useEffect(() => {
		const el = scrollRef.current;
		const content = el?.querySelector<HTMLElement>("[data-conversation-content]");
		if (!el || !content) return;
		const stopObserving = observeConversationLayout(
			el,
			content,
			() => shouldStickToBottomRef.current,
			handleFollowBottom,
			reconcileExpandDownDisclosure,
			syncLatestButton,
		);
		return () => {
			stopObserving();
			if (stickToBottomFrameRef.current !== null) {
				cancelAnimationFrame(stickToBottomFrameRef.current);
				stickToBottomFrameRef.current = null;
			}
		};
	}, [handleFollowBottom, reconcileExpandDownDisclosure, syncLatestButton, currentSessionId, isWelcome]);

	useLayoutEffect(() => {
		shouldStickToBottomRef.current = true;
		scrollRef.current?.removeAttribute("data-bottom-pinned");
		previousScrollTopRef.current = 0;
		lastScrollHeightRef.current = 0;
		setShowLatestButton(false);
		clearDisclosureAnchor();
		clearDisclosureAnimating();
		disclosureGestureCutoffRef.current = 0;
		pendingQuestionAnchorRef.current = null;
		prevPendingQuestionIdRef.current = null;
		onSessionChange?.();
	}, [currentSessionId, clearDisclosureAnchor, clearDisclosureAnimating, onSessionChange]);

	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		const armDisclosureAnimating = () => {
			el.setAttribute("data-disclosure-animating", "true");
			if (disclosureAnimatingTimerRef.current !== null) {
				window.clearTimeout(disclosureAnimatingTimerRef.current);
			}
			// Safety timeout clears the flag even if transitionend never fires
			// (e.g. unmounted element, WAAPI-only steer toggle, or interrupted click).
			disclosureAnimatingTimerRef.current = window.setTimeout(() => {
				clearDisclosureAnimating(el);
			}, 400);
		};
		const syncDisclosureAnimating = () => {
			for (const node of activeDisclosureTransitionsRef.current) {
				if (!node.isConnected) activeDisclosureTransitionsRef.current.delete(node);
			}
			if (activeDisclosureTransitionsRef.current.size === 0) {
				clearDisclosureAnimating(el);
			}
		};
		// Near the bottom, normal streaming can still follow. A disclosure
		// must respect the reader's actual offset before its first resize,
		// without confusing freshly mounted cards/prose (un-synced scrollHeight
		// growth before ResizeObserver runs) for an upward reading gap.
		const releaseIfReading = () => {
			if (!shouldStickToBottomRef.current) return;
			const currentDistance = distanceFromScrollBottom(el);
			if (currentDistance <= 1) return;
			const prevHeight = lastScrollHeightRef.current;
			const preGrowthDistance = prevHeight > 0 && el.scrollHeight > prevHeight
				? prevHeight - el.scrollTop - el.clientHeight
				: currentDistance;
			if (preGrowthDistance <= 1) return;
			shouldStickToBottomRef.current = false;
			el.removeAttribute("data-bottom-pinned");
			clearDisclosureAnchor();
			if (!isLoadingHistoryRef.current) {
				setShowLatestButton(currentDistance >= STICK_TO_BOTTOM_THRESHOLD_PX);
			}
		};
		const onTransitionRun = (event: TransitionEvent) => {
			if (event.propertyName !== "grid-template-rows") return;
			if (!(event.target instanceof Element) || (!event.target.classList.contains("inno-trace-collapsible") && !event.target.classList.contains("inno-ui-collapsible"))) return;
			// Hiding the live footer placeholder when an approval/question card
			// mounts or a turn finishes is not a process collapse and must not
			// drop bottom-pinning before ResizeObserver follows the new card.
			if (
				event.target.classList.contains("inno-trace-collapsible")
				&& !event.target.classList.contains("inno-trace-live-footer-track")
				&& event.target.getAttribute("data-state") === "closed"
			) {
				releaseIfReading();
			}
			activeDisclosureTransitionsRef.current.add(event.target);
			armDisclosureAnimating();
		};
		const onTransitionFinish = (event: TransitionEvent) => {
			if (event.propertyName !== "grid-template-rows") return;
			if (!(event.target instanceof Element)) return;
			if (!activeDisclosureTransitionsRef.current.delete(event.target)) return;
			syncDisclosureAnimating();
		};
		const onDisclosureAnimStart = (event: Event) => {
			if (!(event.target instanceof Element)) return;
			activeDisclosureTransitionsRef.current.add(event.target);
			armDisclosureAnimating();
			const collapsing = (event as CustomEvent<{ collapsing?: boolean }>).detail?.collapsing === true;
			if (collapsing) {
				clearDisclosureAnchor();
				releaseIfReading();
			}
		};
		const onDisclosureAnimEnd = (event: Event) => {
			if (!(event.target instanceof Element)) return;
			if (!activeDisclosureTransitionsRef.current.delete(event.target)) return;
			syncDisclosureAnimating();
		};
		const mark = () => {
			lastUserScrollGestureRef.current = performance.now();
			disclosureGestureCutoffRef.current = 0;
			clearDisclosureAnchor();
		};
		const onPointerDown = (event: globalThis.PointerEvent) => {
			const rect = el.getBoundingClientRect();
			if (event.clientX >= rect.right - 24) {
				scrollbarDragRef.current = true;
				mark();
			}
		};
		const onPointerUp = () => {
			scrollbarDragRef.current = false;
		};
		const onKeyDown = (event: globalThis.KeyboardEvent) => {
			if (["PageUp", "Home", "ArrowUp", "PageDown", "End", "ArrowDown", " "].includes(event.key)) mark();
		};
		const onClickCapture = (event: MouseEvent) => {
			if (event.target instanceof Element) {
				const traceToggle = event.target.closest(
					".inno-trace-process-toggle[aria-expanded], .inno-trace-row-toggle[aria-expanded]",
				);
				const cardToggle = event.target.closest(
					'[data-inno-content-block] .inno-markdown-content-header button[aria-expanded]:not([aria-haspopup="menu"])',
				);
				const questionToggle = !event.target.closest("[data-pending-question]")
					? event.target.closest(
						'.inno-question-card button[aria-expanded], .inno-question-card .inno-question-card-header--collapsible',
					)
					: null;
				const isQuestionHeaderTab = Boolean(
					questionToggle?.classList.contains("inno-question-card-header--collapsible")
					&& event.target.closest('[role="tab"]'),
				);
				const activeQuestionToggle = isQuestionHeaderTab ? null : questionToggle;
				if ((traceToggle || activeQuestionToggle || cardToggle) && !isReducedMotionPreferred()) {
					armDisclosureAnimating();
				}
				const isCollapsingToggle = Boolean(
					(traceToggle?.getAttribute("aria-expanded") === "true")
					|| (cardToggle?.getAttribute("aria-expanded") === "true")
					|| (activeQuestionToggle && (
						activeQuestionToggle.getAttribute("aria-expanded") === "true"
						|| activeQuestionToggle.classList.contains("inno-question-card-header--collapsible")
					)),
				);
				if (isCollapsingToggle) clearDisclosureAnchor();
				if (traceToggle || isCollapsingToggle) releaseIfReading();
			}
			const anchorEl = findConversationDisclosureAnchorTarget(event.target);
			if (!anchorEl) return;
			// Question cards expand downward first and only nudge upward by the
			// bottom overflow once they would cross the composer clearance.
			if (anchorEl.classList.contains("inno-question-card")) {
				clearDisclosureAnchor();
				shouldStickToBottomRef.current = false;
				disclosureGestureCutoffRef.current = Math.max(performance.now(), lastUserScrollGestureRef.current);
				const currentTopOffset = anchorEl.getBoundingClientRect().top - el.getBoundingClientRect().top;
				const bottomInset = Number.parseFloat(window.getComputedStyle(el).paddingBottom) || 0;
				const initialScrollHeight = el.scrollHeight;
				disclosureAnchorRef.current = {
					mode: "expand-down",
					element: anchorEl,
					minTopOffset: Math.min(currentTopOffset, DISCLOSURE_TOP_GUTTER_PX),
					bottomInset,
					initialTopOffset: currentTopOffset,
					initialScrollHeight,
					lastScrollHeight: initialScrollHeight,
				};
				disclosureAnchorTimerRef.current = window.setTimeout(() => {
					disclosureAnchorRef.current = null;
					disclosureAnchorTimerRef.current = null;
				}, 450);
				return;
			}
			if (!shouldStickToBottomRef.current) return;
			// Expanding a steer timeline glides its header/bubbles inside a
			// height-animated stage; let it expand downward in place instead of
			// fighting scrollTop with bottom-pin + ceiling clamp mid-animation.
			if (anchorEl.closest(".inno-trace-timeline--has-steer")) {
				shouldStickToBottomRef.current = false;
				clearDisclosureAnchor();
				return;
			}
			clearDisclosureAnchor();
			// Invalidate any pre-click scroll gesture so async scroll events from a
			// tall disclosure expanding or hitting the top gutter ceiling cannot
			// reverse direction mid-animation (a new gesture in `mark` clears this).
			disclosureGestureCutoffRef.current = Math.max(performance.now(), lastUserScrollGestureRef.current);
			const currentTopOffset = anchorEl.getBoundingClientRect().top - el.getBoundingClientRect().top;
			const initialScrollHeight = el.scrollHeight;
			disclosureAnchorRef.current = {
				mode: "pin-bottom",
				element: anchorEl,
				minTopOffset: Math.min(currentTopOffset, DISCLOSURE_TOP_GUTTER_PX),
				bottomInset: 0,
				initialTopOffset: currentTopOffset,
				initialScrollHeight,
				lastScrollHeight: initialScrollHeight,
			};
			disclosureAnchorTimerRef.current = window.setTimeout(() => {
				disclosureAnchorRef.current = null;
				disclosureAnchorTimerRef.current = null;
			}, 400);
		};
		el.addEventListener("wheel", mark, { passive: true });
		el.addEventListener("touchstart", mark, { passive: true });
		el.addEventListener("touchmove", mark, { passive: true });
		el.addEventListener("pointerdown", onPointerDown);
		el.addEventListener("keydown", onKeyDown);
		el.addEventListener("click", onClickCapture, true);
		el.addEventListener("transitionrun", onTransitionRun);
		el.addEventListener("transitionend", onTransitionFinish);
		el.addEventListener("transitioncancel", onTransitionFinish);
		el.addEventListener(DISCLOSURE_ANIM_START_EVENT, onDisclosureAnimStart);
		el.addEventListener(DISCLOSURE_ANIM_END_EVENT, onDisclosureAnimEnd);
		window.addEventListener("pointerup", onPointerUp);
		return () => {
			clearDisclosureAnchor();
			clearDisclosureAnimating(el);
			el.removeEventListener("wheel", mark);
			el.removeEventListener("touchstart", mark);
			el.removeEventListener("touchmove", mark);
			el.removeEventListener("pointerdown", onPointerDown);
			el.removeEventListener("keydown", onKeyDown);
			el.removeEventListener("click", onClickCapture, true);
			el.removeEventListener("transitionrun", onTransitionRun);
			el.removeEventListener("transitionend", onTransitionFinish);
			el.removeEventListener("transitioncancel", onTransitionFinish);
			el.removeEventListener(DISCLOSURE_ANIM_START_EVENT, onDisclosureAnimStart);
			el.removeEventListener(DISCLOSURE_ANIM_END_EVENT, onDisclosureAnimEnd);
			window.removeEventListener("pointerup", onPointerUp);
		};
	}, [currentSessionId, isWelcome, clearDisclosureAnchor, clearDisclosureAnimating]);

	const handleChatScroll = useCallback(() => {
		const el = scrollRef.current;
		if (!el) return;
		capturePendingQuestionAnchor();
		const scrollTop = el.scrollTop;
		const distanceFromBottom = el.scrollHeight - el.clientHeight - scrollTop;
		const gestureActive = isUserScrollGestureActive({
			now: performance.now(),
			lastGestureAt: lastUserScrollGestureRef.current,
			disclosureGestureCutoffAt: disclosureGestureCutoffRef.current,
			scrollbarDragging: scrollbarDragRef.current,
		});
		const next = resolveChatScrollUpdate({
			distanceFromBottom,
			shouldStickToBottom: shouldStickToBottomRef.current,
			gestureActive,
			movingUp: scrollTop < previousScrollTopRef.current,
		});
		previousScrollTopRef.current = scrollTop;
		lastScrollHeightRef.current = el.scrollHeight;
		shouldStickToBottomRef.current = next.nextShouldStickToBottom;
		// A short chat has no scroll offset to cancel the shift from end alignment.
		// Keep an existing pin through the gap before ResizeObserver catches up.
		el.toggleAttribute("data-bottom-pinned", scrollTop > 0 && next.nextShouldStickToBottom
			&& (distanceFromBottom <= 1 || el.hasAttribute("data-bottom-pinned")));
		setShowLatestButton(next.showLatestButton);
		if (next.resnapToBottom && !isLoadingHistory) {
			pinBottomWithinDisclosureCeiling(el);
		}
	}, [capturePendingQuestionAnchor, isLoadingHistory, pinBottomWithinDisclosureCeiling]);

	const pauseAutoScroll = useCallback(() => {
		shouldStickToBottomRef.current = false;
		clearDisclosureAnchor();
		if (stickToBottomFrameRef.current !== null) {
			cancelAnimationFrame(stickToBottomFrameRef.current);
			stickToBottomFrameRef.current = null;
		}
		setShowLatestButton(true);
	}, [clearDisclosureAnchor]);

	const jumpToLatest = useCallback(() => {
		const el = scrollRef.current;
		if (!el) return;
		clearDisclosureAnchor();
		shouldStickToBottomRef.current = true;
		setShowLatestButton(false);
		el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
	}, [clearDisclosureAnchor]);

	const pinBottomForSend = useCallback(() => {
		clearDisclosureAnchor();
		shouldStickToBottomRef.current = true;
		setShowLatestButton(false);
	}, [clearDisclosureAnchor]);

	const syncComposerClearance = useCallback((height: number) => {
		const scroll = scrollRef.current;
		if (!scroll) return;
		const overlayHeight = `${Math.ceil(height)}px`;
		if (scroll.style.getPropertyValue("--inno-conversation-composer-height") !== overlayHeight) {
			scroll.style.setProperty("--inno-conversation-composer-height", overlayHeight);
			stickToBottomNow();
		}
	}, [stickToBottomNow]);

	useLayoutEffect(() => {
		if (isLoadingHistory || !shouldStickToBottomRef.current) return;
		const el = scrollRef.current;
		if (!el) return;
		if (distanceFromScrollBottom(el) > 0) el.scrollTop = el.scrollHeight;
		previousScrollTopRef.current = el.scrollTop;
		lastScrollHeightRef.current = el.scrollHeight;
		el.toggleAttribute("data-bottom-pinned", previousScrollTopRef.current > 0);
	}, [isLoadingHistory, messageCount, currentSessionId]);

	useLayoutEffect(() => {
		const currentQuestionId = pendingQuestion?.questionId ?? null;
		if (currentQuestionId) {
			capturePendingQuestionAnchor();
			prevPendingQuestionIdRef.current = currentQuestionId;
			return;
		}
		const anchor = pendingQuestionAnchorRef.current;
		const prevQuestionId = prevPendingQuestionIdRef.current;
		prevPendingQuestionIdRef.current = null;
		pendingQuestionAnchorRef.current = null;
		if (!anchor || prevQuestionId !== anchor.questionId) return;
		const el = scrollRef.current;
		if (!el || isLoadingHistory) return;
		if (shouldStickToBottomRef.current) {
			lastUserScrollGestureRef.current = 0;
			el.scrollTop = el.scrollHeight;
			return;
		}
		const content = el.querySelector<HTMLElement>("[data-conversation-content]");
		const nextCard = content?.querySelectorAll<HTMLElement>(".inno-question-card")[anchor.cardIndex];
		if (!nextCard) return;
		const nextTopOffset = nextCard.getBoundingClientRect().top - el.getBoundingClientRect().top;
		const delta = nextTopOffset - anchor.topOffset;
		if (Math.abs(delta) > 0.5) {
			el.scrollTop = Math.max(0, el.scrollTop + delta);
		}
	}, [pendingQuestion, isLoadingHistory, messageCount, capturePendingQuestionAnchor]);

	return {
		scrollRef,
		showLatestButton,
		handleChatScroll,
		pauseAutoScroll,
		jumpToLatest,
		pinBottomForSend,
		syncComposerClearance,
	};
}
