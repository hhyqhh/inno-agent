import { create } from "zustand";
import { createWebLogger } from "../utils/logger.js";
import {
	listWikiPages,
	getWikiPage,
	updateWikiPage,
	deleteWikiPage,
	getWikiGraph,
	listWikiReviews,
} from "../api/wiki.js";
import type {
	WikiPageSummary,
	WikiPageDetail,
	WikiPageType,
	WikiGraphNode,
	WikiGraphEdge,
	WikiGraphCommunities,
	WikiReview,
} from "../types/wiki.js";

const notebookLogger = createWebLogger("notebook");

export type NotebookView = "graph" | "page" | "reviews";

const STALE_MS = 30_000;

// Keep the canvas and its viewport on metadata-only refreshes. Comparing the
// fields directly also preserves tag boundaries and changes in node degree.
function sameGraphNodes(previous: WikiGraphNode[], next: WikiGraphNode[]): boolean {
	return previous.length === next.length && previous.every((node, index) => {
		const other = next[index];
		return node.id === other.id && node.title === other.title && node.type === other.type
			&& node.degree === other.degree && node.community === other.community
			&& node.tags.length === other.tags.length && node.tags.every((tag, i) => tag === other.tags[i]);
	});
}

function sameGraphEdges(previous: WikiGraphEdge[], next: WikiGraphEdge[]): boolean {
	return previous.length === next.length && previous.every((edge, index) => {
		const other = next[index];
		return edge.source === other.source && edge.target === other.target
			&& edge.type === other.type && edge.weight === other.weight;
	});
}

export interface NotebookState {
	pages: WikiPageSummary[];
	nodes: WikiGraphNode[];
	edges: WikiGraphEdge[];
	communities: WikiGraphCommunities | null;
	reviews: WikiReview[];
	currentPage: WikiPageDetail | null;
	isLoadingPages: boolean;
	hasLoadedPages: boolean;
	isLoadingGraph: boolean;
	hasLoadedGraph: boolean;
	isLoadingPage: boolean;
	isSavingPage: boolean;
	pageError: string | null;
	isEditing: boolean;
	isDeletingPage: boolean;
	editBuffer: string;
	filterType: WikiPageType | "all";
	searchQuery: string;
	selectedNodeId: string | null;
	view: NotebookView;

	hasUnsavedChanges: () => boolean;
	loadAll: (options?: { force?: boolean }) => Promise<void>;
	loadPages: () => Promise<void>;
	loadGraph: () => Promise<void>;
	loadReviews: () => Promise<void>;
	selectPage: (path: string, options?: { switchView?: boolean }) => Promise<void>;
	selectNode: (id: string | null) => void;
	setView: (view: NotebookView) => void;
	startEditing: () => void;
	updateEditBuffer: (content: string) => void;
	cancelEditing: () => void;
	savePage: () => Promise<boolean>;
	deletePage: (path: string) => Promise<void>;
	setFilterType: (type: WikiPageType | "all") => void;
	setSearchQuery: (query: string) => void;
}

export function hasNotebookUnsavedChanges(
	state: Pick<NotebookState, "isEditing" | "currentPage" | "editBuffer">,
): boolean {
	return state.isEditing && state.currentPage !== null && state.editBuffer !== state.currentPage.content;
}

export function filterNotebookPages(
	pages: WikiPageSummary[],
	filterType: WikiPageType | "all",
	searchQuery: string,
): WikiPageSummary[] {
	let result = pages;
	if (filterType !== "all") {
		result = result.filter((p) => {
			const type = p.frontmatter?.type;
			return filterType === "source"
				? type === "source" || type === "source-summary"
				: type === filterType;
		});
	}
	if (searchQuery) {
		const q = searchQuery.toLowerCase();
		result = result.filter(
			(p) =>
				(p.frontmatter?.title ?? "").toLowerCase().includes(q) ||
				(p.frontmatter?.tags ?? []).some((t) => t.toLowerCase().includes(q)) ||
				p.bodyPreview.toLowerCase().includes(q),
		);
	}
	return result;
}

export function computeNotebookHighlightSet(nodes: WikiGraphNode[], searchQuery: string): Set<string> {
	if (!searchQuery) return new Set();
	const q = searchQuery.toLowerCase();
	return new Set(
		nodes
			.filter(
				(n) =>
					n.title.toLowerCase().includes(q) ||
					n.tags.some((t) => t.toLowerCase().includes(q)),
			)
			.map((n) => n.id),
	);
}

