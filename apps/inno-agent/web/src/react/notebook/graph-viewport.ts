import type { Core, NodeCollection } from "cytoscape";

/**
 * Resolve the visible component once per selection/filter change. Cytoscape
 * collections keep live positions, so the returned function can follow the
 * moving nodes without retraversing every edge on each simulation tick.
 */
export function focusDefaultGraph(cy: Core, selectedNodeId: string | null): (() => void) | null {
	const visible = cy.elements(":visible");
	const selected = selectedNodeId ? visible.nodes().getElementById(selectedNodeId) : cy.collection();
	let nodes: NodeCollection;
	if (selected.nonempty()) {
		nodes = selected.closedNeighborhood().intersection(visible).nodes();
	} else {
		nodes = cy.collection().nodes();
		for (const component of visible.components()) {
			const candidates = component.nodes();
			if (candidates.length > nodes.length) nodes = candidates;
		}
	}
	if (nodes.empty()) return null;

	// These nodes are circles with data-driven, fixed sizes. A collection
	// boundingBox() would recompute rendered styles and text metrics for all
	// moving nodes even when labels are excluded. Keep the one-pixel paint
	// margin used by Cytoscape and only read live model coordinates per tick.
	const circles = nodes.map((node) => ({ node, radius: node.outerWidth() / 2 + 1 }));
	const follow = () => {
		let left = Infinity;
		let top = Infinity;
		let right = -Infinity;
		let bottom = -Infinity;
		for (const { node, radius } of circles) {
			const { x, y } = node.position();
			left = Math.min(left, x - radius);
			top = Math.min(top, y - radius);
			right = Math.max(right, x + radius);
			bottom = Math.max(bottom, y + radius);
		}
		const center = selected.nonempty() ? selected.position() : {
			x: (left + right) / 2,
			y: (top + bottom) / 2,
		};
		// A 12px label stays at least 12px in the default view. Large components
		// may extend outside the canvas, where users can reach them by panning.
		const width = cy.width();
		const height = cy.height();
		const zoom = Math.max(1, Math.min(1.25, (width - 64) / (right - left), (height - 64) / (bottom - top)));
		cy.viewport({
			zoom,
			pan: { x: width / 2 - center.x * zoom, y: height / 2 - center.y * zoom },
		});
	};
	follow();
	return follow;
}
