const MAX_INLINE_ASSET_BYTES = 512 * 1024;
const MAX_TOTAL_INLINE_BYTES = 2 * 1024 * 1024;

export function isRelativeAssetUrl(url: string): boolean {
	const trimmed = url.trim();
	if (!trimmed) return false;
	if (/^[a-z][a-z\d+.-]*:/i.test(trimmed)) return false;
	if (trimmed.startsWith("//") || trimmed.startsWith("/") || trimmed.startsWith("?") || trimmed.startsWith("#")) {
		return false;
	}
	return true;
}

export function splitAssetRef(ref: string): { path: string; hash: string } {
	const hashIndex = ref.indexOf("#");
	const hash = hashIndex >= 0 ? ref.slice(hashIndex) : "";
	const withoutHash = hashIndex >= 0 ? ref.slice(0, hashIndex) : ref;
	const queryIndex = withoutHash.indexOf("?");
	const path = (queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash).trim();
	return { path, hash };
}

export function resolveRelativeAssetPath(htmlFilePath: string, relativeRef: string): string {
	const normalizedFilePath = htmlFilePath.replaceAll("\\", "/");
	const normalizedRef = relativeRef.replaceAll("\\", "/");
	const htmlDir = normalizedFilePath.includes("/") ? normalizedFilePath.split("/").slice(0, -1).join("/") : "";
	const segs = htmlDir ? htmlDir.split("/").filter(Boolean) : [];
	for (const seg of normalizedRef.split("/")) {
		if (seg === "." || seg === "") continue;
		if (seg === "..") {
			segs.pop();
			continue;
		}
		segs.push(seg);
	}
	return segs.join("/");
}

export interface InlineHtmlAssetsOptions {
	html: string;
	filePath: string;
	loadText: (resolvedPath: string) => Promise<string | null>;
	transformCss?: (css: string, resolvedPath: string) => string;
	maxAssetBytes?: number;
	maxTotalBytes?: number;
}

async function fetchUniqueAssets(
	uniquePaths: Set<string>,
	loadText: (resolvedPath: string) => Promise<string | null>,
	maxAssetBytes: number,
): Promise<Map<string, string | null>> {
	const entries = await Promise.all(
		Array.from(uniquePaths).map(async (resolvedPath) => {
			try {
				const content = await loadText(resolvedPath);
				if (content && content.length > 0 && content.length <= maxAssetBytes) {
					return [resolvedPath, content] as const;
				}
			} catch {
				/* Skip unreadable relative assets cleanly. */
			}
			return [resolvedPath, null] as const;
		}),
	);
	return new Map<string, string | null>(entries);
}

const LINK_TAG_RE = /<link\b[^>]*>/gi;
const SCRIPT_TAG_RE = /<script\b([^>]*)><\/script>/gi;
const REL_ATTR_RE = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const HREF_ATTR_RE = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const SRC_ATTR_RE = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

/**
 * Fallback inliner used only in headless Node runtimes where `DOMParser` is
 * unavailable (e.g. Node unit tests). Shares the exact same path validation,
 * deduplicated fetching, per-file/total byte budgets, and closing-tag escaping.
 */
async function inlineHtmlAssetsWithoutDom(options: InlineHtmlAssetsOptions): Promise<string> {
	const {
		html,
		filePath,
		loadText,
		transformCss,
		maxAssetBytes = MAX_INLINE_ASSET_BYTES,
		maxTotalBytes = MAX_TOTAL_INLINE_BYTES,
	} = options;

	interface PendingReplacement {
		kind: "css" | "js";
		start: number;
		end: number;
		path: string;
		attrsWithoutSrc?: string;
	}

	const replacements: PendingReplacement[] = [];
	const uniquePaths = new Set<string>();

	for (const match of html.matchAll(LINK_TAG_RE)) {
		const tag = match[0];
		const relMatch = tag.match(REL_ATTR_RE);
		const rel = (relMatch?.[1] ?? relMatch?.[2] ?? relMatch?.[3] ?? "").toLowerCase();
		if (!/\bstylesheet\b/.test(rel)) continue;
		const hrefMatch = tag.match(HREF_ATTR_RE);
		const href = hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? "";
		if (!isRelativeAssetUrl(href)) continue;
		const { path } = splitAssetRef(href);
		if (!path) continue;
		const resolved = resolveRelativeAssetPath(filePath, path);
		if (!/\.css$/i.test(resolved)) continue;
		const start = match.index ?? 0;
		replacements.push({ kind: "css", start, end: start + tag.length, path: resolved });
		uniquePaths.add(resolved);
	}

	for (const match of html.matchAll(SCRIPT_TAG_RE)) {
		const tag = match[0];
		const rawAttrs = match[1] ?? "";
		const srcMatch = rawAttrs.match(SRC_ATTR_RE);
		const src = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? "";
		if (!isRelativeAssetUrl(src)) continue;
		const { path } = splitAssetRef(src);
		if (!path) continue;
		const resolved = resolveRelativeAssetPath(filePath, path);
		if (!/\.(?:js|mjs)$/i.test(resolved)) continue;
		const attrsWithoutSrc = rawAttrs.replace(SRC_ATTR_RE, "").replace(/\s+/g, " ").trim();
		const start = match.index ?? 0;
		replacements.push({ kind: "js", start, end: start + tag.length, path: resolved, attrsWithoutSrc });
		uniquePaths.add(resolved);
	}

	if (replacements.length === 0) return html;
	replacements.sort((a, b) => a.start - b.start);

	const contentMap = await fetchUniqueAssets(uniquePaths, loadText, maxAssetBytes);
	let totalInlinedBytes = 0;
	let cursor = 0;
	let out = "";
	let replacedAny = false;

	for (const item of replacements) {
		if (item.start < cursor) continue;
		const raw = contentMap.get(item.path);
		if (!raw || totalInlinedBytes + raw.length > maxTotalBytes) continue;
		totalInlinedBytes += raw.length;
		out += html.slice(cursor, item.start);
		if (item.kind === "css") {
			const css = (transformCss ? transformCss(raw, item.path) : raw).replace(/<\/style/gi, "<\\/style");
			out += `<style>${css}</style>`;
		} else {
			const attrs = item.attrsWithoutSrc ? ` ${item.attrsWithoutSrc}` : "";
			out += `<script${attrs}>${raw.replace(/<\/script/gi, "<\\/script")}</script>`;
		}
		cursor = item.end;
		replacedAny = true;
	}

	return replacedAny ? `${out}${html.slice(cursor)}` : html;
}

