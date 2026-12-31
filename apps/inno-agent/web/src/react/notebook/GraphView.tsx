import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Filter, Focus, Minus, Network, Plus, RefreshCw, Scan, Shuffle, Tag, X } from "lucide-react";
import cytoscape, { type Core } from "cytoscape";
import { ForceSimulation } from "./force-simulation.js";
import { focusDefaultGraph } from "./graph-viewport.js";
import {
	applySearchHighlight,
	applySimPositions,
	buildElements,
	communityColor,
	cyStyle,
	flushPendingGraphRender,
	readGraphTheme,
	syncSimulation,
	type GraphColorMode,
} from "./graph-view-helpers.js";
import { useShallow } from "zustand/react/shallow";
import { computeNotebookHighlightSet, useNotebookStore } from "../../stores/notebook-store.js";
import {
	Button,
	IconButton,
	Popover,
	PopoverContent,
	PopoverTrigger,
	SegmentedControl,
	Tooltip,
	WorkingLogo,
} from "../ui/index.js";
import {
	ALL_GRAPH_CATEGORIES,
	DEFAULT_VISIBLE_GRAPH_CATEGORIES,
	getTypeBadgeStyle,
	graphCategory,
	TYPE_COLORS,
	type GraphNodeCategory,
} from "./wiki-type-meta.js";

export interface GraphViewProps {
	/** When false (another Notebook tab is active), pause rAF ticks without destroying Cytoscape. */
	active?: boolean;
	/** Optional host element inside Notebook's topbar to portal graph controls into. */
	headerActionsHost?: HTMLDivElement | null;
}

