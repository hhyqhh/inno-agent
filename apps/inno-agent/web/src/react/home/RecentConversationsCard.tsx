import { memo, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronRight, Ellipsis, FolderOpen, MessageSquare, Pencil, Search, X } from "lucide-react";
import type { SessionMeta } from "../../api/sessions.js";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useVirtualListWindow } from "../workspace/useVirtualListWindow.js";
import { RenameDialog } from "../RenameDialog.js";
import {
	Button,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
	IconButton,
	Input,
} from "../ui/index.js";
import { ConversationArt, conversationArtIndex } from "./HomeArtwork.js";

export interface ConversationRowData {
	session: SessionMeta;
	title: string;
	workspace?: WorkspaceMeta;
	timeLabel: string;
	artVariant: number;
}

export function buildConversationRows(
	sessions: SessionMeta[],
	workspaces: WorkspaceMeta[],
	language: string,
	fallbackTitle: string,
): ConversationRowData[] {
	const workspaceBySessionId = new Map<string, WorkspaceMeta>();
	for (const ws of workspaces) {
		if (ws.isTemp || ws.id.startsWith("channel-")) continue;
		for (const sid of ws.sessionIds ?? []) {
			workspaceBySessionId.set(sid, ws);
		}
	}
	const now = new Date();
	const yesterday = new Date(now);
	yesterday.setDate(yesterday.getDate() - 1);
	const timeFmt = new Intl.DateTimeFormat(language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
	const dateFmt = new Intl.DateTimeFormat(language, { month: "short", day: "numeric" });

	return sessions
		.filter((session) => !session.archived)
		.sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt))
		.map((session) => {
			const date = new Date(session.updatedAt);
			let timeLabel = "";
			if (Number.isFinite(+date)) {
				const dayStr = date.toDateString();
				if (dayStr === now.toDateString()) timeLabel = timeFmt.format(date);
				else if (dayStr === yesterday.toDateString()) timeLabel = language.startsWith("zh") ? "昨天" : "Yesterday";
				else timeLabel = dateFmt.format(date);
			}
			const workspace = workspaceBySessionId.get(session.id);
			return {
				session,
				title: session.name?.trim() || session.preview?.trim() || fallbackTitle,
				workspace,
				timeLabel,
				artVariant: conversationArtIndex(workspace?.id ?? session.id),
			};
		});
}

const ConversationRow = memo(function ConversationRow({
	row,
	onOpenSession,
	onSelectWorkspace,
	onRequestRename,
}: {
	row: ConversationRowData;
	onOpenSession: (sessionId: string) => void;
	onSelectWorkspace: (workspaceId: string) => void;
	onRequestRename: (row: ConversationRowData) => void;
}) {
	const { t } = useTranslation();
	const [menuOpen, setMenuOpen] = useState(false);

	return (
		<article className="inno-rec-row group/rec relative flex h-[71px] items-center gap-1 rounded-xl transition-colors duration-150 first:before:hidden before:pointer-events-none before:absolute before:inset-x-3 before:-top-px before:left-[63px] before:h-px before:bg-[color-mix(in_srgb,var(--inno-border)_66%,transparent)] hover:bg-[var(--inno-surface-muted)] focus-within:bg-[var(--inno-surface-muted)] @max-[640px]/welcome:h-[62px] @max-[540px]/welcome:h-[58px]">
			<button
				type="button"
				onClick={() => onOpenSession(row.session.id)}
				title={row.title}
				className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-[13px] rounded-xl border-0 bg-transparent px-3 pr-2.5 text-start transition-colors @max-[640px]/welcome:gap-2 @max-[640px]/welcome:px-2 @max-[510px]/welcome:px-1.5"
			>
				<ConversationArt variant={row.artVariant} size={38} className="@max-[640px]/welcome:h-[33px] @max-[640px]/welcome:w-[33px] @max-[510px]/welcome:h-[30px] @max-[510px]/welcome:w-[30px]" />
				<span className="grid min-w-0 flex-1 gap-[3px] @max-[540px]/welcome:gap-0">
					<strong className="truncate text-sm font-medium leading-[1.55] text-inno-text @max-[640px]/welcome:text-inno-caption">
						{row.title}
					</strong>
					<small className="truncate text-xs font-normal leading-[1.5] text-inno-text-subtle @max-[640px]/welcome:text-inno-micro">
						{row.workspace?.name ?? t("workspace.tempWorkspaceLabel")}
					</small>
				</span>
				<time
					dateTime={row.session.updatedAt}
					className={`ml-auto shrink-0 text-xs font-normal tabular-nums text-inno-text-subtle transition-opacity duration-150 group-hover/rec:opacity-0 group-focus-within/rec:opacity-0 [@media(pointer:coarse)]:opacity-100 @max-[640px]/welcome:hidden @max-[540px]/welcome:block @max-[510px]/welcome:text-inno-micro ${menuOpen ? "opacity-0" : ""}`}
				>
					{row.timeLabel}
				</time>
			</button>

			<div
				className={`absolute right-2 flex items-center opacity-0 pointer-events-none transition-opacity duration-150 group-hover/rec:opacity-100 group-hover/rec:pointer-events-auto group-focus-within/rec:opacity-100 group-focus-within/rec:pointer-events-auto [@media(pointer:coarse)]:static [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:pointer-events-auto ${menuOpen ? "opacity-100 pointer-events-auto" : ""}`}
			>
				<DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
					<DropdownMenuTrigger asChild>
						<IconButton
							size="xs"
							shape="pill"
							aria-label={t("home.conversationMoreActions", "{{name}}的更多操作", { name: row.title })}
							className="h-[29px] w-[29px] hover:bg-inno-surface"
						>
							<Ellipsis size={16} aria-hidden="true" />
						</IconButton>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" sideOffset={4} className="min-w-[168px]">
						<DropdownMenuItem onSelect={() => onOpenSession(row.session.id)}>
							<MessageSquare size={14} aria-hidden="true" />
							<span>{t("home.openConversation", "打开对话")}</span>
						</DropdownMenuItem>
						{row.workspace ? (
							<DropdownMenuItem onSelect={() => onSelectWorkspace(row.workspace!.id)}>
								<FolderOpen size={14} aria-hidden="true" />
								<span>{t("home.switchToWorkspace", "切换到对应工作区")}</span>
							</DropdownMenuItem>
						) : null}
						<DropdownMenuItem onSelect={() => onRequestRename(row)}>
							<Pencil size={14} aria-hidden="true" />
							<span>{t("home.renameConversation", "重命名对话")}</span>
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		</article>
	);
});

