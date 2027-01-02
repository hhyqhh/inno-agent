import { memo, useEffect, useId, useMemo, useRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { createMathPlugin } from "@streamdown/math";
import remarkAlert from "remark-github-blockquote-alert";
import {
	defaultRehypePlugins,
	defaultRemarkPlugins,
	Streamdown,
	type Components,
	type PluginConfig,
	type StreamdownTranslations,
} from "streamdown";
import { ResilientCodeRenderer, SPECIAL_CODE_RENDERERS } from "./markdown/special-renderers.js";
import { EnhancedTable } from "./markdown/EnhancedTable.js";
import { createWebLogger } from "../utils/logger.js";
import { isReducedMotionPreferred } from "../utils/reduce-motion.js";

const runtimeLogger = createWebLogger("markdown-runtime");
import { EnhancedLink } from "./markdown/EnhancedLink.js";
import { STREAMDOWN_ICON_OVERRIDES } from "./markdown/shared.js";
import { cn } from "./ui/index.js";
import { useSettingsStore } from "../stores/settings-store.js";
import { useThemeStore } from "../stores/theme-store.js";
import { stabilizeOpenUiHeader } from "./markdown/openui/streaming-signal.js";
import { MarkdownStreamingContext } from "./markdown/streaming-context.js";

export interface MarkdownRuntimeProps {
	content: string;
	streaming?: boolean;
	/** Keep the streaming DOM shape (per-block wrappers) while skipping the
	 *  character animation; used for a turn that just finished rendering so
	 *  swapping to the settled bubble does not relayout the content. */
	animate?: boolean;
	compact?: boolean;
	plainCode?: boolean;
	className?: string;
	mermaidPlugin?: PluginConfig["mermaid"];
}

const BLOCKED_RAW_ELEMENTS = ["script", "iframe", "object", "embed", "form", "input", "button"];
const REMARK_PLUGINS = [...Object.values(defaultRemarkPlugins), remarkAlert];
// Match Streamdown's Shiki palette to Inno's active theme (light or dark)
// rather than OS prefers-color-scheme, avoiding unreadable dark-on-dark tokens
// when `:root[data-theme="dark"]` is active.
const SHIKI_LIGHT_THEMES: NonNullable<React.ComponentProps<typeof Streamdown>["shikiTheme"]> = ["github-light", "github-light"];
const SHIKI_DARK_THEMES: NonNullable<React.ComponentProps<typeof Streamdown>["shikiTheme"]> = ["github-dark", "github-dark"];

type SanitizeAttribute = string | [string, ...unknown[]];
interface SanitizeSchema {
	tagNames?: string[];
	attributes?: Record<string, SanitizeAttribute[] | undefined>;
	[key: string]: unknown;
}

function mergeUnique<T>(...groups: Array<readonly T[] | undefined>): T[] {
	return Array.from(new Set(groups.flatMap((group) => group ?? [])));
}

interface HastNode {
	type?: string;
	tagName?: string;
	value?: string;
	properties?: Record<string, unknown>;
	children?: HastNode[];
}

function headingText(node: HastNode): string {
	if (node.type === "text") return node.value ?? "";
	return (node.children ?? []).map(headingText).join("");
}

function createHeadingIds(prefix: string) {
	return () => (tree: HastNode) => {
		const seen = new Map<string, number>();
		const visit = (node: HastNode) => {
			if (/^h[1-6]$/.test(node.tagName ?? "")) {
				const base = headingText(node).trim().toLowerCase()
					.normalize("NFKC")
					.replace(/[^\p{L}\p{N}\s_-]/gu, "")
					.replace(/[\s_]+/g, "-")
					.replace(/-+/g, "-")
					.replace(/^-|-$/g, "") || "section";
				const count = seen.get(base) ?? 0;
				seen.set(base, count + 1);
				node.properties = { ...(node.properties ?? {}), id: `${prefix}-${base}${count ? `-${count + 1}` : ""}` };
			}
			for (const child of node.children ?? []) visit(child);
		};
		visit(tree);
	};
}

function isSafeRelativeHref(href: string): boolean {
	const trimmed = href.trim();
	if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//") || trimmed.startsWith("\\")) return false;
	if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;
	// Reject any URL scheme (http:, https:, javascript:, data:, file:, mailto:, etc.).
	const head = trimmed.split(/[/?#]/, 1)[0] ?? "";
	return !head.includes(":");
}

/**
 * rehype-harden rejects bare relative paths like `references/input-schema.md`
 * (appending `[blocked]`) because it only recognizes `/`, `./`, or `../` as
 * path-relative URLs. Normalize safe relative hrefs before `harden` runs and
 * keep the original path in `data-inno-relative-href` so EnhancedLink can
 * either dispatch to a scoped handler (e.g. skill file tree) or render plain text.
 */
function preserveRelativeLinks() {
	return (tree: HastNode) => {
		const visit = (node: HastNode) => {
			if (node.tagName === "a" && typeof node.properties?.href === "string") {
				const rawHref = node.properties.href.trim();
				if (isSafeRelativeHref(rawHref)) {
					node.properties = {
						...node.properties,
						"data-inno-relative-href": rawHref,
						href: rawHref.startsWith("/") || rawHref.startsWith("./") || rawHref.startsWith("../")
							? rawHref
							: `./${rawHref}`,
					};
				}
			}
			for (const child of node.children ?? []) visit(child);
		};
		visit(tree);
	};
}

function createRehypePlugins(headingPrefix: string) {
	const defaults = defaultRehypePlugins as Partial<Record<string, unknown>>;
	const sanitize = defaults.sanitize;
	const harden = defaults.harden;
	const headingIds = createHeadingIds(headingPrefix);
	if (!defaults.raw || !Array.isArray(sanitize) || sanitize.length < 2 || !harden) {
		// A streamdown upgrade restructured the default pipeline. Degrade to the
		// stock plugins (losing only the alert/svg schema extensions) instead of
		// throwing during render and blanking every markdown surface.
		runtimeLogger.warn("Unexpected Streamdown rehype plugin configuration; falling back to defaults");
		return [...Object.values(defaults), headingIds] as NonNullable<React.ComponentProps<typeof Streamdown>["rehypePlugins"]>;
	}

	const [sanitizePlugin, baseSchema] = sanitize as [unknown, SanitizeSchema];
	const [hardenPlugin, hardenOptions] = Array.isArray(harden) ? harden : [harden, undefined];
	const schema: SanitizeSchema = {
		...baseSchema,
		tagNames: mergeUnique(baseSchema.tagNames, ["svg", "path"]),
		attributes: {
			...baseSchema.attributes,
			div: mergeUnique(baseSchema.attributes?.div, [
				["className", "markdown-alert", "markdown-alert-note", "markdown-alert-tip", "markdown-alert-important", "markdown-alert-warning", "markdown-alert-caution"],
				"dir",
			]),
			p: mergeUnique(baseSchema.attributes?.p, [["className", "markdown-alert-title"], "dir"]),
			svg: mergeUnique(baseSchema.attributes?.svg, ["className", "viewBox", "width", "height", "ariaHidden"]),
			path: mergeUnique(baseSchema.attributes?.path, ["d"]),
		},
	};

	return [defaults.raw, [sanitizePlugin, schema], preserveRelativeLinks, [hardenPlugin, hardenOptions], createHeadingIds(headingPrefix)] as NonNullable<React.ComponentProps<typeof Streamdown>["rehypePlugins"]>;
}

const SPECIAL_LANGUAGES = new Set(SPECIAL_CODE_RENDERERS.flatMap((renderer) => Array.isArray(renderer.language) ? renderer.language : [renderer.language]));
export function isEnhancedCodeLanguage(language: string): boolean {
	return !SPECIAL_LANGUAGES.has(language);
}
const ENHANCED_CODE_LANGUAGES = Array.from(new Set<string>([
	...code.getSupportedLanguages(),
	"",
	"text",
	"txt",
	"plain",
	"plaintext",
	])).filter(isEnhancedCodeLanguage);
const CODE_RENDERERS = [
	...SPECIAL_CODE_RENDERERS,
	{ language: ENHANCED_CODE_LANGUAGES, component: ResilientCodeRenderer },
];
const FULL_CONTROLS = {
	code: { copy: true, download: { filename: "inno-code" }, panZoom: true },
	table: { copy: true, download: { filename: "inno-table" }, fullscreen: true },
	mermaid: { copy: true, download: { filename: "inno-diagram" }, fullscreen: true, panZoom: true },
	image: { download: true },
} as const;
type HastNodeProp = { node?: unknown };
const headingClass = "mt-6 mb-4";
const MARKDOWN_COMPONENTS: Components = {
	a: EnhancedLink,
	table: EnhancedTable,
	h1: ({ className, node: _node, ...props }: ComponentProps<"h1"> & HastNodeProp) => <h1 className={cn(headingClass, className)} data-streamdown="heading-1" {...props} />,
	h2: ({ className, node: _node, ...props }: ComponentProps<"h2"> & HastNodeProp) => <h2 className={cn(headingClass, className)} data-streamdown="heading-2" {...props} />,
	h3: ({ className, node: _node, ...props }: ComponentProps<"h3"> & HastNodeProp) => <h3 className={cn(headingClass, className)} data-streamdown="heading-3" {...props} />,
	h4: ({ className, node: _node, ...props }: ComponentProps<"h4"> & HastNodeProp) => <h4 className={cn(headingClass, className)} data-streamdown="heading-4" {...props} />,
	h5: ({ className, node: _node, ...props }: ComponentProps<"h5"> & HastNodeProp) => <h5 className={cn(headingClass, className)} data-streamdown="heading-5" {...props} />,
	h6: ({ className, node: _node, ...props }: ComponentProps<"h6"> & HastNodeProp) => <h6 className={cn(headingClass, className)} data-streamdown="heading-6" {...props} />,
	ul: ({ className, node: _node, ...props }: ComponentProps<"ul"> & HastNodeProp) => (
		<ul className={cn("my-3 list-outside list-disc space-y-1.5 pl-5 marker:text-inno-text-faint [&_ul]:my-1.5 [&_ol]:my-1.5", className)} data-streamdown="unordered-list" {...props} />
	),
	ol: ({ className, node: _node, ...props }: ComponentProps<"ol"> & HastNodeProp) => (
		<ol className={cn("my-3 list-inside list-decimal space-y-1.5 pl-0 marker:text-inno-text-faint [&_ul]:my-1.5 [&_ol]:my-1.5", className)} data-streamdown="ordered-list" {...props} />
	),
	li: ({ className, node: _node, ...props }: ComponentProps<"li"> & HastNodeProp) => (
		<li className={cn("pl-1 [&>p]:my-0 [&>p]:inline", className)} data-streamdown="list-item" {...props} />
	),
	blockquote: ({ className, node: _node, ...props }: ComponentProps<"blockquote"> & HastNodeProp) => (
		<blockquote className={cn("my-4 border-l-2 pl-3 text-inno-text-muted [&_p]:my-0 [&_p+p]:mt-2", className)} data-streamdown="blockquote" {...props} />
	),
};
const PLAIN_CODE_COMPONENTS: Components = { ...MARKDOWN_COMPONENTS, pre: "pre", code: "code" };
const STREAMING_ANIMATION = {
	animation: "fadeIn",
	duration: 180,
	easing: "ease-out",
	// Word granularity keeps per-block span counts bounded; sep: "char" wrapped
	// every character of the active block into a separate animated <span> and
	// caused React diff + layout frame drops on every 40ms streaming flush.
	sep: "word",
	stagger: 18,
	maxBacklogMs: 280,
} as const;
const MERMAID_OPTIONS = {
	config: {
		securityLevel: "strict",
		startOnLoad: false,
		suppressErrorRendering: true,
		fontFamily: "inherit",
	},
} as const;
const MAX_ANIMATED_CONTENT_LENGTH = 24 * 1024;
// Allow the trailing characters' fadeIn animation (180ms + stagger backlog)
// to finish naturally after streaming ends instead of snapping to full opacity.
const STREAM_ANIMATION_SETTLE_MS = 360;
// Only opt into Streamdown's per-block dir="auto" detection when the content
// actually contains RTL scripts (Hebrew/Arabic/Syriac/Thaana); otherwise
// Streamdown runs detectTextDirection across every block on every 25Hz flush
// and wraps each block in an extra display:contents div.
const RTL_CHAR_RE = /[\u0591-\u07FF\uFB1D-\uFDFD\uFE70-\uFEFC]/;

function prefersReducedMotion(): boolean {
	return isReducedMotionPreferred();
}

export const MarkdownRuntime = memo(function MarkdownRuntime({ content, streaming = false, animate, compact = false, plainCode = false, className, mermaidPlugin }: MarkdownRuntimeProps) {
	const { t } = useTranslation();
	const renderId = useId().replace(/[^a-zA-Z0-9_-]/g, "") || "md";
	const colorMode = useThemeStore((s) => s.current);
	const shikiTheme = colorMode === "dark" ? SHIKI_DARK_THEMES : SHIKI_LIGHT_THEMES;
	const mathSingleDollar = useSettingsStore((s) => s.settings?.ui?.mathSingleDollar === true);
	const math = useMemo(() => createMathPlugin({
		singleDollarTextMath: mathSingleDollar,
		errorColor: "var(--inno-danger)",
	}), [mathSingleDollar]);
	const rehypePlugins = useMemo(() => createRehypePlugins(`inno-${renderId}`), [renderId]);
	const plugins = useMemo<PluginConfig>(() => ({
		...(!plainCode ? { code, renderers: CODE_RENDERERS } : {}),
		cjk,
		math,
		...(mermaidPlugin ? { mermaid: mermaidPlugin } : {}),
	}), [math, mermaidPlugin, plainCode]);
	const translations = useMemo<Partial<StreamdownTranslations>>(() => ({
		close: t("common.close", "关闭"),
		copied: t("common.copied", "已复制"),
		copyCode: t("markdown.copyCode", "复制代码"),
		copyLink: t("common.copy", "复制链接"),
		copyTable: t("common.copy", "复制表格"),
		copyTableAsCsv: t("markdown.copyTableAsCsv", "复制为 CSV"),
		copyTableAsMarkdown: t("markdown.copyTableAsMarkdown", "复制为 Markdown"),
		copyTableAsTsv: t("markdown.copyTableAsTsv", "复制为 TSV"),
		downloadDiagram: t("markdown.downloadDiagram", "下载图表"),
		downloadFile: t("markdown.downloadCode", "下载代码"),
		downloadImage: t("markdown.downloadImage", "下载图片"),
		downloadTable: t("markdown.downloadTable", "下载表格"),
		openExternalLink: t("markdown.openExternalLink", "打开外部链接"),
		openLink: t("markdown.openLink", "打开链接"),
		viewFullscreen: t("markdown.fullscreen", "放大查看"),
		exitFullscreen: t("markdown.exitFullscreen", "退出全屏"),
		zoomIn: t("markdown.zoomIn", "放大"),
		zoomOut: t("markdown.zoomOut", "缩小"),
		resetView: t("markdown.resetView", "重置视图"),
	}), [t]);
	const requestedAnimate = (animate ?? streaming) && content.length <= MAX_ANIMATED_CONTENT_LENGTH;
	// Once an instance has rendered in streaming mode, keep Streamdown's
	// block-level streaming DOM shape so settling never unmounts/remounts
	// code blocks or diagrams on a mode="streaming" -> "static" flip.
	const everStreamedRef = useRef(streaming);
	if (streaming) everStreamedRef.current = true;
	const [settledGeneration, setSettledGeneration] = useState(0);
	const settleGenerationRef = useRef(0);
	const wasAnimatingRef = useRef(requestedAnimate);
	const justStoppedAnimating = wasAnimatingRef.current && !requestedAnimate && !prefersReducedMotion();
	if (justStoppedAnimating) {
		settleGenerationRef.current += 1;
	}
	wasAnimatingRef.current = requestedAnimate;
	const isSettling = !requestedAnimate && settleGenerationRef.current > settledGeneration;
	useEffect(() => {
		if (!isSettling) return;
		const targetGeneration = settleGenerationRef.current;
		const timer = window.setTimeout(() => setSettledGeneration(targetGeneration), STREAM_ANIMATION_SETTLE_MS);
		return () => window.clearTimeout(timer);
	}, [isSettling]);
	const shouldAnimate = requestedAnimate || isSettling;
	// Keep fence detection for the first commit after stop, even with reduced
	// motion. Otherwise an unclosed fence looks complete on the very same tick.
	const [wasStreaming, setWasStreaming] = useState(streaming);
	useEffect(() => setWasStreaming(streaming), [streaming]);
	const hasRtl = useMemo(() => RTL_CHAR_RE.test(content), [content]);
	return (
		<MarkdownStreamingContext.Provider value={streaming}>
			<Streamdown
				mode={everStreamedRef.current || shouldAnimate ? "streaming" : "static"}
				parseIncompleteMarkdown={streaming}
				normalizeHtmlIndentation
				// Streamdown gates its incomplete-fence signal on isAnimating.
				// The animated prop independently controls character effects.
				isAnimating={streaming || wasStreaming || shouldAnimate}
				animated={shouldAnimate ? STREAMING_ANIMATION : false}
				dir={hasRtl ? "auto" : undefined}
				plugins={plugins}
				remarkPlugins={REMARK_PLUGINS}
				rehypePlugins={rehypePlugins}
				shikiTheme={shikiTheme}
				disallowedElements={BLOCKED_RAW_ELEMENTS}
				unwrapDisallowed
				controls={compact ? false : FULL_CONTROLS}
				components={plainCode ? PLAIN_CODE_COMPONENTS : MARKDOWN_COMPONENTS}
				codeBlockMaxHeight={compact ? 260 : 480}
				tableMaxHeight={420}
				lineNumbers={!compact}
				icons={STREAMDOWN_ICON_OVERRIDES}
				translations={translations}
				mermaid={MERMAID_OPTIONS}
				className={`inno-markdown${streaming ? " inno-markdown--streaming" : ""}${compact ? " inno-markdown--compact" : ""}${className ? ` ${className}` : ""}`}
			>
				{streaming && !plainCode ? stabilizeOpenUiHeader(content) : content}
			</Streamdown>
		</MarkdownStreamingContext.Provider>
	);
});
