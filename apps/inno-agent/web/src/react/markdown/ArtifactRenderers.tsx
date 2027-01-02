import { apiRawFetch } from "../../api/client.js";
import { Play, RotateCcw } from "lucide-react";
import {
	Fragment,
	type ReactNode,
	type RefObject,
	useCallback,
	useContext,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useTranslation } from "react-i18next";
import { StreamdownContext, type CustomRendererProps } from "streamdown";
import { cn, useCopyText } from "../ui/index.js";
import { sanitizeSvgMarkup } from "../../utils/sanitize-markup.js";
import {
	ArtifactSource,
	ArtifactToolbar,
	ArtifactViewSwitcher,
	type ArtifactViewMode,
} from "./ArtifactChrome.js";
import { CardCollapseBody, CardTitleToggle, ContentCardIcon } from "./CardHeader.js";
import {
	RestrictedHtmlFrame,
	SvgPreviewError,
	SvgPreviewFrame,
	useSvgZoom,
	type SvgPan,
} from "./SvgPreviewFrame.js";
import {
	downloadBlob,
	MARKDOWN_CONTENT_HEADER_CLASS,
	MARKDOWN_CONTENT_STATUS_CLASS,
	MARKDOWN_PREVIEW_STATUS_CLASS,
	MarkdownFullscreenDialog,
	ToolbarIconButton,
	markdownControlEnabled,
	markdownMaxHeight,
	markdownToolbarEnabled,
} from "./shared.js";

function htmlRequiresInteraction(html: string): boolean {
	return /<(?:script|iframe|object|embed)\b|\son[a-z]+\s*=|javascript\s*:/i.test(html);
}

function safeFilename(value: string): string {
	const normalized = value.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").replace(/\s+/g, "-");
	return normalized.slice(0, 80) || "inno-artifact";
}

function extractHtmlTitle(html: string): string {
	const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
		?.replace(/<[^>]+>/g, "")
		.trim();
	return title || "";
}

interface ArtifactShellProps extends CustomRendererProps {
	title: string;
	extension: string;
	mimeType?: string;
	renderPreview: (source: string, isFullscreen: boolean) => ReactNode;
	renderToolbarAction?: (source: string) => ReactNode;
}

