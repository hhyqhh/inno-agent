/** Let an in-flight panel slide paint before starting synchronous font shaping
 * or PPTX import. Fetch and decode can proceed while the shell is moving. */
export async function waitForWorkspaceSlide(host: HTMLElement | null): Promise<void> {
	const panel = host?.closest(".workspace-panel");
	if (!panel?.getAnimations) return;
	let previous: Animation | undefined;
	while (panel.hasAttribute("data-animate-width")) {
		const slide = panel.getAnimations().find((animation) =>
			animation instanceof CSSTransition && animation.transitionProperty === "width" && animation.playState === "running");
		if (!slide || slide === previous) return;
		previous = slide;
		// A second click cancels the first transition and can start its reverse.
		await slide.finished.catch(() => undefined);
	}
}

/** Wait for the panel itself, never for a bubbled toolbar transition. The
 * timeout only covers a missing transition, not a late or reversed one. */
export function onWorkspaceSlideEnd(panel: HTMLElement, atTarget: () => boolean, settle: () => void) {
	let cancelled = false;
	const cleanup = () => {
		cancelled = true;
		panel.removeEventListener("transitionend", onEnd);
		window.clearTimeout(fallback);
	};
	const finish = () => {
		if (cancelled) return;
		cleanup();
		settle();
	};
	const onEnd = (event: TransitionEvent) => {
		if (event.target === panel && event.propertyName === "width" && atTarget()) finish();
	};
	const fallback = window.setTimeout(() => {
		void waitForWorkspaceSlide(panel).then(finish);
	}, 260);
	panel.addEventListener("transitionend", onEnd);
	return cleanup;
}
