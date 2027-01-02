import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import type { SmartInputRule } from "../../types/settings.js";
import { useAttachmentExpansion } from "./composer/useAttachmentExpansion.js";
import { observeSharedResize } from "../hooks.js";
import { Button, ContextMenu, type ContextMenuItem, cn, useCopyText } from "../ui/index.js";
import { ComposerAttachmentCard } from "./ComposerAttachmentCard.js";
import { computeVisibleAttachmentCount, type ComposerAttachmentItem } from "./composer/attachment-strip-utils.js";
import type { AttachmentActions } from "./composer/useComposerAttachments.js";
import { buildDragFilePanel, hiddenDragImage } from "./smart-input/drag-utils.js";
import { anyActiveRuleMatches } from "./smart-input/kinds.js";

export interface AttachmentViewProps {
	items: ComposerAttachmentItem[];
	compact: boolean;
	locked: boolean;
	workspaceId?: string;
	actions: AttachmentActions;
	onOpen: (entry: ComposerAttachmentItem) => void;
	onManage: () => void;
}

function startDrag(event: DragEvent, entry: Extract<ComposerAttachmentItem, { kind: "upload" }>) {
	const { fileName: name, path, source, file } = entry.item;
	const transfer = event.dataTransfer;
	transfer.setData("application/x-inno-file", JSON.stringify({ name, path, source }));
	transfer.setData("text/plain", `ws:${path}`);
	transfer.effectAllowed = "copy";
	window.dispatchEvent(new CustomEvent("inno-smart-dragstart", { detail: { name, path, source, file } }));
	if (document.body.classList.contains("inno-smart-dragging")) {
		transfer.setDragImage(hiddenDragImage(), 0, 0);
	} else {
		const panel = buildDragFilePanel([{ name }], true);
		transfer.setDragImage(panel, panel.offsetWidth / 2, panel.offsetHeight + 2);
		window.setTimeout(() => panel.remove(), 0);
	}
}

function AttachmentMenu({ entry, rules, actions, onOpen, onManage, onClose, x, y, multiple }: {
	entry: ComposerAttachmentItem;
	rules?: SmartInputRule[];
	actions: AttachmentActions;
	onOpen: () => void;
	onManage: () => void;
	onClose: () => void;
	x: number;
	y: number;
	multiple: boolean;
}) {
	const { t } = useTranslation();
	const { copyText } = useCopyText();
	const options: ContextMenuItem[] = [];
	if (entry.kind === "upload") {
		const file = entry.item;
		if (entry.draggable && rules && anyActiveRuleMatches(file.fileName, rules)) {
			options.push({ label: t("chat.smartInput.insertAsBubble"), onSelect: () => actions.insertBubble(file) });
		}
		options.push(
			{ label: file.status === "failed" ? t("common.retry") : t("common.open"), onSelect: onOpen },
			{ label: t("chat.attachments.copyName"), onSelect: () => void copyText(file.fileName) },
		);
	} else if (entry.kind === "paste") {
		options.push({ label: t("chat.attachments.editText"), onSelect: onOpen });
		if (entry.block.text.trim()) {
			options.push({ label: t("chat.attachments.insert"), onSelect: () => actions.insertText(entry.block.text, entry.block) });
		}
	} else {
		options.push({ label: t("chat.attachments.viewImage"), onSelect: onOpen });
	}
	if (multiple) options.push({ label: t("chat.attachments.manage"), onSelect: onManage });
	options.push({ label: t("chat.smartInput.removeAttachment"), danger: true, separatorBefore: true, onSelect: () => actions.remove(entry) });
	return <ContextMenu x={x} y={y} items={options} onClose={onClose} />;
}

