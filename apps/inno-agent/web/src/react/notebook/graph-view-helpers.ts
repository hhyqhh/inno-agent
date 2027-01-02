import type cytoscape from "cytoscape";
import type { Core, ElementDefinition } from "cytoscape";
import type { WikiGraphEdge, WikiGraphNode } from "../../types/wiki.js";
import type { ForceSimulation, SimLink, SimNode } from "./force-simulation.js";
import { COMMUNITY_COLORS, graphCategory, TYPE_COLORS } from "./wiki-type-meta.js";

export type GraphColorMode = "type" | "community";

export function communityColor(node: WikiGraphNode): string {
	if (node.type === "tag") return TYPE_COLORS.tag;
	return COMMUNITY_COLORS[(node.community ?? 0) % COMMUNITY_COLORS.length] ?? TYPE_COLORS.tag;
}

function deduplicateEdges(edges: WikiGraphEdge[]): WikiGraphEdge[] {
	const byPair = new Map<string, WikiGraphEdge>();
	for (const edge of edges) {
		const endpoints = edge.type === "link"
			? [edge.source, edge.target].sort()
			: [edge.source, edge.target];
		const key = `${edge.type}\u0000${endpoints[0]}\u0000${endpoints[1]}`;
		const existing = byPair.get(key);
		if (!existing || (edge.weight ?? 1) > (existing.weight ?? 1)) byPair.set(key, edge);
	}
	return [...byPair.values()];
}

function truncateLabel(label: string, maxLength = 16): string {
	return label.length <= maxLength ? label : `${label.slice(0, maxLength - 1)}…`;
}

export interface GraphTheme {
	labelColor: string;
	textOutline: string;
	nodeBorder: string;
	edgeColor: string;
	tagEdgeColor: string;
	accent: string;
	hl: string;
}

export function readGraphTheme(): GraphTheme {
	const cs = getComputedStyle(document.documentElement);
	const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
	const canvasBg = v("--inno-chat-bg", v("--inno-background", "#ffffff"));
	return {
		labelColor: v("--inno-text-muted", "#5f6368"),
		textOutline: canvasBg,
		nodeBorder: canvasBg,
		edgeColor: v("--inno-text-subtle", "#64748b"),
		tagEdgeColor: v("--inno-border-strong", "#94a3b8"),
		accent: v("--inno-accent", "#2563eb"),
		hl: v("--inno-warning", "#f59e0b"),
	};
}

export function cyStyle(theme: GraphTheme): cytoscape.StylesheetJson {
	return [
		{
			selector: "node",
			style: {
				"background-color": "data(color)",
				label: "data(label)",
				color: theme.labelColor,
				"font-size": 12,
				"min-zoomed-font-size": 10,
				"text-wrap": "ellipsis",
				"text-max-width": "132px",
				"text-margin-y": 5,
				"text-valign": "bottom",
				"text-halign": "center",
				"text-outline-width": 2.5,
				"text-outline-color": theme.textOutline,
				"text-outline-opacity": 0.92,
				width: "data(size)" as unknown as number,
				height: "data(size)" as unknown as number,
				"border-color": theme.nodeBorder,
				"border-width": 1.5,
				"overlay-opacity": 0,
				"transition-property": "opacity, border-color, border-width",
				"transition-duration": 150,
			},
		},
		{
			selector: "node:selected",
			style: {
				"border-color": theme.accent,
				"border-width": 3,
				label: "data(fullLabel)",
				"min-zoomed-font-size": 0,
				"text-wrap": "wrap",
				"text-max-width": "220px",
			},
		},
		{ selector: "node.dim", style: { opacity: 0.16 } },
		{ selector: "node.hl", style: { "border-color": theme.hl, "border-width": 3 } },
		{
			selector: "node.focus",
			style: {
				label: "data(fullLabel)",
				"min-zoomed-font-size": 0,
				"text-wrap": "wrap",
				"text-max-width": "220px",
			},
		},
		{ selector: "node.hidden, edge.hidden", style: { display: "none" } },
		{
			selector: "edge",
			style: {
				width: "data(edgeWidth)" as unknown as number,
				"line-color": theme.edgeColor,
				"curve-style": "straight",
				opacity: "data(edgeOpacity)" as unknown as number,
				"transition-property": "opacity, line-color, width",
				"transition-duration": 150,
			},
		},
		{
			selector: "edge[edgeType = 'tag']",
			style: { "line-color": theme.tagEdgeColor, "line-style": "dashed", opacity: 0.24 },
		},
		{ selector: "edge.dim", style: { opacity: 0.08 } },
		{ selector: "edge.hl", style: { "line-color": theme.accent, width: 2.2, opacity: 0.92 } },
	];
}

