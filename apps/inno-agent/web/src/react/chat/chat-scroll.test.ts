// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
	DISCLOSURE_TOP_GUTTER_PX,
	STICK_TO_BOTTOM_THRESHOLD_PX,
	clampPinToDisclosureAnchor,
	computeExpandDownScrollTop,
	distanceFromScrollBottom,
	findConversationDisclosureAnchorTarget,
	isUserScrollGestureActive,
	resolveChatScrollUpdate,
} from "./chat-scroll.js";

describe("findConversationDisclosureAnchorTarget", () => {
	it("returns persistent anchor elements for collapsed trace, details, and historical question cards", () => {
		document.body.innerHTML = `
			<div data-conversation-content>
				<button type="button" class="inno-trace-work-status inno-trace-process-toggle" aria-expanded="false">
					<span>已完成 14s</span>
				</button>
				<button type="button" class="inno-trace-process-toggle" aria-expanded="true">
					<span>已展开</span>
				</button>
				<div class="inno-question-card" id="hist-card">
					<button type="button" aria-expanded="false"><span>两种写法</span></button>
					<div role="tablist">
						<button type="button" role="tab">题2</button>
					</div>
				</div>
				<details id="tool-details">
					<summary>tool_call</summary>
				</details>
				<details open>
					<summary>opened_tool</summary>
				</details>
				<div data-pending-question="q-live" class="inno-question-card">
					<div role="tablist">
						<button type="button" role="tab">题2</button>
					</div>
					<button type="button" aria-expanded="false">nested</button>
				</div>
				<button type="button" class="copy-code">复制代码</button>
			</div>
			<button type="button" id="outside" aria-expanded="false">outside</button>
		`;

		const collapsedTraceButton = document.querySelector(".inno-trace-process-toggle[aria-expanded='false']");
		const collapsedTraceSpan = collapsedTraceButton?.querySelector("span") ?? null;
		const expandedTraceSpan = document.querySelector(".inno-trace-process-toggle[aria-expanded='true'] span");
		const histCard = document.querySelector("#hist-card");
		const collapsedQuestionSpan = histCard?.querySelector("button[aria-expanded='false'] span") ?? null;
		const historicalQuestionTab = histCard?.querySelector('[role="tab"]') ?? null;
		const toolDetails = document.querySelector("#tool-details");
		const closedSummary = toolDetails?.querySelector("summary") ?? null;
		const openSummary = document.querySelector("details[open] > summary");
		const pendingQuestionTab = document.querySelector('[data-pending-question] [role="tab"]');
		const pendingQuestionToggle = document.querySelector('[data-pending-question] button[aria-expanded="false"]');
		const copyButton = document.querySelector(".copy-code");
		const outsideToggle = document.querySelector("#outside");

		expect(findConversationDisclosureAnchorTarget(collapsedTraceSpan)).toBe(collapsedTraceButton);
		expect(findConversationDisclosureAnchorTarget(expandedTraceSpan)).toBeNull();
		// QuestionCard swaps its collapsed button for a header when opened, so anchor the card wrapper.
		expect(findConversationDisclosureAnchorTarget(collapsedQuestionSpan)).toBe(histCard);
		expect(findConversationDisclosureAnchorTarget(historicalQuestionTab)).toBe(histCard);
		expect(findConversationDisclosureAnchorTarget(closedSummary)).toBe(toolDetails);
		expect(findConversationDisclosureAnchorTarget(openSummary)).toBeNull();
		expect(findConversationDisclosureAnchorTarget(pendingQuestionTab)).toBeNull();
		expect(findConversationDisclosureAnchorTarget(pendingQuestionToggle)).toBeNull();
		expect(findConversationDisclosureAnchorTarget(copyButton)).toBeNull();
		expect(findConversationDisclosureAnchorTarget(outsideToggle)).toBeNull();
		expect(findConversationDisclosureAnchorTarget(null)).toBeNull();
	});
});

describe("clampPinToDisclosureAnchor", () => {
	it("lets the disclosure expand upward while the clicked header stays within the viewport", () => {
		expect(
			clampPinToDisclosureAnchor({
				scrollTop: 680,
				anchorTopOffset: 170,
				minAnchorTopOffset: DISCLOSURE_TOP_GUTTER_PX,
			}),
		).toEqual({
			clamped: false,
			nextScrollTop: 680,
		});
	});

	it("clamps scrollTop at the top gutter when upward space runs out so remaining height spills downward", () => {
		expect(
			clampPinToDisclosureAnchor({
				scrollTop: 1000,
				anchorTopOffset: -50,
				minAnchorTopOffset: DISCLOSURE_TOP_GUTTER_PX,
			}),
		).toEqual({
			clamped: true,
			nextScrollTop: 934,
		});
	});

	it("never scrolls past 0 when clamping near the top of a short thread", () => {
		expect(
			clampPinToDisclosureAnchor({
				scrollTop: 20,
				anchorTopOffset: -40,
				minAnchorTopOffset: DISCLOSURE_TOP_GUTTER_PX,
			}),
		).toEqual({
			clamped: true,
			nextScrollTop: 0,
		});
	});
});