export function GraphView({ active = true, headerActionsHost = null }: GraphViewProps = {}) {
	const { t } = useTranslation();
	// Always keep store references stable across tab switches so toggling
	// `active` pauses/resumes rAF ticks without clearing `elements` and
	// destroying/rebuilding the Cytoscape instance.
	const state = useNotebookStore(
		useShallow((s) => ({
			nodes: s.nodes,
			edges: s.edges,
			isLoading: s.isLoadingGraph,
			selectedNodeId: s.selectedNodeId,
			searchQuery: s.searchQuery,
			communities: s.communities,
		})),
	);
	const highlight = useMemo(
		() => computeNotebookHighlightSet(state.nodes, state.searchQuery),
		[state.nodes, state.searchQuery],
	);

	const containerRef = useRef<HTMLDivElement | null>(null);
	const cyRef = useRef<Core | null>(null);
	const simRef = useRef<ForceSimulation | null>(null);
	if (!simRef.current) simRef.current = new ForceSimulation();
	const simNodesRef = useRef<cytoscape.NodeSingular[]>([]);
	const rafRef = useRef<number | null>(null);
	const pendingDefaultViewRef = useRef(false);
	const activeRef = useRef(active);
	activeRef.current = active;
	const selectedNodeIdRef = useRef(state.selectedNodeId);
	selectedNodeIdRef.current = state.selectedNodeId;
	const searchRef = useRef({ query: state.searchQuery, highlight });
	searchRef.current = { query: state.searchQuery, highlight };

	const [visibleCategories, setVisibleCategories] = useState<Set<GraphNodeCategory>>(
		() => new Set(DEFAULT_VISIBLE_GRAPH_CATEGORIES),
	);
	const [colorMode, setColorMode] = useState<GraphColorMode>("community");

	const toggleCategory = useCallback((category: GraphNodeCategory) => {
		setVisibleCategories((prev) => {
			const next = new Set(prev);
			if (next.has(category)) next.delete(category);
			else next.add(category);
			return next;
		});
	}, []);

	const elements = useMemo(() => buildElements(state.nodes, state.edges), [state.nodes, state.edges]);

	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;
		const cy = cytoscape({
			container,
			elements,
			layout: { name: "preset", fit: false },
			minZoom: 0.05,
			maxZoom: 2.5,
			style: cyStyle(readGraphTheme()),
		});

		const themeObserver = new MutationObserver(() => {
			cy.style().fromJson(cyStyle(readGraphTheme())).update();
		});
		themeObserver.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-theme", "class"],
		});

		let lastWidth = container.clientWidth;
		let lastHeight = container.clientHeight;
		const originalResize = cy.resize.bind(cy);
		const applyGraphResize = () => {
			lastWidth = container.clientWidth;
			lastHeight = container.clientHeight;
			const result = originalResize();
			// Cytoscape's resize() resets canvas.width/height (clearing pixels
			// immediately) and defers drawing to the next rAF tick. Flush the
			// pending frame synchronously inside ResizeObserver (post-layout,
			// pre-paint) so resizing never exposes a blank frame or clips.
			flushPendingGraphRender(cy);
			return result;
		};
		cy.resize = (() => {
			if (cy.destroyed()) return cy;
			const nextWidth = container.clientWidth;
			const nextHeight = container.clientHeight;
			if (nextWidth > 0 && nextHeight > 0 && nextWidth === lastWidth && nextHeight === lastHeight) {
				return cy;
			}
			return applyGraphResize();
		}) as Core["resize"];

		const resizeObserver = typeof ResizeObserver !== "undefined"
			? new ResizeObserver(() => {
				if (!activeRef.current || !cyRef.current || cyRef.current.destroyed()) return;
				const nextWidth = container.clientWidth;
				const nextHeight = container.clientHeight;
				if (nextWidth === 0 || nextHeight === 0) return;
				if (nextWidth === lastWidth && nextHeight === lastHeight) return;
				applyGraphResize();
			})
			: null;
		resizeObserver?.observe(container);

		const coarsePointer = typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
		const highlightNeighborhood = (node: cytoscape.NodeSingular) => {
			cy.elements().removeClass("hl").removeClass("focus");
			cy.elements(":visible").addClass("dim");
			node.removeClass("dim").addClass("hl").addClass("focus");
			const neighborhood = node.openNeighborhood().filter(":visible");
			neighborhood.removeClass("dim").addClass("hl");
		};
		const restoreBaselineHighlight = () => {
			applySearchHighlight(cy, searchRef.current.query, searchRef.current.highlight);
		};

		cy.on("dragpan scrollzoom pinchzoom tapstart grab", () => {
			pendingDefaultViewRef.current = false;
		});

		// Single click selects the node and keeps the user in the graph so they can
		// inspect neighbors/tags in the preview card. Double-click opens the page.
		cy.on("tap", "node", (evt) => {
			const id = evt.target.id() as string;
			useNotebookStore.getState().selectNode(id);
			if (coarsePointer) highlightNeighborhood(evt.target as cytoscape.NodeSingular);
		});
		cy.on("dbltap", "node", (evt) => {
			const id = evt.target.id() as string;
			const notebook = useNotebookStore.getState();
			const node = notebook.nodes.find((n) => n.id === id);
			if (!node || node.type === "tag") return;
			void notebook.selectPage(id);
		});
		cy.on("tap", (evt) => {
			if (evt.target === cy) {
				useNotebookStore.getState().selectNode(null);
				restoreBaselineHighlight();
			}
		});
		cy.on("mouseover", "node", (evt) => {
			highlightNeighborhood(evt.target as cytoscape.NodeSingular);
		});
		cy.on("mouseout", "node", () => {
			restoreBaselineHighlight();
		});

		const sim = simRef.current!;
		const startTicking = () => {
			if (rafRef.current !== null || !activeRef.current) return;
			const frame = () => {
				if (!cyRef.current || !activeRef.current || !sim.running) {
					if (cyRef.current && activeRef.current && pendingDefaultViewRef.current && !sim.running) {
						pendingDefaultViewRef.current = false;
						focusDefaultGraph(cy, selectedNodeIdRef.current);
					}
					rafRef.current = null;
					return;
				}
				sim.tick();
				applySimPositions(cy, sim, simNodesRef.current);
				// Keep the viewport gently following the settling subject so the
				// final recenter on cooldown does not visibly teleport/jump.
				if (pendingDefaultViewRef.current) {
					focusDefaultGraph(cy, selectedNodeIdRef.current);
				}
				rafRef.current = requestAnimationFrame(frame);
			};
			rafRef.current = requestAnimationFrame(frame);
		};
		cy.scratch("innoStartTicking", startTicking);

		let dragging = false;
		cy.on("grab", "node", (evt) => {
			const simNode = sim.getNode((evt.target as cytoscape.NodeSingular).id());
			if (simNode) simNode.fixed = true;
		});
		cy.on("drag", "node", (evt) => {
			const node = evt.target as cytoscape.NodeSingular;
			const simNode = sim.getNode(node.id());
			if (!simNode) return;
			const pos = node.position();
			simNode.x = pos.x;
			simNode.y = pos.y;
			if (!dragging) {
				dragging = true;
				sim.reheat(0.45, 0.28);
				startTicking();
			}
		});
		cy.on("free", "node", (evt) => {
			const node = evt.target as cytoscape.NodeSingular;
			const simNode = sim.getNode(node.id());
			if (simNode) {
				const pos = node.position();
				simNode.x = pos.x;
				simNode.y = pos.y;
				simNode.fixed = false;
			}
			if (dragging) {
				dragging = false;
				sim.alphaTarget = 0;
				sim.reheat(0.25);
				startTicking();
			}
		});

		cyRef.current = cy;
		return () => {
			themeObserver.disconnect();
			resizeObserver?.disconnect();
			if (rafRef.current !== null) {
				cancelAnimationFrame(rafRef.current);
				rafRef.current = null;
			}
			sim.stop();
			pendingDefaultViewRef.current = false;
			simNodesRef.current = [];
			cy.destroy();
			cyRef.current = null;
		};
	}, [elements]);

	// Pause rAF when tab is hidden; resize and resume when tab becomes visible again.
	useEffect(() => {
		const cy = cyRef.current;
		if (!cy) return;
		if (!active) {
			if (rafRef.current !== null) {
				cancelAnimationFrame(rafRef.current);
				rafRef.current = null;
			}
			return;
		}
		cy.resize();
		if (simRef.current?.running) {
			(cy.scratch("innoStartTicking") as (() => void) | undefined)?.();
		}
	}, [active]);

	useEffect(() => {
		const cy = cyRef.current;
		const sim = simRef.current;
		if (!cy || !sim) return;
		cy.batch(() => {
			cy.nodes().forEach((node) => {
				node.data("color", node.data(colorMode === "community" ? "communityColor" : "typeColor"));
			});
			cy.edges().forEach((edge) => {
				edge.data("edgeOpacity", edge.data(colorMode === "community" ? "communityEdgeOpacity" : "typeEdgeOpacity"));
			});
			cy.nodes().forEach((node) => {
				const type = (node.data("type") as GraphNodeCategory) ?? "entity";
				node.toggleClass("hidden", !visibleCategories.has(type));
			});
			cy.edges().forEach((edge) => {
				const sourceHidden = edge.source().hasClass("hidden");
				const targetHidden = edge.target().hasClass("hidden");
				edge.toggleClass("hidden", sourceHidden || targetHidden);
			});
			if (colorMode === "community") {
				cy.nodes(":visible").forEach((node) => {
					node.position({ x: Number(node.data("seedX")), y: Number(node.data("seedY")) });
				});
			}
		});
		simNodesRef.current = syncSimulation(cy, sim, colorMode);
		focusDefaultGraph(cy, selectedNodeIdRef.current);
		pendingDefaultViewRef.current = true;
		sim.reheat(colorMode === "community" ? 0.35 : 0.6);
		(cy.scratch("innoStartTicking") as (() => void) | undefined)?.();
	}, [colorMode, elements, visibleCategories]);

	useEffect(() => {
		const cy = cyRef.current;
		if (!cy) return;
		cy.elements().unselect();
		if (state.selectedNodeId) {
			const ele = cy.getElementById(state.selectedNodeId);
			if (ele.nonempty()) {
				ele.select();
				if (pendingDefaultViewRef.current) {
					focusDefaultGraph(cy, state.selectedNodeId);
				} else {
					cy.animate({ center: { eles: ele }, duration: 250 });
				}
			}
		}
	}, [state.selectedNodeId]);

	useEffect(() => {
		const cy = cyRef.current;
		if (!cy) return;
		applySearchHighlight(cy, state.searchQuery, highlight);
	}, [state.searchQuery, highlight]);

	function fit() {
		pendingDefaultViewRef.current = false;
		cyRef.current?.fit(cyRef.current.elements(":visible"), 32);
	}

	function resetView() {
		const cy = cyRef.current;
		if (!cy) return;
		focusDefaultGraph(cy, state.selectedNodeId);
		pendingDefaultViewRef.current = Boolean(simRef.current?.running);
	}

	function zoomBy(factor: number) {
		const cy = cyRef.current;
		if (!cy) return;
		pendingDefaultViewRef.current = false;
		const nextZoom = Math.max(cy.minZoom(), Math.min(cy.maxZoom(), cy.zoom() * factor));
		cy.zoom({
			level: nextZoom,
			renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
		});
	}

	function reLayout() {
		const cy = cyRef.current;
		const sim = simRef.current;
		if (!cy || !sim) return;
		if (colorMode === "community") {
			cy.batch(() => {
				cy.nodes(":visible").forEach((node) => {
					node.position({ x: Number(node.data("seedX")), y: Number(node.data("seedY")) });
				});
			});
		}
		simNodesRef.current = syncSimulation(cy, sim, colorMode);
		focusDefaultGraph(cy, state.selectedNodeId);
		pendingDefaultViewRef.current = true;
		sim.reheat(0.8);
		(cy.scratch("innoStartTicking") as (() => void) | undefined)?.();
	}

	const categoryCounts = useMemo(() => {
		const counts: Record<string, number> = {};
		for (const node of state.nodes) {
			const cat = graphCategory(node.type);
			counts[cat] = (counts[cat] ?? 0) + 1;
		}
		return counts;
	}, [state.nodes]);

	const visibleNodeCount = useMemo(
		() => state.nodes.filter((n) => visibleCategories.has(graphCategory(n.type))).length,
		[state.nodes, visibleCategories],
	);
	const visibleEdgeCount = useMemo(() => {
		const visibleIds = new Set(
			state.nodes.filter((n) => visibleCategories.has(graphCategory(n.type))).map((n) => n.id),
		);
		return state.edges.filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target)).length;
	}, [state.nodes, state.edges, visibleCategories]);

	const selectedNode = useMemo(
		() => state.nodes.find((n) => n.id === state.selectedNodeId) ?? null,
		[state.nodes, state.selectedNodeId],
	);

	const selectedDegree = useMemo(() => {
		if (!selectedNode) return 0;
		return state.edges.filter((e) => e.source === selectedNode.id || e.target === selectedNode.id).length;
	}, [selectedNode, state.edges]);

	const isDefaultFilter = useMemo(
		() => visibleCategories.size === DEFAULT_VISIBLE_GRAPH_CATEGORIES.length
			&& DEFAULT_VISIBLE_GRAPH_CATEGORIES.every((cat) => visibleCategories.has(cat)),
		[visibleCategories],
	);

	const graphHeaderControls = (
		<>
			<div className="hidden shrink-0 items-center gap-1.5 whitespace-nowrap text-xs tabular-nums text-[var(--inno-text-subtle)] @[980px]:flex">
				<span>{t("notebook.subtitle", { nodes: visibleNodeCount, edges: visibleEdgeCount })}</span>
				{colorMode === "community" && state.communities ? (
					<Tooltip
						label={t("notebook.graph.communityStats", {
							count: state.communities.count,
							modularity: state.communities.modularity.toFixed(3),
						})}
					>
						<span className="cursor-default">
							· {t("notebook.graph.communityCount", { count: state.communities.count, defaultValue: `${state.communities.count} 个社区` })}
						</span>
					</Tooltip>
				) : null}
			</div>

			<SegmentedControl
				value={colorMode}
				onValueChange={setColorMode}
				ariaLabel={t("notebook.graph.colorMode")}
				shape="pill"
				size="compact"
				className="shrink-0 whitespace-nowrap"
				items={[
					{
						value: "community",
						label: (
							<span className="inline-flex items-center gap-1.5">
								<Network size={12} />
								<span>{t("notebook.graph.colorCommunity")}</span>
							</span>
						),
					},
					{
						value: "type",
						label: (
							<span className="inline-flex items-center gap-1.5">
								<Tag size={12} />
								<span>{t("notebook.graph.colorType")}</span>
							</span>
						),
					},
				]}
			/>

			<Popover>
				<PopoverTrigger asChild>
					<button
						type="button"
						className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--inno-surface-muted)] px-3 text-xs font-medium text-[var(--inno-text-muted)] transition-colors hover:text-[var(--inno-text)]"
					>
						<Filter size={12} className="text-[var(--inno-text-subtle)]" />
						<span>{t("notebook.graph.filterButton", "筛选")}</span>
						{!isDefaultFilter ? (
							<span className="rounded-full bg-[var(--inno-surface)] px-1.5 py-px text-xs font-medium tabular-nums text-[var(--inno-text)]">
								{visibleCategories.size}
							</span>
						) : null}
						<ChevronDown size={12} className="text-[var(--inno-text-subtle)]" />
					</button>
				</PopoverTrigger>
				<PopoverContent align="end" className="w-52 p-1.5">
					<div className="flex items-center justify-between px-2.5 pt-1 pb-1.5 text-xs">
						<span className="font-medium text-[var(--inno-text-subtle)]">
							{t("notebook.graph.filterTitle", "节点类型")}
						</span>
						{!isDefaultFilter ? (
							<button
								type="button"
								className="cursor-pointer rounded px-1.5 py-0.5 text-xs text-[var(--inno-text-subtle)] transition-colors hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"
								onClick={() => setVisibleCategories(new Set(DEFAULT_VISIBLE_GRAPH_CATEGORIES))}
							>
								{t("common.reset", "重置")}
							</button>
						) : null}
					</div>
					<div className="space-y-0.5">
						{ALL_GRAPH_CATEGORIES.map((cat) => {
							const isChecked = visibleCategories.has(cat);
							const count = categoryCounts[cat] ?? 0;
							const isEmpty = count === 0;
							return (
								<button
									key={cat}
									type="button"
									role="menuitemcheckbox"
									aria-checked={isChecked}
									onClick={() => toggleCategory(cat)}
									className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition-colors hover:bg-[var(--inno-surface-muted)] ${
										isChecked
											? "text-[var(--inno-text)]"
											: "text-[var(--inno-text-subtle)]"
									} ${isEmpty ? "opacity-55" : ""}`}
								>
									<span className="flex items-center gap-2">
										<span
											aria-hidden="true"
											className="inline-block h-2 w-2 shrink-0 rounded-full"
											style={{ backgroundColor: TYPE_COLORS[cat], opacity: isChecked ? 1 : 0.35 }}
										/>
										<span className={isChecked ? "font-medium" : "font-normal"}>
											{t(`notebook.types.${cat}`)}
										</span>
									</span>
									<span className="flex items-center gap-2 tabular-nums text-[var(--inno-text-subtle)]">
										<span>{count}</span>
										<Check
											size={13}
											className={isChecked ? "text-[var(--inno-text)] opacity-100" : "opacity-0"}
										/>
									</span>
								</button>
							);
						})}
					</div>
				</PopoverContent>
			</Popover>
		</>
	);

	return (
		<div className="relative flex h-full min-h-0 flex-col overflow-hidden">
			{active && headerActionsHost ? createPortal(graphHeaderControls, headerActionsHost) : null}

			{/* Full-bleed canvas stage */}
			<div className="relative min-h-0 flex-1 overflow-hidden bg-[var(--inno-chat-bg)]">
				<div ref={containerRef} className="h-full w-full" />

				{/* Fallback inline controls when GraphView is rendered standalone without headerActionsHost */}
				{!headerActionsHost ? (
					<div className="@container absolute top-3.5 left-5 right-5 z-10 flex flex-wrap items-center justify-between gap-2">
						{graphHeaderControls}
					</div>
				) : null}

				{/* Floating bottom-left viewport controls */}
				<div className="absolute bottom-4 left-5 z-10 flex items-center gap-1 rounded-full border border-[var(--inno-border)] bg-[var(--inno-background)] p-1 shadow-[var(--inno-shadow-soft)]">
					<Button
						variant="ghost"
						size="xs"
						shape="pill"
						aria-label={t("notebook.graph.resetView")}
						title={t("notebook.graph.resetView")}
						onClick={resetView}
					>
						<Focus size={13} />
						<span className="hidden sm:inline">{t("notebook.graph.resetView")}</span>
					</Button>
					<Button
						variant="ghost"
						size="xs"
						shape="pill"
						aria-label={t("notebook.graph.fit")}
						title={t("notebook.graph.fit")}
						onClick={fit}
					>
						<Scan size={13} />
						<span className="hidden sm:inline">{t("notebook.graph.fit")}</span>
					</Button>
					<IconButton
						size="xs"
						shape="pill"
						aria-label={t("notebook.graph.relayout")}
						title={t("notebook.graph.relayout")}
						onClick={reLayout}
					>
						<Shuffle size={13} />
					</IconButton>
					<IconButton
						size="xs"
						shape="pill"
						aria-label={t("notebook.graph.refresh")}
						title={t("notebook.graph.refresh")}
						onClick={() => void useNotebookStore.getState().loadGraph()}
					>
						<RefreshCw size={13} />
					</IconButton>
					<div className="mx-0.5 h-4 w-px bg-[var(--inno-border)]" />
					<IconButton
						size="xs"
						shape="pill"
						aria-label={t("notebook.graph.zoomOut", "缩小")}
						title={t("notebook.graph.zoomOut", "缩小")}
						onClick={() => zoomBy(0.8)}
					>
						<Minus size={13} />
					</IconButton>
					<IconButton
						size="xs"
						shape="pill"
						aria-label={t("notebook.graph.zoomIn", "放大")}
						title={t("notebook.graph.zoomIn", "放大")}
						onClick={() => zoomBy(1.25)}
					>
						<Plus size={13} />
					</IconButton>
				</div>

				{/* Persistent bottom-right node preview card (click to select, dblclick or button to open) */}
				{selectedNode ? (
					<div className="absolute right-5 bottom-4 z-20 w-[296px] max-w-[calc(100%-2.5rem)] rounded-xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-3.5 shadow-[var(--inno-shadow-soft)]">
						<div className="flex items-start justify-between gap-2">
							<div className="flex min-w-0 items-center gap-2">
								<span
									aria-hidden="true"
									className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
									style={{
										backgroundColor: colorMode === "community"
											? communityColor(selectedNode)
											: TYPE_COLORS[graphCategory(selectedNode.type)] ?? TYPE_COLORS.tag,
									}}
								/>
								<div className="truncate text-sm font-semibold text-[var(--inno-text)]">
									{selectedNode.title || selectedNode.id}
								</div>
							</div>
							<IconButton
								size="compact"
								shape="pill"
								aria-label={t("common.close", "关闭")}
								title={t("common.close", "关闭")}
								onClick={() => useNotebookStore.getState().selectNode(null)}
							>
								<X size={12} />
							</IconButton>
						</div>

						<div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
							<span
								className="rounded-md px-1.5 py-0.5 font-medium"
								style={getTypeBadgeStyle(selectedNode.type)}
							>
								{t(`notebook.types.${selectedNode.type}`, { defaultValue: selectedNode.type })}
							</span>
							<span className="tabular-nums text-[var(--inno-text-subtle)]">
								{t("notebook.graph.nodeConnections", { count: selectedDegree, defaultValue: `${selectedDegree} 条连接` })}
							</span>
						</div>

						{selectedNode.tags.length > 0 ? (
							<div className="mt-2 flex flex-wrap gap-1">
								{selectedNode.tags.slice(0, 6).map((tag) => (
									<span
										key={tag}
										className="rounded-full bg-[var(--inno-surface-muted)] px-2 py-0.5 text-xs text-[var(--inno-text-muted)]"
									>
										#{tag}
									</span>
								))}
							</div>
						) : null}

						{selectedNode.type !== "tag" ? (
							<div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--inno-border)] pt-2.5">
								<span className="text-xs text-[var(--inno-text-subtle)]">
									{t("notebook.graph.doubleClickHint", "双击节点也可打开")}
								</span>
								<Button
									variant="primary"
									size="xs"
									shape="pill"
									className="shrink-0"
									onClick={() => void useNotebookStore.getState().selectPage(selectedNode.id)}
								>
									{t("notebook.inspector.openPage")}
								</Button>
							</div>
						) : null}
					</div>
				) : null}
			</div>

			{state.isLoading ? (
				<div className="absolute inset-0 z-30 flex items-center justify-center bg-[color-mix(in_srgb,var(--inno-chat-bg)_55%,transparent)] text-sm text-[var(--inno-text-muted)]">
					<WorkingLogo className="mr-2" />
					{t("common.loading")}
				</div>
			) : null}
			{!state.isLoading && state.nodes.length === 0 ? (
				<div className="absolute inset-0 z-10 flex items-center justify-center text-sm text-[var(--inno-text-muted)]">
					{t("notebook.graph.empty")}
				</div>
			) : null}
		</div>
	);
}
