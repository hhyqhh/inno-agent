import {
	Check,
	ChevronDown,
	ChevronUp,
	Copy,
	Download,
	Maximize2,
	MoreHorizontal,
	Pencil,
	Play,
	RotateCcw,
	WrapText,
} from "lucide-react";
import { code as codeHighlighter, type HighlightResult } from "@streamdown/code";
import { Fragment, memo, useContext, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { CodeBlockContainer, StreamdownContext, type CustomRendererProps } from "streamdown";
import { Button, cn, useCopyText } from "../ui/index.js";
import { isLiveLayoutResizing, subscribeLiveLayoutResizeEnd } from "../hooks.js";
import { useAppStore } from "../../stores/app-store.js";
import { useTerminalStore } from "../../stores/terminal-store.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import { CARD_SHEET_DURATION_MS, CARD_SHEET_EASE_CSS, CardCollapseBody, CardTitleToggle, ContentCardIcon } from "./CardHeader.js";
import { formatContentCardTitle } from "./content-card-icons.js";
import {
	MARKDOWN_CONTENT_HEADER_CLASS,
	MARKDOWN_CONTENT_STATUS_CLASS,
	MarkdownFullscreenDialog,
	MarkdownToolbar,
	MarkdownToolbarDivider,
	MarkdownToolbarGroup,
	ToolbarIconButton,
	ToolbarMenu,
	ToolbarMenuItem,
	markdownControlEnabled,
	markdownMaxHeight,
	markdownToolbarEnabled,
	downloadBlob,
} from "./shared.js";

const PRIMARY_PILL_CLASS =
	"h-[30px] gap-1.5 border-0 bg-[linear-gradient(125deg,#518dff,#3d67f8)] px-3.5 text-xs font-medium text-white shadow-[0_2px_6px_rgba(54,92,216,0.24)] enabled:hover:bg-[linear-gradient(125deg,#5c96ff,#4670ff)] enabled:hover:text-white enabled:hover:brightness-105";

const LANGUAGE_EXTENSIONS: Record<string, string> = {
	bash: "sh", shell: "sh", sh: "sh", zsh: "sh",
	c: "c", cpp: "cpp", "c++": "cpp", csharp: "cs", "c#": "cs", cs: "cs",
	css: "css", go: "go", html: "html", java: "java", javascript: "js", js: "js", jsx: "jsx",
	json: "json", jsonc: "jsonc", kotlin: "kt", markdown: "md", md: "md", php: "php",
	python: "py", py: "py", ruby: "rb", rust: "rs", sql: "sql", swift: "swift",
	typescript: "ts", ts: "ts", tsx: "tsx", xml: "xml", yaml: "yaml", yml: "yaml",
};

function codeFilename(language: string): string {
	return `inno-code.${LANGUAGE_EXTENSIONS[language.toLowerCase()] ?? "txt"}`;
}

function runPython(source: string): void {
	// Ship the source as file content instead of an inlined `python -c`
	// one-liner: the server rejects commands over 4096 chars, which any
	// realistic snippet exceeds after base64 inflation. The server writes the
	// file into the terminal's cwd before starting the run.
	if (useAppStore.getState().workspaceMode !== "collapsed") {
		useTerminalStore.getState().runCommand("python model_reply.py", "model_reply.py", source, "docked");
		useWorkspaceStore.getState().setActiveSurface("terminal");
	} else {
		useTerminalStore.getState().runCommand("python model_reply.py", "model_reply.py", source, "drawer");
	}
}

const CODE_FOLD_THRESHOLD = 13;
const CODE_FOLD_PREVIEW_LINES = 9;

function trimTrailingNewlines(source: string): string {
	let end = source.length;
	while (end > 0 && source[end - 1] === "\n") end -= 1;
	return source.slice(0, end);
}

function rawHighlightResult(source: string): HighlightResult {
	return {
		bg: "transparent",
		fg: "inherit",
		tokens: source.split("\n").map((line) => [{ content: line, color: "inherit", bgColor: "transparent", htmlStyle: {}, offset: 0 }]),
	};
}

function tokenStyle(token: HighlightResult["tokens"][number][number]): CSSProperties {
	const style = {} as CSSProperties;
	const customProperties = style as CSSProperties & Record<string, string>;
	if (token.color) customProperties["--sdm-c"] = token.color;
	if (token.bgColor) customProperties["--sdm-tbg"] = token.bgColor;
	for (const [property, value] of Object.entries(token.htmlStyle ?? {}) as [string, string][]) {
		if (property === "color") customProperties["--sdm-c"] = value;
		else if (property === "background-color") customProperties["--sdm-tbg"] = value;
		else customProperties[property] = value;
	}
	return style;
}

function rootStyle(result: HighlightResult): CSSProperties {
	const style = {} as CSSProperties;
	const customProperties = style as CSSProperties & Record<string, string>;
	if (result.bg) customProperties["--sdm-bg"] = result.bg;
	if (result.fg) customProperties["--sdm-fg"] = result.fg;
	if (typeof result.rootStyle === "string") {
		for (const declaration of result.rootStyle.split(";")) {
			const separator = declaration.indexOf(":");
			if (separator <= 0) continue;
			const property = declaration.slice(0, separator).trim();
			const value = declaration.slice(separator + 1).trim();
			if (property && value) customProperties[property] = value;
		}
	}
	return style;
}

const PLAIN_TEXT_CODE_LANGUAGES = new Set(["", "text", "txt", "plain", "plaintext"]);

/**
 * Streamdown's CodeBlock lazy-loads its highlighted body. On a cold start that
 * means React first mounts one body through Suspense, then replaces it with a
 * second body after the highlighter chunk arrives. Keep the body mounted and
 * update only its token children so that the first highlight cannot cause a
 * one-frame code-block resize.
 */
function StableCodeBlockBody({
	code,
	language,
	isIncomplete = false,
	isFullscreen = false,
	expanded = false,
	onToggleExpand,
	onOverflowChange,
	onFoldableChange,
}: {
	code: string;
	language: string;
	isIncomplete?: boolean;
	isFullscreen?: boolean;
	expanded?: boolean;
	onToggleExpand?: () => void;
	onOverflowChange?: (overflowing: boolean) => void;
	onFoldableChange?: (foldable: boolean) => void;
}) {
	const { t } = useTranslation();
	const streamdownContext = useContext(StreamdownContext);
	const bodyRef = useRef<HTMLDivElement>(null);
	const foldWrapRef = useRef<HTMLDivElement>(null);
	const prevExpandedRef = useRef(expanded);
	const foldAnimRef = useRef<Animation | null>(null);
	const stickToBottomRef = useRef(true);
	const normalizedCode = useMemo(() => trimTrailingNewlines(code), [code]);
	const rawResult = useMemo(() => rawHighlightResult(normalizedCode), [normalizedCode]);
	const maxHeight = markdownMaxHeight(streamdownContext.codeBlockMaxHeight);
	const themeKey = streamdownContext.shikiTheme.map((theme) => typeof theme === "string" ? theme : theme.name ?? "").join("\u0000");
	const requestKey = `${language}\u0000${themeKey}\u0000${normalizedCode}`;
	const [highlighted, setHighlighted] = useState<{ key: string; result: HighlightResult } | null>(null);
	const isPlainText = PLAIN_TEXT_CODE_LANGUAGES.has(language.trim().toLowerCase());
	const skipHighlight = isIncomplete || isPlainText;

	// Skip Shiki tokenization while a fenced block is still streaming (ZCode
	// pattern): re-highlighting the whole block every 40ms in useLayoutEffect
	// caused frame drops. Highlight asynchronously once the fence closes.
	useEffect(() => {
		if (skipHighlight) return;
		let active = true;
		const options = {
			code: normalizedCode,
			language: language as Parameters<typeof codeHighlighter.highlight>[0]["language"],
			themes: streamdownContext.shikiTheme as Parameters<typeof codeHighlighter.highlight>[0]["themes"],
		};
		const applyResult = (result: HighlightResult) => {
			if (active) setHighlighted({ key: requestKey, result });
		};
		const immediate = codeHighlighter.highlight(options, (result) => applyResult(result as HighlightResult));
		if (immediate) applyResult(immediate as HighlightResult);
		return () => {
			active = false;
		};
	}, [language, normalizedCode, requestKey, skipHighlight, streamdownContext.shikiTheme]);

	const result = !skipHighlight && highlighted?.key === requestKey ? highlighted.result : rawResult;
	const totalLines = result.tokens.length;
	const isFoldable = !isFullscreen && !isIncomplete && totalLines > CODE_FOLD_THRESHOLD;
	const hiddenLines = isFoldable ? totalLines - CODE_FOLD_PREVIEW_LINES : 0;
	const visibleTokens = isFoldable && !expanded ? result.tokens.slice(0, CODE_FOLD_PREVIEW_LINES) : result.tokens;

	useEffect(() => {
		onFoldableChange?.(isFoldable);
	}, [isFoldable, onFoldableChange]);

	// Glide height smoothly using QuestionCard's sheet curve when expanding or
	// folding a long code block inline.
	useEffect(() => {
		const prev = prevExpandedRef.current;
		prevExpandedRef.current = expanded;
		if (prev === expanded || !isFoldable) return;
		const el = foldWrapRef.current;
		if (!el || typeof el.animate !== "function") return;
		foldAnimRef.current?.cancel();
		const targetHeight = el.scrollHeight;
		if (targetHeight <= 0) return;
		const startHeight = prev ? Math.max(targetHeight + 60, el.offsetHeight) : Math.min(targetHeight, 260);
		if (!prev && el.offsetHeight === targetHeight) return;
		const anim = el.animate(
			[{ height: `${startHeight}px`, overflow: "hidden" }, { height: `${targetHeight}px`, overflow: "hidden" }],
			{ duration: CARD_SHEET_DURATION_MS, easing: CARD_SHEET_EASE_CSS },
		);
		foldAnimRef.current = anim;
		return () => {
			anim.cancel();
			if (foldAnimRef.current === anim) foldAnimRef.current = null;
		};
	}, [expanded, isFoldable]);

	const showLineNumbers = streamdownContext.lineNumbers && !isPlainText;
	const codeClassName = showLineNumbers ? "[counter-increment:line_0] [counter-reset:line]" : undefined;
	const lineClassName = showLineNumbers
		? "block px-4 transition-colors duration-[var(--inno-dur-fast)] hover:bg-inno-surface-muted/55 before:content-[counter(line)] before:inline-block before:[counter-increment:line] before:w-7 before:mr-4 before:text-xs before:text-right before:text-inno-text-subtle/60 before:font-mono before:select-none"
		: isPlainText
			? "block px-5"
			: "block px-4 transition-colors duration-[var(--inno-dur-fast)] hover:bg-inno-surface-muted/55";

	// Mount ResizeObserver once per maxHeight/callback and coalesce overflow
	// checks to rAF instead of tearing down and synchronously reading
	// scrollHeight inside useLayoutEffect on every 40ms streaming chunk.
	useEffect(() => {
		const body = bodyRef.current;
		if (!body || !maxHeight || !onOverflowChange) return;
		let frame: number | null = null;
		let deferred = false;
		let lastOverflowing: boolean | null = null;
		const measure = () => {
			frame = null;
			const next = body.scrollHeight > body.clientHeight + 1;
			if (next !== lastOverflowing) {
				lastOverflowing = next;
				onOverflowChange(next);
			}
		};
		const schedule = () => {
			if (isLiveLayoutResizing()) {
				deferred = true;
				if (frame !== null) {
					cancelAnimationFrame(frame);
					frame = null;
				}
				return;
			}
			deferred = false;
			if (frame !== null) return;
			if (typeof requestAnimationFrame === "function") frame = requestAnimationFrame(measure);
			else measure();
		};
		schedule();
		if (typeof ResizeObserver === "undefined") {
			return () => {
				if (frame !== null) cancelAnimationFrame(frame);
			};
		}
		const observer = new ResizeObserver(schedule);
		const unsubResizeEnd = subscribeLiveLayoutResizeEnd(() => {
			if (!deferred) return;
			deferred = false;
			schedule();
		});
		observer.observe(body);
		const pre = body.firstElementChild;
		if (pre) observer.observe(pre);
		return () => {
			unsubResizeEnd();
			observer.disconnect();
			if (frame !== null) cancelAnimationFrame(frame);
		};
	}, [maxHeight, onOverflowChange]);

	useEffect(() => {
		const body = bodyRef.current;
		if (!body || !maxHeight) return;
		const updateStickiness = () => {
			stickToBottomRef.current = body.scrollHeight - body.scrollTop - body.clientHeight < 8;
		};
		body.addEventListener("scroll", updateStickiness, { passive: true });
		return () => body.removeEventListener("scroll", updateStickiness);
	}, [maxHeight]);

	useEffect(() => {
		const body = bodyRef.current;
		if (!body || !maxHeight || !streamdownContext.isAnimating || !stickToBottomRef.current) return;
		body.scrollTo({ top: body.scrollHeight, behavior: "instant" });
	}, [maxHeight, normalizedCode, result, streamdownContext.isAnimating]);

	return (
		<div ref={foldWrapRef} className="min-w-0">
			<div
				ref={bodyRef}
				className={`overflow-x-auto bg-inno-surface ${isPlainText ? "py-4 font-sans text-sm leading-[1.9] text-inno-text" : "py-3.5 text-inno-caption"}${maxHeight ? " overflow-y-auto" : ""}`}
				data-streamdown="code-block-body"
				data-language={language}
				data-inno-code-body=""
				style={maxHeight ? { maxHeight } : undefined}
			>
				<pre className="bg-[var(--sdm-bg,inherit)] dark:bg-[var(--shiki-dark-bg,var(--sdm-bg,inherit))]" style={rootStyle(result)}>
					<code className={codeClassName}>
						{visibleTokens.map((line, lineIndex) => (
							<span key={lineIndex} className={lineClassName}>
								{line.length === 0 || line.length === 1 && line[0].content === ""
									? "\n"
									: line.map((token, tokenIndex) => (
										<span
											key={tokenIndex}
											className={`text-[var(--sdm-c,inherit)] dark:text-[var(--shiki-dark,var(--sdm-c,inherit))]${token.bgColor ? " bg-[var(--sdm-tbg)] dark:bg-[var(--shiki-dark-bg,var(--sdm-tbg))]" : ""}`}
											style={tokenStyle(token)}
											{...token.htmlAttrs}
										>
											{token.content}
										</span>
									))}
							</span>
						))}
					</code>
				</pre>
			</div>
			{isFoldable && onToggleExpand ? (
				<Button
					type="button"
					variant="ghost"
					size="xs"
					className="h-[38px] w-full rounded-none border-t border-inno-border/70 bg-[color-mix(in_srgb,var(--inno-surface-muted)_36%,var(--inno-surface))] text-xs font-medium text-inno-text-muted enabled:hover:bg-inno-surface-muted/70 enabled:hover:text-inno-accent"
					onClick={onToggleExpand}
					aria-expanded={expanded}
				>
					{expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
					<span>
						{expanded
							? t("markdown.collapseLongCode", "收起长代码")
							: t("markdown.expandRemainingLines", "展开剩余 {{count}} 行", { count: hiddenLines })}
					</span>
				</Button>
			) : null}
		</div>
	);
}

interface CodeToolbarProps {
	moreOpen: boolean;
	moreId: string;
	editing: boolean;
	canRun: boolean;
	isIncomplete: boolean;
	copyEnabled: boolean;
	downloadEnabled: boolean;
	fullscreenEnabled: boolean;
	expandable: boolean;
	expanded: boolean;
	wrapped: boolean;
	copied: boolean;
	isFullscreen: boolean;
	hasEditedSource: boolean;
	onMoreOpenChange: (open: boolean) => void;
	onRun: () => void;
	onApply: () => void;
	onCancel: () => void;
	onEdit: () => void;
	onRestore: () => void;
	onWrap: () => void;
	onExpand: () => void;
	onCopy: () => void | Promise<void>;
	onDownload: () => void;
	onFullscreen: () => void;
}

function CodeToolbar({
	moreOpen,
	moreId,
	editing,
	canRun,
	isIncomplete,
	copyEnabled,
	downloadEnabled,
	fullscreenEnabled,
	expandable,
	expanded,
	wrapped,
	copied,
	isFullscreen,
	hasEditedSource,
	onMoreOpenChange,
	onRun,
	onApply,
	onCancel,
	onEdit,
	onRestore,
	onWrap,
	onExpand,
	onCopy,
	onDownload,
	onFullscreen,
}: CodeToolbarProps) {
	const { t } = useTranslation();
	// Keep the inline header compact: copy, run, and editing are primary
	// actions, while wrapping, exporting, and fullscreen stay behind More.
	// In the fullscreen modal header there is ample room, so surface all
	// remaining actions directly instead of hiding 2 items in a More menu.
	const canEdit = !isIncomplete;
	const canDownload = downloadEnabled && !isIncomplete;
	const canFullscreen = fullscreenEnabled && !isFullscreen && !isIncomplete && !editing;
	const hasMoreActions = !isIncomplete && !isFullscreen;
	const hasActions = copyEnabled || canRun || canEdit || canDownload || hasMoreActions;
	if (!hasActions) return null;

	if (editing) {
		return (
			<MarkdownToolbar label={t("markdown.codeTools", "代码工具")}>
				<Button
					variant="ghost"
					size="compact"
					shape="pill"
					aria-label={t("common.cancel", "取消")}
					className="h-[30px] px-3 text-xs text-inno-text-muted"
					onClick={onCancel}
				>
					{t("common.cancel", "取消")}
				</Button>
				<Button
					variant="primary"
					size="compact"
					shape="pill"
					aria-label={t("markdown.applyChanges", "应用更改")}
					className={PRIMARY_PILL_CLASS}
					onClick={onApply}
				>
					<Check size={13} />
					<span>{t("markdown.applyShort", "应用")}</span>
				</Button>
			</MarkdownToolbar>
		);
	}

	return (
		<MarkdownToolbar label={t("markdown.codeTools", "代码工具")}>
			<MarkdownToolbarGroup>
				{copyEnabled ? (
					<ToolbarIconButton
						label={copied ? t("markdown.copied", "已复制") : t("markdown.copyCode", "复制代码")}
						copied={copied}
						onClick={onCopy}
					>
						{copied ? <Check size={15} /> : <Copy size={15} />}
					</ToolbarIconButton>
				) : null}
				{canEdit ? (
					<ToolbarIconButton label={t("markdown.editCopy", "编辑副本")} onClick={onEdit}>
						<Pencil size={15} />
					</ToolbarIconButton>
				) : null}
				{canFullscreen ? (
					<ToolbarIconButton label={t("markdown.fullscreen", "放大查看")} onClick={onFullscreen}>
						<Maximize2 size={15} />
					</ToolbarIconButton>
				) : null}
				{isFullscreen && !isIncomplete ? (
					<Fragment>
						{!editing ? (
							<ToolbarIconButton
								label={wrapped ? t("markdown.disableWrapText", "取消自动换行") : t("markdown.wrapText", "自动换行")}
								active={wrapped}
								onClick={onWrap}
							>
								<WrapText size={15} />
							</ToolbarIconButton>
						) : null}
						{hasEditedSource ? (
							<ToolbarIconButton label={t("markdown.restoreOriginal", "恢复模型原文")} onClick={onRestore}>
								<RotateCcw size={15} />
							</ToolbarIconButton>
						) : null}
						{canDownload ? (
							<ToolbarIconButton label={t("markdown.downloadCode", "下载代码")} onClick={onDownload}>
								<Download size={15} />
							</ToolbarIconButton>
						) : null}
					</Fragment>
				) : null}
				{hasMoreActions ? <ToolbarMenu
					trigger={<ToolbarIconButton
						label={t("markdown.moreTools", "更多")}
						menu
						expanded={moreOpen}
						aria-controls={moreId}
					>
						<MoreHorizontal size={15} />
					</ToolbarIconButton>}
					id={moreId}
					open={moreOpen}
					onOpenChange={onMoreOpenChange}
					label={t("markdown.moreTools", "更多")}
				>
						{expandable ? (
							<ToolbarMenuItem label={expanded ? t("markdown.collapseCode", "折叠代码") : t("markdown.expandCode", "展开代码")} onClick={onExpand}>
								{expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
							</ToolbarMenuItem>
						) : null}
						<ToolbarMenuItem label={wrapped ? t("markdown.disableWrapText", "取消自动换行") : t("markdown.wrapText", "自动换行")} onClick={onWrap}>
							<WrapText size={14} />
						</ToolbarMenuItem>
						{hasEditedSource ? <ToolbarMenuItem label={t("markdown.restoreOriginal", "恢复模型原文")} onClick={onRestore}><RotateCcw size={14} /></ToolbarMenuItem> : null}
						{canDownload ? <ToolbarMenuItem label={t("markdown.downloadCode", "下载代码")} onClick={onDownload}><Download size={14} /></ToolbarMenuItem> : null}
				</ToolbarMenu> : null}
				{canRun ? (
					<Fragment>
						<MarkdownToolbarDivider />
						<Button
							type="button"
							variant="primary"
							size="compact"
							shape="pill"
							aria-label={t("markdown.runCode", "运行代码")}
							onClick={onRun}
							className={PRIMARY_PILL_CLASS}
						>
							<Play size={11} className="fill-current" aria-hidden="true" />
							<span>{t("markdown.runShort", "运行")}</span>
						</Button>
					</Fragment>
				) : null}
			</MarkdownToolbarGroup>
		</MarkdownToolbar>
	);
}

export const EnhancedCodeRenderer = memo(function EnhancedCodeRenderer({ code, language, isIncomplete }: CustomRendererProps) {
	const { t } = useTranslation();
	const streamdownContext = useContext(StreamdownContext);
	const toolbarEnabled = markdownToolbarEnabled(streamdownContext.controls, "code");
	const copyEnabled = markdownControlEnabled(streamdownContext.controls, "code", "copy");
	const downloadEnabled = markdownControlEnabled(streamdownContext.controls, "code", "download");
	const fullscreenEnabled = markdownControlEnabled(streamdownContext.controls, "code", "fullscreen");
	const moreId = `inno-code-more-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
	const bodyId = `${moreId}-body`;
	const fullscreenMoreId = `${moreId}-fullscreen`;
	// null = pristine: follow the streaming `code` prop directly. Storing the
	// streamed source in state and re-syncing it in an effect leaves one
	// committed render per chunk where state !== code, which flashes the
	// "restore original" button in the header on every stream flush.
	const [editedSource, setEditedSource] = useState<string | null>(null);
	const [draft, setDraft] = useState(code);
	const [editing, setEditing] = useState(false);
	const [wrapped, setWrapped] = useState(() => /^(?:txt|text|plain|plaintext)$/i.test(language));
	const [collapsed, setCollapsed] = useState(false);
	const [expanded, setExpanded] = useState(false);
	const [codeOverflowing, setCodeOverflowing] = useState(false);
	const [isFoldable, setIsFoldable] = useState(false);
	const [fullscreen, setFullscreen] = useState(false);
	const [moreOpen, setMoreOpen] = useState(false);
	const { copied, copyText } = useCopyText();
	// "Run code" feeds the practice terminal.
	const canRun = /^(?:python|py)$/i.test(language) && !isIncomplete && !editing;
	const source = editedSource ?? code;
	const displayTitle = formatContentCardTitle(language, t("markdown.plainText", "纯文本"));
	const expandable = codeOverflowing || isFoldable;
	const hasEditedSource = editedSource !== null && editedSource !== code;

	useEffect(() => setMoreOpen(false), [code, isIncomplete]);

	const handleDownload = () => {
		downloadBlob(codeFilename(language), new Blob([editing ? draft : source], { type: "text/plain;charset=utf-8" }));
	};

	const handleEdit = () => {
		setDraft(source);
		setCollapsed(false);
		setEditing(true);
	};

	const handleApply = () => {
		setEditedSource(draft);
		setEditing(false);
	};

	const handleCancel = () => {
		setDraft(source);
		setEditing(false);
	};

	const handleEditorKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
		if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
			event.preventDefault();
			handleApply();
		} else if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			handleCancel();
		}
	};

	const handleRestore = () => {
		setEditedSource(null);
		setDraft(code);
		setEditing(false);
	};

	const handleFullscreen = () => {
		setMoreOpen(false);
		setCollapsed(false);
		setFullscreen(true);
	};

	const renderToolbar = (toolbarMoreId: string, isFullscreen = false) => toolbarEnabled ? (
		<CodeToolbar
			// Only the active viewer owns the menu: both inline and fullscreen
			// toolbars stay mounted, otherwise two portaled menus open together.
			moreOpen={moreOpen && isFullscreen === fullscreen}
			moreId={toolbarMoreId}
			editing={editing}
			canRun={canRun}
			isIncomplete={isIncomplete}
			copyEnabled={copyEnabled}
			downloadEnabled={downloadEnabled}
			fullscreenEnabled={fullscreenEnabled}
			expandable={expandable}
			expanded={expanded}
			wrapped={wrapped}
			copied={copied}
			isFullscreen={isFullscreen}
			onMoreOpenChange={setMoreOpen}
			onRun={() => {
				// Exit the fullscreen sheet before running so the user can see
				// the terminal output in the main window immediately.
				if (isFullscreen) setFullscreen(false);
				setCollapsed(false);
				runPython(source);
			}}
			onApply={handleApply}
			onCancel={handleCancel}
			onEdit={handleEdit}
			onRestore={handleRestore}
			onWrap={() => setWrapped((value) => !value)}
			onExpand={() => {
				setCollapsed(false);
				setExpanded((value) => !value);
			}}
			onCopy={() => void copyText(editing ? draft : source)}
			onDownload={handleDownload}
			onFullscreen={handleFullscreen}
			hasEditedSource={hasEditedSource}
		/>
	) : null;
	const toolbar = renderToolbar(moreId);

	const resolvedContext = useMemo(() => ({
		...streamdownContext,
		codeBlockMaxHeight: expanded ? Infinity : streamdownContext.codeBlockMaxHeight,
	}), [expanded, streamdownContext]);
	const fullscreenContext = useMemo(() => ({
		...resolvedContext,
		codeBlockMaxHeight: Infinity,
	}), [resolvedContext]);

	const renderedCode = (isFullscreen = false) => (
		<StreamdownContext.Provider value={isFullscreen ? fullscreenContext : resolvedContext}>
			<div data-inno-code-block="" data-inno-content-block="code" data-wrap={wrapped ? "true" : "false"} className={cn("@container/card", wrapped && "inno-code-wrap", isFullscreen && "inno-code-fullscreen m-0 flex min-h-0 flex-col rounded-none border-0 bg-transparent shadow-none")}>
				<CodeBlockContainer dir="ltr" language={language || "text"} isIncomplete={isIncomplete}>
					{/* The fullscreen dialog already owns the language and tools header. */}
					{!isFullscreen ? (
						<div
							data-streamdown="code-block-header"
							data-language={language || "text"}
							className={cn(MARKDOWN_CONTENT_HEADER_CLASS, collapsed && "border-b-transparent")}
						>
							<CardTitleToggle
								language={language || "text"}
								title={displayTitle}
								collapsed={collapsed}
								disabled={editing}
								modified={hasEditedSource}
								bodyId={bodyId}
								onToggle={() => setCollapsed((prev) => !prev)}
							/>
							{isIncomplete ? <span className={MARKDOWN_CONTENT_STATUS_CLASS}>{t("markdown.generating", "生成中")}</span> : null}
							{toolbar}
						</div>
					) : null}
					{isFullscreen ? (
						<StableCodeBlockBody
							code={source}
							language={language || "text"}
							isIncomplete={isIncomplete}
							isFullscreen
						/>
					) : (
						<CardCollapseBody id={bodyId} open={!collapsed}>
							<StableCodeBlockBody
								code={source}
								language={language || "text"}
								isIncomplete={isIncomplete}
								expanded={expanded}
								onToggleExpand={() => setExpanded((value) => !value)}
								onOverflowChange={setCodeOverflowing}
								onFoldableChange={setIsFoldable}
							/>
						</CardCollapseBody>
					)}
				</CodeBlockContainer>
			</div>
		</StreamdownContext.Provider>
	);

	return (
		<Fragment>
			{editing ? (
				<div data-inno-code-block="" data-inno-content-block="code" data-inno-content-editing="" className="inno-markdown-content-block inno-markdown-content-block--code [background:var(--inno-content-muted-surface)] @container/card">
					<div className={cn(MARKDOWN_CONTENT_HEADER_CLASS, "flex-nowrap")}>
						<CardTitleToggle
							language={language || "text"}
							title={`${displayTitle} · ${t("markdown.editCopy", "编辑副本")}`}
							collapsed={false}
							disabled
							modified={hasEditedSource}
							bodyId={bodyId}
							onToggle={() => {}}
						/>
						{toolbar}
					</div>
					<textarea value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={handleEditorKeyDown} spellCheck={false} className="inno-markdown-code-editor block box-border min-h-[16rem] w-full resize-y border-0 bg-[var(--inno-content-code-surface)] px-4 py-3 font-mono text-[length:var(--inno-font-size-body-xs)] leading-[1.6] text-[var(--inno-text)] outline-none" />
				</div>
			) : renderedCode()}

			<MarkdownFullscreenDialog
				open={fullscreen}
				title={editing ? `${displayTitle} · ${t("markdown.editCopy", "编辑副本")}` : displayTitle}
				titleLeading={<ContentCardIcon language={language} size={24} />}
				ariaLabel={t("markdown.codeFullscreen", "代码放大查看")}
				closeLabel={t("markdown.exitFullscreen", "退出全屏")}
				size="content"
				onClose={() => setFullscreen(false)}
				actions={fullscreen && toolbarEnabled ? renderToolbar(fullscreenMoreId, true) : null}
			>
				{fullscreen ? (
					editing ? (
						<div data-inno-code-block="" data-inno-content-block="code" data-inno-content-editing="" className="inno-code-fullscreen inno-code-fullscreen--editing m-0 flex h-full min-h-0 flex-col rounded-none border-0 bg-transparent shadow-none">
							<textarea value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={handleEditorKeyDown} spellCheck={false} className="inno-markdown-code-editor inno-markdown-code-editor--fullscreen block box-border h-full min-h-[18rem] w-full resize-none border-0 bg-[var(--inno-content-code-surface)] px-5 py-4 font-mono text-[length:var(--inno-font-size-body-xs)] leading-[1.6] text-[var(--inno-text)] outline-none" />
						</div>
					) : renderedCode(true)
				) : null}
			</MarkdownFullscreenDialog>
		</Fragment>
	);
});
