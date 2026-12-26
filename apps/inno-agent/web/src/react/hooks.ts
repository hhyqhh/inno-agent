import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

const TITLE_MARQUEE_SPEED_PX_PER_SECOND = 28;
// Keep minimal trailing padding (2px) so marquee end aligns naturally with the row's gap-1.5.
const TITLE_MARQUEE_END_PADDING_PX = 2;
// Active scroll occupies 80% of each leg (10%–90%), with 10% dwell at each end before reversing.
const TITLE_MARQUEE_ACTIVE_RATIO = 0.8;
const TITLE_MARQUEE_MIN_LEG_SECONDS = 1.2;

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
	// Object.keys(Set) is always [], so without explicit handling any two Sets
	// compare equal and suppress re-renders when membership changes.
	if (a instanceof Set || b instanceof Set) {
		if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size) return false;
		for (const value of a) {
			if (!b.has(value)) return false;
		}
		return true;
	}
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
	getSnapshotRef.current = getSnapshot;
	const versionRef = useRef(0);
	const cachedRef = useRef<{
		initialized: boolean;
		store: TStore | null;
		version: number;
		selector: (() => TSnapshot) | null;
		enabled: boolean;
		value: TSnapshot;
	}>({
		initialized: false,
		store: null,
		version: -1,
		selector: null,
		enabled,
		value: undefined as TSnapshot,
	});

	const subscribe = useCallback(
		(onStoreChange: () => void) =>
			enabled
				? store.on("change", () => {
					versionRef.current += 1;
					onStoreChange();
				})
				: () => {},
		[store, enabled],
	);

	// Cache per (store, version, selector) so repeated useSyncExternalStore
	// reads within the same render/commit cycle always return an Object.is-equal
	// reference even when a selector constructs derived arrays/objects, while
	// still re-evaluating on store emits or fresh prop-closing selectors.
	const getCachedSnapshot = (): TSnapshot => {
		const cached = cachedRef.current;
		if (!enabled && cached.initialized) {
			return cached.value;
		}
		if (
			cached.initialized
			&& cached.store === store
			&& cached.version === versionRef.current
			&& cached.selector === getSnapshotRef.current
			&& cached.enabled === enabled
		) {
			return cached.value;
		}
		const next = getSnapshotRef.current();
		const value = cached.initialized && snapshotEqual(cached.value, next)
			? cached.value
			: next;
		cachedRef.current = {
			initialized: true,
			store,
			version: versionRef.current,
			selector: getSnapshotRef.current,
			enabled,
			value,
		};
		return value;
	};

	return useSyncExternalStore(subscribe, getCachedSnapshot, getCachedSnapshot);
}

// Share a single ResizeObserver across all marquee titles and batch layout
// measurements into one animation frame so resizing a sidebar with hundreds
// of session rows does not allocate hundreds of observers or thrash layout.
type ResizeCallback = () => void;
const sharedResizeListeners = new WeakMap<Element, Set<ResizeCallback>>();
const pendingResizeCallbacks = new Set<ResizeCallback>();
let sharedResizeObserver: ResizeObserver | null = null;
let resizeFlushFrame: number | null = null;
let resizeDeferTimer: ReturnType<typeof setTimeout> | null = null;

function flushPendingResizeCallbacks(): void {
	resizeFlushFrame = null;
	resizeDeferTimer = null;
	const batch = [...pendingResizeCallbacks];
	pendingResizeCallbacks.clear();
	for (const cb of batch) cb();
}

/** Flush deferred ResizeObserver callbacks immediately once a live column resize ends. */
export function flushSharedResizeCallbacks(): void {
	if (isLiveLayoutResizing() || pendingResizeCallbacks.size === 0) return;
	if (resizeDeferTimer !== null) {
		clearTimeout(resizeDeferTimer);
		resizeDeferTimer = null;
	}
	if (resizeFlushFrame !== null && typeof cancelAnimationFrame === "function") {
		cancelAnimationFrame(resizeFlushFrame);
		resizeFlushFrame = null;
	}
	flushPendingResizeCallbacks();
}