export interface RecentConversationsCardProps {
	rows: ConversationRowData[];
	onOpenSession: (sessionId: string) => void;
	onSelectWorkspace: (workspaceId: string) => void;
	onShowAll: () => void;
}

/** Left column of the welcome overview brief showing the 3 most recent conversations. */
export function RecentConversationsCard({
	rows,
	onOpenSession,
	onSelectWorkspace,
	onShowAll,
}: RecentConversationsCardProps) {
	const { t } = useTranslation();
	const [renameTarget, setRenameTarget] = useState<ConversationRowData | null>(null);
	const recentThree = rows.slice(0, 3);

	return (
		<section className="inno-home-recents min-w-0">
			<div className="mb-2.5 flex h-[30px] items-center justify-between @max-[640px]/welcome:mb-1.5">
				<h2 className="text-base font-semibold tracking-[0.01em] text-inno-text @max-[600px]/welcome:text-sm">
					{t("home.recentConversations", "最近对话")}
				</h2>
				<Button
					type="button"
					variant="ghost"
					size="xs"
					shape="pill"
					onClick={onShowAll}
					className="-mr-1 min-h-0 gap-0.5 py-[5px] font-normal text-inno-text-subtle @max-[600px]/welcome:text-inno-micro"
				>
					<span>{t("home.allConversations", "全部对话")}</span>
					<ChevronRight size={14} aria-hidden="true" />
				</Button>
			</div>

			<div className="inno-home-card rounded-[17px] border border-inno-border bg-inno-surface px-1 py-0.5 shadow-[0_3px_9px_rgba(44,62,107,0.03)]">
				{recentThree.length > 0 ? (
					recentThree.map((row) => (
						<ConversationRow
							key={row.session.id}
							row={row}
							onOpenSession={onOpenSession}
							onSelectWorkspace={onSelectWorkspace}
							onRequestRename={setRenameTarget}
						/>
					))
				) : (
					<div className="flex flex-col items-center justify-center gap-1.5 py-9 text-center text-xs text-inno-text-subtle">
						<MessageSquare size={20} strokeWidth={1.5} className="opacity-60" aria-hidden="true" />
						<span>{t("home.noSessions")}</span>
					</div>
				)}
			</div>

			{renameTarget ? (
				<RenameDialog
					key={renameTarget.session.id}
					title={t("home.renameConversation", "重命名对话")}
					initialName={renameTarget.title}
					placeholder={t("home.conversationNamePlaceholder", "对话名称")}
					failedTitle={t("home.renameFailed", "重命名失败")}
					onSubmit={(name) => useSessionsStore.getState().renameSession(renameTarget.session.id, name)}
					onClose={() => setRenameTarget(null)}
				/>
			) : null}
		</section>
	);
}

