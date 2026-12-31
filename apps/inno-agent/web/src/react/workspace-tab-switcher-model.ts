import type { SubagentRunStatus } from "../types/subagent.js";
import { subagentStatusLabel } from "./chat/SubagentMotionIcons.js";
import type { TFunction } from "i18next";
import {
	btwTabKey,
	isStartTab,
	previewTabKey,
	terminalTabKey,
	WORKSPACE_CONVERSATION_TAB,
	type StreamingWorkspacePreview,
} from "../stores/workspace-store.js";
import { WORKSPACE_STREAM_TAB } from "../stores/workspace-surface.js";
import type { BtwTabState } from "../types/btw.js";
import type { TerminalTabSnapshot } from "../stores/terminal-store.js";
import { formatCompactCwd } from "./terminal/TerminalDrawer.js";
import {
	resolvePreviewTabIconKind,
	TAB_TYPE_SEARCH_KEYWORDS,
	type WorkspaceTabIconKind,
} from "./workspace-tab-icons.js";

export type TabSortMode = "order" | "recent" | "group";
export type TabGroupKey = "chat" | "files" | "ask" | "terminal" | "subagent";

export const AUTO_GROUP_THRESHOLD = 7;
export const GROUP_ORDER: readonly TabGroupKey[] = ["chat", "subagent", "files", "ask", "terminal"];

export interface SwitcherEntry {
	key: string;
	group: TabGroupKey;
	iconKind: WorkspaceTabIconKind;
	title: string;
	isFile: boolean;
	isLoading: boolean;
	isDirty: boolean;
	terminalStatus?: TerminalTabSnapshot["status"];
	subtitle: string;
	showSubtitleByDefault: boolean;
	tooltip: string;
	searchKeywords: readonly string[];
	closable: boolean;
	closeLabel: string;
	onClose?: () => void;
}

export interface SwitcherFileTabInput {
	path: string;
	name: string;
	workspaceId?: string | null;
	isLoading: boolean;
	isEditing?: boolean;
	editBuffer?: string;
	file?: { content?: string } | null;
	/** Precomputed dirty state so tab headers do not need to subscribe to editBuffer keystrokes. */
	isDirty?: boolean;
}

export type SwitcherStreamingPreviewInput = Pick<StreamingWorkspacePreview, "title" | "path" | "status">;

export interface SwitcherBtwTabSummary {
	id: string;
	title: string;
	hasQuestion: boolean;
}

export type SwitcherBtwTabInput = BtwTabState | SwitcherBtwTabSummary;

export interface SwitcherSubagentTab {
	key: string;
	agent: string;
	label?: string;
	status?: SubagentRunStatus;
	error?: boolean;
}

export interface BuildSwitcherEntriesInput {
	subagentTabs?: readonly SwitcherSubagentTab[];
	onCloseSubagent?: (key: string) => void;
	orderedTabKeys: readonly string[];
	conversationTab: boolean;
	conversationTitle: string;
	fileTabs: readonly SwitcherFileTabInput[];
	streamingPreview: SwitcherStreamingPreviewInput | null;
	btwTabs: readonly SwitcherBtwTabInput[];
	terminalTabs: readonly TerminalTabSnapshot[];
	btwTabTitle?: (tab: BtwTabState) => string;
	terminalTabTitle: (tab: TerminalTabSnapshot) => string;
	workspaces: readonly { id: string; name: string }[];
	t: TFunction;
	onClosePreview: (key: string) => void;
	onCloseStream: () => void;
	onCloseBtw: (tabId: string) => void;
	onCloseTerminal: (tabId: string) => void;
}

function parentDirectory(path: string): string {
	const normalized = path.replace(/\\/g, "/");
	const slash = normalized.lastIndexOf("/");
	return slash > 0 ? normalized.slice(0, slash) : "";
}