export function ComposerAttachmentStrip({
	items, compact, locked, workspaceId, rules, actions, onOpen, onManage,
}: AttachmentViewProps & { rules?: SmartInputRule[] }) {
	const { t } = useTranslation();
	const row = useRef<HTMLDivElement>(null);
	const [menu, setMenu] = useState<{ key: string; x: number; y: number } | null>(null);
	const [draggingId, setDraggingId] = useState<number | null>(null);
	const [visibleCount, setVisibleCount] = useState(4);
	const occupied = items.length > 0;
	const strip = useAttachmentExpansion(occupied);

	useLayoutEffect(() => {
		const el = row.current;
		if (!el || items.length <= 1) return;
		const measure = (containerWidth: number) => {
			setVisibleCount(computeVisibleAttachmentCount({ containerWidth, totalCount: items.length, compact }));
		};
		measure(el.clientWidth);
		return observeSharedResize(el, { onWidth: measure });
	}, [compact, items.length]);

	useEffect(() => {
		if (draggingId === null) return;
		if (!items.some((entry) => entry.kind === "upload" && entry.uploadId === draggingId)) {
			setDraggingId(null);
			return;
		}
		// Smart Input can consume the source before its own dragend is delivered.
		const clear = () => setDraggingId(null);
		window.addEventListener("dragend", clear, true);
		window.addEventListener("drop", clear, true);
		window.addEventListener("inno-smart-dragend", clear);
		return () => {
			window.removeEventListener("dragend", clear, true);
			window.removeEventListener("drop", clear, true);
			window.removeEventListener("inno-smart-dragend", clear);
		};
	}, [draggingId, items]);

	const active = menu && items.find((item) => item.key === menu.key);
	const more = items.length - visibleCount;
	const height = compact ? "h-[50px]" : "h-14";
	return (
		<div ref={strip} className="inno-composer-attachments relative grid w-full min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[0fr]">
			<div className={cn("min-h-0 w-full min-w-0", occupied ? "overflow-visible" : "pointer-events-none overflow-hidden")}>
				<div className="px-1 pt-0.5 pb-1">
					<div ref={row} className={cn("flex w-full min-w-0", height, compact ? "gap-1.5" : "gap-[7px]")}>
						{items.slice(0, visibleCount).map((entry) => {
							const failed = entry.kind === "upload" && entry.item.status === "failed";
							const dragging = entry.kind === "upload" && entry.uploadId === draggingId;
							const draggable = entry.draggable && !locked;
							return (
								<div
									key={entry.key}
									draggable={draggable}
									onDragStart={(event) => {
										if (!draggable || entry.kind !== "upload" || (event.target as Element).closest(".inno-ui-icon-button")) {
											event.preventDefault();
											return;
										}
										setDraggingId(entry.uploadId);
										startDrag(event, entry);
									}}
									onDragEnd={() => {
										setDraggingId(null);
										window.dispatchEvent(new CustomEvent("inno-smart-dragend"));
									}}
									onContextMenu={(event) => {
										event.preventDefault();
										if (locked || (entry.kind === "upload" && entry.item.status === "uploading")) return;
										setMenu({ key: entry.key, x: event.clientX, y: event.clientY });
									}}
									style={{ "--att-tint": `var(--inno-att-${entry.tint})` } as CSSProperties}
									className={cn(
										"inno-attachment-card inno-corner-md group/att @container/att relative flex min-w-0 flex-[0_1_196px] select-none items-center border motion-safe:transition-[border-color,box-shadow,opacity]",
										compact ? "min-w-[min(132px,100%)]" : "min-w-[min(142px,100%)]",
										more > 0 && visibleCount === 1 && "min-w-0",
										failed ? "border-inno-danger-border bg-inno-danger-bg" : [
											"[--wash-start:8%] [--wash-end:4%] dark:[--wash-start:10%] dark:[--wash-end:5%]",
											"[background:linear-gradient(108deg,color-mix(in_srgb,var(--att-tint)_var(--wash-start),var(--inno-surface)),color-mix(in_srgb,var(--att-tint)_var(--wash-end),var(--inno-surface))_74%)]",
											"border-[color-mix(in_srgb,var(--att-tint)_16%,var(--inno-border))]",
											"hover:border-[color-mix(in_srgb,var(--att-tint)_32%,var(--inno-border))] has-[:focus-visible]:border-[color-mix(in_srgb,var(--att-tint)_32%,var(--inno-border))]",
										],
										"hover:shadow-inno-soft has-[:focus-visible]:shadow-inno-soft",
										dragging && "is-dragging opacity-50",
									)}
								>
									<ComposerAttachmentCard entry={entry} compact={compact} workspaceId={workspaceId} locked={locked}
										preview={draggingId === null && !active} onOpen={() => onOpen(entry)} onRemove={() => actions.remove(entry)} />
								</div>
							);
						})}
						{more > 0 ? (
							<Button onClick={onManage} aria-label={`+${more} ${t("chat.attachments.all")}`}
								className={cn("inno-corner-md shrink-0 select-none flex-col gap-1 bg-inno-surface-muted p-0 text-inno-micro text-inno-text-muted", compact ? "w-11" : "w-[46px]")}>
								<span className="text-sm font-semibold text-inno-text">+{more}</span>{t("chat.attachments.all")}
							</Button>
						) : null}
					</div>
				</div>
			</div>
			{menu && active && !locked ? (
				<AttachmentMenu x={menu.x} y={menu.y} entry={active} rules={rules} actions={actions} multiple={items.length > 1}
					onOpen={() => onOpen(active)} onManage={onManage} onClose={() => setMenu(null)} />
			) : null}
		</div>
	);
}
