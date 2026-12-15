import { EventEmitter } from "./event-emitter.js";
import { createWebLogger } from "../utils/logger.js";

const notebookLogger = createWebLogger("notebook");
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
	WikiPageType,
	WikiGraphNode,
	WikiGraphEdge,
	WikiGraphCommunities,
	WikiReview,
} from "../types/wiki.js";

export type NotebookView = "graph" | "page" | "reviews";

interface NotebookStoreEvents {
	change: void;
}

const STALE_MS = 30_000;

function graphSignature(nodes: WikiGraphNode[], edges: WikiGraphEdge[], communities: WikiGraphCommunities | null): string {
	// Fast structural fingerprint to avoid replacing array references when
	// re-fetching identical graph data (which would otherwise destroy and
	// rebuild Cytoscape and re-run the force simulation).
	return JSON.stringify([
		nodes.length,
		edges.length,
		communities?.count ?? 0,
		communities?.modularity ?? 0,
		nodes.map((n) => `${n.id}|${n.title}|${n.type}|${n.community ?? 0}|${n.tags.join(",")}`),
		edges.map((e) => `${e.source}>${e.target}:${e.type}:${e.weight ?? 1}`),
	]);
}

class NotebookStoreImpl extends EventEmitter<NotebookStoreEvents> {
	pages: WikiPageSummary[] = [];
	nodes: WikiGraphNode[] = [];
	edges: WikiGraphEdge[] = [];
	communities: WikiGraphCommunities | null = null;
	reviews: WikiReview[] = [];
	currentPage: { path: string; content: string } | null = null;
	isLoadingPages = false;
	hasLoadedPages = false;
	isLoadingGraph = false;
	hasLoadedGraph = false;
	isLoadingPage = false;
	isSavingPage = false;
	pageError: string | null = null;
	private pagesLoadPromise: Promise<void> | null = null;
	private graphLoadPromise: Promise<void> | null = null;
	private lastLoadedAt = 0;
	private lastGraphSignature = "";
	private pageRequestSeq = 0;
	isEditing = false;
	isDeletingPage = false;
	editBuffer = "";
	filterType: WikiPageType | "all" = "all";
	searchQuery = "";
	selectedNodeId: string | null = null;
	view: NotebookView = "page";

	// Memoized caches so useStoreSnapshot's Object.is shallow comparison
	// does not treat every store emit as a brand-new array/Set reference.
	private filteredPagesCache: {
		pages: WikiPageSummary[];
		filterType: WikiPageType | "all";
		searchQuery: string;
		value: WikiPageSummary[];
	} | null = null;

	private highlightSetCache: {
		nodes: WikiGraphNode[];
		searchQuery: string;
		value: Set<string>;
	} | null = null;

	get hasUnsavedChanges(): boolean {
		return this.isEditing && this.currentPage !== null && this.editBuffer !== this.currentPage.content;
	}

	get filteredPages(): WikiPageSummary[] {
		if (
			this.filteredPagesCache
			&& this.filteredPagesCache.pages === this.pages
			&& this.filteredPagesCache.filterType === this.filterType
			&& this.filteredPagesCache.searchQuery === this.searchQuery
		) {
			return this.filteredPagesCache.value;
		}
		let result = this.pages;
		if (this.filterType !== "all") {
			result = result.filter((p) => {
				const type = p.frontmatter?.type;
				return this.filterType === "source"
					? type === "source" || type === "source-summary"
					: type === this.filterType;
			});
		}
		if (this.searchQuery) {
			const q = this.searchQuery.toLowerCase();
			result = result.filter(
				(p) =>
					(p.frontmatter?.title ?? "").toLowerCase().includes(q) ||
					(p.frontmatter?.tags ?? []).some((t) => t.toLowerCase().includes(q)) ||
					p.bodyPreview.toLowerCase().includes(q),
			);
		}
		this.filteredPagesCache = {
			pages: this.pages,
			filterType: this.filterType,
			searchQuery: this.searchQuery,
			value: result,
		};
		return result;
	}

	get highlightSet(): Set<string> {
		if (
			this.highlightSetCache
			&& this.highlightSetCache.nodes === this.nodes
			&& this.highlightSetCache.searchQuery === this.searchQuery
		) {
			return this.highlightSetCache.value;
		}
		let value: Set<string>;
		if (!this.searchQuery) {
			value = new Set();
		} else {
			const q = this.searchQuery.toLowerCase();
			value = new Set(
				this.nodes
					.filter(
						(n) =>
							n.title.toLowerCase().includes(q) ||
							n.tags.some((t) => t.toLowerCase().includes(q)),
					)
					.map((n) => n.id),
			);
		}
		this.highlightSetCache = {
			nodes: this.nodes,
			searchQuery: this.searchQuery,
			value,
		};
		return value;
	}

	async loadAll(options: { force?: boolean } = {}): Promise<void> {
		const now = Date.now();
		if (
			!options.force
			&& this.hasLoadedPages
			&& this.hasLoadedGraph
			&& now - this.lastLoadedAt < STALE_MS
		) {
			return;
		}
		this.lastLoadedAt = now;
		await Promise.all([this.loadPages(), this.loadGraph(), this.loadReviews()]);
	}