function buildCommunitySeedPositions(nodes: WikiGraphNode[]): Map<string, { x: number; y: number }> {
	const groups = new Map<number, WikiGraphNode[]>();
	for (const node of nodes) {
		const community = node.type === "tag" ? -1 : (node.community ?? 0);
		const group = groups.get(community) ?? [];
		group.push(node);
		groups.set(community, group);
	}

	const orderedGroups = [...groups.entries()].sort(([a], [b]) => a - b);
	const columns = Math.max(1, Math.ceil(Math.sqrt(orderedGroups.length)));
	const positions = new Map<string, { x: number; y: number }>();
	const goldenAngle = Math.PI * (3 - Math.sqrt(5));

	orderedGroups.forEach(([, group], groupIndex) => {
		const centerX = (groupIndex % columns) * 540;
		const centerY = Math.floor(groupIndex / columns) * 440;
		group.sort((a, b) => a.id.localeCompare(b.id)).forEach((node, nodeIndex) => {
			const radius = nodeIndex === 0 ? 0 : 48 + Math.sqrt(nodeIndex) * 28;
			const angle = nodeIndex * goldenAngle;
			positions.set(node.id, {
				x: centerX + Math.cos(angle) * radius,
				y: centerY + Math.sin(angle) * radius,
			});
		});
	});

	return positions;
}

export function buildElements(nodes: WikiGraphNode[], edges: WikiGraphEdge[]): ElementDefinition[] {
	const uniqueEdges = deduplicateEdges(edges);
	const degree = new Map<string, number>();
	for (const e of uniqueEdges) {
		degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
		degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
	}
	const pageDegrees = nodes
		.filter((node) => node.type !== "tag")
		.map((node) => degree.get(node.id) ?? node.degree ?? 0)
		.sort((a, b) => a - b);
	const labelThreshold = Math.max(3, pageDegrees[Math.floor(pageDegrees.length * 0.8)] ?? 3);
	const communityHubs = new Map<number, WikiGraphNode>();
	for (const node of nodes) {
		if (node.type === "tag") continue;
		const community = node.community ?? 0;
		const hub = communityHubs.get(community);
		if (!hub || (degree.get(node.id) ?? node.degree ?? 0) > (degree.get(hub.id) ?? hub.degree ?? 0)) {
			communityHubs.set(community, node);
		}
	}
	const maxWeight = Math.max(...uniqueEdges.filter((edge) => edge.type === "link").map((edge) => edge.weight ?? 1), 1);
	const nodeIds = new Set(nodes.map((n) => n.id));
	const nodeCommunities = new Map(nodes.map((node) => [node.id, node.community ?? 0]));
	const seedPositions = buildCommunitySeedPositions(nodes);
	const els: ElementDefinition[] = nodes.map((n) => {
		const nodeDegree = degree.get(n.id) ?? n.degree ?? 0;
		const fullLabel = n.title || n.id;
		const showLabel = n.type === "analysis" || nodeDegree >= labelThreshold
			|| communityHubs.get(n.community ?? 0)?.id === n.id;
		const seed = seedPositions.get(n.id) ?? { x: 0, y: 0 };
		const category = graphCategory(n.type);
		return {
			data: {
				id: n.id,
				label: showLabel ? truncateLabel(fullLabel) : "",
				fullLabel,
				type: category,
				typeColor: TYPE_COLORS[category] ?? TYPE_COLORS.tag,
				communityColor: communityColor(n),
				color: TYPE_COLORS[category] ?? TYPE_COLORS.tag,
				community: n.community ?? 0,
				degree: nodeDegree,
				size: 10 + Math.min(20, Math.sqrt(nodeDegree) * 3.5),
				seedX: seed.x,
				seedY: seed.y,
			},
			position: seed,
		};
	});
	for (const e of uniqueEdges) {
		if (!nodeIds.has(e.source) || !nodeIds.has(e.target)) continue;
		const normalizedWeight = e.type === "tag" ? 0 : Math.min(1, (e.weight ?? 1) / maxWeight);
		const sameCommunity = e.type === "link"
			&& nodeCommunities.get(e.source) === nodeCommunities.get(e.target);
		const baseOpacity = e.type === "tag" ? 0.2 : 0.28 + Math.pow(normalizedWeight, 1.2) * 0.4;
		const communityEdgeOpacity = sameCommunity ? baseOpacity : Math.max(0.15, baseOpacity * 0.55);
		const endpoints = e.type === "link" ? [e.source, e.target].sort() : [e.source, e.target];
		els.push({
			data: {
				id: `${endpoints[0]}__${endpoints[1]}__${e.type}`,
				source: e.source,
				target: e.target,
				edgeType: e.type,
				weight: e.weight ?? 1,
				normalizedWeight,
				sameCommunity,
				edgeWidth: e.type === "tag" ? 0.85 : 0.95 + Math.pow(normalizedWeight, 1.2) * 1.35,
				edgeOpacity: communityEdgeOpacity,
				communityEdgeOpacity,
				typeEdgeOpacity: baseOpacity,
			},
		});
	}
	return els;
}

