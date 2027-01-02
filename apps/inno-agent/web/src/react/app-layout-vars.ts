import { getEffectiveWorkspaceWidth } from "../stores/app-layout.js";
import { useAppStore } from "../stores/app-store.js";
import { subscribeLiveLayoutResizeEnd } from "./hooks.js";

function getLiveResizeTargets(layout: HTMLElement): Array<HTMLElement | null> {
	return [
		layout.querySelector<HTMLElement>(".workspace-panel--merged"),
		layout.querySelector<HTMLElement>(".inno-desktop-chat-content"),
		layout.querySelector<HTMLElement>(":scope > .inno-window-chrome"),
	];
}

/** Apply a transient window-resize width without notifying React subscribers. */
export function applyLiveWorkspaceWidth(layout: HTMLElement, width: number, mode: "half" | "quarter"): void {
	const liveWidthPx = `${getEffectiveWorkspaceWidth(width, mode)}px`;
	for (const target of getLiveResizeTargets(layout)) {
		target?.style.setProperty("--inno-workspace-live-width", liveWidthPx);
	}
}

export function clearLiveWorkspaceWidth(layout: HTMLElement): void {
	for (const target of getLiveResizeTargets(layout)) {
		target?.style.removeProperty("--inno-workspace-live-width");
	}
}

/**
 * Sync workspace width CSS variables directly to DOM without re-rendering MainApp.
 * While native window-edge resizing is active on desktop split mode, route live
 * updates to the non-inheriting `--inno-workspace-live-width` property on the
 * pane hosts and toolbar chrome so `.app-layout` avoids whole-tree invalidation,
 * then commit `--inno-workspace-width` once resize settles.
 */
export function subscribeWorkspaceWidthVars(getLayout: () => HTMLElement | null): () => void {
	let prevWidth = useAppStore.getState().workspaceWidth;
	let deferredLiveWidth = false;

	const flushLiveWidth = (commitRoot = true) => {
		if (!deferredLiveWidth) return;
		deferredLiveWidth = false;
		const layout = getLayout();
		if (!layout) return;
		// Preserve --inno-workspace-live-width while an active splitter drag owns it.
		if (!document.body.classList.contains("workspace-resizing")) {
			clearLiveWorkspaceWidth(layout);
		}
		if (commitRoot) {
			layout.style.setProperty("--inno-workspace-width", `${prevWidth}px`);
		}
	};

	const unsubWorkspace = useAppStore.subscribe((state) => {
		if (state.workspaceWidth === prevWidth) {
			if (deferredLiveWidth && state.workspaceMode !== "half" && state.workspaceMode !== "quarter") {
				flushLiveWidth(true);
			}
			return;
		}
		prevWidth = state.workspaceWidth;
		const layout = getLayout();
		if (!layout) return;
		const mode = state.workspaceMode;
		const canScopeLiveResize = document.body.hasAttribute("data-window-layout-resizing")
			&& !document.body.classList.contains("workspace-resizing")
			&& layout.classList.contains("app-layout--desktop")
			&& (mode === "half" || mode === "quarter");
		if (canScopeLiveResize) {
			deferredLiveWidth = true;
			applyLiveWorkspaceWidth(layout, prevWidth, mode);
			return;
		}
		flushLiveWidth(false);
		layout.style.setProperty("--inno-workspace-width", `${prevWidth}px`);
	});
	const unsubResizeEnd = subscribeLiveLayoutResizeEnd(() => flushLiveWidth(true));
	return () => {
		unsubWorkspace();
		unsubResizeEnd();
		flushLiveWidth(false);
	};
}