	async loadPages(): Promise<void> {
		if (this.pagesLoadPromise) return this.pagesLoadPromise;
		if (!this.hasLoadedPages) {
			this.isLoadingPages = true;
			this.emit("change", undefined);
		}
		this.pagesLoadPromise = (async () => {
			try {
				this.pages = await listWikiPages();
				this.hasLoadedPages = true;
				// Avoid landing on a blank empty state when entering Notebook for the first time.
				if (!this.currentPage && !this.isLoadingPage && this.pages.length > 0 && this.view === "page") {
					void this.selectPage(this.pages[0].path, { switchView: false });
				}
			} catch {
				if (!this.hasLoadedPages) this.pages = [];
			} finally {
				this.isLoadingPages = false;
				this.pagesLoadPromise = null;
				this.emit("change", undefined);
			}
		})();
		return this.pagesLoadPromise;
	}

	async loadGraph(): Promise<void> {
		if (this.graphLoadPromise) return this.graphLoadPromise;
		if (!this.hasLoadedGraph) {
			this.isLoadingGraph = true;
			this.emit("change", undefined);
		}
		this.graphLoadPromise = (async () => {
			try {
				const data = await getWikiGraph();
				const nextCommunities = data.communities ?? null;
				const nextSig = graphSignature(data.nodes, data.edges, nextCommunities);
				if (!this.hasLoadedGraph || nextSig !== this.lastGraphSignature) {
					this.nodes = data.nodes;
					this.edges = data.edges;
					this.communities = nextCommunities;
					this.lastGraphSignature = nextSig;
				}
				this.hasLoadedGraph = true;
			} catch {
				if (!this.hasLoadedGraph) {
					this.nodes = [];
					this.edges = [];
					this.communities = null;
					this.lastGraphSignature = "";
				}
			} finally {
				this.isLoadingGraph = false;
				this.graphLoadPromise = null;
				this.emit("change", undefined);
			}
		})();
		return this.graphLoadPromise;
	}

	async loadReviews(): Promise<void> {
		try {
			this.reviews = await listWikiReviews();
		} catch {
			this.reviews = [];
		}
		this.emit("change", undefined);
	}

	async selectPage(path: string, options: { switchView?: boolean } = {}): Promise<void> {
		const seq = ++this.pageRequestSeq;
		this.isLoadingPage = true;
		this.pageError = null;
		this.isEditing = false;
		this.selectedNodeId = path;
		if (options.switchView !== false) {
			this.view = "page";
		}
		this.emit("change", undefined);
		try {
			const detail = await getWikiPage(path);
			if (seq !== this.pageRequestSeq) return;
			this.currentPage = detail;
			this.editBuffer = detail.content;
			this.pageError = null;
		} catch (err) {
			if (seq !== this.pageRequestSeq) return;
			this.currentPage = null;
			this.pageError = err instanceof Error ? err.message : String(err);
		} finally {
			if (seq === this.pageRequestSeq) {
				this.isLoadingPage = false;
				this.emit("change", undefined);
			}
		}
	}

	selectNode(id: string | null) {
		this.selectedNodeId = id;
		this.emit("change", undefined);
	}

	setView(view: NotebookView) {
		if (this.view === view) return;
		this.view = view;
		this.emit("change", undefined);
	}

	startEditing() {
		if (this.currentPage) {
			this.isEditing = true;
			this.pageError = null;
			this.editBuffer = this.currentPage.content;
			this.emit("change", undefined);
		}
	}

	updateEditBuffer(content: string) {
		this.editBuffer = content;
		this.emit("change", undefined);
	}

	cancelEditing() {
		this.isEditing = false;
		this.pageError = null;
		if (this.currentPage) {
			this.editBuffer = this.currentPage.content;
		}
		this.emit("change", undefined);
	}

	async savePage(): Promise<boolean> {
		if (!this.currentPage || this.isSavingPage) return false;
		this.isSavingPage = true;
		this.pageError = null;
		this.emit("change", undefined);
		try {
			await updateWikiPage(this.currentPage.path, this.editBuffer);
			this.currentPage = { ...this.currentPage, content: this.editBuffer };
			this.isEditing = false;
			await Promise.all([this.loadPages(), this.loadGraph()]);
			return true;
		} catch (err) {
			notebookLogger.error("Failed to save wiki page", err);
			this.pageError = err instanceof Error ? err.message : String(err);
			return false;
		} finally {
			this.isSavingPage = false;
			this.emit("change", undefined);
		}
	}

	async deletePage(path: string): Promise<void> {
		this.isDeletingPage = true;
		this.emit("change", undefined);
		try {
			await deleteWikiPage(path);
			if (this.currentPage?.path === path) {
				this.currentPage = null;
				this.isEditing = false;
				this.pageError = null;
			}
			if (this.selectedNodeId === path) {
				this.selectedNodeId = null;
			}
			await Promise.all([this.loadPages(), this.loadGraph()]);
		} catch (err) {
			notebookLogger.error("Failed to delete wiki page", err);
			throw err;
		} finally {
			this.isDeletingPage = false;
			this.emit("change", undefined);
		}
	}

	setFilterType(type: WikiPageType | "all") {
		if (this.filterType === type) return;
		this.filterType = type;
		this.emit("change", undefined);
	}

	setSearchQuery(query: string) {
		if (this.searchQuery === query) return;
		this.searchQuery = query;
		this.emit("change", undefined);
	}
}

export const notebookStore = new NotebookStoreImpl();