export function syncSimulation(cy: Core, sim: ForceSimulation, mode: GraphColorMode): cytoscape.NodeSingular[] {
	const cyNodes: cytoscape.NodeSingular[] = [];
	const simNodes: SimNode[] = [];
	const indexById = new Map<string, number>();
	cy.nodes(":visible").forEach((node) => {
		const pos = node.position();
		indexById.set(node.id(), simNodes.length);
		cyNodes.push(node);
		simNodes.push({
			id: node.id(),
			x: pos.x,
			y: pos.y,
			vx: 0,
			vy: 0,
			radius: (Number(node.data("size")) || 14) / 2,
			fixed: node.grabbed(),
			group: Number(node.data("community")) || 0,
		});
	});

	const degree = new Map<number, number>();
	const rawLinks: { source: number; target: number; tag: boolean; weight: number }[] = [];
	cy.edges(":visible").forEach((edge) => {
		const source = indexById.get(edge.source().id());
		const target = indexById.get(edge.target().id());
		if (source === undefined || target === undefined || source === target) return;
		degree.set(source, (degree.get(source) ?? 0) + 1);
		degree.set(target, (degree.get(target) ?? 0) + 1);
		rawLinks.push({
			source,
			target,
			tag: edge.data("edgeType") === "tag",
			weight: Number(edge.data("normalizedWeight")) || 0,
		});
	});
	const links: SimLink[] = rawLinks.map((link) => {
		const minDegree = Math.max(1, Math.min(degree.get(link.source) ?? 1, degree.get(link.target) ?? 1));
		const strength = Math.min(0.42, (link.tag ? 0.18 : 0.62) / minDegree + 0.035);
		return {
			source: link.source,
			target: link.target,
			length: link.tag ? 280 : 155 + (1 - link.weight) * 105,
			strength,
		};
	});

	sim.setGraph(simNodes, links);
	sim.options.groupStrength = mode === "community" ? 0.025 : 0;
	if (simNodes.length > 0) {
		let cx = 0;
		let cyy = 0;
		for (const node of simNodes) {
			cx += node.x;
			cyy += node.y;
		}
		sim.setCenter(cx / simNodes.length, cyy / simNodes.length);
	}
	return cyNodes;
}

export function applySimPositions(cy: Core, sim: ForceSimulation, cyNodes: cytoscape.NodeSingular[]): void {
	cy.batch(() => {
		for (let i = 0; i < cyNodes.length; i++) {
			const simNode = sim.getNode(cyNodes[i].id());
			if (!simNode || simNode.fixed) continue;
			cyNodes[i].position({ x: simNode.x, y: simNode.y });
		}
	});
}

export function applySearchHighlight(cy: Core, searchQuery: string, highlight: Set<string>): void {
	cy.elements().removeClass("dim").removeClass("hl").removeClass("focus");
	if (!searchQuery || highlight.size === 0) return;
	cy.nodes(":visible").forEach((n) => {
		if (highlight.has(n.id())) {
			n.addClass("hl");
		} else {
			n.addClass("dim");
		}
	});
	cy.edges(":visible").addClass("dim");
}

interface CytoscapeRendererLike {
	destroyed?: boolean;
	requestedFrame?: boolean;
	renderOptions?: unknown;
	render?: (options?: unknown) => void;
}

interface CytoscapeInternal {
	headless?: () => boolean;
	batching?: () => boolean;
	renderer?: () => CytoscapeRendererLike | null;
}

export function flushPendingGraphRender(cy: Core): void {
	const internal = cy as unknown as CytoscapeInternal;
	if (internal.headless?.() || internal.batching?.()) return;
	const renderer = internal.renderer?.();
	if (!renderer || renderer.destroyed || !renderer.requestedFrame || typeof renderer.render !== "function") {
		return;
	}
	renderer.requestedFrame = false;
	renderer.render(renderer.renderOptions);
}
