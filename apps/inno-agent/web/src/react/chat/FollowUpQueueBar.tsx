import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, Reorder, motion, useDragControls, useReducedMotion } from "motion/react";
import { ArrowUp, ChevronDown, GripVertical, Paperclip, Pencil, Play, X } from "lucide-react";
import type { FollowUpItem } from "../../stores/chat-store.js";
import type { InteractionBehavior } from "../../types/settings.js";
import { Button, Collapsible, IconButton, RollingLabel, type RollingLabelDirection } from "../ui/index.js";

export interface FollowUpQueueBarProps {
	items: FollowUpItem[];
	paused: boolean;
	isSending: boolean;
	interactionBehavior?: InteractionBehavior;
	hasPendingQuestion?: boolean;
	onSteer?: (id: string) => void;
	onEdit: (id: string) => void;
	onRemove: (id: string) => void;
	onReorder?: (orderedIds: string[]) => void;
	onResume: () => void;
	onClearAll: () => void;
}

function attachmentCountForItem(item: FollowUpItem): number {
	const boundFileCount = item.attachments?.bindings?.reduce((total, binding) => total + binding.files.length, 0) ?? 0;
	const sessionRefCount = item.attachments?.sessionRefs?.length ?? 0;
	const mcpRefCount = item.attachments?.mcpRefs?.length ?? 0;
	return (item.images?.length ?? 0) + (item.attachments?.loose?.length ?? 0) + boundFileCount + sessionRefCount + mcpRefCount;
}

interface FollowUpQueueRowProps {
	item: FollowUpItem;
	canDrag: boolean;
	canSteer: boolean;
	steerLabel: string;
	steerShortLabel: string;
	reducedMotion: boolean;
	onSteer?: (id: string) => void;
	onEdit: (id: string) => void;
	onRemove: (id: string) => void;
}

