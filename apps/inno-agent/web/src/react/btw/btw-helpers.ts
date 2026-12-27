import type { TFunction } from "i18next";
import type { BtwResizeEdge } from "../../utils/btw-window.js";
import type { BtwExchange, BtwTabState, BtwWindowGeometry } from "../../types/btw.js";
import type { ChatTraceStep } from "../../types/chat.js";

type Translate = TFunction | ((key: string, options?: Record<string, unknown>) => string);

/** Format a btw tab label: use the first question once asked; otherwise omit
 *  the numeric suffix when only a single unasked tab exists, and sequentially
 *  number unasked tabs (1, 2, ...) when multiple unasked tabs are open. */
export function formatBtwTabTitle(
	tab: BtwTabState,
	allTabs: readonly BtwTabState[],
	t: Translate,
	maxQuestionLength = 14,
): string {
	const firstQ = tab.exchanges[0]?.question?.trim();
	if (firstQ) {
		return firstQ.length > maxQuestionLength ? `${firstQ.slice(0, maxQuestionLength)}…` : firstQ;
	}
	const unaskedTabs = allTabs.filter((item) => !item.exchanges[0]?.question?.trim());
	if (unaskedTabs.length <= 1) {
		return t("btw.title");
	}
	const index = unaskedTabs.findIndex((item) => item.id === tab.id);
	const number = index >= 0 ? index + 1 : tab.number;
	return t("btw.tabLabel", { number });
}

// Restored legacy native pointer-capture drag threshold (replaced dnd-kit drag
// which had pointer/transform glitches in floating windows).
export const BTW_DRAG_MOVE_THRESHOLD = 5;

export interface GeometryInteractionState {
	pointerId: number;
	startX: number;
	startY: number;
	geometry: BtwWindowGeometry;
	latestGeometry: BtwWindowGeometry;
}

export interface DragState extends GeometryInteractionState {
	active: boolean;
}

export interface ResizeState extends GeometryInteractionState {
	edge: BtwResizeEdge;
}

export const RESIZE_HANDLES: Array<{ edge: BtwResizeEdge; className: string }> = [
	{ edge: "n", className: "inno-btw-resize-handle-n inset-x-4 top-0 h-[10px] cursor-n-resize" },
	{ edge: "ne", className: "inno-btw-resize-handle-ne top-0 right-0 w-4 h-4 cursor-nesw-resize" },
	{ edge: "e", className: "inno-btw-resize-handle-e inset-y-4 right-0 w-[10px] cursor-e-resize" },
	{ edge: "se", className: "inno-btw-resize-handle-se right-0 bottom-0 w-4 h-4 cursor-nwse-resize" },
	{ edge: "s", className: "inno-btw-resize-handle-s inset-x-4 bottom-0 h-[10px] cursor-s-resize" },
	{ edge: "sw", className: "inno-btw-resize-handle-sw left-0 bottom-0 w-4 h-4 cursor-nesw-resize" },
	{ edge: "w", className: "inno-btw-resize-handle-w inset-y-4 left-0 w-[10px] cursor-w-resize" },
	{ edge: "nw", className: "inno-btw-resize-handle-nw top-0 left-0 w-4 h-4 cursor-nwse-resize" },
];

export function formatExchangeTime(iso?: string): string {
	if (!iso) return "";
	const timestamp = Date.parse(iso);
	if (!Number.isFinite(timestamp)) return "";
	const date = new Date(timestamp);
	if (Number.isNaN(date.getTime())) return "";
	return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function buildBtwTraceSteps(exchange: BtwExchange): ChatTraceStep[] {
	const steps: ChatTraceStep[] = [];
	const startedAtMs = exchange.startedAt ? Date.parse(exchange.startedAt) || Date.now() : Date.now();
	if (exchange.traceSteps?.length) {
		steps.push(...exchange.traceSteps);
	}
	if (exchange.status === "pending") {
		if (exchange.thinking) {
			steps.push({
				id: `${exchange.id}-thinking`,
				kind: "thinking",
				title: "",
				text: exchange.thinking,
				status: exchange.answer ? "completed" : "running",
				startedAt: startedAtMs,
			});
		}
		if (exchange.answer) {
			steps.push({
				id: `${exchange.id}-answer`,
				kind: "answer",
				title: "",
				text: exchange.answer,
				status: "running",
				startedAt: startedAtMs,
			});
		}
		if (!exchange.thinking && !exchange.answer) {
			steps.push({
				id: `${exchange.id}-thinking`,
				kind: "thinking",
				title: "",
				status: "running",
				startedAt: startedAtMs,
			});
		}
		return steps;
	}
	if (exchange.thinking) {
		steps.push({
			id: `${exchange.id}-thinking`,
			kind: "thinking",
			title: "",
			text: exchange.thinking,
			status: "completed",
			startedAt: startedAtMs,
		});
	}
	if (exchange.answer) {
		steps.push({
			id: `${exchange.id}-answer`,
			kind: "answer",
			title: "",
			text: exchange.answer,
			status: "completed",
			startedAt: startedAtMs,
		});
	}
	return steps;
}