function createNotebookStore() {
	let pagesLoadPromise: Promise<void> | null = null;
	let graphLoadPromise: Promise<void> | null = null;
	let lastLoadedAt = 0;
	let pageRequestSeq = 0;

	return create<NotebookState>()((set, get) => ({
		pages: [],
		nodes: [],
		edges: [],
		communities: null,
		reviews: [],
		currentPage: null,
		isLoadingPages: false,
		hasLoadedPages: false,
		isLoadingGraph: false,
		hasLoadedGraph: false,
		isLoadingPage: false,
		isSavingPage: false,
		pageError: null,
		isEditing: false,
		isDeletingPage: false,
		editBuffer: "",
		filterType: "all",
		searchQuery: "",
		selectedNodeId: null,
		view: "page",

		hasUnsavedChanges() {
			return hasNotebookUnsavedChanges(get());
		},

		async loadAll(options: { force?: boolean } = {}): Promise<void> {
			const now = Date.now();
			const state = get();
			if (
				!options.force
				&& state.hasLoadedPages
				&& state.hasLoadedGraph
				&& now - lastLoadedAt < STALE_MS
			) {
				return;
			}
			lastLoadedAt = now;
			await Promise.all([get().loadPages(), get().loadGraph(), get().loadReviews()]);
		},

		async loadPages(): Promise<void> {
			if (pagesLoadPromise) return pagesLoadPromise;
			if (!get().hasLoadedPages) {
				set({ isLoadingPages: true });
			}
			pagesLoadPromise = (async () => {
				try {
					const pages = await listWikiPages();
					set({ pages, hasLoadedPages: true });
					// Avoid landing on a blank empty state when entering Notebook for the first time.
					const state = get();
					if (!state.currentPage && !state.isLoadingPage && pages.length > 0 && state.view === "page") {
						void state.selectPage(pages[0].path, { switchView: false });
					}
				} catch {
					if (!get().hasLoadedPages) set({ pages: [] });
				} finally {
					pagesLoadPromise = null;
					set({ isLoadingPages: false });
				}
			})();
			return pagesLoadPromise;
		},

		async loadGraph(): Promise<void> {
			if (graphLoadPromise) return graphLoadPromise;
			if (!get().hasLoadedGraph) {
				set({ isLoadingGraph: true });
			}
			graphLoadPromise = (async () => {
				try {
					const data = await getWikiGraph();
					set((previous) => ({
						nodes: sameGraphNodes(previous.nodes, data.nodes) ? previous.nodes : data.nodes,
						edges: sameGraphEdges(previous.edges, data.edges) ? previous.edges : data.edges,
						communities: data.communities ?? null,
						hasLoadedGraph: true,
					}));
				} catch {
					if (!get().hasLoadedGraph) set({ nodes: [], edges: [], communities: null });
				} finally {
					graphLoadPromise = null;
					set({ isLoadingGraph: false });
				}
			})();
			return graphLoadPromise;
		},

		async loadReviews(): Promise<void> {
			try {
				const reviews = await listWikiReviews();
				set({ reviews });
			} catch {
				set({ reviews: [] });
			}
		},

		async selectPage(path: string, options: { switchView?: boolean } = {}): Promise<void> {
			const seq = ++pageRequestSeq;
			set((state) => ({
				isLoadingPage: true,
				pageError: null,
				isEditing: false,
				selectedNodeId: path,
				view: options.switchView !== false ? "page" : state.view,
			}));
			try {
				const detail = await getWikiPage(path);
				if (seq !== pageRequestSeq) return;
				set({ currentPage: detail, editBuffer: detail.content, pageError: null });
			} catch (err) {
				if (seq !== pageRequestSeq) return;
				set({ currentPage: null, pageError: err instanceof Error ? err.message : String(err) });
			} finally {
				if (seq === pageRequestSeq) {
					set({ isLoadingPage: false });
				}
			}
		},

		selectNode(id: string | null) {
			set({ selectedNodeId: id });
		},

		setView(view: NotebookView) {
			if (get().view === view) return;
			set({ view });
		},

		startEditing() {
			const currentPage = get().currentPage;
			if (!currentPage) return;
			set({ isEditing: true, pageError: null, editBuffer: currentPage.content });
		},

		updateEditBuffer(content: string) {
			set({ editBuffer: content });
		},

		cancelEditing() {
			const currentPage = get().currentPage;
			set({
				isEditing: false,
				pageError: null,
				...(currentPage ? { editBuffer: currentPage.content } : {}),
			});
		},

		async savePage(): Promise<boolean> {
			const { currentPage, isSavingPage, editBuffer } = get();
			if (!currentPage || isSavingPage) return false;
			set({ isSavingPage: true, pageError: null });
			try {
				const saved = await updateWikiPage(currentPage.path, editBuffer, currentPage.contentHash);
				set((state) => (
					state.currentPage === currentPage
						? {
							currentPage: { ...currentPage, content: editBuffer, contentHash: saved.contentHash },
							isEditing: state.isEditing && state.editBuffer !== editBuffer,
						}
						: {}
				));
				await Promise.all([get().loadPages(), get().loadGraph()]);
				return true;
			} catch (err) {
				notebookLogger.error("Failed to save wiki page", err);
				if (get().currentPage === currentPage) {
					set({ pageError: err instanceof Error ? err.message : String(err) });
				}
				return false;
			} finally {
				set({ isSavingPage: false });
			}
		},

		async deletePage(path: string): Promise<void> {
			set({ isDeletingPage: true });
			try {
				await deleteWikiPage(path);
				set((state) => ({
					...(state.currentPage?.path === path
						? { currentPage: null, isEditing: false, pageError: null }
						: {}),
					...(state.selectedNodeId === path ? { selectedNodeId: null } : {}),
				}));
				await Promise.all([get().loadPages(), get().loadGraph()]);
			} catch (err) {
				notebookLogger.error("Failed to delete wiki page", err);
				throw err;
			} finally {
				set({ isDeletingPage: false });
			}
		},

		setFilterType(type: WikiPageType | "all") {
			if (get().filterType === type) return;
			set({ filterType: type });
		},

		setSearchQuery(query: string) {
			if (get().searchQuery === query) return;
			set({ searchQuery: query });
		},
	}));
}

export const useNotebookStore = createNotebookStore();
