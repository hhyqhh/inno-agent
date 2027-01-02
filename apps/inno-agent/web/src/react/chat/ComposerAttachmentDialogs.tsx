import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmCard, Dialog, PromptButton, Textarea } from "../ui/index.js";
import { formatFileSize } from "../workspace/start-page-utils.js";
import { ComposerAttachmentCard } from "./ComposerAttachmentCard.js";
import type { AttachmentViewProps } from "./ComposerAttachmentStrip.js";
import type { ComposerAttachmentItem } from "./composer/attachment-strip-utils.js";
import { countTextLines } from "./composer-utils.js";

export type AttachmentDialog =
	| { kind: "manage-attachments" }
	| { kind: "paste"; entry?: Extract<ComposerAttachmentItem, { kind: "paste" }>; fromList?: boolean }
	| { kind: "inline-image"; entry: Extract<ComposerAttachmentItem, { kind: "inline-image" }>; fromList: boolean };

export function TextStats({ chars, lines }: { chars: number; lines: number }) {
	const { t } = useTranslation();
	return <>{t("common.pasteCardCharCount", { count: chars })} · {t("chat.attachments.lines", { count: lines })}</>;
}

export function ComposerAttachmentDialogs({
	dialog, items, compact, locked, workspaceId, actions, onOpen, onClose, onManage,
}: AttachmentViewProps & { dialog: AttachmentDialog; onClose: () => void }) {
	const { t } = useTranslation();
	const [text, setText] = useState(() => dialog.kind === "paste" ? dialog.entry?.block.text ?? "" : "");
	const [resolution, setResolution] = useState("");
	const card = { onClose, closeLabel: t("common.close"), className: "w-[min(560px,calc(100vw-32px))]" };
	const done = <PromptButton variant="primary" onClick={onClose}>{t("common.done")}</PromptButton>;

	if (dialog.kind === "manage-attachments") {
		const title = t("chat.attachments.pending");
		return (
			<Dialog label={title} className="inno-prompt-dialog inno-stable-scroll overflow-y-auto" onClose={onClose}>
				<ConfirmCard {...card} title={title} description={t("chat.attachments.count", { count: items.length })}
					actions={<>
						<PromptButton variant="ghost-danger" className="mr-auto" disabled={locked} onClick={() => { actions.clearAll(); onClose(); }}>
							{t("chat.attachments.clear")}
						</PromptButton>
						{done}
					</>}>
					{/* Keep the reserved scrollbar outside the frame so rows and dividers reach both borders. */}
					<div className="inno-stable-scroll max-h-[min(52dvh,440px)] overflow-y-auto">
						<div className="inno-corner-md divide-y divide-inno-border overflow-hidden border border-inno-border">
							{items.map((entry) => (
								<div key={entry.key} className="@container/att flex min-w-0 items-center gap-1 py-1 hover:bg-inno-surface-muted">
									<ComposerAttachmentCard entry={entry} compact={compact} workspaceId={workspaceId} locked={locked}
										onOpen={() => onOpen(entry)} onMoveFirst={() => actions.moveToFront(entry)} onRemove={() => actions.remove(entry)} />
								</div>
							))}
						</div>
					</div>
				</ConfirmCard>
			</Dialog>
		);
	}

	const entry = dialog.entry;
	const leading = dialog.fromList ? (
		<PromptButton variant="ghost" className="mr-auto" onClick={onManage}>{t("chat.attachments.back")}</PromptButton>
	) : entry ? (
		<PromptButton variant="ghost-danger" className="mr-auto" disabled={locked} onClick={() => { actions.remove(entry); onClose(); }}>
			{t("common.remove")}
		</PromptButton>
	) : null;

	if (dialog.kind === "inline-image") {
		const { item, bytes } = dialog.entry;
		return (
			<Dialog label={t("chat.attachments.viewImage")} className="inno-prompt-dialog inno-stable-scroll overflow-y-auto" onClose={onClose}>
				<ConfirmCard {...card} className="w-[min(760px,calc(100vw-32px))]" title={<span className="block truncate">{item.name}</span>}
					description={[resolution, formatFileSize(bytes)].filter(Boolean).join(" · ")} actions={<>{leading}{done}</>}>
					<img alt={item.name} src={item.previewUrl} className="inno-corner-md mx-auto max-h-[60dvh] max-w-full object-contain"
						onLoad={({ currentTarget }) => setResolution(`${currentTarget.naturalWidth} × ${currentTarget.naturalHeight}`)} />
				</ConfirmCard>
			</Dialog>
		);
	}

	const block = dialog.entry?.block;
	const title = block ? t("chat.attachments.editText") : t("chat.attachments.addText");
	const disabled = !text.trim() || locked;
	return (
		<Dialog label={title} className="inno-prompt-dialog inno-stable-scroll overflow-y-auto" onClose={onClose}>
			<ConfirmCard {...card} title={title} actions={<>
				{leading}
				<PromptButton disabled={disabled} onClick={() => { actions.insertText(text, block); onClose(); }}>
					{t("chat.attachments.insert")}
				</PromptButton>
				<PromptButton variant="primary" disabled={disabled} onClick={() => {
					actions.saveText(text, block);
					if (dialog.fromList) onManage();
					else onClose();
				}}>{t("common.save")}</PromptButton>
			</>}>
				<Textarea data-autofocus aria-label={title} value={text} onChange={(event) => setText(event.target.value)}
					placeholder={t("chat.attachments.placeholder")}
					className="inno-corner-md inno-stable-scroll h-[min(42dvh,340px)] w-full resize-none p-3 text-sm leading-relaxed" />
				<div className="mt-1.5 text-right text-xs text-inno-text-muted">
					<TextStats chars={text.length} lines={countTextLines(text)} />
				</div>
			</ConfirmCard>
		</Dialog>
	);
}
