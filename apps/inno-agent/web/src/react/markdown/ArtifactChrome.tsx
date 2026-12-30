import {
	Check,
	Columns2,
	Copy,
	Download,
	Maximize2,
	MoreHorizontal,
	Pencil,
	RotateCcw,
	WrapText,
} from "lucide-react";
import { Fragment, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, cn, SegmentedControl, Textarea } from "../ui/index.js";
import { MARKDOWN_ARTIFACT_SOURCE_CLASS, MarkdownToolbar, ToolbarIconButton, ToolbarMenu, ToolbarMenuItem } from "./shared.js";

export type ArtifactViewMode = "preview" | "source" | "split";

const ARTIFACT_PRIMARY_PILL_CLASS =
	"h-[30px] gap-1.5 border-0 bg-[linear-gradient(125deg,#518dff,#3d67f8)] px-3.5 text-xs font-medium text-white shadow-[0_2px_6px_rgba(54,92,216,0.24)] enabled:hover:bg-[linear-gradient(125deg,#5c96ff,#4670ff)] enabled:hover:text-white enabled:hover:brightness-105";

export function ArtifactSource({
	source,
	editing,
	wrapped,
	isFullscreen = false,
	onChange,
	onApply,
	onCancel,
}: {
	source: string;
	editing: boolean;
	wrapped: boolean;
	isFullscreen?: boolean;
	onChange: (value: string) => void;
	onApply: () => void;
	onCancel: () => void;
}) {
	if (editing) {
		const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
			if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
				event.preventDefault();
				onApply();
			} else if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				onCancel();
			}
		};
		return (
			<Textarea
				variant="bare"
				value={source}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={handleKeyDown}
				spellCheck={false}
				className={cn(
					"inno-markdown-artifact-editor block box-border w-full min-h-[16rem] resize-none border-0 bg-[var(--inno-content-code-surface)] px-4 py-3 font-mono text-[length:var(--inno-font-size-body-xs)] leading-[1.6] text-[var(--inno-text)] outline-none",
					isFullscreen && "h-full min-h-0 max-h-none",
				)}
			/>
		);
	}

	return (
		<pre
			className={cn(
				MARKDOWN_ARTIFACT_SOURCE_CLASS,
				wrapped && "is-wrapped whitespace-pre-wrap [overflow-wrap:anywhere] break-words",
				isFullscreen && "h-full min-h-0 max-h-none",
			)}
		>
			<code>{source}</code>
		</pre>
	);
}

export function ArtifactViewSwitcher({
	displayMode,
	canPreview,
	isFullscreen = false,
	onPreview,
	onSource,
	onSplit,
}: {
	displayMode: ArtifactViewMode;
	canPreview: boolean;
	isFullscreen?: boolean;
	onPreview: () => void;
	onSource: () => void;
	onSplit: () => void;
}) {
	const { t } = useTranslation();
	return (
		<SegmentedControl
			shape="pill"
			size="compact"
			ariaLabel={t("markdown.artifactView", "Artifact 视图")}
			className={
				isFullscreen
					? "shrink-0"
					: "shrink-0 @max-[520px]/card:[&>button:nth-of-type(3)]:hidden @max-[355px]/card:order-3 @max-[355px]/card:w-full @max-[355px]/card:justify-center"
			}
			value={displayMode}
			onValueChange={(mode) => {
				if (mode === "preview") onPreview();
				else if (mode === "split") onSplit();
				else onSource();
			}}
			items={[
				{ value: "preview", ariaLabel: t("markdown.preview", "预览"), disabled: !canPreview, label: t("markdown.preview", "预览") },
				{ value: "source", ariaLabel: t("markdown.viewSource", "查看源码"), label: t("markdown.sourceShort", "源码") },
				{
					value: "split",
					ariaLabel: t("markdown.splitView", "分屏查看"),
					title: t("markdown.splitView", "分屏查看"),
					disabled: !canPreview,
					label: <Columns2 size={14} />,
				},
			]}
		/>
	);
}

