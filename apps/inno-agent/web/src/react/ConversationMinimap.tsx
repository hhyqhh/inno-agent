import {
	memo,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type RefObject,
} from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Clock3, FileText, Image as ImageIcon, Wrench } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ChatMessage, ChatToolRecord } from "../types/chat.js";
import { readRestoredQuestionPrompt } from "../utils/questionnaire.js";
import { FileName } from "./FileName.js";

export interface ConversationTurn {
	id: string;
	index: number;
	startMessageIndex: number;
	endMessageIndex: number;
	userMessage?: ChatMessage;
	assistantMessages: ChatMessage[];
}

interface ConversationMinimapProps {
	turns: ConversationTurn[];
	firstVisibleTurn: number;
	scrollContainerRef: RefObject<HTMLDivElement | null>;
	onNavigateStart?: () => void;
}

interface TurnPosition {
	index: number;
	contentTop: number;
}

const MIN_VISIBLE_SLOTS = 7;
const MAX_VISIBLE_SLOTS = 25;
const TRACK_VERTICAL_INSET = 72;
const MARKER_GAP = 10;
const WHEEL_STEP_PX = 28;

type MinimapSlot =
	| { kind: "turn"; key: string; turn: ConversationTurn }
	| { kind: "ellipsis"; key: "leading-ellipsis" | "trailing-ellipsis"; hiddenCount: number };

function computeVisibleSlotBudget(trackHeight: number): number {
	if (trackHeight <= 0) return MIN_VISIBLE_SLOTS;
	const usableHeight = Math.max(0, trackHeight - TRACK_VERTICAL_INSET * 2);
	const slots = Math.floor(usableHeight / MARKER_GAP) + 1;
	return Math.max(MIN_VISIBLE_SLOTS, Math.min(MAX_VISIBLE_SLOTS, slots));
}

function getWindowCenterBounds(turnCount: number, maxSlots: number): { min: number; max: number } {
	if (turnCount <= maxSlots) return { min: 0, max: Math.max(0, turnCount - 1) };
	const midCount = Math.max(3, maxSlots - 4);
	const halfMid = Math.floor(midCount / 2);
	// Center values below `min` all map to the pinned-start window; values above
	// `max` all map to the pinned-end window. Clamping wheel scrolling to this
	// range prevents dead-zone scrolling past either end.
	const min = 2 + halfMid;
	const max = turnCount - 2 - midCount + halfMid;
	return min <= max ? { min, max } : { min: 0, max: turnCount - 1 };
}

function buildVisibleSlots(turns: ConversationTurn[], maxSlots: number, focusOffset: number): MinimapSlot[] {
	const count = turns.length;
	if (count <= maxSlots) {
		return turns.map((turn) => ({ kind: "turn", key: turn.id, turn }));
	}

	const clampedFocus = Math.max(0, Math.min(count - 1, focusOffset));
	const edgeCount = maxSlots - 2; // 1 pinned anchor + 1 ellipsis on the far side
	const midCount = maxSlots - 4; // 2 pinned anchors + 2 ellipses
	const midStart = clampedFocus - Math.floor(midCount / 2);

	// Near start: keep turns[0..edgeCount-1], ellipsis, and pinned last turn.
	if (midStart <= 2) {
		const head = turns.slice(0, edgeCount);
		return [
			...head.map((turn): MinimapSlot => ({ kind: "turn", key: turn.id, turn })),
			{ kind: "ellipsis", key: "trailing-ellipsis", hiddenCount: count - edgeCount - 1 },
			{ kind: "turn", key: turns[count - 1].id, turn: turns[count - 1] },
		];
	}

	// Near end: keep pinned first turn, ellipsis, and turns[count-edgeCount..count-1].
	if (midStart + midCount >= count - 2) {
		const tailStart = count - edgeCount;
		const tail = turns.slice(tailStart);
		return [
			{ kind: "turn", key: turns[0].id, turn: turns[0] },
			{ kind: "ellipsis", key: "leading-ellipsis", hiddenCount: tailStart - 1 },
			...tail.map((turn): MinimapSlot => ({ kind: "turn", key: turn.id, turn })),
		];
	}

	// Middle: keep pinned first & last turns with ellipses on both sides.
	const middle = turns.slice(midStart, midStart + midCount);
	return [
		{ kind: "turn", key: turns[0].id, turn: turns[0] },
		{ kind: "ellipsis", key: "leading-ellipsis", hiddenCount: midStart - 1 },
		...middle.map((turn): MinimapSlot => ({ kind: "turn", key: turn.id, turn })),
		{ kind: "ellipsis", key: "trailing-ellipsis", hiddenCount: count - 1 - (midStart + midCount) },
		{ kind: "turn", key: turns[count - 1].id, turn: turns[count - 1] },
	];
}

