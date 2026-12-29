import type { ReduceMotionPreference } from "../types/settings.js";

export const REDUCE_MOTION_STORAGE_KEY = "inno-reduce-motion";
export const REDUCE_MOTION_CHANGED_EVENT = "inno:reduce-motion-changed";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export function normalizeReduceMotion(value: unknown): ReduceMotionPreference {
	return value === "on" || value === "off" ? value : "system";
}

export function readCachedReduceMotion(): ReduceMotionPreference {
	try {
		if (typeof localStorage !== "undefined") {
			return normalizeReduceMotion(localStorage.getItem(REDUCE_MOTION_STORAGE_KEY));
		}
	} catch {
		// Ignore storage read failures (e.g. private browsing / restricted env).
	}
	return "system";
}

function readOsPrefersReducedMotion(): boolean {
	return typeof window !== "undefined"
		&& typeof window.matchMedia === "function"
		&& window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/** Write `<html data-effective-motion="reduce|full">` from explicit override or OS preference. */
export function syncEffectiveMotion(): boolean {
	const reduced = isReducedMotionPreferred();
	if (typeof document !== "undefined") {
		document.documentElement.dataset.effectiveMotion = reduced ? "reduce" : "full";
	}
	return reduced;
}

export function applyReduceMotion(preference: ReduceMotionPreference | undefined): void {
	const resolved = normalizeReduceMotion(preference);
	if (typeof document !== "undefined") {
		if (resolved === "system") delete document.documentElement.dataset.reduceMotion;
		else document.documentElement.dataset.reduceMotion = resolved;
		document.documentElement.dataset.effectiveMotion = (
			resolved === "on" || (resolved === "system" && readOsPrefersReducedMotion())
		)
			? "reduce"
			: "full";
	}
	try {
		if (typeof localStorage !== "undefined") {
			if (resolved === "system") localStorage.removeItem(REDUCE_MOTION_STORAGE_KEY);
			else localStorage.setItem(REDUCE_MOTION_STORAGE_KEY, resolved);
		}
	} catch {
		// Ignore storage write failures.
	}
	if (typeof window !== "undefined") {
		window.dispatchEvent(new CustomEvent<ReduceMotionPreference>(REDUCE_MOTION_CHANGED_EVENT, { detail: resolved }));
	}
}

/**
 * Resolve effective reduced-motion preference honoring the explicit three-state
 * override (`on` / `off` on `<html data-reduce-motion>`) before falling back to
 * OS `prefers-reduced-motion: reduce`.
 */
export function isReducedMotionPreferred(): boolean {
	if (typeof document !== "undefined") {
		const attr = document.documentElement.dataset.reduceMotion;
		if (attr === "on") return true;
		if (attr === "off") return false;
	}
	return readOsPrefersReducedMotion();
}

export function subscribeReducedMotionChange(listener: () => void): () => void {
	if (typeof window === "undefined") return () => undefined;
	const media = typeof window.matchMedia === "function"
		? window.matchMedia(REDUCED_MOTION_QUERY)
		: null;
	window.addEventListener(REDUCE_MOTION_CHANGED_EVENT, listener);
	media?.addEventListener?.("change", listener);
	return () => {
		window.removeEventListener(REDUCE_MOTION_CHANGED_EVENT, listener);
		media?.removeEventListener?.("change", listener);
	};
}