export function ArtifactShell({ code, language, isIncomplete, title, extension, mimeType, renderPreview, renderToolbarAction }: ArtifactShellProps) {
	const { t } = useTranslation();
	const streamdownContext = useContext(StreamdownContext);
	const toolbarEnabled = markdownToolbarEnabled(streamdownContext.controls, "code");
	const copyEnabled = markdownControlEnabled(streamdownContext.controls, "code", "copy");
	const downloadEnabled = markdownControlEnabled(streamdownContext.controls, "code", "download");
	const fullscreenEnabled = markdownControlEnabled(streamdownContext.controls, "code", "fullscreen");
	const maxHeight = markdownMaxHeight(streamdownContext.codeBlockMaxHeight);
	const moreId = `inno-artifact-more-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
	const bodyId = `${moreId}-body`;
	const fullscreenMoreId = `${moreId}-fullscreen`;
	const [mode, setModeState] = useState<ArtifactViewMode>(isIncomplete ? "source" : "preview");
	// Streaming forces the source view; a manual toolbar choice pins the mode so
	// the post-completion switch back to preview does not override the user.
	const modePinnedRef = useRef(false);
	const prevModeBeforeEditRef = useRef<ArtifactViewMode>("preview");
	const setMode = (next: ArtifactViewMode) => {
		modePinnedRef.current = true;
		setCollapsed(false);
		setModeState(next);
	};
	// null = pristine: follow the streaming `code` prop directly. Syncing
	// streamed source into state via an effect leaves one committed render
	// per chunk where state !== code, flashing the "restore original" button.
	const [editedSource, setEditedSource] = useState<string | null>(null);
	const [draft, setDraft] = useState(code);
	const [collapsed, setCollapsed] = useState(false);
	const [editing, setEditing] = useState(false);
	const [wrapped, setWrapped] = useState(false);
	const { copied, copyText } = useCopyText();
	const [fullscreen, setFullscreen] = useState(false);
	const [moreOpen, setMoreOpen] = useState(false);

	useEffect(() => {
		if (isIncomplete && !modePinnedRef.current) {
			setModeState("source");
		} else if (!modePinnedRef.current) {
			// The fence just completed: leave the forced source view for the
			// rendered preview unless the user picked a mode themselves.
			setModeState("preview");
		}
	}, [isIncomplete]);

	useEffect(() => setMoreOpen(false), [code]);

	const appliedSource = editedSource ?? code;
	const currentSource = editing ? draft : appliedSource;
	const canPreview = !isIncomplete && currentSource.trim().length > 0;
	// Effects run after paint. Derive the automatic mode during render so the
	// fence-completion commit goes straight from streaming source to preview
	// instead of flashing the source for one frame.
	const displayMode = canPreview
		? (isIncomplete ? "source" : modePinnedRef.current ? mode : "preview")
		: "source";
	const toolbarAction = renderToolbarAction?.(currentSource);

	const handleCopy = useCallback(async () => {
		await copyText(currentSource);
	}, [copyText, currentSource]);

	const handleDownload = () => {
		downloadBlob(`${safeFilename(title)}.${extension}`, new Blob([currentSource], { type: mimeType ?? "text/plain;charset=utf-8" }));
	};

	const handlePreview = () => {
		setMode("preview");
	};

	const handleEdit = () => {
		prevModeBeforeEditRef.current = displayMode;
		setDraft(appliedSource);
		setEditing(true);
		setMode(canPreview ? "split" : "source");
	};

	const handleCancel = () => {
		setEditing(false);
		setDraft(appliedSource);
		setModeState(prevModeBeforeEditRef.current);
	};

	const handleSave = () => {
		setEditedSource(draft);
		setEditing(false);
		setMode(prevModeBeforeEditRef.current === "split" ? "split" : "preview");
	};

	const handleReset = () => {
		setEditedSource(null);
		setDraft(code);
		setEditing(false);
	};

	const content = (isFullscreen: boolean) => (
		<div data-inno-content-block="artifact" className={cn("inno-markdown-artifact-content min-w-0 max-h-[34rem] overflow-auto bg-[var(--inno-content-surface)]", isFullscreen && "is-fullscreen h-full max-h-none")} style={!isFullscreen && maxHeight ? { maxHeight } : undefined}>
			{displayMode === "preview" ? renderPreview(currentSource, isFullscreen) : null}
			{displayMode === "source" ? <ArtifactSource source={currentSource} editing={editing} wrapped={wrapped} isFullscreen={isFullscreen} onChange={setDraft} onApply={handleSave} onCancel={handleCancel} /> : null}
			{displayMode === "split" ? (
				<div className={cn("inno-markdown-artifact-split grid min-w-0 min-h-[16rem] grid-cols-2 @max-[520px]/card:grid-cols-1 @max-[520px]/card:[&>*:first-child]:border-b @max-[520px]/card:[&>*:first-child]:border-inno-border", isFullscreen && "h-full min-h-0")}>
					<div className="inno-markdown-artifact-pane min-w-0 overflow-auto bg-[var(--inno-content-surface)]">{renderPreview(currentSource, isFullscreen)}</div>
					<div className="inno-markdown-artifact-pane min-w-0 overflow-auto bg-[var(--inno-content-surface)]"><ArtifactSource source={currentSource} editing={editing} wrapped={wrapped} isFullscreen={isFullscreen} onChange={setDraft} onApply={handleSave} onCancel={handleCancel} /></div>
				</div>
			) : null}
		</div>
	);

	const renderToolbar = (toolbarMoreId: string, isFullscreen = false) => toolbarEnabled ? (
		<ArtifactToolbar
			canPreview={canPreview}
			isIncomplete={isIncomplete}
			isFullscreen={isFullscreen}
			editing={editing}
			wrapped={wrapped}
			copied={copied}
			copyEnabled={copyEnabled}
			downloadEnabled={downloadEnabled}
			fullscreenEnabled={fullscreenEnabled}
			moreOpen={moreOpen && isFullscreen === fullscreen}
			moreId={toolbarMoreId}
			hasEditedSource={editedSource !== null && editedSource !== code}
			onSplit={() => setMode("split")}
			onMoreOpenChange={setMoreOpen}
			onWrap={() => setWrapped((value) => !value)}
			onApply={handleSave}
			onCancel={handleCancel}
			onEdit={handleEdit}
			onRestore={handleReset}
			onCopy={() => void handleCopy()}
			onDownload={handleDownload}
			onFullscreen={() => { setMoreOpen(false); setCollapsed(false); setFullscreen(true); }}
			toolbarAction={toolbarAction}
		/>
	) : null;

	return (
		<Fragment>
			<div data-inno-artifact={language} data-inno-content-block="artifact" className="inno-markdown-content-block inno-markdown-content-block--artifact @container/card">
				<div className={cn(MARKDOWN_CONTENT_HEADER_CLASS, "@max-[720px]/card:gap-0.5 @max-[355px]/card:h-auto @max-[355px]/card:flex-wrap @max-[355px]/card:py-1.5", collapsed && "border-b-transparent")}>
					<CardTitleToggle
						language={language}
						title={title}
						collapsed={collapsed}
						disabled={editing}
						modified={editedSource !== null && editedSource !== code}
						bodyId={bodyId}
						onToggle={() => setCollapsed((prev) => !prev)}
					/>
					{toolbarEnabled && !collapsed && !editing && !isIncomplete ? (
						<ArtifactViewSwitcher
							displayMode={displayMode}
							canPreview={canPreview}
							onPreview={handlePreview}
							onSource={() => setMode("source")}
							onSplit={() => setMode("split")}
						/>
					) : null}
					{isIncomplete ? <span className={MARKDOWN_CONTENT_STATUS_CLASS}>{t("markdown.generating", "生成中")}</span> : null}
					{renderToolbar(moreId, false)}
				</div>
				<CardCollapseBody id={bodyId} open={!collapsed}>
					{content(false)}
				</CardCollapseBody>
			</div>

			<MarkdownFullscreenDialog
				open={fullscreen}
				title={title}
				titleLeading={<ContentCardIcon language={language} size={24} />}
				titleExtra={toolbarEnabled && !editing && !isIncomplete ? (
					<ArtifactViewSwitcher
						displayMode={displayMode}
						canPreview={canPreview}
						isFullscreen
						onPreview={handlePreview}
						onSource={() => setMode("source")}
						onSplit={() => setMode("split")}
					/>
				) : null}
				ariaLabel={`${title} ${t("markdown.fullscreen", "全屏预览")}`}
				closeLabel={t("markdown.exitFullscreen", "退出全屏")}
				onClose={() => setFullscreen(false)}
				actions={renderToolbar(fullscreenMoreId, true)}
			>
				{content(true)}
			</MarkdownFullscreenDialog>
		</Fragment>
	);
}

function useSvgArtifactControls(source: string) {
	const streamdownContext = useContext(StreamdownContext);
	const { zoom, pan, onZoomChange, onPanChange, onReset } = useSvgZoom(source);
	const showZoomControls = markdownControlEnabled(streamdownContext.controls, "code", "panZoom");
	return { zoom, pan, onZoomChange, onPanChange, onReset, showZoomControls };
}

function HtmlPreview({ html, title, interactiveEnabled, fullscreen, inlineHost }: {
	html: string;
	title: string;
	interactiveEnabled: boolean;
	fullscreen: boolean;
	inlineHost: RefObject<HTMLDivElement | null>;
}) {
	const dialogHost = useRef<HTMLDivElement>(null);
	const reuseFrame = fullscreen && typeof Element !== "undefined" && typeof Element.prototype.moveBefore === "function";
	useLayoutEffect(() => {
		if (!reuseFrame) return;
		const inline = inlineHost.current;
		const dialog = dialogHost.current;
		const frame = inline?.querySelector("iframe");
		if (!inline || !dialog || !frame) return;
		// A normal DOM insertion reloads srcdoc and reruns interactive scripts.
		// Keep the same isolated browsing context, including its scroll and form
		// state. Return it before the existing fullscreen portal is removed.
		dialog.moveBefore(frame, null);
		return () => {
			if (inline.isConnected && frame.parentElement === dialog) inline.moveBefore(frame, null);
		};
	}, [reuseFrame, inlineHost]);

	return (
		<div ref={fullscreen ? dialogHost : inlineHost} className="inno-markdown-html-preview relative h-full min-h-[16rem]">
			{!reuseFrame ? <RestrictedHtmlFrame html={html} title={title} allowScripts={interactiveEnabled && htmlRequiresInteraction(html)} /> : null}
		</div>
	);
}

export function HtmlArtifactRenderer(props: CustomRendererProps) {
	const { t } = useTranslation();
	const inlineHost = useRef<HTMLDivElement>(null);
	const title = extractHtmlTitle(props.code) || t("markdown.htmlPreview", "HTML 预览");
	const [interactiveSource, setInteractiveSource] = useState<string | null>(null);
	return (
		<ArtifactShell
			{...props}
			title={title}
			extension="html"
			mimeType="text/html;charset=utf-8"
			renderToolbarAction={(source) => {
			if (!htmlRequiresInteraction(source)) return null;
			const interactiveEnabled = interactiveSource === source;
			return (
				<ToolbarIconButton
					label={interactiveEnabled ? t("markdown.resetInteractivePreview", "重置交互预览") : t("markdown.enableInteractive", "启用交互预览")}
					title={interactiveEnabled
						? t("markdown.resetInteractivePreviewHint", "点击后停止脚本执行，恢复受限预览")
						: t("markdown.interactivePreviewHint", "点击后将在受限沙盒中启用脚本和交互事件")}
					showLabel
					active={interactiveEnabled}
					onClick={() => setInteractiveSource((current) => current === source ? null : source)}
				>
					{interactiveEnabled ? <RotateCcw size={14} /> : <Play size={14} />}
				</ToolbarIconButton>
			);
		}}
			renderPreview={(source, fullscreen) => (
				<HtmlPreview html={source} title={title} interactiveEnabled={interactiveSource === source}
					fullscreen={fullscreen} inlineHost={inlineHost} />
			)}
		/>
	);
}

export function SvgArtifactRenderer(props: CustomRendererProps) {
	const { t } = useTranslation();
	const { zoom, pan, onZoomChange, onPanChange, onReset, showZoomControls } = useSvgArtifactControls(props.code);
	const title = t("markdown.svgImage", "SVG 图像");
	const invalidMessage = t("markdown.invalidSvg", "SVG 格式有误");
	const renderSvg = (source: string, isFullscreen: boolean) => (
		<SvgPreviewFrame
			svg={sanitizeSvgMarkup(source)}
			title={title}
			invalidMessage={invalidMessage}
			zoom={zoom}
			pan={pan}
			onPanChange={onPanChange}
			onZoomChange={onZoomChange}
			onReset={onReset}
			showZoomControls={showZoomControls}
			isFullscreen={isFullscreen}
		/>
	);
	return <ArtifactShell
		{...props}
		title={title}
		extension="svg"
		mimeType="image/svg+xml;charset=utf-8"
		renderPreview={renderSvg}
	/>;
}

function AsyncSvgPreview({
	source,
	title,
	isIncomplete,
	invalidMessage,
	zoom,
	pan,
	onPanChange,
	onZoomChange,
	onReset,
	showZoomControls,
	isFullscreen,
	render,
}: {
	source: string;
	title: string;
	isIncomplete: boolean;
	invalidMessage: string;
	zoom: number;
	pan: SvgPan;
	onPanChange: (nextPan: SvgPan) => void;
	onZoomChange: (delta: number) => void;
	onReset: () => void;
	showZoomControls: boolean;
	isFullscreen?: boolean;
	render: (source: string, signal: AbortSignal) => Promise<string>;
}) {
	const { t } = useTranslation();
	const [svg, setSvg] = useState<string | null>(null);
	const [error, setError] = useState("");
	const [loading, setLoading] = useState(() => !isIncomplete && source.trim().length > 0);

	useEffect(() => {
		if (isIncomplete || !source.trim()) return;
		const controller = new AbortController();
		setLoading(true);
		setError("");
		render(source, controller.signal)
			.then((value) => {
				if (!controller.signal.aborted) {
					const sanitized = sanitizeSvgMarkup(value);
					setSvg(sanitized);
					if (!sanitized) setError(invalidMessage);
				}
			})
			.catch((reason: unknown) => {
				if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
			})
			.finally(() => {
				if (!controller.signal.aborted) setLoading(false);
			});
		return () => controller.abort();
	}, [isIncomplete, invalidMessage, render, source]);

	if (isIncomplete || loading || (!svg && !error && source.trim().length > 0)) return <div className={MARKDOWN_PREVIEW_STATUS_CLASS} role="status">{t("markdown.generatingChart", "正在生成图表…")}</div>;
	if (error) return <SvgPreviewError message={error} />;
	return (
		<SvgPreviewFrame
			svg={svg}
			title={title}
			invalidMessage={invalidMessage}
			zoom={zoom}
			pan={pan}
			onPanChange={onPanChange}
			onZoomChange={onZoomChange}
			onReset={onReset}
			showZoomControls={showZoomControls}
			isFullscreen={isFullscreen}
		/>
	);
}

type VizModule = typeof import("@viz-js/viz");
let vizPromise: ReturnType<VizModule["instance"]> | undefined;

async function renderGraphviz(source: string): Promise<string> {
	if (!vizPromise) {
		vizPromise = import("@viz-js/viz")
			.then((module) => module.instance())
			.catch((err) => {
				vizPromise = undefined;
				throw err;
			});
	}
	const viz = await vizPromise;
	return viz.renderString(source, { format: "svg" });
}

export function GraphvizArtifactRenderer(props: CustomRendererProps) {
	const { t } = useTranslation();
	const { zoom, pan, onZoomChange, onPanChange, onReset, showZoomControls } = useSvgArtifactControls(props.code);
	const title = t("markdown.graphvizChart", "Graphviz 图表");
	const invalidMessage = t("markdown.invalidSvg", "SVG 格式有误");
	const renderer = useCallback((source: string) => renderGraphviz(source), []);
	return (
		<ArtifactShell
			{...props}
			title={title}
			extension="dot"
			renderPreview={(source, isFullscreen) => (
				<AsyncSvgPreview
					source={source}
					title={title}
					isIncomplete={props.isIncomplete}
					invalidMessage={invalidMessage}
					zoom={zoom}
					pan={pan}
					onPanChange={onPanChange}
					onZoomChange={onZoomChange}
					onReset={onReset}
					showZoomControls={showZoomControls}
					isFullscreen={isFullscreen}
					render={renderer}
				/>
			)}
		/>
	);
}

const PLANTUML_SERVER = "https://www.plantuml.com/plantuml/svg";

export function PlantUmlArtifactRenderer(props: CustomRendererProps) {
	const { t } = useTranslation();
	const { zoom, pan, onZoomChange, onPanChange, onReset, showZoomControls } = useSvgArtifactControls(props.code);
	const title = t("markdown.plantumlChart", "PlantUML 图表（公共服务渲染）");
	const invalidMessage = t("markdown.invalidSvg", "SVG 格式有误");
	// Require explicit user opt-in before transmitting diagram source to the
	// public plantuml.com server so private/prompt-injected content is never
	// exfiltrated automatically on render.
	const [approvedSource, setApprovedSource] = useState<string | null>(null);
	const tRef = useRef(t);
	tRef.current = t;
	// Keep the fetch callback identity stable across zoom/pan re-renders so
	// changing view scale never re-requests plantuml.com or flashes loading.
	const renderer = useCallback(async (source: string, signal: AbortSignal) => {
		const { default: plantumlEncoder } = await import("plantuml-encoder");
		const response = await apiRawFetch(`${PLANTUML_SERVER}/${plantumlEncoder.encode(source)}`, { signal });
		if (!response.ok) {
			throw new Error(response.status === 400
				? tRef.current("markdown.plantumlSyntaxError", "PlantUML 语法有误，无法生成图表。")
				: tRef.current("markdown.plantumlServerError", "PlantUML 服务返回 {{status}}", { status: response.status }));
		}
		return response.text();
	}, []);
	return (
		<ArtifactShell
			{...props}
			title={title}
			extension="puml"
			renderPreview={(source, isFullscreen) => {
				if (approvedSource !== source) {
					return (
						<div className={cn(MARKDOWN_PREVIEW_STATUS_CLASS, "flex-col gap-2 py-6")} role="status">
							<p className="text-xs text-[var(--inno-text-muted)]">
								{t("markdown.plantumlConsentHint", "PlantUML 预览需要将图表源码发送至公共服务 plantuml.com 渲染。")}
							</p>
							<button
								type="button"
								className="inline-flex items-center gap-1.5 rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--inno-text)] hover:bg-[var(--inno-surface-hover)]"
								onClick={() => setApprovedSource(source)}
							>
								<Play size={13} />
								{t("markdown.plantumlRenderAction", "发送并渲染 PlantUML")}
							</button>
						</div>
					);
				}
				return (
					<AsyncSvgPreview
						source={source}
						title={title}
						isIncomplete={props.isIncomplete}
						invalidMessage={invalidMessage}
						zoom={zoom}
						pan={pan}
						onPanChange={onPanChange}
						onZoomChange={onZoomChange}
						onReset={onReset}
						showZoomControls={showZoomControls}
						isFullscreen={isFullscreen}
						render={renderer}
					/>
				);
			}}
		/>
	);
}

interface EChartsInstance {
	setOption(option: unknown, notMerge?: boolean): void;
	resize(): void;
	dispose(): void;
}

interface ParsedEChartsOption {
	option: unknown | null;
	error: string;
}

const UNSAFE_ECHARTS_URL_RE = /\b(?:https?:|javascript:|data:text\/html|data:image\/svg\+xml|blob:|file:)|^\/\/|^\/api\//i;
const ECHARTS_MAX_DEPTH = 32;

/**
 * Walks a parsed ECharts option and rejects any string that smuggles in an
 * external, script, or API URL. Runs on the decoded values (not raw JSON text)
 * so escapes cannot bypass the check, and fails closed when nesting exceeds
 * `ECHARTS_MAX_DEPTH`.
 */
function containsUnsafeUrl(value: unknown, depth = 0): boolean {
	if (depth > ECHARTS_MAX_DEPTH) return true;
	if (typeof value === "string") {
		const text = value.trim();
		// ECharts unwraps image symbols before resolving the URL against the document.
		if (/^image:\/\//i.test(text)) return !/^image:\/\/data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/]+=*$/i.test(text);
		return UNSAFE_ECHARTS_URL_RE.test(text);
	}
	if (Array.isArray(value)) return value.some((item) => containsUnsafeUrl(item, depth + 1));
	if (value && typeof value === "object") {
		return Object.values(value as Record<string, unknown>).some((item) => containsUnsafeUrl(item, depth + 1));
	}
	return false;
}

function sanitizeEChartsTooltipObject(tooltip: Record<string, unknown>): Record<string, unknown> {
	const next: Record<string, unknown> = { ...tooltip };
	// Force Canvas/SVG richText tooltip rendering so ECharts never writes
	// untrusted tooltip markup into `el.innerHTML` in the main app origin.
	next.renderMode = "richText";
	delete next.extraCssText;
	if (typeof next.formatter === "string" && /[<>]/.test(next.formatter)) {
		// Strip HTML tags from string formatters while preserving ECharts
		// template placeholders like `{a}`, `{b}`, `{c}`, `{d}`.
		next.formatter = next.formatter.replace(/<[^>]*>/g, "");
	}
	return next;
}

function sanitizeEChartsNode(value: unknown, depth = 0): unknown {
	if (depth > ECHARTS_MAX_DEPTH || value === null || typeof value !== "object") return value;
	if (Array.isArray(value)) return value.map((item) => sanitizeEChartsNode(item, depth + 1));
	const record = value as Record<string, unknown>;
	const out: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(record)) {
		if (key === "extraCssText") continue;
		if (key === "tooltip" && entry && typeof entry === "object") {
			if (Array.isArray(entry)) {
				out[key] = entry.map((item) => (
					item && typeof item === "object" && !Array.isArray(item)
						? sanitizeEChartsTooltipObject(sanitizeEChartsNode(item, depth + 1) as Record<string, unknown>)
						: sanitizeEChartsNode(item, depth + 1)
				));
			} else {
				out[key] = sanitizeEChartsTooltipObject(sanitizeEChartsNode(entry, depth + 1) as Record<string, unknown>);
			}
			continue;
		}
		out[key] = sanitizeEChartsNode(entry, depth + 1);
	}
	return out;
}

function sanitizeEChartsOption(option: Record<string, unknown>): Record<string, unknown> {
	const sanitized = sanitizeEChartsNode(option) as Record<string, unknown>;
	// Ensure root tooltip never defaults to ECharts' `renderMode: "auto"` (-> "html").
	if (!("tooltip" in sanitized)) {
		sanitized.tooltip = { renderMode: "richText" };
	} else if (sanitized.tooltip && typeof sanitized.tooltip === "object" && !Array.isArray(sanitized.tooltip)) {
		sanitized.tooltip = sanitizeEChartsTooltipObject(sanitized.tooltip as Record<string, unknown>);
	}
	if (sanitized.baseOption && typeof sanitized.baseOption === "object" && !Array.isArray(sanitized.baseOption)) {
		sanitized.baseOption = sanitizeEChartsOption(sanitized.baseOption as Record<string, unknown>);
	}
	return sanitized;
}

function parseEChartsOption(source: string, t: ReturnType<typeof useTranslation>["t"]): ParsedEChartsOption {
	if (!source.trim()) return { option: null, error: "" };
	try {
		const option = JSON.parse(source);
		if (!option || typeof option !== "object" || Array.isArray(option)) {
			throw new Error(t("markdown.invalidEchartsJson", "ECharts 配置不是有效 JSON"));
		}
		if (containsUnsafeUrl(option)) {
			throw new Error(t("markdown.unsafeEchartsConfig", "图表配置包含不安全的外部资源地址。"));
		}
		return { option: sanitizeEChartsOption(option as Record<string, unknown>), error: "" };
	} catch (reason) {
		return {
			option: null,
			error: reason instanceof Error ? reason.message : t("markdown.invalidEchartsJson", "ECharts 配置不是有效 JSON"),
		};
	}
}

/** `height` overrides the stylesheet's fixed host height (for charts inside smaller surfaces). */
function EChartsPreview({ source, isIncomplete, height, isFullscreen = false }: { source: string; isIncomplete: boolean; height?: string; isFullscreen?: boolean }) {
	const { t } = useTranslation();
	const hostRef = useRef<HTMLDivElement>(null);
	const chartRef = useRef<EChartsInstance | null>(null);
	const parsed = useMemo(() => parseEChartsOption(source, t), [source, t]);
	const [runtimeError, setRuntimeError] = useState("");

	useEffect(() => {
		const host = hostRef.current;
		if (isIncomplete || parsed.error || parsed.option === null || !host) {
			chartRef.current?.dispose();
			chartRef.current = null;
			return;
		}

		let cancelled = false;
		let rafId = 0;
		let deferTimer = 0;
		setRuntimeError("");
		const runResize = () => {
			rafId = 0;
			deferTimer = 0;
			if (!cancelled) chartRef.current?.resize();
		};
		// The observer must live in this effect, not a mount-only one: when the
		// component mounts on an incomplete streaming fence, hostRef is still
		// null and an empty-deps effect would never attach once the host div
		// appears on completion. Coalesce resize via rAF and defer while a
		// column splitter is being dragged to avoid 60fps SVG chart redraws.
		const observer = typeof ResizeObserver === "undefined"
			? null
			: new ResizeObserver(() => {
				const dragging = typeof document !== "undefined"
					&& (document.body.classList.contains("workspace-resizing")
						|| document.body.classList.contains("inno-ui-resizing-columns"));
				if (dragging) {
					if (rafId !== 0) {
						window.cancelAnimationFrame(rafId);
						rafId = 0;
					}
					if (deferTimer !== 0) window.clearTimeout(deferTimer);
					deferTimer = window.setTimeout(runResize, 150);
					return;
				}
				if (deferTimer !== 0) {
					window.clearTimeout(deferTimer);
					deferTimer = 0;
				}
				if (rafId === 0) rafId = window.requestAnimationFrame(runResize);
			});
		observer?.observe(host);
		void import("echarts").then((echarts) => {
			if (cancelled || !hostRef.current) return;
			const chart = chartRef.current ?? (echarts.init(host, undefined, { renderer: "svg" }) as EChartsInstance);
			chartRef.current = chart;
			chart.setOption(parsed.option, true);
		}).catch((reason: unknown) => {
			if (!cancelled) setRuntimeError(reason instanceof Error ? reason.message : String(reason));
		});
		return () => {
			cancelled = true;
			if (rafId !== 0) window.cancelAnimationFrame(rafId);
			if (deferTimer !== 0) window.clearTimeout(deferTimer);
			observer?.disconnect();
		};
	}, [isIncomplete, parsed]);

	useEffect(() => () => {
		chartRef.current?.dispose();
		chartRef.current = null;
	}, []);

	if (isIncomplete) return <div className={MARKDOWN_PREVIEW_STATUS_CLASS} role="status">{t("markdown.generatingChart", "正在生成图表…")}</div>;
	return (
		<div className={cn("inno-markdown-echarts-preview relative min-h-[16rem] bg-[var(--inno-content-surface)]", isFullscreen && "h-full min-h-0")} style={height ? { minHeight: 0 } : undefined}>
			<div ref={hostRef} className={cn("inno-markdown-echarts-host h-[20rem] w-full", isFullscreen && "h-full min-h-0")} style={height ? { height } : undefined} />
			{parsed.error || runtimeError ? <div role="alert" className="inno-markdown-preview-error m-3 flex min-h-0 items-center justify-start rounded-lg border border-[var(--inno-danger-border)] bg-[var(--inno-danger-bg)] p-4 text-left text-[length:var(--inno-font-size-body-xs)] text-[var(--inno-danger)]">{parsed.error || runtimeError}</div> : null}
		</div>
	);
}

export function EChartsArtifactRenderer(props: CustomRendererProps) {
	const { t } = useTranslation();
	return (
		<ArtifactShell
			{...props}
			title={t("markdown.echartsChart", "ECharts 图表")}
			extension="json"
			mimeType="application/json;charset=utf-8"
			renderPreview={(source, isFullscreen) => <EChartsPreview source={source} isIncomplete={props.isIncomplete} isFullscreen={isFullscreen} />}
		/>
	);
}