const TOOL_PATH_KEYS = new Set([
	"path",
	"file",
	"file_path",
	"filepath",
	"filePath",
	"target",
	"output",
	"outputPath",
	"destination",
]);

export function buildConversationTurns(messages: ChatMessage[]): ConversationTurn[] {
	const turns: ConversationTurn[] = [];
	let current: ConversationTurn | null = null;

	for (let index = 0; index < messages.length; index += 1) {
		const message = messages[index];
		if (message.role === "user" || !current) {
			if (current) turns.push(current);
			// Prefer renderKey (preserved across optimistic -> canonical handoff)
			// so end-of-turn reload does not re-animate the minimap tick while
			// switching to another session still gets fresh turn IDs.
			current = {
				id: `${message.renderKey ?? message.entryId ?? message.timestamp}-${index}`,
				index: turns.length,
				startMessageIndex: index,
				endMessageIndex: index,
				userMessage: message.role === "user" ? message : undefined,
				assistantMessages: message.role === "assistant" ? [message] : [],
			};
			continue;
		}

		current.endMessageIndex = index;
		current.assistantMessages.push(message);
	}

	if (current) turns.push(current);
	return turns;
}

const PLAIN_PREVIEW_CACHE_MAX = 400;
const plainPreviewCache = new Map<string, string>();

