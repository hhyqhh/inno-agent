import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Background editors retain their draft, selection and undo stack. Visibility
 * alone still lets their resize observers paginate on every foreground frame. */
export function OfficeEditorLayer({ active, children }: { active: boolean; children: ReactNode }) {
	const ref = useRef<HTMLDivElement>(null);
	const lastSize = useRef<DOMRectReadOnly | null>(null);
	useLayoutEffect(() => {
		const layer = ref.current;
		if (!layer) return;
		if (active) {
			if (typeof ResizeObserver === "undefined") return;
			// Reading clientWidth after inserting the start page forces all of
			// its new cards through layout before the first frame can paint.
			const observer = new ResizeObserver(([entry]) => {
				if (entry?.contentRect.width && entry.contentRect.height) lastSize.current = entry.contentRect;
			});
			observer.observe(layer);
			return () => observer.disconnect();
		}
		// A tab can be switched before the first ResizeObserver delivery.
		const width = lastSize.current?.width ?? layer.clientWidth;
		const height = lastSize.current?.height ?? layer.clientHeight;
		if (width) layer.style.width = `${width}px`;
		if (height) layer.style.height = `${height}px`;
		return () => {
			layer.style.removeProperty("width");
			layer.style.removeProperty("height");
		};
	}, [active]);

	return (
		<div
			ref={ref}
			className={`inno-editor-layer [contain:layout_style_paint] absolute inset-0 flex flex-col ${active ? "" : "invisible [content-visibility:hidden]"}`}
			inert={!active || undefined}
			aria-hidden={!active || undefined}
		>
			{children}
		</div>
	);
}
