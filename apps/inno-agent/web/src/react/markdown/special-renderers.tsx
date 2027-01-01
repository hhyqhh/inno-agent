import { RotateCcw } from "lucide-react";
import { Component, lazy, memo, Suspense, useContext, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StreamdownContext, type CustomRenderer, type CustomRendererProps } from "streamdown";
import { Button } from "../ui/index.js";
import { EnhancedCodeRenderer } from "./EnhancedCodeRenderer.js";
import { OpenUiFence, OpenUiProgress, useOpenUiPreviewCode } from "./openui/OpenUiFence.js";
import { MarkdownStreamingContext } from "./streaming-context.js";
import {
	MARKDOWN_ARTIFACT_SOURCE_CLASS,
	MARKDOWN_CONTENT_HEADER_CLASS,
	MARKDOWN_CONTENT_TITLE_CLASS,
	MARKDOWN_PREVIEW_STATUS_CLASS,
	MARKDOWN_PREVIEW_STATUS_ERROR_CLASS,
	MarkdownToolbar,
	ToolbarIconButton,
	markdownMaxHeight,
} from "./shared.js";
import { isDynamicImportError, recoverFromDynamicImportError } from "../../utils/dynamic-import-recovery.js";
import { createWebLogger } from "../../utils/logger.js";

const specialRendererLogger = createWebLogger("markdown-renderer");


type FallbackComponentProps = CustomRendererProps & { onRetry?: () => void };

function lazyRenderer(
	loader: () => Promise<{ default: ComponentType<CustomRendererProps> }>,
	Fallback: ComponentType<FallbackComponentProps>,
	LoadingFallback: ComponentType<CustomRendererProps> = Fallback,
	resetCode: (props: CustomRendererProps) => string = (props) => props.code,
): ComponentType<CustomRendererProps> {
	// Recreate the lazy wrapper on retry because React.lazy permanently caches
	// a rejected promise for its lifetime.
	let LazyComponent = lazy(loader);
	return function DeferredArtifactRenderer(props: CustomRendererProps) {
		const [attempt, setAttempt] = useState(0);
		const handleRetry = () => {
			LazyComponent = lazy(loader);
			setAttempt((count) => count + 1);
		};
		return (
			<RendererErrorBoundary
				fallback={<Fallback {...props} onRetry={handleRetry} />}
				resetKey={`${props.language}\u0000${resetCode(props)}\u0000${attempt}`}
			>
				<Suspense fallback={<LoadingFallback {...props} />}>
					<LazyComponent {...props} />
				</Suspense>
			</RendererErrorBoundary>
		);
	};
}

/**
 * An optional renderer is allowed to fail without taking down the enclosing
 * Streamdown tree. This matters on a cold history open: a hashed renderer
 * chunk can fail or arrive after the message has already been committed. The
 * outer Markdown boundary can only fall back to the whole source, which makes
 * an otherwise valid HTML/SVG block look as if it vanished.
 */
class RendererErrorBoundary extends Component<{
	fallback: ReactNode;
	resetKey: string;
	children: ReactNode;
}, { failed: boolean; recovering: boolean }> {
	state = { failed: false, recovering: false };

	static getDerivedStateFromError(error: unknown) {
		return { failed: true, recovering: isDynamicImportError(error) };
	}

	componentDidCatch(error: unknown) {
		specialRendererLogger.error("Markdown block renderer failed; showing source fallback", error);
		// A stale hashed chunk after a rebuild cannot recover inside this
		// boundary alone; trigger the same guarded reload used by the outer
		// Markdown boundary instead of stranding the block in fallback state.
		if (!recoverFromDynamicImportError(error) && this.state.recovering) {
			this.setState({ recovering: false });
		}
	}

	componentDidUpdate(previous: { resetKey: string }) {
		if (this.state.failed && previous.resetKey !== this.props.resetKey) {
			this.setState({ failed: false, recovering: false });
		}
	}

	render() {
		if (this.state.recovering) return null;
		return this.state.failed ? this.props.fallback : this.props.children;
	}
}

