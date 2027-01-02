/** PDF.js retains several painted pages outside the viewport. Let the current
 * page become selectable immediately and restore its neighbors as they enter
 * the scrollport, without laying out every cached span on the same frame. */
export function createTextLayerRestorer(pages: HTMLElement) {
	const pending = new Set<HTMLElement>();
	let observer: IntersectionObserver | undefined;
	const finish = () => {
		observer?.disconnect();
		observer = undefined;
		for (const layer of pending) layer.style.removeProperty("content-visibility");
		pending.clear();
	};

	const restore = (page: number) => {
		finish();
		const selection = pages.ownerDocument.getSelection();
		if (selection && !selection.isCollapsed && pages.contains(selection.anchorNode)) return;
		if (typeof IntersectionObserver === "undefined") return;
		// Even a small overscan brings the preceding page back into layout
		// when the reader is aligned with the top of a page.
		observer = new IntersectionObserver((entries, source) => {
			if (observer !== source) return;
			for (const { target, isIntersecting } of entries) {
				if (!(target instanceof HTMLElement) || (!isIntersecting && target.isConnected)) continue;
				target.style.removeProperty("content-visibility");
				source.unobserve(target);
				pending.delete(target);
			}
			if (!pending.size) finish();
		}, { root: pages.parentElement });

		for (const layer of pages.querySelectorAll<HTMLElement>(".page > .textLayer")) {
			if (Number(layer.parentElement?.dataset.pageNumber) === page || layer.hidden || layer.style.contentVisibility) continue;
			layer.style.contentVisibility = "hidden";
			pending.add(layer);
			observer.observe(layer);
		}
		if (!pending.size) finish();
	};

	return { finish, restore };
}
