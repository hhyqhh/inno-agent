import type { WikiPageSummary, WikiPageType, WikiReview } from "../../types/wiki.js";

const base = import.meta.env?.BASE_URL || "/";
const prefix = base.endsWith("/") ? base : `${base}/`;
const REVIEW_ICON_DIR = `${prefix}review-icons`;

export type ReviewType = WikiReview["type"];
export type ReviewFilter = "all" | ReviewType;
export type ReviewSortOrder = "newest" | "oldest";

export const REVIEW_FILTER_KEYS: readonly ReviewFilter[] = [
	"all",
	"contradiction",
	"duplicate",
	"missing-page",
	"suggestion",
	"confirm",
];

/** Bundled gradient SVG badge paths under `public/review-icons/` keyed by review type. */
export const REVIEW_TYPE_ICONS: Record<ReviewType, string> = {
	contradiction: `${REVIEW_ICON_DIR}/contradiction.svg`,
	duplicate: `${REVIEW_ICON_DIR}/duplicate.svg`,
	"missing-page": `${REVIEW_ICON_DIR}/missing-page.svg`,
	suggestion: `${REVIEW_ICON_DIR}/suggestion.svg`,
	confirm: `${REVIEW_ICON_DIR}/confirm.svg`,
};

/** Semantic CSS variable color per review type (WCAG AA across light & dark themes). */
export const REVIEW_TYPE_ACCENT: Record<ReviewType, { dot: string; labelClass: string }> = {
	contradiction: {
		dot: "var(--inno-danger)",
		labelClass: "text-[var(--inno-danger)]",
	},
	duplicate: {
		dot: "var(--inno-warning)",
		labelClass: "text-[var(--inno-warning)]",
	},
	"missing-page": {
		dot: "var(--inno-accent)",
		labelClass: "text-[var(--inno-accent)]",
	},
	suggestion: {
		dot: "var(--inno-success)",
		labelClass: "text-[var(--inno-success)]",
	},
	confirm: {
		dot: "var(--inno-private-skill-fg)",
		labelClass: "text-[var(--inno-private-skill-fg)]",
	},
};

export const OPTION_LABEL_KEYS: Readonly<Record<string, string>> = {
	"create page": "notebook.reviews.options.createPage",
	skip: "notebook.reviews.options.skip",
	merge: "notebook.reviews.options.merge",
	keep: "notebook.reviews.options.keep",
	update: "notebook.reviews.options.update",
	ignore: "notebook.reviews.options.ignore",
	approve: "notebook.reviews.options.approve",
	dismiss: "notebook.reviews.options.dismiss",
};

export function getOptionLabelKey(label: string): string | undefined {
	return OPTION_LABEL_KEYS[label.trim().toLowerCase()];
}

/**
 * Strip directory prefixes, leading ISO date stamps (`YYYY-MM-DD-`), and trailing
 * short content hashes (`-a1b2c3` before `.md`) so source attribution reads cleanly.
 */
export function formatReviewSourceName(sourcePath: string): string {
	const fileName = sourcePath.split("/").pop() || sourcePath;
	const cleaned = fileName
		.replace(/^\d{4}-\d{2}-\d{2}-/, "")
		.replace(/-[a-f0-9]{6,8}(?=\.[^.]+$)/i, "");
	return cleaned || fileName;
}

export interface ResolvedReviewPage {
	path: string;
	title: string;
	type: WikiPageType | undefined;
	indexed: boolean;
}

const FOLDER_TO_WIKI_TYPE: Readonly<Record<string, WikiPageType>> = {
	sources: "source",
	entities: "entity",
	concepts: "concept",
	queries: "query",
	comparisons: "comparison",
	syntheses: "synthesis",
	analysis: "analysis",
};

/** Resolve a review's referenced wiki path to its human title & category using loaded summaries. */
export function resolveReviewPage(
	path: string,
	pagesByPath: ReadonlyMap<string, WikiPageSummary>,
): ResolvedReviewPage {
	const summary = pagesByPath.get(path);
	if (summary) {
		return {
			path,
			title: summary.frontmatter?.title?.trim() || formatReviewSourceName(path).replace(/\.md$/i, ""),
			type: summary.frontmatter?.type,
			indexed: true,
		};
	}
	const segments = path.split("/");
	const folder = segments.length >= 2 ? segments[segments.length - 2].toLowerCase() : "";
	const fallbackTitle = formatReviewSourceName(path).replace(/\.md$/i, "");
	return {
		path,
		title: fallbackTitle,
		type: FOLDER_TO_WIKI_TYPE[folder],
		indexed: false,
	};
}

/**
 * Stable sort by `createdAt` (descending for newest, ascending for oldest).
 * When timestamps tie or are missing, falls back cleanly to original index order
 * (reversed for oldest) so toggling sort always produces a visible, deterministic order.
 */
export function sortReviews(reviews: readonly WikiReview[], order: ReviewSortOrder): WikiReview[] {
	const indexed = reviews.map((review, index) => ({
		review,
		index,
		ts: review.createdAt ? Date.parse(review.createdAt) : Number.NaN,
	}));
	indexed.sort((a, b) => {
		const aValid = !Number.isNaN(a.ts);
		const bValid = !Number.isNaN(b.ts);
		if (aValid && bValid && a.ts !== b.ts) {
			return order === "newest" ? b.ts - a.ts : a.ts - b.ts;
		}
		return order === "newest" ? a.index - b.index : b.index - a.index;
	});
	return indexed.map((entry) => entry.review);
}

/** Search across title, description, source path, related page paths/titles, and keywords. */
export function matchesReviewQuery(
	review: WikiReview,
	normalizedQuery: string,
	pagesByPath: ReadonlyMap<string, WikiPageSummary>,
): boolean {
	if (!normalizedQuery) return true;
	if (review.title.toLowerCase().includes(normalizedQuery)) return true;
	if (review.description.toLowerCase().includes(normalizedQuery)) return true;
	if (review.sourcePath.toLowerCase().includes(normalizedQuery)) return true;
	if (review.search?.some((term) => term.toLowerCase().includes(normalizedQuery))) return true;
	if (
		review.pages?.some((path) => {
			if (path.toLowerCase().includes(normalizedQuery)) return true;
			const title = pagesByPath.get(path)?.frontmatter?.title;
			return Boolean(title && title.toLowerCase().includes(normalizedQuery));
		})
	) {
		return true;
	}
	return false;
}

/** Filter indexed wiki pages matching a review keyword (title, tags, body preview, or co-linked reviews). */
export function findPagesForKeyword(
	keyword: string,
	allPages: readonly WikiPageSummary[],
	allReviews: readonly WikiReview[],
): WikiPageSummary[] {
	const q = keyword.trim().toLowerCase();
	if (!q) return [];
	const linkedPaths = new Set<string>();
	for (const review of allReviews) {
		if (review.search?.some((term) => term.trim().toLowerCase() === q)) {
			for (const path of review.pages ?? []) {
				linkedPaths.add(path);
			}
		}
	}
	return allPages.filter((page) => {
		if (linkedPaths.has(page.path)) return true;
		if ((page.frontmatter?.title ?? "").toLowerCase().includes(q)) return true;
		if ((page.frontmatter?.tags ?? []).some((tag) => tag.toLowerCase().includes(q))) return true;
		if (page.bodyPreview.toLowerCase().includes(q)) return true;
		return false;
	});
}
