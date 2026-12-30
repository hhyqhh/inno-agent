import { ThemeProvider } from "@openuidev/intelligent-ui-library";
import { Renderer } from "@openuidev/react-lang";
import type { ActionEvent, OpenUIError, ParseResult } from "@openuidev/react-lang";
import { Code, Copy, Download, Maximize2 } from "lucide-react";
import { Component, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StreamdownContext, type CustomRendererProps } from "streamdown";
import { useChatStore } from "../../../stores/chat-store.js";
import { usePluginsStore } from "../../../stores/plugins-store.js";
import { useSessionsStore } from "../../../stores/sessions-store.js";
import { useThemeStore } from "../../../stores/theme-store.js";
import { createWebLogger } from "../../../utils/logger.js";
import { Button, pushNotice, useCopyText, WorkingLogo } from "../../ui/index.js";
import {
	MarkdownFullscreenDialog,
	MarkdownToolbar,
	ToolbarIconButton,
	downloadBlob,
	markdownControlEnabled,
	markdownToolbarEnabled,
} from "../shared.js";
import { MarkdownStreamingContext } from "../streaming-context.js";
import { getGenerativeUiLibrary } from "./library.js";
import { INNO_OPENUI_DARK_THEME, INNO_OPENUI_LIGHT_THEME } from "./theme.js";

const openuiLogger = createWebLogger("openui");
// Align OpenUI's hardcoded px typography (25px xl titles, 16px Markdown/Text/
// Quote) with Inno's `--inno-ui-font-size` (14px comfortable / 13px compact)
// without touching the ratcheted legacy CSS files.
const OPENUI_TYPE_SCALE_CLASS = [
	"text-[length:var(--inno-ui-font-size)]",
	"[&_.openui-intelligent-title--size-sm]:text-[length:var(--inno-ui-font-size)]!",
	"[&_.openui-intelligent-title--size-md]:text-[length:calc(var(--inno-ui-font-size)*1.12)]!",
	"[&_.openui-intelligent-title--size-lg]:text-[length:calc(var(--inno-ui-font-size)*1.22)]!",
	"[&_.openui-intelligent-title--size-xl]:text-[length:calc(var(--inno-ui-font-size)*1.32)]!",
	"[&_.openui-intelligent-title--size-xl]:tracking-[-0.01em]!",
	"[&_.openui-intelligent-title--size-2xl]:text-[length:calc(var(--inno-ui-font-size)*1.55)]!",
	"[&_.openui-intelligent-title--size-3xl]:text-[length:calc(var(--inno-ui-font-size)*1.8)]!",
	"[&_.openui-intelligent-text--size-xs]:text-[length:calc(var(--inno-ui-font-size)*0.85)]!",
	"[&_.openui-intelligent-text--size-sm]:text-[length:calc(var(--inno-ui-font-size)*0.93)]!",
	"[&_.openui-intelligent-text--size-md]:text-[length:var(--inno-ui-font-size)]!",
	"[&_.openui-intelligent-text--size-default]:text-[length:var(--inno-ui-font-size)]!",
	"[&_.openui-intelligent-text--size-lg]:text-[length:calc(var(--inno-ui-font-size)*1.08)]!",
	"[&_.openui-intelligent-markdown]:text-[length:var(--inno-ui-font-size)]!",
	"[&_.openui-intelligent-markdown-heading--level-1]:text-[length:calc(var(--inno-ui-font-size)*1.32)]!",
	"[&_.openui-intelligent-markdown-heading--level-2]:text-[length:calc(var(--inno-ui-font-size)*1.22)]!",
	"[&_.openui-intelligent-markdown-heading--level-3]:text-[length:calc(var(--inno-ui-font-size)*1.12)]!",
	"[&_.openui-intelligent-markdown-heading--level-4]:text-[length:calc(var(--inno-ui-font-size)*1.04)]!",
	"[&_.openui-intelligent-markdown-code]:text-[0.86em]!",
	"[&_.openui-intelligent-quote-text]:text-[length:var(--inno-ui-font-size)]!",
	"[&_.openui-intelligent-radio-group-text]:text-[length:var(--inno-ui-font-size)]!",
	"[&_.openui-intelligent-list]:text-[length:var(--inno-ui-font-size)]!",
].join(" ");
const MAX_FALLBACK_KEYS = 64;
const attemptedFallbackKeys = new Set<string>();