/**
 * Shared DOMParser-backed inliner for relative `<link rel="stylesheet">` and
 * `<script src>` references in sandboxed HTML previews. Deduplicates fetches,
 * enforces per-file and total byte caps, and replaces exact DOM nodes instead
 * of performing brittle global string replacements.
 */
export async function inlineHtmlAssets(options: InlineHtmlAssetsOptions): Promise<string> {
	const {
		html,
		filePath,
		loadText,
		transformCss,
		maxAssetBytes = MAX_INLINE_ASSET_BYTES,
		maxTotalBytes = MAX_TOTAL_INLINE_BYTES,
	} = options;
	if (!html) return html;
	if (typeof DOMParser === "undefined") {
		return inlineHtmlAssetsWithoutDom(options);
	}

	const isFullDoc = /<!doctype|<html\b|<head\b|<body\b/i.test(html);
	const parser = new DOMParser();
	const doc = parser.parseFromString(html, "text/html");

	type PendingNode =
		| { kind: "css"; el: Element; path: string }
		| { kind: "js"; el: Element; path: string };

	const pending: PendingNode[] = [];
	const uniquePaths = new Set<string>();

	for (const link of Array.from(doc.querySelectorAll("link[href]"))) {
		const rel = (link.getAttribute("rel") ?? "").toLowerCase();
		if (!/\bstylesheet\b/.test(rel)) continue;
		const href = link.getAttribute("href") ?? "";
		if (!isRelativeAssetUrl(href)) continue;
		const { path } = splitAssetRef(href);
		if (!path) continue;
		const resolved = resolveRelativeAssetPath(filePath, path);
		if (!/\.css$/i.test(resolved)) continue;
		pending.push({ kind: "css", el: link, path: resolved });
		uniquePaths.add(resolved);
	}

	for (const script of Array.from(doc.querySelectorAll("script[src]"))) {
		const src = script.getAttribute("src") ?? "";
		if (!isRelativeAssetUrl(src)) continue;
		const { path } = splitAssetRef(src);
		if (!path) continue;
		const resolved = resolveRelativeAssetPath(filePath, path);
		if (!/\.(?:js|mjs)$/i.test(resolved)) continue;
		pending.push({ kind: "js", el: script, path: resolved });
		uniquePaths.add(resolved);
	}

	if (pending.length === 0) return html;

	const contentMap = await fetchUniqueAssets(uniquePaths, loadText, maxAssetBytes);

	let totalInlinedBytes = 0;
	let replacedAny = false;
	for (const item of pending) {
		const raw = contentMap.get(item.path);
		if (!raw) continue;
		if (totalInlinedBytes + raw.length > maxTotalBytes) continue;
		totalInlinedBytes += raw.length;
		if (item.kind === "css") {
			const css = (transformCss ? transformCss(raw, item.path) : raw).replace(/<\/style/gi, "<\\/style");
			const styleEl = doc.createElement("style");
			styleEl.textContent = css;
			item.el.replaceWith(styleEl);
			replacedAny = true;
		} else {
			const scriptEl = doc.createElement("script");
			for (const attr of Array.from(item.el.attributes)) {
				if (attr.name.toLowerCase() === "src") continue;
				scriptEl.setAttribute(attr.name, attr.value);
			}
			scriptEl.textContent = raw.replace(/<\/script/gi, "<\\/script");
			item.el.replaceWith(scriptEl);
			replacedAny = true;
		}
	}

	if (!replacedAny) return html;
	if (isFullDoc) {
		const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>\n` : "";
		return `${doctype}${doc.documentElement.outerHTML}`;
	}
	return `${doc.head.innerHTML}${doc.body.innerHTML}`;
}