describe("computeExpandDownScrollTop", () => {
	it("keeps scrollTop fixed while the expanded card fits above the bottom clearance", () => {
		expect(
			computeExpandDownScrollTop({
				scrollTop: 600,
				anchorTopOffset: 120,
				anchorBottomOffset: 340,
				minAnchorTopOffset: DISCLOSURE_TOP_GUTTER_PX,
				visibleBottomOffset: 380,
			}),
		).toEqual({
			scrolled: false,
			nextScrollTop: 600,
		});
	});

	it("scrolls up only by the bottom overflow when the card extends below the clearance", () => {
		expect(
			computeExpandDownScrollTop({
				scrollTop: 600,
				anchorTopOffset: 180,
				anchorBottomOffset: 430,
				minAnchorTopOffset: DISCLOSURE_TOP_GUTTER_PX,
				visibleBottomOffset: 380,
			}),
		).toEqual({
			scrolled: true,
			nextScrollTop: 650,
		});
	});

	it("clamps upward shift so a taller-than-viewport card keeps its header at the top gutter", () => {
		expect(
			computeExpandDownScrollTop({
				scrollTop: 600,
				anchorTopOffset: 96,
				anchorBottomOffset: 620,
				minAnchorTopOffset: DISCLOSURE_TOP_GUTTER_PX,
				visibleBottomOffset: 380,
			}),
		).toEqual({
			scrolled: true,
			nextScrollTop: 680,
		});
	});
});

describe("resolveChatScrollUpdate", () => {
	it("does not re-pin on non-gesture scroll events after disclosure expansion paused auto-stick", () => {
		expect(
			resolveChatScrollUpdate({
				distanceFromBottom: 40,
				shouldStickToBottom: false,
				gestureActive: false,
			}),
		).toEqual({
			nextShouldStickToBottom: false,
			showLatestButton: false,
			resnapToBottom: false,
		});
	});

	it("restores auto-stick and hides the latest button when the user scrolls back to the bottom", () => {
		expect(
			resolveChatScrollUpdate({
				distanceFromBottom: STICK_TO_BOTTOM_THRESHOLD_PX - 1,
				shouldStickToBottom: false,
				gestureActive: true,
			}),
		).toEqual({
			nextShouldStickToBottom: true,
			showLatestButton: false,
			resnapToBottom: false,
		});
	});

	it("keeps the latest button visible when unpinned and >= 96px above the bottom", () => {
		expect(
			resolveChatScrollUpdate({
				distanceFromBottom: STICK_TO_BOTTOM_THRESHOLD_PX,
				shouldStickToBottom: false,
				gestureActive: false,
			}),
		).toEqual({
			nextShouldStickToBottom: false,
			showLatestButton: true,
			resnapToBottom: false,
		});
	});

	it("re-pins layout-driven growth when still sticking to the bottom", () => {
		expect(
			resolveChatScrollUpdate({
				distanceFromBottom: 180,
				shouldStickToBottom: true,
				gestureActive: false,
			}),
		).toEqual({
			nextShouldStickToBottom: true,
			showLatestButton: false,
			resnapToBottom: true,
		});
	});

	it("calculates distance from scroll bottom", () => {
		expect(distanceFromScrollBottom({ scrollHeight: 1200, scrollTop: 500, clientHeight: 500 })).toBe(200);
	});
});

describe("isUserScrollGestureActive", () => {
	it("suppresses pre-click gestures during and after disclosure expansion", () => {
		expect(
			isUserScrollGestureActive({
				now: 1400,
				lastGestureAt: 1000,
				disclosureGestureCutoffAt: 1200,
				scrollbarDragging: false,
			}),
		).toBe(false);
		expect(
			isUserScrollGestureActive({
				now: 1200,
				lastGestureAt: 1200,
				disclosureGestureCutoffAt: 1200,
				scrollbarDragging: false,
			}),
		).toBe(false);
	});

	it("honors post-click scroll gestures and active scrollbar drags immediately", () => {
		expect(
			isUserScrollGestureActive({
				now: 1400,
				lastGestureAt: 1300,
				disclosureGestureCutoffAt: 1200,
				scrollbarDragging: false,
			}),
		).toBe(true);
		expect(
			isUserScrollGestureActive({
				now: 1400,
				lastGestureAt: 0,
				disclosureGestureCutoffAt: 1200,
				scrollbarDragging: true,
			}),
		).toBe(true);
	});

	it("expires stale gestures after the gesture window", () => {
		expect(
			isUserScrollGestureActive({
				now: 2500,
				lastGestureAt: 1300,
				disclosureGestureCutoffAt: 0,
				scrollbarDragging: false,
			}),
		).toBe(false);
	});
});
