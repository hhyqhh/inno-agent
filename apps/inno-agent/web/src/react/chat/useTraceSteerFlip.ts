import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

const STEER_FLIP_DURATION_MS = 220;
const STEER_FLIP_EASING = "cubic-bezier(0.23, 1, 0.32, 1)";
const STEER_EXIT_FADE_MS = 65;

interface SteerFlipSnapshot {
	stageHeights: Map<string, number>;
	positions: Map<string, number>;
}

export interface ExitingProcessGroup {
	key: string;
	top: number;
	nodes: ReactNode[];
}

export interface UseTraceSteerFlipParams {
	timelineRef: RefObject<HTMLDivElement | null>;
	reducedMotion: boolean;
	hasSteers: boolean;
	canCollapseProcess: boolean;
	hasCollapsibleSteers: boolean;
	processExpanded: boolean;
	processExpansionOverride: boolean | null;
	autoCollapseProcess: boolean;
}

/**
 * WAAPI FLIP coordinator for timelines containing steered user bubbles.
 * Captures pre-commit stage heights and `[data-flip-id]` coordinates in one
 * read pass, then animates stage height transitions, cross-stage bubble glides,
 * and process-group fade-in/fade-out on the same frame without remounting prose.
 */
export function useTraceSteerFlip(params: UseTraceSteerFlipParams) {
	const {
		timelineRef,
		reducedMotion,
		hasSteers,
		canCollapseProcess,
		hasCollapsibleSteers,
		processExpanded,
		processExpansionOverride,
		autoCollapseProcess,
	} = params;

	const pendingFlipRef = useRef<SteerFlipSnapshot | null>(null);
	const activeFlipAnimsRef = useRef<Animation[]>([]);
	const [exitingProcessGroups, setExitingProcessGroups] = useState<ExitingProcessGroup[]>([]);
	const hasExitingGroupsRef = useRef(false);
	const exitCleanupTimerRef = useRef<number | null>(null);
	const latestProcessGroupsRef = useRef<Array<{ key: string; nodes: ReactNode[] }>>([]);
	const captureSteerFlipRef = useRef<(willCollapse: boolean) => void>(() => undefined);

	useEffect(() => () => {
		if (exitCleanupTimerRef.current !== null) window.clearTimeout(exitCleanupTimerRef.current);
		for (const anim of activeFlipAnimsRef.current) anim.cancel();
		activeFlipAnimsRef.current = [];
	}, []);

	// Capture a single read-only pre-commit layout snapshot across all stages,
	// header, and steer bubbles before expanding/collapsing.
	captureSteerFlipRef.current = (willCollapse: boolean) => {
		const timelineEl = timelineRef.current;
		if (!timelineEl || reducedMotion || !hasSteers || !canCollapseProcess) return;
		if (willCollapse && !processExpanded) return;
		if (!willCollapse && processExpanded) return;
		if (willCollapse && processExpansionOverride === null && !autoCollapseProcess) return;

		// Read phase (strictly batched before any state/DOM writes).
		const timelineRect = timelineEl.getBoundingClientRect();
		const stageHeights = new Map<string, number>();
		timelineEl.querySelectorAll<HTMLElement>("[data-flip-stage]").forEach((stageEl) => {
			const stageId = stageEl.dataset.flipStage;
			if (stageId) stageHeights.set(stageId, stageEl.getBoundingClientRect().height);
		});
		const positions = new Map<string, number>();
		timelineEl.querySelectorAll<HTMLElement>("[data-flip-id]").forEach((node) => {
			const id = node.dataset.flipId;
			if (id) positions.set(id, node.getBoundingClientRect().top - timelineRect.top);
		});
		const exiting: ExitingProcessGroup[] = [];
		if (willCollapse) {
			const groupNodesByKey = new Map(latestProcessGroupsRef.current.map((group) => [group.key, group.nodes]));
			timelineEl.querySelectorAll<HTMLElement>("[data-flip-process-group]").forEach((groupEl) => {
				const key = groupEl.dataset.flipProcessGroup;
				const nodes = key ? groupNodesByKey.get(key) : undefined;
				if (key && nodes?.length) {
					exiting.push({
						key,
						top: groupEl.getBoundingClientRect().top - timelineRect.top,
						nodes,
					});
				}
			});
		}

		// Write phase.
		if (exitCleanupTimerRef.current !== null) {
			window.clearTimeout(exitCleanupTimerRef.current);
			exitCleanupTimerRef.current = null;
		}
		if (willCollapse && exiting.length) {
			hasExitingGroupsRef.current = true;
			setExitingProcessGroups(exiting);
			// Unmount the invisible exiting overlay only AFTER the full FLIP
			// animation settles so React never triggers a mid-flight re-render.
			exitCleanupTimerRef.current = window.setTimeout(() => {
				exitCleanupTimerRef.current = null;
				hasExitingGroupsRef.current = false;
				setExitingProcessGroups([]);
			}, STEER_FLIP_DURATION_MS + 30);
		} else if (hasExitingGroupsRef.current) {
			hasExitingGroupsRef.current = false;
			setExitingProcessGroups([]);
		}

		pendingFlipRef.current = {
			stageHeights,
			positions,
		};
	};

	useLayoutEffect(() => {
		const snap = pendingFlipRef.current;
		if (!snap) return;
		pendingFlipRef.current = null;

		const timelineEl = timelineRef.current;
		if (!timelineEl || !hasCollapsibleSteers || reducedMotion || typeof timelineEl.animate !== "function") {
			for (const anim of activeFlipAnimsRef.current) anim.cancel();
			activeFlipAnimsRef.current = [];
			return;
		}

		// Cancel any in-flight WAAPI animations before measuring final layout so
		// target coordinates reflect the true settled geometry.
		for (const anim of activeFlipAnimsRef.current) anim.cancel();
		activeFlipAnimsRef.current = [];

		// Strict Read Phase: measure every stage height and element coordinate in
		// one uninterrupted pass to prevent layout thrashing.
		const targetTimelineRect = timelineEl.getBoundingClientRect();
		const stageShiftById = new Map<string, number>();
		const stageHeightTransitions: Array<{ el: HTMLElement; fromH: number; toH: number }> = [];
		let cumulativeShift = 0;
		timelineEl.querySelectorAll<HTMLElement>("[data-flip-stage]").forEach((stageEl) => {
			const stageId = stageEl.dataset.flipStage;
			if (!stageId) return;
			stageShiftById.set(stageId, cumulativeShift);
			const prevH = snap.stageHeights.get(stageId);
			let nextH = stageEl.getBoundingClientRect().height;
			// A pre-mounted collapsible inside stage:0 (e.g. settledHeaderNode on
			// live-to-settled) is still at 0fr during useLayoutEffect while its
			// 0fr -> 1fr CSS transition begins. Include its settled inner height
			// (including child vertical margins trapped by flow-root) so stage:0
			// animates to its true final height instead of snapping when WAAPI ends.
			// Settled panels already contribute their full height to the stage.
			stageEl.querySelectorAll<HTMLElement>('.inno-ui-collapsible[data-state="open"]:not([data-settled="true"])').forEach((collEl) => {
				const innerEl = collEl.firstElementChild as HTMLElement | null;
				if (!innerEl) return;
				const currentCollH = collEl.getBoundingClientRect().height;
				let targetCollH = innerEl.scrollHeight;
				if (innerEl.children.length > 0 && typeof window.getComputedStyle === "function") {
					let childrenHeight = 0;
					for (const child of Array.from(innerEl.children)) {
						if (!(child instanceof HTMLElement)) continue;
						const cs = window.getComputedStyle(child);
						const mt = Number.parseFloat(cs.marginTop) || 0;
						const mb = Number.parseFloat(cs.marginBottom) || 0;
						childrenHeight += child.getBoundingClientRect().height + mt + mb;
					}
					if (childrenHeight > targetCollH) targetCollH = childrenHeight;
				}
				if (targetCollH > currentCollH + 0.5) {
					nextH += targetCollH - currentCollH;
				}
			});
			if (prevH !== undefined) {
				cumulativeShift += prevH - nextH;
				if (Math.abs(prevH - nextH) > 0.5) {
					stageHeightTransitions.push({
						el: stageEl,
						fromH: Number(prevH.toFixed(3)),
						toH: Number(nextH.toFixed(3)),
					});
				}
			}
		});

		const flips: Array<{ node: HTMLElement; dy: number }> = [];
		timelineEl.querySelectorAll<HTMLElement>("[data-flip-id]").forEach((node) => {
			const id = node.dataset.flipId;
			if (!id) return;
			const prevTop = snap.positions.get(id);
			if (prevTop === undefined) return;
			const nextTop = node.getBoundingClientRect().top - targetTimelineRect.top;
			// Compensate for the t=0 offset caused by preceding stages animating
			// their heights so cross-stage steer bubbles glide linearly from exact
			// start to exact end with zero offset jump.
			const owningStageId = node.closest<HTMLElement>("[data-flip-stage]")?.dataset.flipStage;
			const stageShift = owningStageId ? (stageShiftById.get(owningStageId) ?? 0) : 0;
			const roundedDy = Math.round((prevTop - nextTop) - stageShift);
			if (roundedDy !== 0) {
				flips.push({ node, dy: roundedDy });
			}
		});

		const processGroupEls = processExpanded
			? Array.from(timelineEl.querySelectorAll<HTMLElement>("[data-flip-process-group]"))
			: [];
		const exitingGroupEls = !processExpanded
			? Array.from(timelineEl.querySelectorAll<HTMLElement>("[data-flip-exiting-group]"))
			: [];

		// Strict Write Phase: kick off all WAAPI animations on the same timeline frame.
		const nextAnims: Animation[] = [];
		const timing: KeyframeAnimationOptions = {
			duration: STEER_FLIP_DURATION_MS,
			easing: STEER_FLIP_EASING,
		};

		for (const { el, fromH, toH } of stageHeightTransitions) {
			nextAnims.push(el.animate([{ height: `${fromH}px` }, { height: `${toH}px` }], timing));
		}

		for (const { node, dy } of flips) {
			nextAnims.push(
				node.animate([{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }], timing),
			);
		}

		for (const groupEl of processGroupEls) {
			nextAnims.push(
				groupEl.animate(
					[
						{ opacity: 0, transform: "translateY(-4px)" },
						{ opacity: 0, transform: "translateY(-4px)", offset: 0.48 },
						{ opacity: 1, transform: "translateY(0)" },
					],
					timing,
				),
			);
		}

		for (const exitEl of exitingGroupEls) {
			nextAnims.push(
				exitEl.animate(
					[
						{ opacity: 1, transform: "translateY(0)" },
						{ opacity: 0, transform: "translateY(-4px)" },
					],
					{ duration: STEER_EXIT_FADE_MS, easing: STEER_FLIP_EASING, fill: "forwards" },
				),
			);
		}

		activeFlipAnimsRef.current = nextAnims;
	}, [processExpanded, hasCollapsibleSteers, reducedMotion, timelineRef]);

	return {
		exitingProcessGroups,
		captureSteerFlipRef,
		latestProcessGroupsRef,
	};
}
