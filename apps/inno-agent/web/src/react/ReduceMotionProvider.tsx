import { MotionConfig } from "motion/react";
import { useEffect, type ReactNode } from "react";
import { useSettingsStore } from "../stores/settings-store.js";
import { applyReduceMotion, readCachedReduceMotion, subscribeReducedMotionChange, syncEffectiveMotion } from "../utils/reduce-motion.js";

/**
 * Root `motion/react` policy synced to the persisted three-state `ui.reduceMotion`
 * preference (`system` -> `"user"`, `on` -> `"always"`, `off` -> `"never"`).
 */
export function ReduceMotionProvider({ children }: { children: ReactNode }) {
	const preference = useSettingsStore((s) =>
		s.settings ? (s.settings.ui?.reduceMotion ?? "system") : readCachedReduceMotion(),
	);

	useEffect(() => {
		applyReduceMotion(preference);
	}, [preference]);

	// Keep `<html data-effective-motion>` synced when the OS setting flips in `system` mode.
	useEffect(() => subscribeReducedMotionChange(() => { syncEffectiveMotion(); }), []);

	const reducedMotion = preference === "on" ? "always" : preference === "off" ? "never" : "user";
	return <MotionConfig reducedMotion={reducedMotion}>{children}</MotionConfig>;
}