function FollowUpQueueRow({
	item,
	canDrag,
	canSteer,
	steerLabel,
	steerShortLabel,
	reducedMotion,
	onSteer,
	onEdit,
	onRemove,
}: FollowUpQueueRowProps) {
	const { t } = useTranslation();
	const dragControls = useDragControls();
	const attachmentCount = attachmentCountForItem(item);
	const previewText = item.prompt || t("chat.followUp.attachmentsOnly", "仅包含附件");

	return (
		<Reorder.Item
			value={item}
			dragListener={false}
			dragControls={dragControls}
			initial={reducedMotion ? false : { opacity: 0, height: 0 }}
			animate={{ opacity: 1, height: "auto" }}
			exit={reducedMotion ? undefined : { opacity: 0, height: 0, transition: { duration: 0.16, ease: [0.4, 0, 1, 1] } }}
			transition={reducedMotion ? { duration: 0 } : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
			style={{ overflow: "hidden" }}
			whileDrag={reducedMotion ? undefined : { scale: 1.01 }}
			className="list-none"
		>
			{/* Padding lives inside the animated height track so removing item 0
			    collapses its own gap cleanly instead of snapping row 1 up. */}
			<div className="pt-2.5">
				<div className="group flex min-h-8 items-center justify-between gap-4 rounded-lg">
					<div className="flex min-w-0 flex-1 items-center gap-2.5">
						<span
							className={`-ml-0.5 inline-flex h-6 w-4.5 shrink-0 items-center justify-center rounded text-[var(--inno-text-subtle)] transition-colors ${
								canDrag ? "cursor-grab hover:text-[var(--inno-text)] active:cursor-grabbing" : "cursor-default opacity-35"
							}`}
							onPointerDown={canDrag
								? (event) => {
									event.preventDefault();
									dragControls.start(event);
								}
								: undefined}
							aria-hidden="true"
						>
							<GripVertical size={14} />
						</span>
						<div className="flex min-w-0 flex-1 items-center gap-2">
							<span className="min-w-0 truncate text-sm leading-6 text-[var(--inno-text)]">
								{previewText}
							</span>
							{attachmentCount > 0 ? (
								<span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-[var(--inno-surface-muted)] px-1.5 text-xs leading-none text-[var(--inno-text-subtle)]">
									<Paperclip size={11} aria-hidden="true" />
									<span>{attachmentCount}</span>
								</span>
							) : null}
						</div>
					</div>
					<div className="flex shrink-0 items-center gap-3">
						{canSteer && onSteer ? (
							<Button
								type="button"
								variant="ghost"
								size="xs"
								title={steerLabel}
								aria-label={steerLabel}
								className="group/steer h-[30px] gap-1.5 rounded-lg px-2.5 text-sm font-normal text-[var(--inno-text)]"
								onClick={() => onSteer(item.id)}
							>
								<ArrowUp
									size={15}
									strokeWidth={1.8}
									className="transition-transform duration-[var(--inno-dur-fast)] ease-[var(--inno-ease-out)] group-hover/steer:-translate-y-0.5"
									aria-hidden="true"
								/>
								<span>{steerShortLabel}</span>
							</Button>
						) : null}
						<div className="flex items-center gap-1.5">
							<IconButton
								variant="ghost"
								size="sm"
								className="h-[30px] w-[30px] rounded-lg text-[var(--inno-text)]"
								title={t("chat.followUp.edit", "编辑追问")}
								aria-label={t("chat.followUp.edit", "编辑追问")}
								onClick={() => onEdit(item.id)}
							>
								<Pencil size={15} strokeWidth={1.75} />
							</IconButton>
							<IconButton
								variant="danger"
								size="sm"
								className="h-[30px] w-[30px] rounded-lg text-[var(--inno-text)]"
								title={t("chat.followUp.remove", "移除追问")}
								aria-label={t("chat.followUp.remove", "移除追问")}
								onClick={() => onRemove(item.id)}
							>
								<X size={16} strokeWidth={1.75} />
							</IconButton>
						</div>
					</div>
				</div>
			</div>
		</Reorder.Item>
	);
}

export function FollowUpQueueBar({
	items,
	paused,
	isSending,
	interactionBehavior = "queue",
	hasPendingQuestion = false,
	onSteer,
	onEdit,
	onRemove,
	onReorder,
	onResume,
	onClearAll,
}: FollowUpQueueBarProps) {
	const { t } = useTranslation();
	const reducedMotion = Boolean(useReducedMotion());
	const [collapsed, setCollapsed] = useState(false);
	const listId = useId();

	// Hold the last non-empty list while the outer Collapsible animates 1 -> 0
	// so the card closes as a solid unit instead of flashing an empty shell.
	const lastNonEmptyRef = useRef<FollowUpItem[]>(items);
	const skipInitialPopRef = useRef(items.length > 0);
	const prevCountRef = useRef(items.length);
	const directionRef = useRef<RollingLabelDirection>("up");
	if (items.length !== prevCountRef.current && items.length > 0) {
		directionRef.current = items.length > prevCountRef.current ? "up" : "down";
		prevCountRef.current = items.length;
	} else if (items.length === 0) {
		prevCountRef.current = 0;
		skipInitialPopRef.current = false;
	}
	if (items.length > 0) {
		lastNonEmptyRef.current = items;
	}

	const isVisible = items.length > 0;
	const renderItems = isVisible ? items : lastNonEmptyRef.current;
	const canDrag = renderItems.length > 1 && Boolean(onReorder);
	const steerLabel = hasPendingQuestion
		? t("chat.followUp.steerQuestion", "取消问卷并自由回复")
		: interactionBehavior === "steer"
			? t("chat.followUp.steerNowNoShortcut", "立即插话转向")
			: t("chat.followUp.steerNow", "立即插话转向");
	const steerShortLabel = t("chat.followUp.steerShort", "调整");
	const cardTransition = reducedMotion
		? { duration: 0 }
		: { type: "spring" as const, stiffness: 420, damping: 32, mass: 0.8 };

	return (
		<Collapsible
			open={isVisible}
			duration="modal"
			className="relative z-[1] -mx-6"
			innerClassName="px-6 pt-1 pb-3"
		>
			<motion.div
				initial={reducedMotion || skipInitialPopRef.current ? false : { opacity: 0, y: 10 }}
				animate={isVisible
					? { opacity: 1, y: 0 }
					: { opacity: 0, y: 6 }}
				transition={cardTransition}
				className="rounded-[24px] border border-[var(--inno-border)] bg-[var(--inno-surface)] px-[22px] py-[14px] shadow-[var(--inno-shadow-soft)] transition-[border-color,background-color] duration-[var(--inno-dur-ui)] ease-[var(--inno-ease-out)]"
				data-collapsed={collapsed ? "true" : "false"}
				role="region"
				aria-label={t("chat.followUp.regionLabel", "待发送追问队列")}
			>
				<div className="flex min-h-6 items-center justify-between gap-3">
					<div className="flex min-w-0 items-center gap-1.5 text-sm text-[var(--inno-text-subtle)] select-none">
						<span className="inline-flex items-baseline gap-1 truncate">
							<RollingLabel
								label={String(renderItems.length)}
								direction={directionRef.current}
								className="justify-items-center"
							/>
							<span>{t("chat.followUp.queueTaskUnit", "个队列任务", { count: renderItems.length })}</span>
							{paused ? (
								<span className="text-[var(--inno-warning)]">
									· {t("chat.followUp.pausedBadge", "已暂停")}
								</span>
							) : null}
						</span>
					</div>
					<div className="flex shrink-0 items-center gap-1.5">
						{paused && !isSending ? (
							<Button
								type="button"
								variant="primary"
								size="xs"
								shape="pill"
								onClick={onResume}
							>
								<Play size={11} aria-hidden="true" />
								<span>{t("chat.followUp.resume", "继续发送")}</span>
							</Button>
						) : null}
						{renderItems.length > 1 ? (
							<Button
								type="button"
								variant="ghost"
								size="xs"
								shape="pill"
								className="text-[var(--inno-text-subtle)]"
								onClick={onClearAll}
							>
								{t("chat.followUp.clearAll", "清空")}
							</Button>
						) : null}
						<IconButton
							variant="ghost"
							size="xs"
							className="-mr-1 h-7 w-7 rounded-lg text-[var(--inno-text)]"
							aria-expanded={!collapsed}
							aria-controls={listId}
							aria-label={collapsed ? t("chat.followUp.expandQueue", "展开队列") : t("chat.followUp.collapseQueue", "收起队列")}
							title={collapsed ? t("chat.followUp.expandQueue", "展开队列") : t("chat.followUp.collapseQueue", "收起队列")}
							onClick={() => setCollapsed((prev) => !prev)}
						>
							<ChevronDown
								size={16}
								className={`transition-transform duration-[var(--inno-dur-ui)] ease-[var(--inno-ease-out)] ${collapsed ? "rotate-180" : ""}`}
								aria-hidden="true"
							/>
						</IconButton>
					</div>
				</div>

				<Collapsible
					open={!collapsed}
					duration="ui"
					id={listId}
					className="!opacity-100 [transition:grid-template-rows_var(--inno-dur-ui)_var(--inno-ease-out)]"
				>
					<Reorder.Group
						axis="y"
						values={renderItems}
						onReorder={(nextItems) => {
							if (isVisible) onReorder?.(nextItems.map((entry) => entry.id));
						}}
						as="ul"
						role="list"
						className="m-0 flex flex-col p-0 pt-1"
					>
						<AnimatePresence initial={false}>
							{renderItems.map((item) => (
								<FollowUpQueueRow
									key={item.id}
									item={item}
									canDrag={canDrag}
									canSteer={Boolean(isSending && !paused && onSteer)}
									steerLabel={steerLabel}
									steerShortLabel={steerShortLabel}
									reducedMotion={reducedMotion}
									onSteer={onSteer}
									onEdit={onEdit}
									onRemove={onRemove}
								/>
							))}
						</AnimatePresence>
					</Reorder.Group>
				</Collapsible>
			</motion.div>
		</Collapsible>
	);
}