/** True while a splitter drag or native window resize is actively running. */
export function isLiveLayoutResizing(): boolean {
	if (typeof document === "undefined") return false;
	const { body } = document;
	return body.classList.contains("inno-ui-resizing-columns")
		|| body.classList.contains("workspace-resizing")
		|| body.hasAttribute("data-window-resizing")
		|| body.hasAttribute("data-window-layout-resizing");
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
			if (pendingResizeCallbacks.size === 0) return;
			// Defer marquee overflow measurements while dragging a column splitter
			// or resizing the window so live drags do not force per-frame layout.
			if (isLiveLayoutResizing()) {
				if (resizeFlushFrame !== null && typeof cancelAnimationFrame === "function") {
					cancelAnimationFrame(resizeFlushFrame);
					resizeFlushFrame = null;
				}
				if (resizeDeferTimer !== null) clearTimeout(resizeDeferTimer);
				resizeDeferTimer = setTimeout(flushPendingResizeCallbacks, 150);
				return;
			}
			if (resizeDeferTimer !== null) {
				clearTimeout(resizeDeferTimer);
				resizeDeferTimer = null;
			}
			if (resizeFlushFrame !== null) return;
			if (typeof requestAnimationFrame === "function") {
				resizeFlushFrame = requestAnimationFrame(flushPendingResizeCallbacks);
			} else {
				flushPendingResizeCallbacks();
			}
		});
	}
	return sharedResizeObserver;
}

export function observeSharedResize(el: Element, cb: ResizeCallback): () => void {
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

export function useTitleMarquee<T extends HTMLElement>(name: string, hovered: boolean, enabled = true) {
	const titleViewportRef = useRef<T>(null);
	const titleMeasureRef = useRef<HTMLSpanElement>(null);
	const [titleOverflowing, setTitleOverflowing] = useState(false);
	const [titleShift, setTitleShift] = useState(0);

	useEffect(() => {
		if (!enabled) {
			setTitleOverflowing((prev) => (prev ? false : prev));
			setTitleShift((prev) => (prev === 0 ? prev : 0));
			return;
		}
		const viewport = titleViewportRef.current;
		const measure = titleMeasureRef.current;
		if (!viewport || !measure) return;
		const updateTitleOverflow = () => {
			// Use subpixel viewport width (falling back to clientWidth in jsdom) and a 0.5px
			// threshold so 1-2px clips like a trailing ")" still trigger fade + marquee.
			const viewportWidth = viewport.getBoundingClientRect().width || viewport.clientWidth;
			const shift = Math.max(0, measure.getBoundingClientRect().width - viewportWidth);
			const nextOverflowing = shift > 0.5;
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
	}, [name, enabled]);

	const marqueeShift = titleShift + TITLE_MARQUEE_END_PADDING_PX;
	return {
		titleViewportRef,
		titleMeasureRef,
		titleOverflowing: enabled && titleOverflowing,
		marqueeActive: enabled && titleOverflowing && hovered,
		marqueeShift,
		titleMarqueeDuration: Math.max(
			TITLE_MARQUEE_MIN_LEG_SECONDS,
			marqueeShift / TITLE_MARQUEE_SPEED_PX_PER_SECOND / TITLE_MARQUEE_ACTIVE_RATIO,
		),
	};
}

export function useHorizontalOverflow<T extends HTMLElement>(text: string) {
	const ref = useRef<T>(null);
	const [overflowing, setOverflowing] = useState(false);

	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const update = () => {
			const next = el.scrollWidth > el.clientWidth;
			setOverflowing((prev) => (prev === next ? prev : next));
		};
		update();
		return observeSharedResize(el, update);
	}, [text]);

	return { ref, overflowing };
}
