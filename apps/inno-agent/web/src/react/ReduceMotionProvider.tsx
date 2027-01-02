import { MotionConfig } from "motion/react";
import { useSyncExternalStore, type ReactNode } from "react";
import { isReducedMotionPreferred, subscribeReducedMotionChange, syncEffectiveMotion } from "../utils/reduce-motion.js";

function subscribe(listener: () => void) {
	return subscribeReducedMotionChange(() => {
		syncEffectiveMotion();
		listener();
	});
}

/** The settings store applies the override, including optimistic changes and
 * rollback. Resolve it once for the entire tree so JS transitions follow the
 * same live policy as CSS, even when the OS preference changes after mount. */
export function ReduceMotionProvider({ children }: { children: ReactNode }) {
	const reduced = useSyncExternalStore(subscribe, isReducedMotionPreferred, isReducedMotionPreferred);
	return <MotionConfig reducedMotion={reduced ? "always" : "never"}>{children}</MotionConfig>;
}