function recordFallbackAttempt(key: string): boolean {
	if (attemptedFallbackKeys.has(key)) return false;
	if (attemptedFallbackKeys.size >= MAX_FALLBACK_KEYS) {
		const oldest = attemptedFallbackKeys.values().next().value;
		if (oldest !== undefined) attemptedFallbackKeys.delete(oldest);
	}
	attemptedFallbackKeys.add(key);
	return true;
}

function extractOpenUiCardHint(code: string): string {
	const titleMatch = /\bTitle\(\s*"([^"\n]{1,32})"/.exec(code);
	if (titleMatch) return titleMatch[1].trim();
	const firstLine = code.split("\n").map((line) => line.trim()).find(Boolean) ?? "";
	return firstLine.length > 32 ? `${firstLine.slice(0, 32)}…` : firstLine;
}

function formatCompactErrorSummary(errorDetails: string[]): string {
	const top = errorDetails.slice(0, 2).map((item) => (item.length > 120 ? `${item.slice(0, 120)}…` : item));
	const remaining = errorDetails.length - top.length;
	return remaining > 0 ? `${top.join("; ")} (+${remaining})` : top.join("; ");
}

/** @internal Exposed for unit tests to reset per-turn fallback deduplication. */
export function resetOpenUiFallbackAttemptsForTest(): void {
	attemptedFallbackKeys.clear();
}

export class OpenUiErrorBoundary extends Component<
	{ onCrash?: (error: Error) => void; children: ReactNode },
	{ hasError: boolean }
> {
	state = { hasError: false };

	static getDerivedStateFromError(): { hasError: boolean } {
		return { hasError: true };
	}

	componentDidCatch(error: Error, info: ErrorInfo): void {
		openuiLogger.warn("OpenUI render threw; hiding card", {
			message: error.message,
			stack: info.componentStack?.slice(0, 300),
		});
		this.props.onCrash?.(error);
	}

	render(): ReactNode {
		if (this.state.hasError) return null;
		return this.props.children;
	}
}

function formatOpenUiError(error: OpenUIError): string {
	const target = [error.statementId, error.component, error.path].filter(Boolean).join(" ");
	return target ? `${target}: ${error.message}` : error.message;
}

/**
 * Renders a ```openui-lang fence as a bare inline card using
 * `@openuidev/intelligent-ui-library`, themed through its scoped
 * `ThemeProvider` mapped onto `--inno-*` tokens.
 *
 * High-risk groups (`HtmlView`, `Image`/`YouTube`, `Form`/`@ToAssistant`) are
 * excluded from the runtime library unless explicitly enabled in
 * `plugins.generativeUi.capabilities`. Even when `forms` is enabled, actions
 * copy the formatted request for user review instead of silently triggering a
 * new agent turn.
 */
