// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	applyReduceMotion,
	isReducedMotionPreferred,
	REDUCE_MOTION_STORAGE_KEY,
	readCachedReduceMotion,
	subscribeReducedMotionChange,
	syncEffectiveMotion,
} from "./reduce-motion.js";

function stubMatchMedia(matches: boolean) {
	const listeners = new Set<() => void>();
	vi.stubGlobal(
		"matchMedia",
		vi.fn(() => ({
			matches,
			addEventListener: (_event: string, listener: () => void) => listeners.add(listener),
			removeEventListener: (_event: string, listener: () => void) => listeners.delete(listener),
		})),
	);
	return listeners;
}

afterEach(() => {
	delete document.documentElement.dataset.reduceMotion;
	delete document.documentElement.dataset.effectiveMotion;
	window.localStorage.removeItem(REDUCE_MOTION_STORAGE_KEY);
	vi.unstubAllGlobals();
});

describe("reduce-motion utility", () => {
	it("overrides OS prefers-reduced-motion for explicit on/off and falls back for system", () => {
		stubMatchMedia(false);
		expect(isReducedMotionPreferred()).toBe(false);
		expect(syncEffectiveMotion()).toBe(false);
		expect(document.documentElement.dataset.effectiveMotion).toBe("full");

		applyReduceMotion("on");
		expect(document.documentElement.dataset.reduceMotion).toBe("on");
		expect(document.documentElement.dataset.effectiveMotion).toBe("reduce");
		expect(readCachedReduceMotion()).toBe("on");
		expect(isReducedMotionPreferred()).toBe(true);

		stubMatchMedia(true);
		applyReduceMotion("off");
		expect(document.documentElement.dataset.reduceMotion).toBe("off");
		expect(document.documentElement.dataset.effectiveMotion).toBe("full");
		expect(readCachedReduceMotion()).toBe("off");
		expect(isReducedMotionPreferred()).toBe(false);

		applyReduceMotion("system");
		expect(document.documentElement.dataset.reduceMotion).toBeUndefined();
		expect(document.documentElement.dataset.effectiveMotion).toBe("reduce");
		expect(window.localStorage.getItem(REDUCE_MOTION_STORAGE_KEY)).toBeNull();
		expect(isReducedMotionPreferred()).toBe(true);
	});

	it("notifies subscribers when either the app setting or OS preference changes", () => {
		const mediaListeners = stubMatchMedia(false);
		const onChange = vi.fn();
		const unsubscribe = subscribeReducedMotionChange(onChange);

		applyReduceMotion("on");
		expect(onChange).toHaveBeenCalledTimes(1);

		for (const listener of mediaListeners) listener();
		expect(onChange).toHaveBeenCalledTimes(2);

		unsubscribe();
		applyReduceMotion("off");
		expect(onChange).toHaveBeenCalledTimes(2);
	});
});