export interface ArtifactToolbarProps {
	isIncomplete: boolean;
	isFullscreen: boolean;
	editing: boolean;
	wrapped: boolean;
	copied: boolean;
	copyEnabled: boolean;
	downloadEnabled: boolean;
	fullscreenEnabled: boolean;
	canPreview: boolean;
	moreOpen: boolean;
	moreId: string;
	hasEditedSource: boolean;
	onSplit: () => void;
	onMoreOpenChange: (open: boolean) => void;
	onWrap: () => void;
	onApply: () => void;
	onCancel: () => void;
	onEdit: () => void;
	onRestore: () => void;
	onCopy: () => void | Promise<void>;
	onDownload: () => void;
	onFullscreen: () => void;
	toolbarAction?: ReactNode;
}

export function ArtifactToolbar({
	canPreview,
	isIncomplete,
	isFullscreen,
	editing,
	wrapped,
	copied,
	copyEnabled,
	downloadEnabled,
	fullscreenEnabled,
	moreOpen,
	moreId,
	hasEditedSource,
	onSplit,
	onMoreOpenChange,
	onWrap,
	onApply,
	onCancel,
	onEdit,
	onRestore,
	onCopy,
	onDownload,
	onFullscreen,
	toolbarAction,
}: ArtifactToolbarProps) {
	const { t } = useTranslation();
	if (editing) {
		return (
			<MarkdownToolbar label={t("markdown.artifactTools", "Artifact 工具")}>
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
					className={ARTIFACT_PRIMARY_PILL_CLASS}
					onClick={onApply}
				>
					<Check size={13} />
					<span>{t("markdown.applyShort", "应用")}</span>
				</Button>
			</MarkdownToolbar>
		);
	}
	return (
		<MarkdownToolbar label={t("markdown.artifactTools", "Artifact 工具")}>
			{toolbarAction}
			{copyEnabled ? (
				<ToolbarIconButton
					label={copied ? t("markdown.copied", "已复制") : t("markdown.copySource", "复制源码")}
					copied={copied}
					onClick={onCopy}
				>
					{copied ? <Check size={15} /> : <Copy size={15} />}
				</ToolbarIconButton>
			) : null}
			<ToolbarIconButton label={t("markdown.editCopy", "编辑副本")} disabled={isIncomplete} onClick={onEdit}>
				<Pencil size={15} />
			</ToolbarIconButton>
			{!isFullscreen && fullscreenEnabled ? (
				<ToolbarIconButton label={t("markdown.fullscreen", "放大查看")} disabled={!canPreview} onClick={onFullscreen}>
					<Maximize2 size={15} />
				</ToolbarIconButton>
			) : null}
			{isFullscreen ? (
				<Fragment>
					<ToolbarIconButton label={wrapped ? t("markdown.disableWrapText", "取消自动换行") : t("markdown.wrapText", "自动换行")} active={wrapped} onClick={onWrap}>
						<WrapText size={15} />
					</ToolbarIconButton>
					{hasEditedSource ? (
						<ToolbarIconButton label={t("markdown.restoreOriginal", "恢复模型原文")} onClick={onRestore}>
							<RotateCcw size={15} />
						</ToolbarIconButton>
					) : null}
					{downloadEnabled ? (
						<ToolbarIconButton label={t("markdown.downloadSource", "下载源码")} onClick={onDownload}>
							<Download size={15} />
						</ToolbarIconButton>
					) : null}
				</Fragment>
			) : (
				<ToolbarMenu
					trigger={<ToolbarIconButton label={t("markdown.moreTools", "更多")} menu expanded={moreOpen} aria-controls={moreId}>
						<MoreHorizontal size={15} />
					</ToolbarIconButton>}
					id={moreId}
					open={moreOpen}
					onOpenChange={onMoreOpenChange}
					label={t("markdown.moreTools", "更多")}
				>
					<ToolbarMenuItem label={t("markdown.splitView", "分屏查看")} disabled={!canPreview} onClick={onSplit}><Columns2 size={14} /></ToolbarMenuItem>
					<ToolbarMenuItem label={wrapped ? t("markdown.disableWrapText", "取消自动换行") : t("markdown.wrapText", "自动换行")} onClick={onWrap}><WrapText size={14} /></ToolbarMenuItem>
					{hasEditedSource ? <ToolbarMenuItem label={t("markdown.restoreOriginal", "恢复模型原文")} onClick={onRestore}><RotateCcw size={14} /></ToolbarMenuItem> : null}
					{downloadEnabled ? <ToolbarMenuItem label={t("markdown.downloadSource", "下载源码")} onClick={onDownload}><Download size={14} /></ToolbarMenuItem> : null}
				</ToolbarMenu>
			)}
		</MarkdownToolbar>
	);
}