function plainPreview(content: string, maxLength: number): string {
	const cacheKey = `${maxLength}\u0000${content}`;
	const cached = plainPreviewCache.get(cacheKey);
	if (cached !== undefined) return cached;
	const restored = readRestoredQuestionPrompt(content);
	const normalized = (restored?.questionnaire.questions[0]?.question ?? content)
		.replace(/```[\s\S]*?```/g, " 代码片段 ")
		.replace(/!\[[^\]]*\]\([^)]*\)/g, " 图片 ")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/<[^>]+>/g, " ")
		.replace(/[#>*_`~|]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	const result = normalized.length <= maxLength
		? normalized
		: `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
	if (plainPreviewCache.size >= PLAIN_PREVIEW_CACHE_MAX) {
		const oldest = plainPreviewCache.keys().next().value;
		if (oldest !== undefined) plainPreviewCache.delete(oldest);
	}
	plainPreviewCache.set(cacheKey, result);
	return result;
}

function collectFileNames(tools: ChatToolRecord[]): string[] {
	const names = new Set<string>();
	const visit = (value: unknown, depth: number, key?: string) => {
		if (depth > 4 || value === null || value === undefined) return;
		if (typeof value === "string") {
			if (!key || !TOOL_PATH_KEYS.has(key)) return;
			const cleaned = value.trim().replace(/[?#].*$/, "");
			if (!cleaned || cleaned.length > 240) return;
			const leaf = cleaned.split(/[\\/]/).filter(Boolean).at(-1) ?? cleaned;
			if (leaf && leaf.length <= 80) names.add(leaf);
			return;
		}
		if (Array.isArray(value)) {
			for (const item of value) visit(item, depth + 1, key);
			return;
		}
		if (typeof value === "object") {
			for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
				visit(childValue, depth + 1, childKey);
			}
		}
	};

	for (const tool of tools) {
		visit(tool.args, 0);
		visit(tool.result, 0);
	}
	return Array.from(names);
}

function formatTurnTime(timestamp: number): string {
	if (!Number.isFinite(timestamp)) return "";
	return new Date(timestamp).toLocaleTimeString(undefined, {
		hour: "2-digit",
		minute: "2-digit",
	});
}

function markerWidth(turn: ConversationTurn): number {
	const userLength = turn.userMessage?.content.length ?? 0;
	const assistantLength = turn.assistantMessages.reduce((sum, message) => sum + message.content.length, 0);
	return Math.min(18, 8 + Math.round(Math.log2(Math.max(2, userLength + assistantLength)) * 1.2));
}

export const ConversationMinimap = memo(function ConversationMinimap({
	turns: allTurns,
	firstVisibleTurn,
	scrollContainerRef,
	onNavigateStart,
}: ConversationMinimapProps) {
	const { t } = useTranslation();
	const reduceMotion = useReducedMotion();
	const trackRef = useRef<HTMLDivElement | null>(null);
	const positionsRef = useRef<TurnPosition[]>([]);
	const frameRef = useRef<number | null>(null);
	const scrollFrameRef = useRef<number | null>(null);
	const hideTimerRef = useRef<number | null>(null);
	const wheelDeltaRef = useRef(0);
	const activeIndexRef = useRef(0);
	const resizeObserverRef = useRef<ResizeObserver | null>(null);
	const observedAnchorsRef = useRef<WeakSet<HTMLElement>>(new WeakSet());
	const backfillMeasureTimerRef = useRef<number | null>(null);
	const [trackHeight, setTrackHeight] = useState(0);
	const [hasOverflow, setHasOverflow] = useState(false);
	const [activeIndex, setActiveIndex] = useState(0);
	activeIndexRef.current = activeIndex;
	const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
	const [wheelFocusOffset, setWheelFocusOffset] = useState<number | null>(null);
	const turns = useMemo(() => allTurns.slice(firstVisibleTurn), [allTurns, firstVisibleTurn]);
	const maxVisibleSlots = useMemo(() => computeVisibleSlotBudget(trackHeight), [trackHeight]);
	const windowFocusOffset = wheelFocusOffset ?? Math.max(0, activeIndex - firstVisibleTurn);
	const visibleSlots = useMemo(
		() => buildVisibleSlots(turns, maxVisibleSlots, windowFocusOffset),
		[maxVisibleSlots, turns, windowFocusOffset],
	);
	const slotYByKey = useMemo(() => {
		const stackSpan = Math.max(0, (visibleSlots.length - 1) * MARKER_GAP);
		const firstY = trackHeight / 2 - stackSpan / 2;
		return new Map(visibleSlots.map((slot, index) => [slot.key, firstY + index * MARKER_GAP]));
	}, [trackHeight, visibleSlots]);
	const markerYByTurnIndex = useMemo(() => {
		const map = new Map<number, number>();
		for (const slot of visibleSlots) {
			if (slot.kind !== "turn") continue;
			const y = slotYByKey.get(slot.key);
			if (y !== undefined) map.set(slot.turn.index, y);
		}
		return map;
	}, [slotYByKey, visibleSlots]);

	const updateActiveTurn = useCallback(() => {
		const scrollElement = scrollContainerRef.current;
		const turnPositions = positionsRef.current;
		if (!scrollElement || turnPositions.length === 0) return;

		if (scrollElement.scrollHeight - scrollElement.scrollTop - scrollElement.clientHeight < 24) {
			setActiveIndex(turnPositions.at(-1)?.index ?? 0);
			return;
		}

		const focusLine = scrollElement.scrollTop + scrollElement.clientHeight * 0.3;
		let next = turnPositions[0].index;
		for (const position of turnPositions) {
			if (position.contentTop > focusLine) break;
			next = position.index;
		}
		setActiveIndex(next);
	}, [scrollContainerRef]);

	const measure = useCallback(() => {
		const scrollElement = scrollContainerRef.current;
		const trackElement = trackRef.current;
		if (!scrollElement || !trackElement || turns.length === 0) {
			positionsRef.current = [];
			setHasOverflow(false);
			return;
		}

		const scrollRect = scrollElement.getBoundingClientRect();
		const height = trackElement.clientHeight;
		const contentHeight = Math.max(1, scrollElement.scrollHeight);
		const anchorsByTurnIndex = new Map<number, HTMLElement>();
		for (const anchor of scrollElement.querySelectorAll<HTMLElement>("[data-conversation-turn]")) {
			const turnAttr = Number(anchor.dataset.conversationTurn);
			if (Number.isFinite(turnAttr)) anchorsByTurnIndex.set(turnAttr, anchor);
		}
		const next = turns.map((turn, index) => {
			const anchor = anchorsByTurnIndex.get(turn.index);
			const contentTop = anchor
				? anchor.getBoundingClientRect().top - scrollRect.top + scrollElement.scrollTop
				: (index / Math.max(1, turns.length - 1)) * contentHeight;
			return {
				index: turn.index,
				contentTop,
			};
		});

		positionsRef.current = next;
		setTrackHeight(height);
		setHasOverflow(scrollElement.scrollHeight - scrollElement.clientHeight > 64);
		updateActiveTurn();
	}, [scrollContainerRef, turns, updateActiveTurn]);

	const scheduleMeasure = useCallback(() => {
		if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
		frameRef.current = requestAnimationFrame(() => {
			frameRef.current = null;
			measure();
		});
	}, [measure]);

	const scheduleMeasureRef = useRef(scheduleMeasure);
	scheduleMeasureRef.current = scheduleMeasure;
	const updateActiveTurnRef = useRef(updateActiveTurn);
	updateActiveTurnRef.current = updateActiveTurn;

	useEffect(() => {
		const scrollElement = scrollContainerRef.current;
		const trackElement = trackRef.current;
		if (!scrollElement || !trackElement) return;

		let resizeDebounceTimer: number | null = null;
		const scheduleResizeMeasure = () => {
			// Debounce ResizeObserver re-measurements so rapid window dragging
			// does not run a full getBoundingClientRect pass over all turns every frame.
			if (resizeDebounceTimer !== null) window.clearTimeout(resizeDebounceTimer);
			resizeDebounceTimer = window.setTimeout(() => {
				resizeDebounceTimer = null;
				scheduleMeasureRef.current();
			}, 120);
		};
		const handleScroll = () => {
			// Skip per-frame scrollHeight/scrollTop reads (and wheel-focus state
			// clears) while a trace disclosure animates; coalesce through the
			// debounced measure timer so activeIndex still syncs once settled.
			if (scrollElement.dataset.disclosureAnimating === "true") {
				if (scrollFrameRef.current !== null) {
					cancelAnimationFrame(scrollFrameRef.current);
					scrollFrameRef.current = null;
				}
				scheduleResizeMeasure();
				return;
			}
			setWheelFocusOffset(null);
			wheelDeltaRef.current = 0;
			if (scrollFrameRef.current !== null) return;
			if (typeof requestAnimationFrame !== "function") {
				updateActiveTurnRef.current();
				return;
			}
			scrollFrameRef.current = requestAnimationFrame(() => {
				scrollFrameRef.current = null;
				updateActiveTurnRef.current();
			});
		};
		const resizeObserver = new ResizeObserver(scheduleResizeMeasure);
		resizeObserverRef.current = resizeObserver;
		observedAnchorsRef.current = new WeakSet();
		resizeObserver.observe(scrollElement);
		resizeObserver.observe(trackElement);
		scrollElement.addEventListener("scroll", handleScroll, { passive: true });

		return () => {
			scrollElement.removeEventListener("scroll", handleScroll);
			resizeObserver.disconnect();
			resizeObserverRef.current = null;
			if (resizeDebounceTimer !== null) window.clearTimeout(resizeDebounceTimer);
			if (backfillMeasureTimerRef.current !== null) {
				window.clearTimeout(backfillMeasureTimerRef.current);
				backfillMeasureTimerRef.current = null;
			}
			if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
			if (scrollFrameRef.current !== null) {
				cancelAnimationFrame(scrollFrameRef.current);
				scrollFrameRef.current = null;
			}
		};
	}, [scrollContainerRef]);

	// Incrementally observe newly mounted turn anchors without tearing down the
	// persistent ResizeObserver, and debounce measurements during rapid backfill.
	useEffect(() => {
		const scrollElement = scrollContainerRef.current;
		const resizeObserver = resizeObserverRef.current;
		if (!scrollElement || !resizeObserver) return;
		const observed = observedAnchorsRef.current;
		for (const anchor of scrollElement.querySelectorAll<HTMLElement>("[data-conversation-turn]")) {
			if (!observed.has(anchor)) {
				observed.add(anchor);
				resizeObserver.observe(anchor);
			}
		}
		if (positionsRef.current.length === 0) {
			scheduleMeasure();
			return;
		}
		if (backfillMeasureTimerRef.current !== null) {
			window.clearTimeout(backfillMeasureTimerRef.current);
		}
		backfillMeasureTimerRef.current = window.setTimeout(() => {
			backfillMeasureTimerRef.current = null;
			scheduleMeasure();
		}, 80);
	}, [scrollContainerRef, scheduleMeasure, turns.length]);

	useEffect(() => () => {
		if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
	}, []);

	useEffect(() => {
		const trackElement = trackRef.current;
		if (!trackElement || turns.length <= maxVisibleSlots) {
			wheelDeltaRef.current = 0;
			return;
		}

		const handleWheel = (event: WheelEvent) => {
			if (event.deltaY === 0) return;
			event.preventDefault();
			event.stopPropagation();

			wheelDeltaRef.current += event.deltaY;
			const steps = Math.trunc(wheelDeltaRef.current / WHEEL_STEP_PX);
			if (steps === 0) return;
			wheelDeltaRef.current -= steps * WHEEL_STEP_PX;

			const bounds = getWindowCenterBounds(turns.length, maxVisibleSlots);
			setWheelFocusOffset((previous) => {
				const base = previous ?? Math.max(bounds.min, Math.min(bounds.max, activeIndexRef.current - firstVisibleTurn));
				return Math.max(bounds.min, Math.min(bounds.max, base + steps));
			});
			setHoveredIndex(null);
		};

		trackElement.addEventListener("wheel", handleWheel, { passive: false });
		return () => {
			trackElement.removeEventListener("wheel", handleWheel);
		};
	}, [firstVisibleTurn, maxVisibleSlots, turns.length]);

	const keepPreviewOpen = useCallback(() => {
		if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
		hideTimerRef.current = null;
	}, []);

	const showPreview = useCallback((index: number) => {
		keepPreviewOpen();
		setHoveredIndex(index);
	}, [keepPreviewOpen]);

	const schedulePreviewClose = useCallback(() => {
		keepPreviewOpen();
		// Short bridge avoids flicker when sweeping vertically across adjacent
		// ticks while dismissing promptly once the pointer leaves the rail.
		hideTimerRef.current = window.setTimeout(() => {
			setHoveredIndex(null);
			setWheelFocusOffset(null);
			wheelDeltaRef.current = 0;
		}, 35);
	}, [keepPreviewOpen]);

	const jumpToTurn = useCallback((turn: ConversationTurn) => {
		const scrollElement = scrollContainerRef.current;
		if (!scrollElement) return;
		const anchor = scrollElement.querySelector<HTMLElement>(`[data-conversation-turn="${turn.index}"]`);
		if (!anchor) return;
		onNavigateStart?.();
		const scrollRect = scrollElement.getBoundingClientRect();
		const targetTop = anchor.getBoundingClientRect().top - scrollRect.top + scrollElement.scrollTop - 20;
		scrollElement.scrollTo({
			top: Math.max(0, targetTop),
			behavior: reduceMotion || firstVisibleTurn > 0 ? "auto" : "smooth",
		});
		setActiveIndex(turn.index);
		setWheelFocusOffset(null);
		wheelDeltaRef.current = 0;
	}, [firstVisibleTurn, onNavigateStart, reduceMotion, scrollContainerRef]);

	if (turns.length < 2) return null;

	const hoveredTurn = hoveredIndex === null ? null : turns[hoveredIndex - firstVisibleTurn] ?? null;
	const previewTools = hoveredTurn?.assistantMessages.flatMap((message) => message.tools ?? []) ?? [];
	const toolNames = Array.from(new Set(previewTools.map((tool) => tool.toolName)));
	const fileNames = collectFileNames(previewTools);
	const imageCount = hoveredTurn
		? [hoveredTurn.userMessage, ...hoveredTurn.assistantMessages]
			.filter((message): message is ChatMessage => Boolean(message))
			.reduce((sum, message) => sum + (message.images?.length ?? 0), 0)
		: 0;
	const hoveredMarkerY = hoveredIndex === null ? null : markerYByTurnIndex.get(hoveredIndex) ?? null;
	const tooltipY = hoveredMarkerY === null
		? trackHeight / 2
		: trackHeight < 236
			? trackHeight / 2
			: Math.max(118, Math.min(trackHeight - 118, hoveredMarkerY));
	const title = hoveredTurn
		? plainPreview(
			hoveredTurn.userMessage?.content
				?? hoveredTurn.assistantMessages[0]?.content
				?? t("chat.minimap.emptyTurn"),
			150,
		)
		: "";
	const answerPreview = hoveredTurn
		? plainPreview(hoveredTurn.assistantMessages.map((message) => message.content).filter(Boolean).join(" "), 260)
		: "";

	return (
		<nav
			className={`conversation-minimap pointer-events-none invisible absolute inset-y-4 left-0 z-20 w-10 -translate-x-2 opacity-0 transition-[opacity,transform,visibility] duration-150 ease-out motion-reduce:transition-none ${hasOverflow ? "@min-[800px]/conversation-stage:visible @min-[800px]/conversation-stage:translate-x-0 @min-[800px]/conversation-stage:opacity-100" : ""}`}
			data-minimap-visible={hasOverflow ? "true" : undefined}
			aria-label={t("chat.minimap.navigation")}
			aria-hidden={hasOverflow ? undefined : true}
		>
			<div ref={trackRef} className="pointer-events-auto relative h-full w-full" onMouseLeave={schedulePreviewClose}>
				<AnimatePresence initial={false}>
				{trackHeight > 0 ? visibleSlots.map((slot) => {
					const markerY = slotYByKey.get(slot.key) ?? trackHeight / 2;
					if (slot.kind === "ellipsis") {
						return (
							<motion.div
								key={slot.key}
								aria-hidden="true"
								data-minimap-ellipsis={slot.key}
								className="pointer-events-none absolute -top-[5px] left-1.5 flex h-2.5 w-5 items-center gap-[2px] pl-0.5"
								initial={reduceMotion ? false : { y: markerY, opacity: 0 }}
								animate={{ y: markerY, opacity: 0.55 }}
								exit={{ opacity: 0 }}
								transition={reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 38, mass: 0.45 }}
							>
								<span className="h-[2px] w-[2px] rounded-full bg-[var(--inno-text-subtle)]" />
								<span className="h-[2px] w-[2px] rounded-full bg-[var(--inno-text-subtle)]" />
								<span className="h-[2px] w-[2px] rounded-full bg-[var(--inno-text-subtle)]" />
							</motion.div>
						);
					}
					const { turn } = slot;
					const current = turn.index === activeIndex;
					const hovered = turn.index === hoveredIndex;
					const baseWidth = markerWidth(turn);
					const tickWidth = hovered
						? Math.min(20, baseWidth + 2)
						: current
							? Math.min(20, baseWidth + 1)
							: baseWidth;
					const tickColorClass = hovered || current ? "bg-[var(--inno-accent)]" : "bg-[var(--inno-border-strong)]";
					const tickOpacity = hovered ? 1 : current ? 0.86 : 0.62;
					return (
						<motion.button
							key={slot.key}
							type="button"
							className="group absolute -top-[5px] left-1.5 flex h-2.5 w-9 items-center rounded-sm outline-none"
							// Animate compositor-only `y` (with static -top-[5px] centering for
							// h-2.5 = 10px) instead of layout-triggering `top`, and include `y`
							// in `initial` so newly mounted markers start at `markerY`.
							initial={reduceMotion ? false : { y: markerY, opacity: 0, x: -6 }}
							animate={{ y: markerY, opacity: 1, x: 0 }}
							exit={reduceMotion ? { opacity: 0, pointerEvents: "none" } : { opacity: 0, x: -4, pointerEvents: "none" }}
							transition={reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 38, mass: 0.45 }}
							aria-label={t("chat.minimap.jumpToTurn", { count: turn.index + 1, title: plainPreview(turn.userMessage?.content ?? "", 60) })}
							aria-current={current ? "location" : undefined}
							onMouseEnter={() => showPreview(turn.index)}
							onMouseLeave={schedulePreviewClose}
							onFocus={() => showPreview(turn.index)}
							onBlur={schedulePreviewClose}
							onClick={() => jumpToTurn(turn)}
						>
							<motion.span
								className={`block h-[3px] w-[20px] origin-left rounded-full shadow-[0_0_0_1px_color-mix(in_srgb,var(--inno-chat-bg)_40%,transparent)] transition-colors duration-150 ${tickColorClass}`}
								animate={{
									scaleX: tickWidth / 20,
									opacity: tickOpacity,
								}}
								transition={reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 34, mass: 0.45 }}
							/>
						</motion.button>
					);
				}) : null}
				</AnimatePresence>

				<AnimatePresence>
					{hoveredTurn ? (
						<motion.div
							key={hoveredTurn.id}
							// Preview is non-interactive; keep pointer-events-none so moving
							// rightward off a tick into the chat closes it immediately instead
							// of trapping the pointer across the 360px card.
							className="pointer-events-none absolute left-10 z-30"
							style={{
								top: tooltipY,
								width: "min(360px, calc(100cqw - 56px))",
							}}
							initial={reduceMotion ? { opacity: 0 } : { opacity: 0, x: -10, scale: 0.97 }}
							animate={{ opacity: 1, x: 0, scale: 1 }}
							exit={reduceMotion ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, x: -6, scale: 0.985, transition: { duration: 0.1, ease: [0.23, 1, 0.32, 1] } }}
							transition={reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 32, mass: 0.55 }}
						>
							<div className="max-h-[216px] -translate-y-1/2 overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[color-mix(in_srgb,var(--inno-surface)_94%,transparent)] p-3.5 text-left shadow-[0_16px_48px_rgba(0,0,0,0.18)] backdrop-blur-xl">
							<div className="mb-2 flex items-center gap-2 text-[length:var(--inno-font-size-micro)] font-medium uppercase text-[var(--inno-text-subtle)]">
								<span>{t("chat.minimap.turn", { count: hoveredTurn.index + 1 })}</span>
								<span className="h-0.5 w-0.5 rounded-full bg-[var(--inno-border-strong)]" />
								<span className="inline-flex items-center gap-1 normal-case tracking-normal">
									<Clock3 size={11} />
									{formatTurnTime(hoveredTurn.userMessage?.timestamp ?? hoveredTurn.assistantMessages[0]?.timestamp ?? 0)}
								</span>
							</div>
							<div className="line-clamp-2 text-[length:var(--inno-font-size-caption)] font-semibold leading-5 text-[var(--inno-text)]">{title}</div>
							{answerPreview ? (
								<div className="mt-2 line-clamp-3 text-xs leading-5 text-[var(--inno-text-muted)]">{answerPreview}</div>
							) : null}
							{fileNames.length > 0 || toolNames.length > 0 || imageCount > 0 ? (
								<div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-[var(--inno-border)] pt-2.5 text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-muted)]">
									{fileNames.slice(0, 2).map((fileName) => (
										<span key={fileName} className="inline-flex max-w-[150px] items-center gap-1 rounded-md bg-[var(--inno-surface-muted)] px-1.5 py-1">
											<FileText size={12} className="shrink-0" />
										<FileName name={fileName} className="min-w-0 flex-1" />
										</span>
									))}
									{fileNames.length > 2 ? <span>+{fileNames.length - 2}</span> : null}
									{fileNames.length === 0 && toolNames.slice(0, 2).map((toolName) => (
										<span key={toolName} className="inline-flex max-w-[150px] items-center gap-1 rounded-md bg-[var(--inno-surface-muted)] px-1.5 py-1">
											<Wrench size={12} className="shrink-0" />
											<span className="truncate">{toolName}</span>
										</span>
									))}
									{imageCount > 0 ? (
										<span className="inline-flex items-center gap-1 rounded-md bg-[var(--inno-surface-muted)] px-1.5 py-1">
											<ImageIcon size={12} /> {imageCount}
										</span>
									) : null}
								</div>
							) : null}
							</div>
						</motion.div>
					) : null}
				</AnimatePresence>
			</div>
		</nav>
	);
});