/** Build unified popover rows preserving horizontal tab order, duplicates, and metadata. */
export function buildSwitcherEntries({
	orderedTabKeys,
	conversationTab,
	conversationTitle,
	fileTabs,
	streamingPreview,
	btwTabs,
	terminalTabs,
	subagentTabs = [],
	onCloseSubagent,
	btwTabTitle,
	terminalTabTitle,
	workspaces,
	t,
	onClosePreview,
	onCloseStream,
	onCloseBtw,
	onCloseTerminal,
}: BuildSwitcherEntriesInput): SwitcherEntry[] {
	const workspaceNameById = new Map(workspaces.map((ws) => [ws.id, ws.name] as const));
	const fileTabsByKey = new Map(fileTabs.map((tab) => [previewTabKey(tab), tab] as const));
	const btwTabsByKey = new Map(btwTabs.map((tab) => [btwTabKey(tab.id), tab] as const));
	const terminalTabsByKey = new Map(terminalTabs.map((tab) => [terminalTabKey(tab.id), tab] as const));
	const subagents = new Map(subagentTabs.map((tab) => [tab.key, tab] as const));
	const fileNameCounts = new Map<string, number>();
	for (const tab of fileTabs) {
		if (isStartTab(tab)) continue;
		fileNameCounts.set(tab.name, (fileNameCounts.get(tab.name) ?? 0) + 1);
	}

	const entries: SwitcherEntry[] = [];
	if (conversationTab) {
		entries.push({
			key: WORKSPACE_CONVERSATION_TAB,
			group: "chat",
			iconKind: "chat",
			title: conversationTitle,
			isFile: false,
			isLoading: false,
			isDirty: false,
			subtitle: "",
			showSubtitleByDefault: false,
			tooltip: `${t("nav.chat")} · ${conversationTitle}`,
			searchKeywords: [
				t("workspaceTabs.conversation", "会话"),
				t("nav.chat"),
				...TAB_TYPE_SEARCH_KEYWORDS.chat,
			],
			closable: false,
			closeLabel: "",
		});
	}

	for (const key of orderedTabKeys) {
		const previewTab = fileTabsByKey.get(key);
		if (previewTab) {
			const isStart = isStartTab(previewTab);
			const title = isStart ? t("workspaceStart.tab") : previewTab.name;
			const iconKind: WorkspaceTabIconKind = isStart ? "start" : resolvePreviewTabIconKind(previewTab.name);
			const workspaceName = previewTab.workspaceId
				? (workspaceNameById.get(previewTab.workspaceId) ?? t("workspace.tempWorkspaceLabel"))
				: t("workspace.tempWorkspaceLabel");
			const dir = isStart ? "" : parentDirectory(previewTab.path);
			const subtitle = isStart ? "" : dir ? `${workspaceName} / ${dir}` : workspaceName;
			const hasDuplicate = !isStart && (fileNameCounts.get(previewTab.name) ?? 0) > 1;
			const dirty = previewTab.isDirty ?? Boolean(previewTab.isEditing && previewTab.editBuffer !== (previewTab.file?.content ?? ""));
			entries.push({
				key,
				group: "files",
				iconKind,
				title,
				isFile: !isStart,
				isLoading: previewTab.isLoading,
				isDirty: dirty,
				subtitle,
				showSubtitleByDefault: hasDuplicate,
				tooltip: isStart ? title : `${workspaceName} / ${previewTab.path}`,
				searchKeywords: [
					previewTab.path,
					workspaceName,
					...TAB_TYPE_SEARCH_KEYWORDS[iconKind],
				],
				closable: true,
				closeLabel: t("files.closePreview", { name: title }),
				onClose: () => onClosePreview(key),
			});
			continue;
		}

		const btwTab = btwTabsByKey.get(key);
		if (btwTab) {
			const title = "exchanges" in btwTab ? (btwTabTitle ? btwTabTitle(btwTab) : btwTab.id) : btwTab.title;
			const hasQuestion = "exchanges" in btwTab ? Boolean(btwTab.exchanges[0]?.question?.trim()) : btwTab.hasQuestion;
			entries.push({
				key,
				group: "ask",
				iconKind: "ask",
				title,
				isFile: false,
				isLoading: false,
				isDirty: false,
				subtitle: "",
				showSubtitleByDefault: false,
				tooltip: hasQuestion ? `${t("btw.title")} · ${title}` : title,
				searchKeywords: [t("btw.title"), ...TAB_TYPE_SEARCH_KEYWORDS.ask],
				closable: true,
				closeLabel: t("files.closePreview", { name: title }),
				onClose: () => onCloseBtw(btwTab.id),
			});
			continue;
		}

		const subagent = subagents.get(key);
		if (subagent) {
			const title = subagent.label || subagent.agent;
			const state = subagent.error ? t("subagent.pane.unavailable", "状态暂不可用")
				: subagent.status ? subagentStatusLabel(subagent.status, t) : t("subagent.pane.loading", "正在加载子代理记录…");
			const subtitle = title === subagent.agent ? state : subagent.agent + " · " + state;
			entries.push({
				key, group: "subagent", iconKind: "subagent", title, subtitle,
				isFile: false, isLoading: false, isDirty: false, showSubtitleByDefault: true,
				tooltip: title + " · " + subtitle,
				searchKeywords: TAB_TYPE_SEARCH_KEYWORDS.subagent,
				closable: Boolean(onCloseSubagent),
				closeLabel: t("files.closePreview", { name: title }),
				onClose: () => onCloseSubagent?.(key),
			});
			continue;
		}

		const termTab = terminalTabsByKey.get(key);
		if (termTab) {
			const title = terminalTabTitle(termTab);
			const cwdLabel = termTab.cwd ? formatCompactCwd(termTab.cwd) : "";
			entries.push({
				key,
				group: "terminal",
				iconKind: "terminal",
				title,
				isFile: false,
				isLoading: false,
				isDirty: false,
				terminalStatus: termTab.status,
				subtitle: cwdLabel,
				showSubtitleByDefault: Boolean(cwdLabel),
				tooltip: termTab.cwd ? `${title} · ${termTab.cwd}` : title,
				searchKeywords: [
					t("terminal.title"),
					termTab.cwd ?? "",
					...TAB_TYPE_SEARCH_KEYWORDS.terminal,
				],
				closable: true,
				closeLabel: t("terminal.closeTab", { name: title }),
				onClose: () => onCloseTerminal(termTab.id),
			});
		}
	}

	if (streamingPreview) {
		const iconKind = resolvePreviewTabIconKind(streamingPreview.title);
		entries.push({
			key: WORKSPACE_STREAM_TAB,
			group: "files",
			iconKind,
			title: streamingPreview.title,
			isFile: true,
			isLoading: streamingPreview.status === "streaming",
			isDirty: false,
			subtitle: "",
			showSubtitleByDefault: false,
			tooltip: streamingPreview.title,
			searchKeywords: [streamingPreview.path ?? "", ...TAB_TYPE_SEARCH_KEYWORDS[iconKind]],
			closable: true,
			closeLabel: t("files.closePreview", { name: streamingPreview.title }),
			onClose: onCloseStream,
		});
	}

	return entries;
}

/** Filter entries by query and sort according to the active mode. */
export function filterAndSortSwitcherEntries(
	entries: readonly SwitcherEntry[],
	query: string,
	mode: TabSortMode,
	recency: ReadonlyMap<string, number>,
): SwitcherEntry[] {
	const needle = query.trim().toLowerCase();
	const matched = needle
		? entries.filter((entry) =>
			entry.title.toLowerCase().includes(needle)
			|| entry.subtitle.toLowerCase().includes(needle)
			|| entry.searchKeywords.some((keyword) => keyword.toLowerCase().includes(needle)),
		)
		: [...entries];
	if (mode === "recent") {
		const orderIndex = new Map(entries.map((entry, idx) => [entry.key, idx] as const));
		matched.sort((a, b) => {
			const diff = (recency.get(b.key) ?? -1) - (recency.get(a.key) ?? -1);
			if (diff !== 0) return diff;
			return (orderIndex.get(a.key) ?? 0) - (orderIndex.get(b.key) ?? 0);
		});
	}
	return matched;
}