function CodeRendererFallback({ code, language }: Pick<CustomRendererProps, "code" | "language">) {
	const maxHeight = markdownMaxHeight(useContext(StreamdownContext).codeBlockMaxHeight);
	return (
		<div data-inno-content-block="code" className="inno-markdown-content-block inno-markdown-content-block--code is-loading [background:var(--inno-content-muted-surface)]">
			<div className={MARKDOWN_CONTENT_HEADER_CLASS}>
				<span className={MARKDOWN_CONTENT_TITLE_CLASS}>{language || "text"}</span>
			</div>
			<pre className="inno-markdown-code-fallback box-border m-0 min-h-[12rem] max-h-[32rem] w-full overflow-auto bg-[var(--inno-content-code-surface)] px-4 py-3 font-mono text-[length:var(--inno-font-size-body-xs)] leading-[1.6] whitespace-pre text-[var(--inno-text)]" style={maxHeight ? { maxHeight } : undefined}>{code}</pre>
		</div>
	);
}

/** Keep a generic code-renderer failure local to its fenced block. A cold
 * highlighter or a renderer hook error must not make the outer Markdown tree
 * fall back to printing the entire message source. */
export function ResilientCodeRenderer(props: CustomRendererProps) {
	return (
		<RendererErrorBoundary
			fallback={<CodeRendererFallback code={props.code} language={props.language} />}
			resetKey={`${props.language}\u0000${props.code}\u0000${props.isIncomplete ? "incomplete" : "complete"}`}
		>
			<EnhancedCodeRenderer {...props} />
		</RendererErrorBoundary>
	);
}

function extractFallbackHtmlTitle(code: string): string {
	return /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(code)?.[1]
		?.replace(/<[^>]+>/g, "")
		.trim() ?? "";
}

const ARTIFACT_LOADING_DELAY_MS = 150;

function ArtifactRendererFallback({
	code,
	language,
	isIncomplete,
	showSource = true,
	loadingVisible = false,
	onRetry,
}: FallbackComponentProps & { showSource?: boolean; loadingVisible?: boolean }) {
	// Hooks must run unconditionally: when the error boundary shows this
	// fallback, a streaming fence can still flip isIncomplete mid-render, and
	// an early return would change the hook order between commits.
	const { t } = useTranslation();
	if (isIncomplete) return <CodeRendererFallback code={code} language={language} />;
	const normalizedLanguage = language?.toLowerCase() ?? "";
	const title = normalizedLanguage === "html" || normalizedLanguage === "htm"
		? extractFallbackHtmlTitle(code) || t("markdown.htmlPreview", "HTML 预览")
		: normalizedLanguage === "svg"
			? t("markdown.svgImage", "SVG 图像")
			: normalizedLanguage === "dot" || normalizedLanguage === "graphviz"
				? t("markdown.graphvizChart", "Graphviz 图表")
				: normalizedLanguage === "puml" || normalizedLanguage === "plantuml"
					? t("markdown.plantumlChart", "PlantUML 图表（公共服务渲染）")
					: normalizedLanguage === "echarts" || normalizedLanguage === "echart"
						? t("markdown.echartsChart", "ECharts 图表")
						: normalizedLanguage === "csv" || normalizedLanguage === "tsv"
							? t("markdown.csvPreview", "表格预览")
							: normalizedLanguage === "md" || normalizedLanguage === "markdown"
								? t("markdown.markdownPreview", "Markdown 预览")
								: language || t("markdown.artifact", "Artifact");
	const isErrorFallback = showSource;
	return (
		<div
			data-inno-content-block="artifact"
			className={`inno-markdown-content-block inno-markdown-content-block--artifact${isErrorFallback ? "" : " is-loading"}`}
		>
			<div className={MARKDOWN_CONTENT_HEADER_CLASS}>
				<span className={MARKDOWN_CONTENT_TITLE_CLASS}>{title}</span>
				{isErrorFallback && onRetry ? (
					<MarkdownToolbar label={t("markdown.artifactTools", "Artifact 工具")}>
						<ToolbarIconButton label={t("markdown.retryPreview", "重试预览")} showLabel onClick={onRetry}>
							<RotateCcw size={14} />
						</ToolbarIconButton>
					</MarkdownToolbar>
				) : null}
			</div>
			<div className="inno-markdown-artifact-content min-w-0 max-h-[34rem] overflow-auto bg-[var(--inno-content-surface)]">
				{isErrorFallback ? (
					<div className={`${MARKDOWN_PREVIEW_STATUS_CLASS} ${MARKDOWN_PREVIEW_STATUS_ERROR_CLASS}`} role="alert">
						{t("markdown.previewLoadFailed", "预览加载失败，已展示源码")}
					</div>
				) : (
					<div
						className={MARKDOWN_PREVIEW_STATUS_CLASS}
						role={loadingVisible ? "status" : undefined}
						aria-live={loadingVisible ? "polite" : undefined}
						aria-hidden={loadingVisible ? undefined : true}
					>
						{loadingVisible ? t("markdown.loadingPreview", "正在加载预览…") : null}
					</div>
				)}
				{showSource ? <pre className={MARKDOWN_ARTIFACT_SOURCE_CLASS} data-inno-source-fallback="">{code}</pre> : null}
			</div>
		</div>
	);
}

