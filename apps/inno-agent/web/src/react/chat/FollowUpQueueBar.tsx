import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUp, CornerDownRight, Paperclip, Pencil, Play, X } from "lucide-react";
import type { FollowUpItem } from "../../stores/chat-store.js";
import type { InteractionBehavior } from "../../types/settings.js";
import { Button, IconButton } from "../ui/index.js";

export interface FollowUpQueueBarProps {
	items: FollowUpItem[];
	paused: boolean;
	isSending: boolean;
	interactionBehavior?: InteractionBehavior;
	onSteer?: (id: string) => void;
	onEdit: (id: string) => void;
	onRemove: (id: string) => void;
	onResume: () => void;
	onClearAll: () => void;
}

const VISIBLE_COLLAPSED_COUNT = 3;

export function FollowUpQueueBar({
	items,
	paused,
	isSending,
	interactionBehavior = "queue",
	onSteer,
	onEdit,
	onRemove,
	onResume,
	onClearAll,
}: FollowUpQueueBarProps) {
	const { t } = useTranslation();
	const [expanded, setExpanded] = useState(false);

	if (items.length === 0) return null;

	const steerLabel = interactionBehavior === "steer"
		? t("chat.followUp.steerNowNoShortcut", "立即插话转向")
		: t("chat.followUp.steerNow", "立即插话转向");

	const hiddenCount = !expanded && items.length > VISIBLE_COLLAPSED_COUNT
		? items.length - VISIBLE_COLLAPSED_COUNT
		: 0;
	const visibleItems = hiddenCount > 0 ? items.slice(0, VISIBLE_COLLAPSED_COUNT) : items;

	return (
		<div
			className="mb-2 flex flex-col gap-1.5 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface-raised)] px-3 py-2"
			role="region"
			aria-label={t("chat.followUp.regionLabel", "待发送追问队列")}
		>
			<div className="flex items-center justify-between gap-2">
				<div className="flex min-w-0 items-center gap-1.5 text-xs text-[var(--inno-text-muted)]">
					<CornerDownRight size={13} className="shrink-0 text-[var(--inno-accent)]" aria-hidden="true" />
					<span className="truncate font-medium">
						{paused
							? t("chat.followUp.pausedTitle", "追问已暂停（{{count}} 条）", { count: items.length })
							: t("chat.followUp.activeTitle", "本轮结束后自动发送（{{count}} 条）", { count: items.length })}
					</span>
				</div>
				<div className="flex shrink-0 items-center gap-1">
					{paused && !isSending ? (
						<Button
							type="button"
							variant="primary"
							size="compact"
							shape="pill"
							onClick={onResume}
						>
							<Play size={11} aria-hidden="true" />
							<span>{t("chat.followUp.resume", "继续发送")}</span>
						</Button>
					) : null}
					{items.length > 1 ? (
						<Button
							type="button"
							variant="ghost"
							size="compact"
							shape="pill"
							onClick={onClearAll}
						>
							{t("chat.followUp.clearAll", "清空")}
						</Button>
					) : null}
				</div>
			</div>

			<ul className="flex flex-col gap-1" role="list">
				{visibleItems.map((item, idx) => {
					const boundFileCount = item.attachments?.bindings?.reduce((total, binding) => total + binding.files.length, 0) ?? 0;
					const sessionRefCount = item.attachments?.sessionRefs?.length ?? 0;
					const attachmentCount = (item.images?.length ?? 0) + (item.attachments?.loose?.length ?? 0) + boundFileCount + sessionRefCount;
					const previewText = item.prompt || t("chat.followUp.attachmentsOnly", "仅包含附件");
					return (
						<li
							key={item.id}
							className="group flex items-center justify-between gap-2 rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-2.5 py-1.5 text-xs text-[var(--inno-text)]"
						>
							<div className="flex min-w-0 flex-1 items-center gap-2">
								<span className="shrink-0 text-[var(--inno-text-subtle)] tabular-nums">
									{idx + 1}.
								</span>
								<span className="min-w-0 flex-1 truncate">{previewText}</span>
								{attachmentCount > 0 ? (
									<span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--inno-surface)] px-1.5 py-0.5 text-[var(--inno-text-muted)]">
										<Paperclip size={11} aria-hidden="true" />
										<span>{attachmentCount}</span>
									</span>
								) : null}
							</div>
							<div className="flex shrink-0 items-center gap-0.5">
								{isSending && !paused && onSteer ? (
									<IconButton
										variant="ghost"
										size="compact"
										shape="pill"
										title={steerLabel}
										aria-label={steerLabel}
										onClick={() => onSteer(item.id)}
									>
										<ArrowUp size={13} strokeWidth={2} />
									</IconButton>
								) : null}
								<IconButton
									variant="ghost"
									size="compact"
									shape="pill"
									title={t("chat.followUp.edit", "编辑追问")}
									aria-label={t("chat.followUp.edit", "编辑追问")}
									onClick={() => onEdit(item.id)}
								>
									<Pencil size={12} />
								</IconButton>
								<IconButton
									variant="ghost"
									size="compact"
									shape="pill"
									title={t("chat.followUp.remove", "移除追问")}
									aria-label={t("chat.followUp.remove", "移除追问")}
									onClick={() => onRemove(item.id)}
								>
									<X size={13} />
								</IconButton>
							</div>
						</li>
					);
				})}
			</ul>

			{hiddenCount > 0 ? (
				<button
					type="button"
					className="self-start text-xs text-[var(--inno-text-muted)] hover:text-[var(--inno-text)]"
					onClick={() => setExpanded(true)}
				>
					{t("chat.followUp.showMore", "展开其余 {{count}} 条", { count: hiddenCount })}
				</button>
			) : null}
		</div>
	);
}
