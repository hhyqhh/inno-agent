import { ThemeProvider } from "@openuidev/intelligent-ui-library";
import { BuiltinActionType } from "@openuidev/lang-core";
import { Renderer, type ActionEvent, type OpenUIError, type ParseResult } from "@openuidev/react-lang";
import { Code, Copy, Download, Eye, Maximize2 } from "lucide-react";
import { Component, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { StreamdownContext, type CustomRendererProps } from "streamdown";
import { usePluginsStore } from "../../../stores/plugins-store.js";
import { useThemeStore } from "../../../stores/theme-store.js";
import { createWebLogger } from "../../../utils/logger.js";
import { pushNotice, useCopyText } from "../../ui/index.js";
import {
	MARKDOWN_ARTIFACT_SOURCE_CLASS,
	MarkdownFullscreenDialog,
	MarkdownToolbar,
	ToolbarIconButton,
	downloadBlob,
	markdownControlEnabled,
	markdownToolbarEnabled,
} from "../shared.js";
import { MarkdownStreamingContext } from "../streaming-context.js";
import { DEFAULT_GENERATIVE_UI_CAPABILITIES, type GenerativeUiCapabilities } from "./definitions.js";
import { capabilityMask, getGenerativeUiLibrary } from "./library.js";
import { OpenUiProgress } from "./OpenUiFence.js";
import { OpenUiNotice } from "./OpenUiNotice.js";
import { INNO_OPENUI_DARK_THEME, INNO_OPENUI_LIGHT_THEME, OPENUI_CONTENT_CLASS } from "./theme.js";

const openuiLogger = createWebLogger("openui");

export class OpenUiErrorBoundary extends Component<
	{ onCrash: (error: Error) => void; children: ReactNode },
	{ hasError: boolean }
> {
	state = { hasError: false };

	static getDerivedStateFromError() {
		return { hasError: true };
	}

	componentDidCatch(error: Error) {
		// Parser exceptions can include fragments of the conversation.
		openuiLogger.warn("OpenUI render failed", { name: error.name });
		this.props.onCrash(error);
	}

	render() {
		return this.state.hasError ? null : this.props.children;
	}
}

function formatOpenUiError(error: OpenUIError): string {
	const target = [error.statementId, error.component, error.path].filter(Boolean).join(" ");
	return target ? `${target}: ${error.message}` : error.message;
}

function parseSafeOpenUiWebUrl(raw: unknown): URL | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	try {
		const url = new URL(trimmed);
		return url.protocol === "http:" || url.protocol === "https:" ? url : null;
	} catch {
		return null;
	}
}

export function OpenUILangCardRenderer({ code, isIncomplete }: CustomRendererProps) {
	const streaming = useContext(MarkdownStreamingContext);
	const loaded = usePluginsStore((state) => state.hasLoaded);
	const loadFailed = usePluginsStore((state) => Boolean(state.error));
	const capabilities = usePluginsStore((state) =>
		state.plugins.find((plugin) => plugin.id === "generative-ui")?.config?.generativeUiCapabilities,
	) ?? DEFAULT_GENERATIVE_UI_CAPABILITIES;

	useEffect(() => {
		if (!loaded) void usePluginsStore.getState().load();
	}, [loaded]);

	// Streaming uses only the base library, even for a user who opted into
	// HTML, media or forms. Never mount a partial iframe or submit an action.
	const building = streaming && isIncomplete;
	const waitingForPlugins = !loaded && !loadFailed;
	const draft = building || waitingForPlugins;
	const active = !draft && loaded ? {
		htmlView: capabilities.htmlView === true,
		externalMedia: capabilities.externalMedia === true,
		forms: capabilities.forms === true,
	} : DEFAULT_GENERATIVE_UI_CAPABILITIES;
	// Reuse the SDK streaming parser across chunks. Start a clean store for
	// the final program so incomplete defaults and draft errors cannot leak.
	return (
		<OpenUiProgram
			key={draft ? "draft" : `${capabilityMask(active)}:${code}`}
			draft={draft}
			code={code}
			capabilities={active}
			closed={!isIncomplete}
		/>
	);
}