/** Keep source hidden while the preview chunk is still loading. If the chunk
 * actually fails, RendererErrorBoundary uses ArtifactRendererFallback so the
 * user still has a recoverable source view instead of a blank artifact. */
function ArtifactRendererLoadingFallback(props: CustomRendererProps) {
	const [loadingVisible, setLoadingVisible] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setLoadingVisible(true), ARTIFACT_LOADING_DELAY_MS);
		return () => clearTimeout(timer);
	}, []);
	return <ArtifactRendererFallback {...props} showSource={false} loadingVisible={loadingVisible} />;
}

function MermaidRendererFallback() {
	const { t } = useTranslation();
	const streamdownContext = useContext(StreamdownContext);
	const maxHeight = markdownMaxHeight(streamdownContext.codeBlockMaxHeight);
	return (
		<div data-inno-mermaid-preview="" data-inno-content-block="mermaid" className="inno-markdown-content-block inno-markdown-content-block--mermaid is-loading relative flex min-h-[calc(20rem+var(--inno-content-header-height))] flex-col [background:var(--inno-content-muted-surface)] shadow-none [.inno-markdown--compact_&]:min-h-[calc(16.25rem+var(--inno-content-header-height))]">
			<div className={MARKDOWN_CONTENT_HEADER_CLASS}>
				<span className={MARKDOWN_CONTENT_TITLE_CLASS}>{t("markdown.mermaidLabel", "Mermaid 图表")}</span>
			</div>
			<div data-inno-mermaid-surface="" className="inno-mermaid-surface inno-markdown-mermaid-surface box-border flex min-h-[20rem] max-h-[40rem] w-full flex-1 items-stretch overflow-hidden bg-[var(--inno-content-surface)] p-4 [.inno-markdown--compact_&]:min-h-[16.25rem] [.inno-markdown--compact_&]:max-h-[16.25rem]" style={maxHeight ? { maxHeight } : undefined}><div className="inno-mermaid-status m-auto inline-flex items-center gap-2 text-[length:var(--inno-font-size-body-xs)] text-[var(--inno-text-muted)]" role="status"><span className="inno-mermaid-spinner h-4 w-4 rounded-full border-2 border-[color-mix(in_srgb,var(--inno-accent)_18%,transparent)] border-t-[var(--inno-accent)] [animation:inno-mermaid-loading-spin_0.9s_linear_infinite]" aria-hidden="true" />{t("markdown.mermaidLoading", "正在加载图表…")}</div></div>
		</div>
	);
}

/** Error path for a failed Mermaid chunk: show the diagram source in the
 * standard code fallback instead of a spinner that can never resolve. */
function MermaidSourceFallback(props: CustomRendererProps) {
	return <CodeRendererFallback code={props.code} language="mermaid" />;
}