export function OpenUILangCardRenderer(props: CustomRendererProps) {
	const { t } = useTranslation();
	const controls = useContext(StreamdownContext).controls;
	const toolbarEnabled = markdownToolbarEnabled(controls, "code");
	const copyEnabled = markdownControlEnabled(controls, "code", "copy");
	const downloadEnabled = markdownControlEnabled(controls, "code", "download");
	const fullscreenEnabled = markdownControlEnabled(controls, "code", "fullscreen");
	const { copied, copyText } = useCopyText();
	const colorMode = useThemeStore((state) => state.current);
	const hasLoadedPlugins = usePluginsStore((state) => state.hasLoaded);
	const htmlView = usePluginsStore(
		(state) => state.plugins.find((plugin) => plugin.id === "generative-ui")?.config?.generativeUiCapabilities?.htmlView === true,
	);
	const externalMedia = usePluginsStore(
		(state) => state.plugins.find((plugin) => plugin.id === "generative-ui")?.config?.generativeUiCapabilities?.externalMedia === true,
	);
	const forms = usePluginsStore(
		(state) => state.plugins.find((plugin) => plugin.id === "generative-ui")?.config?.generativeUiCapabilities?.forms === true,
	);

	useEffect(() => {
		if (!hasLoadedPlugins) {
			void usePluginsStore.getState().load();
		}
	}, [hasLoadedPlugins]);

	const capabilities = useMemo(
		() => ({ htmlView, externalMedia, forms }),
		[htmlView, externalMedia, forms],
	);
	const activeLibrary = useMemo(() => getGenerativeUiLibrary(capabilities), [capabilities]);

	const turnStreaming = useContext(MarkdownStreamingContext);
	// Combine Streamdown's fence flag with the owning turn's streaming state so
	// an unclosed fence at turn end/abort never stays stuck in a building state.
	const isBuilding = Boolean(props.isIncomplete) && turnStreaming;
	const code = props.code;
	const isSending = useChatStore((state) => state.isSending);
	// `Renderer` paints nothing until a `root` parses, so follow the parse
	// result instead of the DOM. Wait for the first parse callback before
	// treating `!hasRoot` as a fatal failure so initial mount never flashes empty.
	const [hasRoot, setHasRoot] = useState(false);
	const [parseSettled, setParseSettled] = useState(false);
	const [crashed, setCrashed] = useState(false);
	const [errorDetails, setErrorDetails] = useState<string[]>([]);
	const [showSource, setShowSource] = useState(false);
	const [fullscreen, setFullscreen] = useState(false);
	// Cross-fade gently when a live-building card settles; settled historical
	// cards start in "idle" so opening an existing conversation never animates.
	const [revealPhase, setRevealPhase] = useState<"idle" | "entering" | "shown">("idle");
	const cardRootRef = useRef<HTMLDivElement | null>(null);
	const everBuiltRef = useRef(isBuilding);
	if (isBuilding) everBuiltRef.current = true;
	const hasErrors = errorDetails.length > 0;
	const lastLoggedErrorRef = useRef("");
	const lastFatalLogRef = useRef(false);
	const isBuildingRef = useRef(isBuilding);
	isBuildingRef.current = isBuilding;
	const isFatalFailure = !isBuilding && (crashed || (parseSettled && !hasRoot));
	// Hold the calm placeholder across streaming AND the single settling tick
	// while the newly mounted Renderer parses the finished program, avoiding a
	// 0px height collapse without ever mounting Renderer mid-stream.
	const showBuildingCard = !showSource && (isBuilding || (everBuiltRef.current && !parseSettled));
	const isSettlingInlineMount = showBuildingCard && !isBuilding;
	const wasHoldingPlaceholderRef = useRef(showBuildingCard);
	const wasBuildingRef = useRef(isBuilding);

	// Use `useLayoutEffect` so the reveal event registers the scroll anchor and
	// enters `opacity-0` before `ResizeObserver` and paint — eliminating the
	// one-frame jump-to-bottom-then-snap-back flicker.
	useLayoutEffect(() => {
		const prevHolding = wasHoldingPlaceholderRef.current;
		const prevBuilding = wasBuildingRef.current;
		wasHoldingPlaceholderRef.current = showBuildingCard;
		wasBuildingRef.current = isBuilding;
		if (isBuilding) {
			setParseSettled(false);
			setHasRoot(false);
			setErrorDetails([]);
			setRevealPhase("idle");
			return;
		}
		// Anchor the scroll container as soon as a live-built card enters layout
		// (kept out of `display: none` so HtmlView iframes measure real geometry).
		if (prevBuilding && !showSource && !isFatalFailure) {
			cardRootRef.current?.dispatchEvent(new Event("inno:openui-card-reveal", { bubbles: true }));
		}
		if (showBuildingCard || !prevHolding || showSource || isFatalFailure || !hasRoot) return;
		if (!prevBuilding) {
			cardRootRef.current?.dispatchEvent(new Event("inno:openui-card-reveal", { bubbles: true }));
		}
		setRevealPhase("entering");
		const rafId = requestAnimationFrame(() => setRevealPhase("shown"));
		const doneTimer = setTimeout(() => setRevealPhase("idle"), 280);
		return () => {
			cancelAnimationFrame(rafId);
			clearTimeout(doneTimer);
		};
	}, [isBuilding, showBuildingCard, showSource, isFatalFailure, hasRoot]);
	// Track live `$variable` bindings so fullscreen inherits the user's dragged
	// state and writes changes back when closed.
	const latestStateRef = useRef<Record<string, unknown>>({});
	const fullscreenDirtyRef = useRef(false);
	const [inlineSync, setInlineSync] = useState<{ version: number; seed?: Record<string, unknown> }>({ version: 0 });
	const [fullscreenSeed, setFullscreenSeed] = useState<Record<string, unknown> | undefined>(undefined);

	const onParseResult = useCallback((result: ParseResult | null) => {
		setParseSettled(true);
		setHasRoot(result?.root != null);
	}, []);
	const onCrash = useCallback(() => setCrashed(true), []);
	const onError = useCallback((errors: OpenUIError[]) => {
		const blocking = errors.filter((error) => error.severity !== "warning").map(formatOpenUiError);
		setErrorDetails((prev) => (prev.length === blocking.length && prev.every((item, i) => item === blocking[i]) ? prev : blocking));
		if (!isBuildingRef.current && blocking.length > 0) {
			const signature = blocking.join(" | ");
			if (signature !== lastLoggedErrorRef.current) {
				lastLoggedErrorRef.current = signature;
				openuiLogger.warn("OpenUI partial render errors", { count: blocking.length, errors: blocking.slice(0, 5) });
			}
		} else if (blocking.length === 0) {
			lastLoggedErrorRef.current = "";
		}
	}, []);
	const handleStateUpdate = useCallback((source: "inline" | "fullscreen", next: Record<string, unknown>) => {
		const bindings: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(next)) {
			if (key.startsWith("$")) bindings[key] = value;
		}
		latestStateRef.current = bindings;
		if (source === "fullscreen") fullscreenDirtyRef.current = true;
	}, []);
	const onInlineStateUpdate = useCallback((next: Record<string, unknown>) => handleStateUpdate("inline", next), [handleStateUpdate]);
	const onFullscreenStateUpdate = useCallback((next: Record<string, unknown>) => handleStateUpdate("fullscreen", next), [handleStateUpdate]);

	const handleFormAction = useCallback((event: ActionEvent) => {
		const message = event.humanFriendlyMessage?.trim() || event.type;
		const payload = event.formState && Object.keys(event.formState).length > 0
			? `${message}\n\n${JSON.stringify(event.formState, null, 2)}`
			: message;
		void copyText(payload);
		pushNotice({
			kind: "toast",
			tone: "accent",
			title: t("markdown.openuiFormCopied", "已复制表单内容"),
			description: t("markdown.openuiFormCopiedDesc", "为避免静默发送新回合，提交内容已复制到剪贴板，请确认后粘贴发送。"),
		});
	}, [copyText, t]);

	const openFullscreen = () => {
		fullscreenDirtyRef.current = false;
		setFullscreenSeed(Object.keys(latestStateRef.current).length > 0 ? { ...latestStateRef.current } : undefined);
		setFullscreen(true);
	};
	const closeFullscreen = () => {
		setFullscreen(false);
		if (fullscreenDirtyRef.current) {
			fullscreenDirtyRef.current = false;
			setInlineSync((prev) => ({ version: prev.version + 1, seed: { ...latestStateRef.current } }));
		}
	};

	useEffect(() => {
		if (!isFatalFailure) {
			lastFatalLogRef.current = false;
			return;
		}
		if (!lastFatalLogRef.current) {
			lastFatalLogRef.current = true;
			openuiLogger.warn("OpenUI fatal failure; hiding card", {
				crashed,
				hasRoot,
				incompleteFence: Boolean(props.isIncomplete),
				errorCount: errorDetails.length,
			});
		}
		// Scheme B: only auto-retry in plain Markdown for a freshly streamed,
		// properly closed fence — never on historical loads or aborted turns.
		if (!everBuiltRef.current || props.isIncomplete) return;
		const sessionId = useSessionsStore.getState().currentSessionId;
		const lastQuestion = (useChatStore.getState().lastUserPrompt ?? "").trim();
		const fallbackKey = `${sessionId ?? "default"}::${lastQuestion.slice(0, 200)}`;
		if (!recordFallbackAttempt(fallbackKey)) return;
		const fallbackPrompt = lastQuestion
			? t(
				"markdown.openuiFallbackPromptWithQuestion",
				"上一条回答中的交互卡片未能成功渲染。请不要再使用 ```openui-lang，直接用清晰的 Markdown（文字、公式、表格或列表）完整回答我刚才的问题：\n\n{{question}}",
				{ question: lastQuestion.slice(0, 2000) },
			)
			: t(
				"markdown.openuiFallbackPrompt",
				"上一条回答中的交互卡片未能成功渲染。请不要再使用 ```openui-lang，直接用清晰的 Markdown（文字、公式、表格或列表）完整回答我刚才的问题。",
			);
		window.setTimeout(() => {
			if (useChatStore.getState().isSending) return;
			void useChatStore.getState().send(
				fallbackPrompt,
				undefined,
				sessionId ?? undefined,
				undefined,
				{ disableGenerativeUi: true },
			);
		}, 0);
	}, [isFatalFailure, crashed, hasRoot, props.isIncomplete, errorDetails.length, t]);

	const handleRepair = useCallback(() => {
		if (useChatStore.getState().isSending) return;
		const cardHint = extractOpenUiCardHint(code);
		const hint = cardHint ? `「${cardHint}」` : "";
		const errors = formatCompactErrorSummary(errorDetails);
		const repairPrompt = t(
			"markdown.openuiRepairPrompt",
			"请修复上一条 OpenUI 卡片{{hint}}的校验错误（{{errors}}），返回完整的 ```openui-lang 程序（必须定义 root = Col(...)）。",
			{ hint, errors },
		);
		void useChatStore.getState().send(repairPrompt);
	}, [errorDetails, code, t]);

	const renderThemed = (node: ReactNode) => (
		<div className={OPENUI_TYPE_SCALE_CLASS}>
			<ThemeProvider
				mode={colorMode}
				lightTheme={INNO_OPENUI_LIGHT_THEME}
				darkTheme={INNO_OPENUI_DARK_THEME}
			>
				{node}
			</ThemeProvider>
		</div>
	);

	// Skip mounting the inline Renderer while the fence is still streaming so
	// large cards do not re-parse/re-layout on every chunk and HtmlView iframes
	// never execute half-streamed HTML. Once settled, keep it mounted behind
	// `hidden` during source/preview toggles so dragged `$variable` values survive.
	const inlineCard = !isBuilding ? (
		<OpenUiErrorBoundary key={`inline-eb-${inlineSync.version}`} onCrash={onCrash}>
			{renderThemed(
				<Renderer
					key={`inline-${inlineSync.version}`}
					response={code}
					library={activeLibrary}
					isStreaming={false}
					initialState={inlineSync.seed}
					publishObservability={false}
					onParseResult={onParseResult}
					onError={onError}
					onStateUpdate={onInlineStateUpdate}
					onAction={forms ? handleFormAction : undefined}
				/>,
			)}
		</OpenUiErrorBoundary>
	) : null;
	const fullscreenCard = (
		<OpenUiErrorBoundary key="fullscreen-eb" onCrash={onCrash}>
			{renderThemed(
				<Renderer
					key="fullscreen"
					response={code}
					library={activeLibrary}
					isStreaming={false}
					initialState={fullscreenSeed}
					publishObservability={false}
					onStateUpdate={onFullscreenStateUpdate}
					onAction={forms ? handleFormAction : undefined}
				/>,
			)}
		</OpenUiErrorBoundary>
	);

	if (isFatalFailure) return null;

	const showFadingPlaceholder = !showSource && !showBuildingCard && revealPhase !== "idle";
	const revealClass = revealPhase === "entering"
		? "opacity-0 translate-y-1 transition-[opacity,transform] duration-[280ms] ease-out motion-reduce:translate-y-0 motion-reduce:opacity-100 motion-reduce:transition-none"
		: revealPhase === "shown"
			? "opacity-100 translate-y-0 transition-[opacity,transform] duration-[280ms] ease-out motion-reduce:transition-none"
			: "";
	const placeholderBody = (
		<div
			role={showBuildingCard ? "status" : undefined}
			aria-live={showBuildingCard ? "polite" : undefined}
			className="flex items-center gap-2 text-xs font-medium text-inno-text-muted"
		>
			<WorkingLogo />
			<span>{t("markdown.openuiBuilding", "正在构建交互界面…")}</span>
		</div>
	);
	const content = (
		<>
			{showSource ? <Source code={code} /> : null}
			{!showSource && !isBuilding && hasRoot && hasErrors ? (
				<div
					className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-inno-warning-border bg-inno-warning-bg px-3 py-1.5 text-xs text-inno-warning"
					role="status"
				>
					<span>{t("markdown.openuiNotice", "部分内容无法渲染，已显示可渲染的部分。")}</span>
					<span className="min-w-0 break-all font-mono text-[11px] opacity-80">{errorDetails[0]}</span>
					<Button
						size="xs"
						variant="secondary"
						disabled={isSending}
						onClick={handleRepair}
						className="ml-auto shrink-0"
					>
						{t("markdown.openuiRepair", "让 AI 修复")}
					</Button>
				</div>
			) : null}
			<div className={showBuildingCard ? "relative min-h-[24rem]" : "relative"}>
				{showBuildingCard ? (
					<div
						aria-busy="true"
						className={
							isSettlingInlineMount
								? "pointer-events-none absolute inset-0 z-10 flex min-h-[24rem] items-center justify-center rounded-xl border border-dashed border-inno-border bg-inno-surface-muted/30 px-6 py-8"
								: "flex min-h-[24rem] items-center justify-center rounded-xl border border-dashed border-inno-border bg-inno-surface-muted/30 px-6 py-8"
						}
					>
						{placeholderBody}
					</div>
				) : null}
				{/* Never mount Renderer/HtmlView inside `hidden` (`display: none`) on first
				    commit: Chromium can parse srcdoc scripts with `innerWidth > 0` while
				    `canvas.getBoundingClientRect()` is still 0x0 and never fire `resize`
				    after un-hiding, freezing fallback canvas dimensions and skewing pointer
				    coordinates. Reserve `hidden` strictly for source toggles / streaming. */}
				<div
					hidden={showSource || isBuilding}
					className={isSettlingInlineMount ? "pointer-events-none opacity-0 translate-y-1 motion-reduce:translate-y-0" : revealClass}
				>
					{inlineCard}
				</div>
				{showFadingPlaceholder ? (
					<div
						aria-hidden="true"
						className={`pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden rounded-xl border border-dashed border-inno-border bg-inno-surface-muted/30 px-6 py-8 transition-opacity duration-[220ms] ease-out motion-reduce:hidden ${revealPhase === "entering" ? "opacity-100" : "opacity-0"}`}
					>
						{placeholderBody}
					</div>
				) : null}
			</div>
		</>
	);

	return (
		<div ref={cardRootRef} data-inno-openui-card="" className="group/openui my-[0.9rem] min-w-0">
			{content}
			{!isBuilding && toolbarEnabled ? (
				<div className="mt-2 flex justify-end">
					<MarkdownToolbar
						label={t("markdown.artifactTools", "Artifact 工具")}
						className="flex items-center gap-0.5 rounded-lg p-0.5 opacity-55 transition-opacity group-hover/openui:opacity-100 hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none"
					>
						<ToolbarIconButton
							label={showSource ? t("markdown.preview", "预览") : t("markdown.viewSource", "查看源码")}
							active={showSource}
							onClick={() => setShowSource((value) => !value)}
						>
							<Code size={14} />
						</ToolbarIconButton>
						{copyEnabled ? (
							<ToolbarIconButton label={t("markdown.copySource", "复制源码")} copied={copied} onClick={() => void copyText(code)}>
								<Copy size={14} />
							</ToolbarIconButton>
						) : null}
						{downloadEnabled ? (
							<ToolbarIconButton
								label={t("markdown.downloadSource", "下载源码")}
								onClick={() => downloadBlob("inno-card.openui", new Blob([code], { type: "text/plain;charset=utf-8" }))}
							>
								<Download size={14} />
							</ToolbarIconButton>
						) : null}
						{fullscreenEnabled ? (
							<ToolbarIconButton label={t("markdown.fullscreen", "放大查看")} onClick={openFullscreen}>
								<Maximize2 size={14} />
							</ToolbarIconButton>
						) : null}
					</MarkdownToolbar>
				</div>
			) : null}
			<MarkdownFullscreenDialog
				open={fullscreen}
				title={t("markdown.openuiCard", "OpenUI 卡片")}
				closeLabel={t("markdown.exitFullscreen", "退出全屏")}
				onClose={closeFullscreen}
				size="wide"
			>
				{fullscreen ? <div className="p-6">{fullscreenCard}</div> : null}
			</MarkdownFullscreenDialog>
		</div>
	);
}

function Source({ code }: { code: string }) {
	return (
		<div className="overflow-x-auto rounded-xl border border-inno-border bg-inno-surface p-4">
			<pre className="inno-markdown-code-fallback box-border m-0 min-h-[12rem] max-h-[32rem] w-full overflow-auto bg-[var(--inno-content-code-surface)] px-4 py-3 font-mono text-[length:var(--inno-font-size-body-xs)] leading-[1.6] whitespace-pre text-[var(--inno-text)]">{code}</pre>
		</div>
	);
}
