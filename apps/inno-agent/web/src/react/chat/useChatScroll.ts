import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { chatStore } from "../../stores/chat-store.js";
import type { PendingQuestion } from "../../types/chat.js";
import {
	DISCLOSURE_TOP_GUTTER_PX,
	STICK_TO_BOTTOM_THRESHOLD_PX,
	clampPinToDisclosureAnchor,
	distanceFromScrollBottom,
	findConversationDisclosureAnchorTarget,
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
	const disclosureAnchorRef = useRef<{ element: Element; minTopOffset: number } | null>(null);
	const disclosureAnchorTimerRef = useRef<number | null>(null);
	const pendingQuestionIdRef = useRef<string | null>(null);
	pendingQuestionIdRef.current = pendingQuestion?.questionId ?? null;
	const prevPendingQuestionIdRef = useRef<string | null>(null);
	const pendingQuestionAnchorRef = useRef<{ questionId: string; cardIndex: number; topOffset: number } | null>(null);
	const lastUserScrollGestureRef = useRef(0);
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

	const pinBottomWithinDisclosureCeiling = useCallback((scroll: HTMLElement) => {
		// Pin on any positive bottom gap (> 0) so small per-frame increments
		// (<= 1px during Collapsible ease-in-out transitions) don't let prose
		// drop 1px and snap back on the next frame.
		if (distanceFromScrollBottom(scroll) > 0) {
			scroll.scrollTop = scroll.scrollHeight;
		}
		const anchor = disclosureAnchorRef.current;
		if (!anchor || !anchor.element.isConnected) return;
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
		if (chatStore.isLoadingHistory || chatStore.isRestoringQuestionTurn || !shouldStickToBottomRef.current) return;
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
		);
		return () => {
			stopObserving();
			if (stickToBottomFrameRef.current !== null) {
				cancelAnimationFrame(stickToBottomFrameRef.current);
				stickToBottomFrameRef.current = null;
			}
		};
	}, [handleFollowBottom, currentSessionId, isWelcome]);

	useLayoutEffect(() => {
		shouldStickToBottomRef.current = true;
		setShowLatestButton(false);
		clearDisclosureAnchor();
		pendingQuestionAnchorRef.current = null;
		prevPendingQuestionIdRef.current = null;
		onSessionChange?.();
	}, [currentSessionId, clearDisclosureAnchor, onSessionChange]);

	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		const mark = () => {
			lastUserScrollGestureRef.current = performance.now();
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
			if (!shouldStickToBottomRef.current) return;
			const anchorEl = findConversationDisclosureAnchorTarget(event.target);
			if (!anchorEl) return;
			// Expanding a steer timeline glides its header/bubbles inside a
			// height-animated stage; let it expand downward in place instead of
			// fighting scrollTop with bottom-pin + ceiling clamp mid-animation.
			if (anchorEl.closest(".inno-trace-timeline--has-steer")) {
				shouldStickToBottomRef.current = false;
				clearDisclosureAnchor();
				return;
			}
			clearDisclosureAnchor();
			const currentTopOffset = anchorEl.getBoundingClientRect().top - el.getBoundingClientRect().top;
			disclosureAnchorRef.current = {
				element: anchorEl,
				minTopOffset: Math.min(currentTopOffset, DISCLOSURE_TOP_GUTTER_PX),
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
		window.addEventListener("pointerup", onPointerUp);
		return () => {
			clearDisclosureAnchor();
			el.removeEventListener("wheel", mark);
			el.removeEventListener("touchstart", mark);
			el.removeEventListener("touchmove", mark);
			el.removeEventListener("pointerdown", onPointerDown);
			el.removeEventListener("keydown", onKeyDown);
			el.removeEventListener("click", onClickCapture, true);
			window.removeEventListener("pointerup", onPointerUp);
		};
	}, [currentSessionId, isWelcome, clearDisclosureAnchor]);

	const handleChatScroll = useCallback(() => {
		const el = scrollRef.current;
		if (!el) return;
		capturePendingQuestionAnchor();
		const distanceFromBottom = distanceFromScrollBottom(el);
		const gestureActive =
			scrollbarDragRef.current || performance.now() - lastUserScrollGestureRef.current < 1200;
		const next = resolveChatScrollUpdate({
			distanceFromBottom,
			shouldStickToBottom: shouldStickToBottomRef.current,
			gestureActive,
		});
		shouldStickToBottomRef.current = next.nextShouldStickToBottom;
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
		if (el && distanceFromScrollBottom(el) > 0) el.scrollTop = el.scrollHeight;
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
