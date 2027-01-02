import { useCallback, useEffect, useRef } from "react";

// Allow the 220ms CSS reveal to finish if the pointer stops in the snap zone.
const RESTORE_TIMEOUT_MS = 230;
const RESTORE_PROPERTIES = new Set(["grid-template-columns", "width", "right", "clip-path", "opacity", "transform", "translate"]);

interface Restore {
	targets: (Element | null | undefined)[];
	transitions?: CSSTransition[];
	from?: number;
	timer: number;
	finish: () => void;
}

/** A returning pointer can outrun the reveal. Advance the existing CSS curves
 * together, then stop interpolating before the first live width change. */
export function useDragRestore() {
	const active = useRef<Restore | null>(null);
	const clearRestore = useCallback(() => {
		const restore = active.current;
		if (!restore) return;
		active.current = null;
		window.clearTimeout(restore.timer);
		restore.finish();
	}, []);
	useEffect(() => clearRestore, [clearRestore]);

	const startRestore = useCallback((targets: Restore["targets"], finish: () => void) => {
		active.current = { targets, finish, timer: window.setTimeout(clearRestore, RESTORE_TIMEOUT_MS) };
	}, [clearRestore]);

	const advanceRestore = useCallback((requested: number, min: number) => {
		const restore = active.current;
		if (!restore) return;
		if (requested >= min) {
			clearRestore();
			return;
		}
		restore.from ??= requested;
		if (requested <= restore.from) return;
		const progress = (requested - restore.from) / (min - restore.from);
		// Discover transitions once, after the browser has applied the reveal.
		// Do not seek unrelated animations in the document or rewind a slow pull.
		restore.transitions ??= restore.targets.flatMap((node) => node?.getAnimations?.() ?? [])
			.filter((animation): animation is CSSTransition => animation instanceof CSSTransition
				&& RESTORE_PROPERTIES.has(animation.transitionProperty));
		for (const animation of restore.transitions) {
			const duration = animation.effect?.getTiming().duration;
			if (typeof duration === "number" && typeof animation.currentTime === "number" && animation.currentTime < progress * duration) {
				animation.currentTime = progress * duration;
			}
		}
	}, [clearRestore]);

	return { startRestore, advanceRestore, clearRestore };
}
