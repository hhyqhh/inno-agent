import { useEffect, useRef, useState } from "react";

const TITLE_MARQUEE_SPEED_PX_PER_SECOND = 28;
const TITLE_MARQUEE_END_PADDING_PX = 2;

type ChangeStore = {
	on(event: "change", fn: () => void): () => void;
};

/**
 * Shallow equality for store snapshots. Stores emit "change" for any field
 * update, but a component's snapshot often picks fields that didn't change —
 * returning the previous state in that case lets React skip the re-render
 * entirely (this is what keeps high-frequency streaming emits from
 * re-rendering the whole chat view 25 times a second).
 */
function snapshotEqual(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
	const aRecord = a as Record<string, unknown>;
	const bRecord = b as Record<string, unknown>;
	const aKeys = Object.keys(aRecord);
	if (aKeys.length !== Object.keys(bRecord).length) return false;
	return aKeys.every((key) => Object.is(aRecord[key], bRecord[key]));
}

export function useStoreSnapshot<TStore extends ChangeStore, TSnapshot>(
	store: TStore,
	getSnapshot: () => TSnapshot,
	enabled = true,
): TSnapshot {
	const getSnapshotRef = useRef(getSnapshot);
	const [snapshot, setSnapshot] = useState(getSnapshot);
	getSnapshotRef.current = getSnapshot;

	useEffect(() => {
		if (!enabled) return;
		setSnapshot((prev) => {
			const next = getSnapshotRef.current();
			return snapshotEqual(prev, next) ? prev : next;
		});
		return store.on("change", () => {
			setSnapshot((prev) => {
				const next = getSnapshotRef.current();
				return snapshotEqual(prev, next) ? prev : next;
			});
		});
	}, [store, enabled]);

	return snapshot;
}

// Share a single ResizeObserver across all marquee titles and batch layout
// measurements into one animation frame so resizing a sidebar with hundreds
// of session rows does not allocate hundreds of observers or thrash layout.
type ResizeCallback = () => void;
const sharedResizeListeners = new WeakMap<Element, Set<ResizeCallback>>();
const pendingResizeCallbacks = new Set<ResizeCallback>();
let sharedResizeObserver: ResizeObserver | null = null;
let resizeFlushFrame: number | null = null;

function flushPendingResizeCallbacks(): void {
	resizeFlushFrame = null;
	const batch = [...pendingResizeCallbacks];
	pendingResizeCallbacks.clear();
	for (const cb of batch) cb();
}

function getSharedResizeObserver(): ResizeObserver | null {
	if (typeof ResizeObserver === "undefined") return null;
	if (!sharedResizeObserver) {
		sharedResizeObserver = new ResizeObserver((entries) => {
			for (const entry of entries) {
				const listeners = sharedResizeListeners.get(entry.target);
				if (!listeners) continue;
				for (const cb of listeners) pendingResizeCallbacks.add(cb);
			}
			if (pendingResizeCallbacks.size === 0 || resizeFlushFrame !== null) return;
			if (typeof requestAnimationFrame === "function") {
				resizeFlushFrame = requestAnimationFrame(flushPendingResizeCallbacks);
			} else {
				flushPendingResizeCallbacks();
			}
		});
	}
	return sharedResizeObserver;
}

function observeSharedResize(el: Element, cb: ResizeCallback): () => void {
	const observer = getSharedResizeObserver();
	if (!observer) return () => {};
	let listeners = sharedResizeListeners.get(el);
	if (!listeners) {
		listeners = new Set();
		sharedResizeListeners.set(el, listeners);
		observer.observe(el);
	}
	listeners.add(cb);
	return () => {
		pendingResizeCallbacks.delete(cb);
		const current = sharedResizeListeners.get(el);
		if (!current) return;
		current.delete(cb);
		if (current.size === 0) {
			sharedResizeListeners.delete(el);
			observer.unobserve(el);
		}
	};
}

export function useTitleMarquee<T extends HTMLElement>(name: string, hovered: boolean) {
	const titleViewportRef = useRef<T>(null);
	const titleMeasureRef = useRef<HTMLSpanElement>(null);
	const [titleOverflowing, setTitleOverflowing] = useState(false);
	const [titleShift, setTitleShift] = useState(0);

	useEffect(() => {
		const viewport = titleViewportRef.current;
		const measure = titleMeasureRef.current;
		if (!viewport || !measure) return;
		const updateTitleOverflow = () => {
			const shift = Math.max(0, measure.getBoundingClientRect().width - viewport.clientWidth);
			const nextOverflowing = shift > 2;
			const nextShift = Math.ceil(shift);
			setTitleOverflowing((prev) => (prev === nextOverflowing ? prev : nextOverflowing));
			setTitleShift((prev) => (prev === nextShift ? prev : nextShift));
		};
		updateTitleOverflow();
		const unobserveViewport = observeSharedResize(viewport, updateTitleOverflow);
		const unobserveMeasure = observeSharedResize(measure, updateTitleOverflow);
		return () => {
			unobserveViewport();
			unobserveMeasure();
		};
	}, [name]);

	const marqueeShift = titleShift + TITLE_MARQUEE_END_PADDING_PX;
	return {
		titleViewportRef,
		titleMeasureRef,
		titleOverflowing,
		marqueeActive: titleOverflowing && hovered,
		marqueeShift,
		titleMarqueeDuration: Math.max(0.05, marqueeShift / TITLE_MARQUEE_SPEED_PX_PER_SECOND),
	};
}