/** Inline searchable full conversation list inside the welcome brief area. */
export function AllConversationsView({
	rows,
	onBack,
	onOpenSession,
	onSelectWorkspace,
}: {
	rows: ConversationRowData[];
	onBack: () => void;
	onOpenSession: (sessionId: string) => void;
	onSelectWorkspace: (workspaceId: string) => void;
}) {
	const { t } = useTranslation();
	const [query, setQuery] = useState("");
	const [renameTarget, setRenameTarget] = useState<ConversationRowData | null>(null);

	const filtered = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (!needle) return rows;
		return rows.filter((row) =>
			`${row.title} ${row.workspace?.name ?? ""}`.toLowerCase().includes(needle),
		);
	}, [query, rows]);

	// Rows include artwork and a Radix menu. Keep the first commit bounded even
	// for a large history, then let the actual card size drive the visible range.
	const [rowHeight, setRowHeight] = useState(71);
	const { scrollRef, virtualized, startIndex, endIndex, topSpacerPx, bottomSpacerPx } =
		useVirtualListWindow(filtered.length, rowHeight, 2, 10, 280);
	useEffect(() => {
		const list = scrollRef.current;
		if (!virtualized || !list || typeof ResizeObserver === "undefined") return;
		// The welcome container changes row heights at its own breakpoints.
		const observer = new ResizeObserver(() => {
			const height = list.querySelector<HTMLElement>(".inno-rec-row")?.offsetHeight;
			if (height) setRowHeight(height);
		});
		observer.observe(list);
		return () => observer.disconnect();
	}, [scrollRef, virtualized]);

	const search = (text: string) => {
		if (scrollRef.current) scrollRef.current.scrollTop = 0;
		setQuery(text);
	};

	return (
		<div className="flex h-full min-h-0 flex-col gap-2.5">
			<div className="flex h-[34px] flex-none items-center justify-between gap-2">
				<Button
					type="button"
					variant="ghost"
					size="xs"
					shape="pill"
					onClick={onBack}
					className="-ml-2 text-inno-text-muted"
				>
					<ArrowLeft size={15} aria-hidden="true" />
					<span>{t("home.backToOverview", "返回概览")}</span>
				</Button>

				<label className="flex items-center gap-1.5 rounded-full bg-inno-surface-muted px-3 py-1.5 text-inno-caption text-inno-text-subtle focus-within:ring-1 focus-within:ring-inno-border-strong">
					<Search size={14} aria-hidden="true" />
					<Input
						variant="bare"
						type="text"
						value={query}
						onChange={(event) => search(event.target.value)}
						placeholder={t("home.searchConversations", "搜索对话或工作区…")}
						aria-label={t("home.searchConversations", "搜索对话或工作区…")}
						className="w-[180px] text-inno-caption @max-[510px]/welcome:w-[126px]"
					/>
					{query ? (
						<IconButton
							size="compact"
							shape="pill"
							onClick={() => search("")}
							title={t("home.clearSearch")}
							aria-label={t("home.clearSearch")}
							className="text-inno-text-subtle"
						>
							<X size={13} />
						</IconButton>
					) : null}
				</label>
			</div>

			<div ref={scrollRef} className="inno-home-card inno-stable-scroll min-h-0 overflow-y-auto [overflow-anchor:none] rounded-[17px] border border-inno-border bg-inno-surface px-1 py-0.5 shadow-[0_3px_9px_rgba(44,62,107,0.03)]">
				{topSpacerPx > 0 && <div aria-hidden="true" style={{ height: topSpacerPx }} />}
				{filtered.length > 0 ? (
					filtered.slice(startIndex, endIndex).map((row) => (
						<ConversationRow
							key={row.session.id}
							row={row}
							onOpenSession={onOpenSession}
							onSelectWorkspace={onSelectWorkspace}
							onRequestRename={setRenameTarget}
						/>
					))
				) : (
					<p className="py-6 text-center text-sm text-inno-text-subtle">{t("home.noMatchingConversations", "没有匹配的对话")}</p>
				)}
				{bottomSpacerPx > 0 && <div aria-hidden="true" style={{ height: bottomSpacerPx }} />}
			</div>

			{renameTarget ? (
				<RenameDialog
					key={renameTarget.session.id}
					title={t("home.renameConversation", "重命名对话")}
					initialName={renameTarget.title}
					placeholder={t("home.conversationNamePlaceholder", "对话名称")}
					failedTitle={t("home.renameFailed", "重命名失败")}
					onSubmit={(name) => useSessionsStore.getState().renameSession(renameTarget.session.id, name)}
					onClose={() => setRenameTarget(null)}
				/>
			) : null}
		</div>
	);
}
