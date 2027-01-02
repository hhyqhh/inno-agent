import { useEffect, useState } from "react";
import { ArrowUpToLine, File, Folder, Image, Monitor, RotateCcw, Text, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { workspaceFileUrl } from "../../api/workspace.js";
import { FileName } from "../FileName.js";
import { AssetIcon, Button, IconButton, ProgressRing, Tooltip, cn } from "../ui/index.js";
import { PASTE_ICON_SRC, WORKSPACE_TAB_ICONS } from "../workspace-tab-icons.js";
import { formatFileSize } from "../workspace/start-page-utils.js";
import { attachmentTitle, type ComposerAttachmentItem } from "./composer/attachment-strip-utils.js";

interface AttachmentCardProps {
	entry: ComposerAttachmentItem;
	compact: boolean;
	workspaceId?: string;
	locked: boolean;
	preview?: boolean;
	onOpen: () => void;
	onRemove: () => void;
	onMoveFirst?: () => void;
}

function usePhoto(entry: ComposerAttachmentItem, workspaceId?: string) {
	const upload = entry.kind === "upload" && entry.iconKind === "image" ? entry.item : null;
	const file = upload?.file;
	const [url, setUrl] = useState<string>();
	useEffect(() => {
		if (!file || typeof URL.createObjectURL !== "function") return;
		const src = URL.createObjectURL(file);
		setUrl(src);
		return () => URL.revokeObjectURL(src);
	}, [file]);
	if (entry.kind === "inline-image") return entry.item.previewUrl;
	if (upload?.source === "workspace") return workspaceFileUrl(upload.path, workspaceId);
	return file ? url : undefined;
}

function AttachmentMeta({ entry, list }: { entry: ComposerAttachmentItem; list: boolean }) {
	const { t } = useTranslation();
	const optional = list ? "" : "hidden @min-[174px]/att:inline";
	if (entry.kind === "paste") {
		return (
			<>
				<Text size={12} />
				<span className={optional}>{t("chat.attachments.text")} · </span>
				{t("common.pasteCardCharCount", { count: entry.charCount })}
				{list && <span>· {t("chat.attachments.lines", { count: entry.lineCount })}</span>}
			</>
		);
	}
	if (entry.kind === "upload" && entry.item.status === "failed") {
		return <><RotateCcw size={12} /><span className={optional}>{t("chat.smartInput.uploadFailed")} · </span>{t("common.retry")}</>;
	}
	if (entry.kind === "upload" && entry.item.status === "uploading") {
		return <><ProgressRing active ratio={entry.item.pct / 100} /><span className={optional}>{t("chat.attachments.uploading")}</span>{Math.round(entry.item.pct)}%</>;
	}
	const workspace = entry.kind === "upload" && entry.item.source === "workspace";
	const inline = entry.kind === "inline-image";
	const Origin = inline ? Image : workspace ? Folder : Monitor;
	const source = inline ? t("chat.attachments.image") : workspace ? t("chat.smartInput.sourceWorkspace") : t("chat.smartInput.sourceUpload");
	const size = formatFileSize(entry.bytes);
	return (
		<>
			<Origin size={12} />
			{size ? <><span className={optional}>{source} · </span>{size}</> : source}
		</>
	);
}

/** Both views use the same open target and sibling controls, never nested buttons. */
export function ComposerAttachmentCard({
	entry, compact, workspaceId, locked, preview, onOpen, onRemove, onMoveFirst,
}: AttachmentCardProps) {
	const { t } = useTranslation();
	const title = attachmentTitle(entry);
	const photo = usePhoto(entry, workspaceId);
	const [failedSrc, setFailedSrc] = useState<string>();
	const showPhoto = photo && photo !== failedSrc;
	const art = entry.kind === "paste" ? PASTE_ICON_SRC : WORKSPACE_TAB_ICONS[entry.kind === "upload" ? entry.iconKind : "image"];
	const uploading = entry.kind === "upload" && entry.item.status === "uploading";
	const failed = entry.kind === "upload" && entry.item.status === "failed";
	const list = Boolean(onMoveFirst);
	const removeLabel = entry.kind === "paste" ? t("common.pasteCardRemove") : entry.kind === "upload" ? t("chat.removeUpload") : t("chat.removeImage");
	const nameClass = cn("block truncate leading-snug font-medium", compact ? "text-xs" : "text-inno-caption", failed ? "text-inno-danger" : "text-inno-text");

	return (
		<>
			{preview && showPhoto ? (
				<span aria-hidden="true" className="inno-corner-md pointer-events-none invisible absolute bottom-[calc(100%+10px)] left-1/2 z-50 flex w-[224px] max-w-[calc(100vw-32px)] -translate-x-1/2 translate-y-1 scale-95 justify-center border border-inno-border bg-inno-surface p-[5px] opacity-0 shadow-inno-panel motion-safe:transition-[opacity,transform,visibility] group-hover/att:visible group-hover/att:translate-y-0 group-hover/att:scale-100 group-hover/att:opacity-100">
					<img alt="" decoding="async" draggable={false} src={photo} className="inno-corner-sm max-h-40 w-full object-contain" />
				</span>
			) : null}
			<Button
				variant="ghost"
				aria-label={failed ? `${t("chat.smartInput.retryUpload")} · ${title}` : title}
				disabled={uploading || (locked && (failed || entry.kind === "paste"))}
				onClick={onOpen}
				className={cn(
					"h-full min-w-0 flex-1 select-none justify-start gap-2 rounded-[inherit] border-0 py-1.5 pr-0 pl-[9px] text-left [corner-shape:inherit] enabled:hover:bg-transparent disabled:opacity-100",
					"@max-[163px]/att:gap-[5px] @max-[163px]/att:pl-[7px]",
					entry.draggable && !list && !locked && "cursor-grab active:cursor-grabbing",
				)}
			>
				{showPhoto ? (
					<img alt="" src={photo} draggable={false} decoding="async" onError={() => setFailedSrc(photo)}
						className={cn("inno-corner-sm shrink-0 object-cover", compact ? "size-[30px]" : "size-[34px]")} />
				) : (
					<span className={cn("relative grid shrink-0 place-items-center", compact ? "h-[30px] w-7" : "h-[34px] w-8")}>
						<AssetIcon src={art} size={compact ? 28 : 32} fallback={<File size={22} />} />
						{entry.kind === "upload" && entry.unknownExtBadge ? (
							<span aria-hidden="true" className="absolute bottom-1 left-0 rounded bg-inno-text-muted px-[3px] py-0.5 text-inno-2xs font-semibold text-inno-surface">
								{entry.unknownExtBadge}
							</span>
						) : null}
					</span>
				)}
				<span className="flex min-w-0 flex-1 flex-col gap-0.5 overflow-hidden">
					{entry.kind === "paste" ? (
						<Tooltip label={title} onlyWhenTruncated><span className={nameClass}>{title}</span></Tooltip>
					) : (
						<FileName name={title} title={showPhoto ? undefined : entry.kind === "upload" ? entry.item.path : title}
							className={cn(nameClass, "inline-flex [&_.inno-file-name-extension]:max-w-[60%] [&_.inno-file-name-extension]:truncate")} />
					)}
					<span className={cn("flex min-w-0 items-center gap-1 overflow-hidden text-inno-micro leading-snug font-normal [&_svg]:shrink-0", failed ? "text-inno-danger" : "text-inno-text-muted")}>
						<AttachmentMeta entry={entry} list={list} />
					</span>
				</span>
			</Button>
			{onMoveFirst ? (
				<IconButton size="xs" shape="pill" disabled={locked || uploading} title={t("chat.attachments.pin")}
					aria-label={`${t("chat.attachments.pin")} · ${title}`} onClick={onMoveFirst}>
					<ArrowUpToLine size={14} />
				</IconButton>
			) : null}
			<IconButton size={list ? "xs" : "compact"} shape="pill" title={removeLabel}
				className={cn("shrink-0 select-none", list ? "mr-1" : "mt-1 mr-1 self-start")}
				aria-label={`${removeLabel} · ${title}`} disabled={locked || uploading} draggable={false}
				onMouseDown={(event) => event.stopPropagation()} onClick={onRemove}>
				<X size={14} />
			</IconButton>
		</>
	);
}
