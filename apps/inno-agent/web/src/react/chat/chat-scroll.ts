export const STICK_TO_BOTTOM_THRESHOLD_PX = 96;
export const DISCLOSURE_TOP_GUTTER_PX = 16;
const USER_SCROLL_GESTURE_WINDOW_MS = 1200;
export const DISCLOSURE_ANIM_START_EVENT = "inno:disclosure-anim-start";
export const DISCLOSURE_ANIM_END_EVENT = "inno:disclosure-anim-end";

/**
 * True while a user-initiated scroll gesture is still active. Gestures that
 * began before clicking a disclosure toggle are invalidated by
 * `disclosureGestureCutoffAt` so async scroll events from the disclosure's own
 * expansion cannot reverse direction mid-animation or falsely re-pin after
 * ceiling clamping; any gesture started after the click still takes effect.
 */
export function isUserScrollGestureActive({
	now,
	lastGestureAt,
	disclosureGestureCutoffAt,
	scrollbarDragging,
	windowMs = USER_SCROLL_GESTURE_WINDOW_MS,
}: {
	now: number;
	lastGestureAt: number;
	disclosureGestureCutoffAt: number;
	scrollbarDragging: boolean;
	windowMs?: number;
}): boolean {
	if (scrollbarDragging) return true;
	if (lastGestureAt <= 0 || lastGestureAt <= disclosureGestureCutoffAt) return false;
	return now - lastGestureAt < windowMs;
}

export interface ConversationSearchTarget {
	sessionId: string;
	entryId: string;
	query?: string;
}

export function distanceFromScrollBottom(
	el: Pick<HTMLElement, "scrollHeight" | "scrollTop" | "clientHeight">,
): number {
	return el.scrollHeight - el.scrollTop - el.clientHeight;
}

/**
 * Returns the persistent element to keep visible when the user activates a
 * collapsed disclosure (or switches tabs on a historical questionnaire card)
 * inside the conversation lane. For QuestionCard, the card wrapper itself is
 * returned because the collapsed summary button unmounts when opened.
 */
export function findConversationDisclosureAnchorTarget(target: EventTarget | null): Element | null {
	if (!(target instanceof Element)) return null;
	if (!target.closest("[data-conversation-content]")) return null;
	if (target.closest("[data-pending-question]")) return null;
	const collapsedToggle = target.closest('button[aria-expanded="false"]');
	if (collapsedToggle) {
		// A user message grows above its footer toggle. Keep the beginning of
		// the message in view even when the conversation follows the bottom.
		return collapsedToggle.closest(".inno-question-card, .inno-user-message") ?? collapsedToggle;
	}
	const questionTab = target.closest('.inno-question-card [role="tab"]');
	if (questionTab) {
		return questionTab.closest(".inno-question-card") ?? questionTab;
	}
	const closedSummary = target.closest("details:not([open]) > summary");
	if (closedSummary) {
		return closedSummary.closest("details") ?? closedSummary;
	}
	return null;
}

/**
 * While pinned to the bottom, a disclosure expansion borrows space upward first.
 * Once the clicked header reaches `minAnchorTopOffset`, clamp `scrollTop` so
 * the header stays visible and the remaining height spills downward instead.
 */
export function clampPinToDisclosureAnchor({
	scrollTop,
	anchorTopOffset,
	minAnchorTopOffset,
}: {
	scrollTop: number;
	anchorTopOffset: number;
	minAnchorTopOffset: number;
}): { clamped: boolean; nextScrollTop: number } {
	if (anchorTopOffset >= minAnchorTopOffset - 0.5) {
		return { clamped: false, nextScrollTop: scrollTop };
	}
	const overflow = minAnchorTopOffset - anchorTopOffset;
	return {
		clamped: true,
		nextScrollTop: Math.max(0, scrollTop - overflow),
	};
}

/**
 * Prefer expanding a questionnaire card downward in place. Keep `scrollTop`
 * unchanged while the card fits above `visibleBottomOffset`; once it overflows
 * the bottom, scroll up only by the overflow (clamped so the header stays at
 * or below `minAnchorTopOffset`).
 */
export function computeExpandDownScrollTop({
	scrollTop,
	anchorTopOffset,
	anchorBottomOffset,
	minAnchorTopOffset,
	visibleBottomOffset,
}: {
	scrollTop: number;
	anchorTopOffset: number;
	anchorBottomOffset: number;
	minAnchorTopOffset: number;
	visibleBottomOffset: number;
}): { scrolled: boolean; nextScrollTop: number } {
	const overflowBottom = anchorBottomOffset - visibleBottomOffset;
	if (overflowBottom <= 0.5) {
		return { scrolled: false, nextScrollTop: scrollTop };
	}
	const availableUp = Math.max(0, anchorTopOffset - minAnchorTopOffset);
	const shift = Math.min(overflowBottom, availableUp);
	if (shift <= 0.5) {
		return { scrolled: false, nextScrollTop: scrollTop };
	}
	return {
		scrolled: true,
		nextScrollTop: scrollTop + shift,
	};
}

export interface ChatScrollUpdate {
	nextShouldStickToBottom: boolean;
	showLatestButton: boolean;
	resnapToBottom: boolean;
}

/**
 * Reconciles scroll pinning and the "jump to latest" button on scroll events.
 * When auto-stick was explicitly released (e.g. upward room ran out while
 * expanding a disclosure), non-gesture scroll events inside the bottom threshold
 * must not re-enable bottom-pinning until the user scrolls back or sends a message.
 */
export function resolveChatScrollUpdate({
	distanceFromBottom,
	shouldStickToBottom,
	gestureActive,
	movingUp = false,
}: {
	distanceFromBottom: number;
	shouldStickToBottom: boolean;
	gestureActive: boolean;
	movingUp?: boolean;
}): ChatScrollUpdate {
	if (distanceFromBottom < STICK_TO_BOTTOM_THRESHOLD_PX) {
		// The threshold lets a reader return to live output. Scrolling away
		// must release it before the final message is added to history.
		return {
			nextShouldStickToBottom: gestureActive ? !movingUp || distanceFromBottom <= 1 : shouldStickToBottom,
			showLatestButton: false,
			resnapToBottom: false,
		};
	}
	if (!gestureActive) {
		return {
			nextShouldStickToBottom: shouldStickToBottom,
			showLatestButton: !shouldStickToBottom,
			resnapToBottom: shouldStickToBottom,
		};
	}
	return {
		nextShouldStickToBottom: false,
		showLatestButton: true,
		resnapToBottom: false,
	};
}
