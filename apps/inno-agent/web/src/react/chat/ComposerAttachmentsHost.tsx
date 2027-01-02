import { useEffect, useImperativeHandle, useMemo, useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import type { SmartInputRule } from "../../types/settings.js";
import { useIsCompactUiScale } from "../hooks.js";
import { Button } from "../ui/index.js";
import { ComposerAttachmentDialogs, TextStats, type AttachmentDialog } from "./ComposerAttachmentDialogs.js";
import { ComposerAttachmentStrip } from "./ComposerAttachmentStrip.js";
import { openLocalUpload, projectAttachments, type ComposerAttachmentItem } from "./composer/attachment-strip-utils.js";
import type { AttachmentActions } from "./composer/useComposerAttachments.js";
import type { PendingPasteBlock, PendingUpload, PreparedInlineImage } from "./composer-utils.js";

export type AttachmentDialogOpener = (kind: "paste" | "manage-attachments") => void;

interface HostProps {
	ref?: Ref<AttachmentDialogOpener>;
	uploads: PendingUpload[];
	inlineImages: PreparedInlineImage[];
	pasteBlocks: PendingPasteBlock[];
	workspaceFiles: Array<{ path: string; size?: number }>;
	workspaceId?: string;
	rules?: SmartInputRule[];
	locked: boolean;
	actions: AttachmentActions;
	onOpenWorkspaceFile: (path: string) => void;
}

export function ComposerAttachmentsHost({
	ref, uploads, inlineImages, pasteBlocks, workspaceFiles, workspaceId, rules, locked, actions, onOpenWorkspaceFile,
}: HostProps) {
	const { t } = useTranslation();
	const compact = useIsCompactUiScale();
	const [dialog, setDialog] = useState<AttachmentDialog | null>(null);
	useImperativeHandle(ref, () => (kind) => setDialog({ kind }), []);
	const sizes = useMemo(() => new Map(workspaceFiles.map((file) => [file.path, file.size])), [workspaceFiles]);
	const items = useMemo(() => projectAttachments(uploads, inlineImages, pasteBlocks, sizes, t("chat.attachments.fallback")),
		[uploads, inlineImages, pasteBlocks, sizes, t]);
	const onManage = () => setDialog({ kind: "manage-attachments" });
	const onClose = () => setDialog(null);
	const onOpen = (entry: ComposerAttachmentItem) => {
		const fromList = dialog?.kind === "manage-attachments";
		if (entry.kind === "paste") setDialog({ kind: "paste", entry, fromList });
		else if (entry.kind === "inline-image") setDialog({ kind: "inline-image", entry, fromList });
		else if (entry.item.status === "failed") actions.retryUpload(entry.uploadId);
		else if (entry.item.status === "ready") {
			if (fromList) onClose();
			if (entry.item.source === "workspace") onOpenWorkspaceFile(entry.item.path);
			else openLocalUpload(entry.item);
		}
	};
	useEffect(() => {
		if (!dialog) return;
		if (dialog.kind === "manage-attachments") {
			if (!items.length) setDialog(null);
		} else if (dialog.entry && !items.some((item) => item.key === dialog.entry?.key)) {
			setDialog(null);
		}
	}, [dialog, items]);
	const view = { items, compact, workspaceId, locked, actions, onOpen, onManage };
	return (
		<>
			<ComposerAttachmentStrip {...view} rules={rules} />
			{dialog && <ComposerAttachmentDialogs key={dialog.kind} {...view} dialog={dialog} onClose={onClose} />}
		</>
	);
}

export function DraftFoldBar({ stats, onFold }: { stats: { chars: number; lines: number } | null; onFold: () => void }) {
	const { t } = useTranslation();
	if (!stats) return null;
	return (
		<div className="mx-1 mb-1 flex flex-wrap items-center justify-between gap-1 border-t border-inno-border pt-1.5 text-xs text-inno-text-muted">
			<span>{t("chat.attachments.draft")} <TextStats {...stats} /></span>
			<Button variant="ghost" size="compact" className="select-none text-inno-accent" onClick={onFold}>{t("chat.attachments.fold")}</Button>
		</div>
	);
}