type Bindings = Record<string, unknown>;
type Phase = "parsing" | "ready" | "failed" | "interaction-error";

function OpenUiProgram({ code, capabilities, closed, draft }: {
	draft: boolean;
	code: string;
	capabilities: GenerativeUiCapabilities;
	closed: boolean;
}) {
	const { t } = useTranslation();
	const controls = useContext(StreamdownContext).controls;
	const toolbar = markdownToolbarEnabled(controls, "code");
	const colorMode = useThemeStore((state) => state.current);
	const library = getGenerativeUiLibrary(capabilities);
	const { copied, copyText } = useCopyText();
	const [phase, setPhase] = useState<Phase>("parsing");
	const [errors, setErrors] = useState<string[]>([]);
	const [source, setSource] = useState(false);
	const [fullscreen, setFullscreen] = useState(false);
	const failed = !draft && (phase === "failed" || phase === "interaction-error");
	const showSource = toolbar && source;
	const parsing = draft || phase === "parsing";

	const onParseResult = useCallback((result: ParseResult | null) => {
		const root = result?.root;
		const children = root?.props.children;
		const empty = root?.typeName === "Col" && Array.isArray(children) && children.length === 0;
		setPhase((prev) => prev === "parsing" ? (root && !empty ? "ready" : "failed") : prev);
	}, []);
	const onError = useCallback((issues: OpenUIError[]) => {
		const next = issues.filter((issue) => issue.severity !== "warning").map(formatOpenUiError);
		setErrors((prev) => prev.length === next.length && prev.every((item, i) => item === next[i]) ? prev : next);
	}, []);

	// The inline renderer can continue emitting updates (e.g. Timer) behind
	// the dialog. Keep the two snapshots separate until the dialog closes.
	const inline = useRef<Bindings>({});
	const expanded = useRef<Bindings | null>(null);
	const [seed, setSeed] = useState<Bindings>();
	const [dialogSeed, setDialogSeed] = useState<Bindings>();
	const bindings = (state: Bindings) => Object.fromEntries(Object.entries(state).filter(([key]) => key.startsWith("$")));
	const openFullscreen = () => {
		expanded.current = null;
		// The SDK de-duplicates consecutive identical initialState values. Clear
		// the previous seed so a second edit back to that value also applies.
		setSeed(undefined);
		setDialogSeed(inline.current);
		setFullscreen(true);
	};
	const closeFullscreen = () => {
		setFullscreen(false);
		if (!expanded.current) return;
		inline.current = expanded.current;
		setSeed(expanded.current);
		expanded.current = null;
	};

	const handleAction = useCallback((event: ActionEvent) => {
		if (event.type === BuiltinActionType.OpenUrl) {
			const url = parseSafeOpenUiWebUrl(event.params?.url);
			if (!url) {
				openuiLogger.warn("Blocked unsafe OpenUI @OpenUrl target");
				return;
			}
			window.open(url.href, "_blank", "noopener,noreferrer");
			return;
		}
		if (event.type !== BuiltinActionType.ContinueConversation || !capabilities.forms) {
			return;
		}
		const message = event.humanFriendlyMessage?.trim() || "";
		const parts: string[] = [];
		if (message) parts.push(message);
		if (event.formState && Object.keys(event.formState).length > 0) {
			parts.push(JSON.stringify(event.formState, null, 2));
		}
		if (event.params?.context !== undefined) {
			parts.push(typeof event.params.context === "string"
				? event.params.context
				: JSON.stringify(event.params.context, null, 2));
		}
		const payload = parts.join("\n\n");
		if (!payload) return;
		void copyText(payload);
		pushNotice({
			kind: "toast",
			tone: "accent",
			title: t("markdown.openuiFormCopied", "已复制表单内容"),
			description: t("markdown.openuiFormCopiedDesc", "为避免静默发送新回合，提交内容已复制到剪贴板，请确认后粘贴发送。"),
		});
	}, [capabilities.forms, copyText, t]);

	function handleCrash() {
		// A later interaction must never silently start another conversation turn.
		setPhase((prev) => prev === "ready" ? "interaction-error" : "failed");
	}

	function preview(dialog: boolean) {
		return (
			<OpenUiErrorBoundary onCrash={dialog ? () => setFullscreen(false) : handleCrash}>
				<div className={OPENUI_CONTENT_CLASS}>
					<ThemeProvider mode={colorMode} lightTheme={INNO_OPENUI_LIGHT_THEME} darkTheme={INNO_OPENUI_DARK_THEME}>
						<Renderer
							response={code}
							library={library}
							isStreaming={draft}
							initialState={dialog ? dialogSeed : seed}
							publishObservability={false}
							onParseResult={draft || dialog ? undefined : onParseResult}
							onError={draft || dialog ? undefined : onError}
							onStateUpdate={draft ? undefined : (next) => {
								if (dialog) expanded.current = bindings(next);
								else inline.current = bindings(next);
							}}
							onAction={draft ? undefined : handleAction}
						/>
					</ThemeProvider>
				</div>
			</OpenUiErrorBoundary>
		);
	}

	return (
		<>
			{!parsing && (failed || errors.length > 0) ? (
				<OpenUiNotice code={code} errors={errors} fatal={failed} retry={closed && phase === "failed"} />
			) : null}
			{showSource ? (
				<pre className={`${MARKDOWN_ARTIFACT_SOURCE_CLASS} inno-stable-scroll rounded-t-xl`}>{code}</pre>
			) : null}
			{!failed ? (
				<div className="relative min-w-0" hidden={showSource}>
					{/* Keep resolved content in flow across the last parse. Inert also
					    covers links and controls that ignore the SDK streaming flag. */}
					<div
						inert={parsing}
						className={toolbar || parsing ? "px-4 pt-4 pb-2" : "p-4"}
					>
						{preview(false)}
					</div>
					{parsing ? <OpenUiProgress /> : null}
				</div>
			) : null}
			{toolbar && !parsing ? (
				<div className="flex justify-end px-2 pb-2">
					<MarkdownToolbar label={t("markdown.openuiCard")} className="gap-1">
						<ToolbarIconButton
							label={showSource ? t("markdown.preview", "预览") : t("markdown.viewSource", "查看源码")}
							active={showSource}
							onClick={() => setSource(!showSource)}
						>
							{showSource ? <Eye size={14} /> : <Code size={14} />}
						</ToolbarIconButton>
						{markdownControlEnabled(controls, "code", "copy") ? (
							<ToolbarIconButton label={t("markdown.copySource", "复制源码")} copied={copied} onClick={() => void copyText(code)}>
								<Copy size={14} />
							</ToolbarIconButton>
						) : null}
						{markdownControlEnabled(controls, "code", "download") ? (
							<ToolbarIconButton
								label={t("markdown.downloadSource", "下载源码")}
								onClick={() => downloadBlob("inno-card.openui", new Blob([code], { type: "text/plain;charset=utf-8" }))}
							>
								<Download size={14} />
							</ToolbarIconButton>
						) : null}
						{!failed && markdownControlEnabled(controls, "code", "fullscreen") ? (
							<ToolbarIconButton label={t("markdown.fullscreen", "放大查看")} onClick={openFullscreen}>
								<Maximize2 size={14} />
							</ToolbarIconButton>
						) : null}
					</MarkdownToolbar>
				</div>
			) : null}
			<MarkdownFullscreenDialog
				open={fullscreen && !failed}
				title={t("markdown.openuiCard", "OpenUI 卡片")}
				closeLabel={t("markdown.exitFullscreen", "退出全屏")}
				onClose={closeFullscreen}
				size="wide"
			>
				{fullscreen ? (
					<div className="p-6">
						{showSource ? <pre className={`${MARKDOWN_ARTIFACT_SOURCE_CLASS} inno-stable-scroll max-h-none`}>{code}</pre> : preview(true)}
					</div>
				) : null}
			</MarkdownFullscreenDialog>
		</>
	);
}
