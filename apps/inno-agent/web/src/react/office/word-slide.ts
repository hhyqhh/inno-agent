import type { DocxEditorRef } from "@docx-editor.dev/react";

type ZoomEditor = Pick<NonNullable<ReturnType<DocxEditorRef["getEditor"]>>, "getZoom" | "getZoomMode" | "setZoomMode">;

/** The document, selection and table overlays share one surface. Scale that
 * surface together while the toolbar and the scroll viewport stay full width.
 * EigenPal's normal fit rematerializes pages at every scale change. */
function startWordSlide(stage: HTMLElement, editor: ZoomEditor) {
	const mode = editor.getZoomMode();
	const viewport = stage.querySelector<HTMLElement>(".docx-editor__scroll-container");
	const surface = viewport?.querySelector<HTMLElement>(".docx-paginated-surface");
	const page = surface?.querySelector<HTMLElement>(".docx-page");
	if (mode.type !== "fit" || !viewport || !surface || !page || !page.offsetWidth || typeof ResizeObserver === "undefined") return;

	const zoom = editor.getZoom();
	const width = (Number.parseFloat(page.style.width) || page.offsetWidth) / zoom;
	// Preserve the document point at the centre, including when a wrapped
	// toolbar changes the viewport height. At the top, keep the page top pinned.
	const startTop = viewport.scrollTop;
	const atBottom = startTop > 0 && viewport.scrollHeight - viewport.clientHeight - startTop <= 1;
	const bottomPadding = viewport.scrollHeight - surface.offsetTop - surface.offsetHeight;
	const originY = startTop === 0 ? 0 : startTop + viewport.clientHeight / 2 - surface.offsetTop;
	const startHeight = viewport.clientHeight;
	const surfaceTop = surface.offsetTop;
	const surfaceHeight = surface.offsetHeight;
	const surfaceWidth = surface.offsetWidth;
	const previousOverflow = viewport.style.overflowX;
	const { transform, transformOrigin, willChange } = surface.style;
	if (!editor.setZoomMode({ type: "fixed" }).ok) return;
	let finished = false;
	viewport.style.overflowX = "hidden";
	surface.style.transformOrigin = `center ${originY}px`;
	surface.style.willChange = "transform";
	const resize = new ResizeObserver(([entry]) => {
		if (finished || !entry?.contentRect.width) return;
		const available = entry.contentRect.width;
		const viewportHeight = entry.contentRect.height || startHeight;
		// Match the engine's 24px gutter on each side and bounded page-width fit.
		const fit = Math.max(available - 48, available / 2) / width;
		const scale = Math.min(mode.maxZoom ?? 5, Math.max(mode.minZoom ?? 0.1, fit)) * (mode.baseScale ?? 1) / zoom;
		// Auto margins already centre a narrower surface. They collapse to zero
		// on overflow, so only compensate the excess width in that direction.
		const shift = Math.min(0, (available - surfaceWidth) / 2);
		const center = viewportHeight / 2 - surfaceTop;
		const limit = Math.max(0, surfaceHeight * scale + surfaceTop + bottomPadding - viewportHeight);
		const scroll = atBottom ? limit : Math.min(limit, Math.max(0, originY * scale - center));
		const offset = startTop - scroll + (scale - 1) * originY;
		surface.style.transform = `translate(${shift}px, ${offset}px) scale(${scale})`;
	});
	resize.observe(viewport);
	const finish = () => {
		if (finished) return;
		finished = true;
		resize.disconnect();
		stage.removeEventListener("pointerdown", finish, true);
		Object.assign(surface.style, { transform, transformOrigin, willChange });
		viewport.style.overflowX = previousOverflow;
		if (editor.getZoomMode().type !== "fixed" || editor.getZoom() !== zoom) return;
		const moved = viewport.scrollTop !== startTop;
		if (editor.setZoomMode(mode).ok && !moved && viewport.isConnected) {
			viewport.scrollTop = atBottom ? viewport.scrollHeight : Math.max(0, originY * editor.getZoom() / zoom + surface.offsetTop - viewport.clientHeight / 2);
		}
	};
	// Restore native hit-testing before the next caret or toolbar interaction.
	stage.addEventListener("pointerdown", finish, { capture: true, once: true });
	return finish;
}

export function watchWordSlide(stage: HTMLElement, editor: ZoomEditor) {
	const panel = stage.closest<HTMLElement>(".workspace-panel");
	if (!panel) return;
	let finish: (() => void) | undefined;
	const update = () => {
		const windowResize = document.body.hasAttribute("data-window-resizing") || document.body.hasAttribute("data-window-layout-resizing");
		// In split mode only chat changes width during a sidebar gesture.
		const fullResize = document.body.classList.contains("inno-ui-resizing-columns") && panel.closest(".app-layout--workspace-full");
		if (!stage.closest("[inert]") && (panel.dataset.animateWidth === "word" || windowResize || fullResize)) {
			finish ??= startWordSlide(stage, editor);
		} else {
			finish?.();
			finish = undefined;
		}
	};
	const observer = new MutationObserver(update);
	observer.observe(panel, { attributes: true, attributeFilter: ["data-animate-width", "inert"] });
	observer.observe(document.body, { attributes: true, attributeFilter: ["class", "data-window-resizing", "data-window-layout-resizing"] });
	update();
	return () => {
		observer.disconnect();
		finish?.();
	};
}
