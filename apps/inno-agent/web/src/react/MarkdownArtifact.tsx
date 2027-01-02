import { Component, memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { normalizeMarkdownMathForStreamdown } from "../utils/markdown-math.js";
import { wrapRawSvgBlocks } from "../utils/markdown-svg.js";
import {
	getMermaidMarkdownRuntime,
	hasMermaidFence,
	preloadMermaidMarkdownRuntime,
} from "../utils/mermaid-runtime.js";
import { useSettingsStore } from "../stores/settings-store.js";
import { MarkdownRuntime, type MarkdownRuntimeProps } from "./MarkdownRuntime.js";
import { MarkdownRelativeLinkContext, type MarkdownRelativeLinkHandler } from "./markdown/EnhancedLink.js";
import { MARKDOWN_PREVIEW_STATUS_CLASS } from "./markdown/shared.js";
import { recoverFromDynamicImportError } from "../utils/dynamic-import-recovery.js";
import { createWebLogger } from "../utils/logger.js";
import { useTranslation } from "react-i18next";

const markdownLogger = createWebLogger("markdown");

export interface MarkdownArtifactProps {
	content: string;
	/** Enables Streamdown's incomplete-markdown repair and streaming caret. */
	streaming?: boolean;
	/** Overrides the character animation while keeping the streaming DOM shape. */
	animate?: boolean;
	/** Compact surfaces (thinking/question cards) hide heavy block controls. */
	compact?: boolean;
	/** Use native code elements for fences in compact trace details. */
	plainCode?: boolean;
	/** Optional handler for relative Markdown links (e.g. navigating between skill docs). */
	relativeLinks?: MarkdownRelativeLinkHandler;
	className?: string;
}

const MAX_STREAMING_TRANSFORM_LENGTH = 256 * 1024;

const MARKDOWN_RETRY_DELAYS_MS = [0, 100, 300, 1_000] as const;
const REDUNDANT_FENCE_LANGUAGES = new Set([
	"",
	"text",
	"txt",
	"plain",
	"plaintext",
	"markdown",
	"md",
	"mdx",
	"ecmarkdown",
]);
const NESTED_ECHARTS_LANGUAGES = new Set(["echarts", "echart", "json"]);

interface MarkdownFence {
	marker: string;
	info: string;
}

function parseFenceLine(line: string): MarkdownFence | null {
	const match = /^ {0,3}([`~]{3,})([^\r\n]*)$/.exec(line);
	if (!match) return null;
	return { marker: match[1], info: match[2].trim() };
}

function isClosingFence(line: string, openingMarker: string): boolean {
	const trimmed = line.trim();
	if (!trimmed.startsWith(openingMarker[0])) return false;
	let markerLength = 0;
	while (markerLength < trimmed.length && trimmed[markerLength] === openingMarker[0]) markerLength += 1;
	return markerLength >= openingMarker.length && trimmed.slice(markerLength).trim().length === 0;
}

/**
 * Models occasionally return a fenced Markdown block inside another generic
 * text fence, for example ````text -> ```json -> ... -> ``` -> ````. The
 * outer fence makes Streamdown treat the inner fence as literal code, so the
 * ECharts renderer never sees the JSON. Unwrap only this exact, unambiguous
 * shape and only for chart-capable inner languages; ordinary Markdown/code
 * examples keep their original semantics.
 */
function unwrapRedundantEChartsFence(source: string): string {
	// Fast O(1) guard: 99%+ of replies do not start with a generic markdown fence.
	// Checking the first non-whitespace character avoids splitting the whole
	// streaming document into lines on every 40ms chunk.
	let probe = 0;
	while (probe < source.length) {
		const code = source.charCodeAt(probe);
		if (code !== 32 && code !== 9 && code !== 10 && code !== 13) break;
		probe += 1;
	}
	if (probe >= source.length) return source;
	const firstChar = source[probe];
	if (firstChar !== "`" && firstChar !== "~") return source;

	// A single pass is sufficient: the unwrapped result is itself an
	// echarts/json fence, which is not in REDUNDANT_FENCE_LANGUAGES, so a
	// second attempt could never match again.
	const lines = source.replace(/\r\n?/g, "\n").split("\n");
	let first = 0;
	while (first < lines.length && !lines[first]!.trim()) first += 1;
	let last = lines.length - 1;
	while (last >= first && !lines[last]!.trim()) last -= 1;
	if (first >= last) return source;

	const outer = parseFenceLine(lines[first]!);
	if (!outer || !REDUNDANT_FENCE_LANGUAGES.has(outer.info.toLowerCase()) || !isClosingFence(lines[last]!, outer.marker)) return source;

	let innerFirst = first + 1;
	while (innerFirst < last && !lines[innerFirst]!.trim()) innerFirst += 1;
	let innerLast = last - 1;
	while (innerLast >= innerFirst && !lines[innerLast]!.trim()) innerLast -= 1;
	if (innerFirst >= innerLast) return source;

	const inner = parseFenceLine(lines[innerFirst]!);
	if (!inner || !NESTED_ECHARTS_LANGUAGES.has(inner.info.toLowerCase())) return source;
	if (isClosingFence(lines[innerLast]!, inner.marker)) {
		return lines.slice(innerFirst, innerLast + 1).join("\n");
	}
	// A same-length wrapper can share its closing line with the inner fence:
	// ```text -> ```json -> ... -> ```. Treat that final line as the inner
	// close too, but only after the outer fence has otherwise matched fully.
	if (!isClosingFence(lines[last]!, inner.marker)) return source;
	return lines.slice(innerFirst, last + 1).join("\n");
}

interface MarkdownErrorBoundaryProps {
	content: string;
	className?: string;
	children: ReactNode;
}

/** Class components cannot call useTranslation, so the retry notice is a
 * small function child — this also keeps it working with test mocks that
 * replace react-i18next entirely. */
function MarkdownRetryStatus() {
	const { t } = useTranslation();
	return <div className={`inno-markdown-retry-status ${MARKDOWN_PREVIEW_STATUS_CLASS}`} role="status" aria-live="polite">{t("markdown.retryingRender", "正在恢复 Markdown 渲染…")}</div>;
}

interface MarkdownErrorBoundaryState {
	failed: boolean;
	retryCount: number;
}

/** A markdown failure should be recoverable on a cold start. The first render
 * can race a lazy chunk or a highlighter initialization; showing the whole
 * source immediately makes valid Markdown look broken, and a failed boundary
 * otherwise stays stuck until the message text changes. */
class MarkdownErrorBoundary extends Component<MarkdownErrorBoundaryProps, MarkdownErrorBoundaryState> {
	state: MarkdownErrorBoundaryState = { failed: false, retryCount: 0 };
	private retryTimer: ReturnType<typeof setTimeout> | null = null;

	static getDerivedStateFromError() {
		return { failed: true };
	}

	componentDidCatch(error: unknown) {
		markdownLogger.error("Markdown rendering failed; falling back to plain text", error);
		// A stale or unavailable Vite chunk needs a fresh module graph. Reuse the
		// app-wide guarded recovery so this path does not leave the message in a
		// permanent source-only state.
		if (recoverFromDynamicImportError(error)) return;

		const delay = MARKDOWN_RETRY_DELAYS_MS[this.state.retryCount];
		if (delay === undefined) return;
		this.clearRetryTimer();
		this.retryTimer = setTimeout(() => {
			this.retryTimer = null;
			this.setState((state) => state.failed
				? { failed: false, retryCount: state.retryCount + 1 }
				: null);
		}, delay);
	}

	componentDidUpdate(previous: MarkdownErrorBoundaryProps) {
		if (previous.content === this.props.content) return;
		this.clearRetryTimer();
		if (this.state.failed || this.state.retryCount !== 0) {
			this.setState({ failed: false, retryCount: 0 });
		}
	}

	componentWillUnmount() {
		this.clearRetryTimer();
	}

	private clearRetryTimer() {
		if (this.retryTimer !== null) {
			clearTimeout(this.retryTimer);
			this.retryTimer = null;
		}
	}

	render() {
		if (this.state.failed) {
			const retrying = this.state.retryCount < MARKDOWN_RETRY_DELAYS_MS.length;
			return (
				<div className={`inno-markdown ${this.props.className ?? ""}`} aria-busy={retrying || undefined}>
					{retrying ? (
						<MarkdownRetryStatus />
					) : (
						<pre className="whitespace-pre-wrap break-words font-mono text-xs">{this.props.content}</pre>
					)}
				</div>
			);
		}
		return this.props.children;
	}
}

export const MarkdownArtifact = memo(function MarkdownArtifact({ content, streaming = false, animate, compact = false, plainCode = false, relativeLinks, className }: MarkdownArtifactProps) {
	const mathSingleDollar = useSettingsStore((s) => s.settings?.ui?.mathSingleDollar === true);
	const skipStreamingWholeDocTransforms = streaming && content.length > MAX_STREAMING_TRANSFORM_LENGTH;
	const unwrappedContent = useMemo(
		() => skipStreamingWholeDocTransforms ? content : unwrapRedundantEChartsFence(wrapRawSvgBlocks(content)),
		[content, skipStreamingWholeDocTransforms],
	);
	// Match Cherry Studio's long-stream guard: once a live answer is very large,
	// skip whole-document transforms and leave incremental parsing to Streamdown.
	const normalizedContent = useMemo(
		() => skipStreamingWholeDocTransforms || (streaming && unwrappedContent.length > MAX_STREAMING_TRANSFORM_LENGTH)
			? unwrappedContent
			: normalizeMarkdownMathForStreamdown(unwrappedContent, { singleDollar: mathSingleDollar }),
		[unwrappedContent, streaming, mathSingleDollar, skipStreamingWholeDocTransforms],
	);
	const hasMermaid = !plainCode && hasMermaidFence(normalizedContent);
	const [mermaidRuntime, setMermaidRuntime] = useState(getMermaidMarkdownRuntime);
	const [mermaidRuntimeFailed, setMermaidRuntimeFailed] = useState(false);
	useEffect(() => {
		if (!hasMermaid || mermaidRuntime || mermaidRuntimeFailed) return;
		let active = true;
		void preloadMermaidMarkdownRuntime()
			.then((module) => {
				if (active) setMermaidRuntime(module);
			})
			.catch(() => {
				if (active) setMermaidRuntimeFailed(true);
			});
		return () => {
			active = false;
		};
	}, [hasMermaid, mermaidRuntime, mermaidRuntimeFailed]);
	const MermaidMarkdownRuntime = mermaidRuntime?.default;
	const runtimeProps: MarkdownRuntimeProps = {
		content: normalizedContent,
		streaming,
		...(animate === undefined ? {} : { animate }),
		compact,
		plainCode,
		className,
	};
	// Keep the error boundary key independent of `streaming` and async Mermaid
	// chunk loading so live answers never unmount/blank mid-stream when a
	// ```mermaid fence first appears.
	const resetKey = compact ? "compact" : "full";

	const body = (
		<MarkdownErrorBoundary key={resetKey} content={normalizedContent} className={className}>
			{hasMermaid && MermaidMarkdownRuntime ? (
				// Reserve the diagram height only in full mode; compact surfaces
				// (thinking cards) must stay as short as their content.
				<div className={`inno-mermaid-frame w-full${compact ? "" : " min-h-[288px]"}`}>
					<MermaidMarkdownRuntime {...runtimeProps} />
				</div>
			) : hasMermaid && !mermaidRuntimeFailed && !streaming ? (
				<div className={`inno-mermaid-frame w-full${compact ? "" : " min-h-[288px]"}`}>
					<div className="inno-mermaid-suspense-placeholder relative box-border my-3 min-h-[22rem] overflow-hidden rounded-[0.72rem] border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] shadow-[var(--inno-shadow-soft)] before:absolute before:inset-0 before:bg-[color-mix(in_srgb,var(--inno-surface)_48%,transparent)] before:opacity-[0.65] before:content-[''] before:[animation:inno-mermaid-loading-shimmer_1.8s_ease-in-out_infinite] after:absolute after:top-1/2 after:left-1/2 after:h-6 after:w-6 after:-translate-x-1/2 after:-translate-y-1/2 after:rounded-full after:border-2 after:border-[color-mix(in_srgb,var(--inno-accent)_18%,transparent)] after:border-t-[var(--inno-accent)] after:content-[''] after:[animation:inno-mermaid-loading-spin_0.9s_linear_infinite]" aria-hidden="true" />
				</div>
			) : (
				<MarkdownRuntime {...runtimeProps} />
			)}
		</MarkdownErrorBoundary>
	);

	return relativeLinks ? (
		<MarkdownRelativeLinkContext.Provider value={relativeLinks}>
			{body}
		</MarkdownRelativeLinkContext.Provider>
	) : body;
});
