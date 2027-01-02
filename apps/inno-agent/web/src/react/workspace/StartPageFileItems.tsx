import { Ellipsis, Eye, MessageSquare, Pencil, Pin, PinOff, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { previewTabKey, useWorkspaceStore } from "../../stores/workspace-store.js";
import { extensionOf, kindFromName } from "../chat/smart-input/kinds.js";
import { FileTypeIcon } from "../FileTypeIcon.js";
import {
	Button,
	Dialog,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
	IconButton,
	Input,
	Tooltip,
} from "../ui/index.js";
import { FileCoverArt } from "./FileCoverArt.js";
import { formatFileSize, isCodeFile, type RecentFile, type StartFile } from "./start-page-utils.js";

function StartFileRowMenu({
	file,
	currentWorkspaceId,
	isPinned,
	isDraft,
	sessionName,
	onOpenFile,
	onTogglePin,
	onRequestRename,
}: {
	file: RecentFile;
	currentWorkspaceId: string | null;
	isPinned: boolean;
	isDraft: boolean;
	sessionName?: string;
	onOpenFile: (file: StartFile) => void;
	onTogglePin: (path: string) => void;
	onRequestRename: (file: RecentFile) => void;
}) {
	const { t } = useTranslation();

	return (
		<DropdownMenu>
			<Tooltip label={t("workspaceStart.moreFileActions", { name: file.name, defaultValue: `更多操作 · ${file.name}` })}>
				<DropdownMenuTrigger asChild>
					<IconButton
						size="xs"
						shape="pill"
						aria-label={t("workspaceStart.moreFileActions", { name: file.name, defaultValue: `更多操作 · ${file.name}` })}
						onClick={(event) => event.stopPropagation()}
					>
						<Ellipsis size={16} />
					</IconButton>
				</DropdownMenuTrigger>
			</Tooltip>
			<DropdownMenuContent align="end" sideOffset={4} className="min-w-[164px]">
				<DropdownMenuItem onSelect={() => onOpenFile(file)}>
					<Eye size={14} aria-hidden="true" />
					<span>{t("workspaceStart.openPreview", "打开预览")}</span>
				</DropdownMenuItem>
				{file.workspaceId === currentWorkspaceId && !isDraft ? (
					<DropdownMenuItem onSelect={() => onTogglePin(file.path)}>
						{isPinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}
						<span>{isPinned ? t("workspaceStart.unpinFile", "取消置顶") : t("workspaceStart.pinFile", "置顶文件")}</span>
					</DropdownMenuItem>
				) : null}
				{file.sessionId ? (
					<DropdownMenuItem onSelect={() => void useSessionsStore.getState().openSession(file.sessionId!)}>
						<MessageSquare size={14} aria-hidden="true" />
						<span>{sessionName ? t("workspaceStart.viewSourceSessionNamed", { name: sessionName, defaultValue: "查看来源对话" }) : t("workspaceStart.viewSourceSession", "查看来源对话")}</span>
					</DropdownMenuItem>
				) : null}
				{file.workspaceId === currentWorkspaceId ? (
					<DropdownMenuItem onSelect={() => onRequestRename(file)}>
						<Pencil size={14} aria-hidden="true" />
						<span>{t("common.rename", "重命名")}</span>
					</DropdownMenuItem>
				) : null}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function StartPageFileRow({
	file,
	scope,
	currentWorkspaceId,
	isPinned,
	isDraft,
	sessionName,
	workspaceName,
	timeText,
	onOpenFile,
	onTogglePin,
	onRequestRename,
}: {
	file: RecentFile;
	scope: "current" | "all";
	currentWorkspaceId: string | null;
	isPinned: boolean;
	isDraft: boolean;
	sessionName?: string;
	workspaceName: string;
	timeText: string;
	onOpenFile: (file: StartFile) => void;
	onTogglePin: (path: string) => void;
	onRequestRename: (file: RecentFile) => void;
}) {
	const { t } = useTranslation();
	const directory = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
	const location = [scope === "all" ? workspaceName : "", directory].filter(Boolean).join(" / ");
	const sizeText = formatFileSize(file.size);
	const dot = file.name.lastIndexOf(".");
	const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
	const ext = dot > 0 ? file.name.slice(dot) : "";
	const isCode = isCodeFile(file.name);

	return (
		<div
			draggable={file.workspaceId === currentWorkspaceId}
			onDragStart={(event) => {
				if (file.workspaceId !== currentWorkspaceId) return;
				event.dataTransfer.setData("application/x-inno-start-file", file.path);
				event.dataTransfer.setData("application/x-inno-workspace-path", file.path);
				event.dataTransfer.effectAllowed = "move";
			}}
			className="group/row -mx-1 flex items-center gap-1 rounded-[10px] py-px pr-1 pl-[3px] transition-colors hover:bg-inno-surface-muted"
		>
			<button
				type="button"
				onClick={() => onOpenFile(file)}
				title={`${workspaceName} / ${file.path}`}
				className="flex h-[57px] min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-[9px] border-0 bg-transparent px-1.5 text-start"
			>
				<FileTypeIcon
					variant="badge"
					kind={kindFromName(file.name)}
					ext={extensionOf(file.name)}
					isCode={isCode}
					size={32}
				/>
				<span className="grid min-w-0 flex-1 gap-[3px]">
					<span className="flex min-w-0 items-center">
						<b className="truncate text-sm font-medium text-inno-text">
							{stem}
							{ext ? <small className="text-inno-caption font-normal text-inno-text-muted">{ext}</small> : null}
						</b>
						{isDraft ? (
							<em className="inno-ws-draft-badge ml-1.5 shrink-0 rounded-[5px] bg-[color-mix(in_srgb,var(--inno-warning)_16%,transparent)] px-1.5 py-0.5 text-inno-micro not-italic text-inno-warning">
								{t("workspaceStart.draftBadge", "草稿")}
							</em>
						) : null}
					</span>
					<span className="flex min-w-0 items-center gap-1.5 truncate text-xs text-inno-text-subtle">
						<span className="truncate">{location || t("workspaceStart.rootFolder", "根目录")}</span>
						{sizeText ? (
							<>
								<span aria-hidden="true">·</span>
								<span className="shrink-0 tabular-nums">{sizeText}</span>
							</>
						) : null}
						{sessionName && file.sessionId ? (
							<>
								<span aria-hidden="true">·</span>
								<span
									role="link"
									tabIndex={0}
									className="truncate text-inno-text-muted hover:text-inno-accent hover:underline"
									onClick={(event) => {
										event.stopPropagation();
										void useSessionsStore.getState().openSession(file.sessionId!);
									}}
									onKeyDown={(event) => {
										if (event.key === "Enter" || event.key === " ") {
											event.preventDefault();
											event.stopPropagation();
											void useSessionsStore.getState().openSession(file.sessionId!);
										}
									}}
								>
									{sessionName} ↗
								</span>
							</>
						) : null}
					</span>
				</span>
				<time className="inno-ws-row-time ml-auto shrink-0 text-xs tabular-nums text-inno-text-subtle">
					{timeText}
				</time>
			</button>

			<StartFileRowMenu
				file={file}
				currentWorkspaceId={currentWorkspaceId}
				isPinned={isPinned}
				isDraft={isDraft}
				sessionName={sessionName}
				onOpenFile={onOpenFile}
				onTogglePin={onTogglePin}
				onRequestRename={onRequestRename}
			/>
		</div>
	);
}

export function StartPageFileGridCard({
	file,
	currentWorkspaceId,
	isPinned,
	isDraft,
	sessionName,
	previewText,
	onOpenFile,
	onTogglePin,
	onRequestRename,
}: {
	file: RecentFile;
	currentWorkspaceId: string | null;
	isPinned: boolean;
	isDraft: boolean;
	sessionName?: string;
	previewText?: string;
	onOpenFile: (file: StartFile) => void;
	onTogglePin: (path: string) => void;
	onRequestRename: (file: RecentFile) => void;
}) {
	const dot = file.name.lastIndexOf(".");
	const stem = dot > 0 ? file.name.slice(0, dot) : file.name;

	return (
		<article
			key={previewTabKey(file)}
			className="inno-ws-file-card group/card relative overflow-hidden rounded-[14px] border border-inno-border bg-inno-surface shadow-[0_2px_5px_rgba(73,90,126,0.04)] transition-[box-shadow,border-color] [contain:layout_style_paint] [content-visibility:auto] [contain-intrinsic-size:auto_180px] hover:border-[color-mix(in_srgb,var(--inno-accent)_35%,var(--inno-border))] hover:shadow-[0_5px_15px_rgba(64,94,153,0.09)]"
		>
			<button
				type="button"
				onClick={() => onOpenFile(file)}
				className="flex w-full cursor-pointer flex-col items-stretch border-0 bg-transparent p-0 text-left"
			>
				<FileCoverArt
					file={{
						path: file.path,
						name: file.name,
						size: file.size,
						updatedAt: file.updatedAt,
						sourceSessionTitle: sessionName,
					}}
					workspaceId={file.workspaceId}
					previewText={previewText}
				/>
				<span className="inno-ws-pin-foot flex w-full min-w-0 items-center gap-2 px-3 py-2.5">
					<FileTypeIcon
						variant="badge"
						kind={kindFromName(file.name)}
						ext={extensionOf(file.name)}
						isCode={isCodeFile(file.name)}
						size={20}
					/>
					<b className="min-w-0 flex-1 truncate text-inno-caption font-medium text-inno-text">
						{stem}
					</b>
				</span>
			</button>
			<div className="absolute top-[7px] right-[7px] rounded-full border border-inno-border bg-inno-surface opacity-0 transition-opacity group-hover/card:opacity-100 group-focus-within/card:opacity-100">
				<StartFileRowMenu
					file={file}
					currentWorkspaceId={currentWorkspaceId}
					isPinned={isPinned}
					isDraft={isDraft}
					sessionName={sessionName}
					onOpenFile={onOpenFile}
					onTogglePin={onTogglePin}
					onRequestRename={onRequestRename}
				/>
			</div>
		</article>
	);
}

export function RenameWorkspaceFileDialog({
	file,
	onClose,
	onRenamed,
}: {
	file: RecentFile;
	onClose: () => void;
	onRenamed: (oldPath: string, nextName: string) => void;
}) {
	const { t } = useTranslation();
	const [name, setName] = useState(file.name);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");

	const submit = async () => {
		const trimmed = name.trim();
		if (!trimmed || saving) return;
		if (trimmed.includes("/") || trimmed.includes("\\") || trimmed === "." || trimmed === "..") {
			setError(t("workspaceStart.invalidFileName", "文件名不能包含路径分隔符"));
			return;
		}
		if (trimmed === file.name) {
			onClose();
			return;
		}
		setSaving(true);
		setError("");
		try {
			await useWorkspaceStore.getState().renameItem(file.path, trimmed);
			const storeErr = useWorkspaceStore.getState().error;
			if (storeErr) {
				setError(storeErr);
				return;
			}
			onRenamed(file.path, trimmed);
			onClose();
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog
			scoped
			label={t("common.rename", "重命名")}
			onClose={onClose}
		>
			<form
				className="flex w-[min(360px,92%)] flex-col gap-3 rounded-2xl border border-inno-border bg-inno-bg p-4 text-inno-text shadow-inno-panel"
				onSubmit={(event) => {
					event.preventDefault();
					void submit();
				}}
			>
				<div className="flex items-center justify-between gap-2">
					<div className="text-sm font-medium text-[var(--inno-text)]">{t("common.rename", "重命名")}</div>
					<IconButton size="xs" shape="pill" aria-label={t("common.close")} onClick={onClose}>
						<X size={16} />
					</IconButton>
				</div>
				<Input
					data-autofocus
					autoFocus
					value={name}
					onChange={(event) => setName(event.target.value)}
					placeholder={t("workspaceStart.fileNamePlaceholder", "输入新名称")}
					aria-label={t("workspaceStart.fileNamePlaceholder", "输入新名称")}
				/>
				{error ? <p className="text-xs text-[var(--inno-danger)]">{error}</p> : null}
				<div className="flex justify-end gap-2">
					<Button type="button" variant="secondary" size="sm" shape="pill" onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button type="submit" variant="primary" size="sm" shape="pill" disabled={saving || !name.trim()}>
						{t("common.save")}
					</Button>
				</div>
			</form>
		</Dialog>
	);
}
