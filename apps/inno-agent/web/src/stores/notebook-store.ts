import { EventEmitter } from "./event-emitter.js";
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
	private pagesLoadPromise: Promise<void> | null = null;
	private graphLoadPromise: Promise<void> | null = null;
	isEditing = false;
	isDeletingPage = false;
	editBuffer = "";
	filterType: WikiPageType | "all" = "all";
	searchQuery = "";
	selectedNodeId: string | null = null;
	view: NotebookView = "page";

	get filteredPages(): WikiPageSummary[] {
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
		return result;
	}

	get highlightSet(): Set<string> {
		if (!this.searchQuery) return new Set();
		const q = this.searchQuery.toLowerCase();
		return new Set(
			this.nodes
				.filter(
					(n) =>
						n.title.toLowerCase().includes(q) ||
						n.tags.some((t) => t.toLowerCase().includes(q)),
				)
				.map((n) => n.id),
		);
	}

	async loadAll(): Promise<void> {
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
				this.nodes = data.nodes;
				this.edges = data.edges;
				this.communities = data.communities ?? null;
				this.hasLoadedGraph = true;
			} catch {
				if (!this.hasLoadedGraph) {
					this.nodes = [];
					this.edges = [];
					this.communities = null;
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
		this.isLoadingPage = true;
		this.isEditing = false;
		this.selectedNodeId = path;
		if (options.switchView !== false) {
			this.view = "page";
		}
		this.emit("change", undefined);
		try {
			const detail = await getWikiPage(path);
			this.currentPage = detail;
			this.editBuffer = detail.content;
		} catch {
			this.currentPage = null;
		} finally {
			this.isLoadingPage = false;
			this.emit("change", undefined);
		}
	}

	selectNode(id: string | null) {
		this.selectedNodeId = id;
		this.emit("change", undefined);
	}

	setView(view: NotebookView) {
		this.view = view;
		this.emit("change", undefined);
	}

	startEditing() {
		if (this.currentPage) {
			this.isEditing = true;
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
		if (this.currentPage) {
			this.editBuffer = this.currentPage.content;
		}
		this.emit("change", undefined);
	}

	async savePage(): Promise<void> {
		if (!this.currentPage) return;
		this.isLoadingPage = true;
		this.emit("change", undefined);
		try {
			await updateWikiPage(this.currentPage.path, this.editBuffer);
			this.currentPage = { ...this.currentPage, content: this.editBuffer };
			this.isEditing = false;
			await Promise.all([this.loadPages(), this.loadGraph()]);
		} catch (err) {
			console.error("Failed to save wiki page:", err);
		} finally {
			this.isLoadingPage = false;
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
			}
			this.selectedNodeId = null;
			await Promise.all([this.loadPages(), this.loadGraph()]);
		} catch (err) {
			console.error("Failed to delete wiki page:", err);
			throw err;
		} finally {
			this.isDeletingPage = false;
			this.emit("change", undefined);
		}
	}

	setFilterType(type: WikiPageType | "all") {
		this.filterType = type;
		this.emit("change", undefined);
	}

	setSearchQuery(query: string) {
		this.searchQuery = query;
		this.emit("change", undefined);
	}
}

export const notebookStore = new NotebookStoreImpl();