const HtmlArtifactRenderer = lazyRenderer(() => import("./ArtifactRenderers.js").then((module) => ({ default: module.HtmlArtifactRenderer })), ArtifactRendererFallback, ArtifactRendererLoadingFallback);
const SvgArtifactRenderer = lazyRenderer(() => import("./ArtifactRenderers.js").then((module) => ({ default: module.SvgArtifactRenderer })), ArtifactRendererFallback, ArtifactRendererLoadingFallback);
const GraphvizArtifactRenderer = lazyRenderer(() => import("./ArtifactRenderers.js").then((module) => ({ default: module.GraphvizArtifactRenderer })), ArtifactRendererFallback, ArtifactRendererLoadingFallback);
const PlantUmlArtifactRenderer = lazyRenderer(() => import("./ArtifactRenderers.js").then((module) => ({ default: module.PlantUmlArtifactRenderer })), ArtifactRendererFallback, ArtifactRendererLoadingFallback);
const EChartsArtifactRenderer = lazyRenderer(() => import("./ArtifactRenderers.js").then((module) => ({ default: module.EChartsArtifactRenderer })), ArtifactRendererFallback, ArtifactRendererLoadingFallback);
const CsvArtifactRenderer = lazyRenderer(() => import("./DataDocumentRenderers.js").then((module) => ({ default: module.CsvArtifactRenderer })), ArtifactRendererFallback, ArtifactRendererLoadingFallback);
const MarkdownFenceArtifactRenderer = lazyRenderer(() => import("./DataDocumentRenderers.js").then((module) => ({ default: module.MarkdownFenceArtifactRenderer })), ArtifactRendererFallback, ArtifactRendererLoadingFallback);
const MermaidArtifactRenderer = lazyRenderer(() => import("./MermaidArtifactRenderer.js").then((module) => ({ default: module.MermaidArtifactRenderer })), MermaidSourceFallback, MermaidRendererFallback);
function OpenUiLoadFailure({ code, isIncomplete, onRetry }: FallbackComponentProps) {
	const { t } = useTranslation();
	const streaming = useContext(MarkdownStreamingContext);
	const [source, setSource] = useState(false);
	if (isIncomplete && streaming) return <OpenUiProgress />;
	return (
		<div className="p-3 text-xs text-inno-text-muted">
			<div role="alert" className="flex flex-wrap items-center justify-between gap-2">
				<span>{t("markdown.openuiEmpty", "这张交互卡片暂时无法显示。")}</span>
				<Button size="xs" variant="secondary" onClick={onRetry} aria-label={t("markdown.retryPreview", "重试预览")}>
					<RotateCcw size={14} aria-hidden />
					{t("markdown.retryPreview", "重试预览")}
				</Button>
			</div>
			<details onToggle={(event) => setSource(event.currentTarget.open)}>
				<summary className="cursor-pointer">{t("markdown.viewSource", "查看源码")}</summary>
				{source ? <pre className={`${MARKDOWN_ARTIFACT_SOURCE_CLASS} inno-stable-scroll`}>{code}</pre> : null}
			</details>
		</div>
	);
}

// Start loading the SDK while the fence streams, but keep the frame outside Suspense.
const DeferredOpenUi = memo(lazyRenderer(
	() => import("./openui/OpenUILangCardRenderer.js").then((module) => ({ default: module.OpenUILangCardRenderer })),
	OpenUiLoadFailure,
	OpenUiProgress,
	// A failed chunk import should only retry on completion or explicit retry.
	({ code, isIncomplete }) => isIncomplete ? "" : code,
));

export function OpenUILangCardRenderer(props: CustomRendererProps) {
	const streaming = useContext(MarkdownStreamingContext);
	const code = useOpenUiPreviewCode(props.code, streaming && props.isIncomplete);
	return (
		<OpenUiFence incomplete={props.isIncomplete}>
			<DeferredOpenUi {...props} code={code} />
		</OpenUiFence>
	);
}

const ECHARTS_SERIES_TYPES = new Set([
	"bar",
	"boxplot",
	"candlestick",
	"custom",
	"effectscatter",
	"funnel",
	"gauge",
	"graph",
	"heatmap",
	"line",
	"lines",
	"map",
	"parallel",
	"pictorialbar",
	"pie",
	"radar",
	"sankey",
	"scatter",
	"sunburst",
	"themeriver",
	"treemap",
	"tree",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Recognize the strict-JSON form commonly emitted for ECharts options. */
function looksLikeEChartsOption(value: unknown): boolean {
	if (!isRecord(value)) return false;
	const series = value.series;
	const items = Array.isArray(series) ? series : [series];
	return items.some((item) => isRecord(item)
		&& typeof item.type === "string"
		&& ECHARTS_SERIES_TYPES.has(item.type.toLowerCase()));
}

function JsonCodeRenderer(props: CustomRendererProps) {
	let parsed: unknown;
	try {
		parsed = JSON.parse(props.code);
	} catch {
		return <ResilientCodeRenderer {...props} />;
	}
	return looksLikeEChartsOption(parsed)
		? <EChartsArtifactRenderer {...props} />
		: <ResilientCodeRenderer {...props} />;
}

export const SPECIAL_CODE_RENDERERS: CustomRenderer[] = [
	{ language: "mermaid", component: MermaidArtifactRenderer },
	{ language: ["html", "htm"], component: HtmlArtifactRenderer },
	{ language: "svg", component: SvgArtifactRenderer },
	{ language: ["dot", "graphviz"], component: GraphvizArtifactRenderer },
	{ language: ["plantuml", "puml"], component: PlantUmlArtifactRenderer },
	{ language: ["echarts", "echart"], component: EChartsArtifactRenderer },
	{ language: ["csv", "tsv"], component: CsvArtifactRenderer },
	{ language: ["md", "markdown"], component: MarkdownFenceArtifactRenderer },
	{ language: "json", component: JsonCodeRenderer },
	{ language: ["openui-lang", "openui"], component: OpenUILangCardRenderer },
];
