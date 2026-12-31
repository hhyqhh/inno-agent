import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { WORKSPACE_MIN_WIDTH } from "../../stores/app-layout.js";
import { useAppStore } from "../../stores/app-store.js";
import { useChatStore } from "../../stores/chat-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { useSubagentStore } from "../../stores/subagent-store.js";
import type { SubagentSessionOverview } from "../../types/subagent.js";
import { ensureWindowForPanel } from "../../stores/window-expansion.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import type { ChatMessage, ChatToolRecord } from "../../types/chat.js";
import { collectSubagentCompletions } from "../../utils/subagent-status.js";
import { deriveSubagentPillSummary } from "../../utils/subagent-projection.js";
import type { SubagentCardProps } from "./SubagentCard.js";
import { SubagentStatusPill } from "./SubagentStatusPill.js";
import { TodoWidget, extractTodoTasks } from "./TodoWidget.js";

const EMPTY_TOOLS: readonly ChatToolRecord[] = [];

export function useSubagentOverview(sessionId: string | null | undefined): SubagentSessionOverview | null {
	return useSubagentStore((s) => (sessionId ? s.overviewsBySession[sessionId] ?? null : null));
}

/** Hook returning an explicit-click handler that opens a right-pane `subagent` tab. */
export function useInspectSubagent(sessionId: string | null | undefined): SubagentCardProps["onInspect"] {
	const enabled = useSettingsStore((s) => s.settings?.subagents?.enabled === true);
	const handleInspect = useCallback<NonNullable<SubagentCardProps["onInspect"]>>(
		(target) => {
			if (!sessionId || !enabled) return;
			void (async () => {
				const appState = useAppStore.getState();
				if (appState.workspaceMode === "collapsed") {
					const requestedWidth = Math.max(appState.workspaceWidth, WORKSPACE_MIN_WIDTH);
					const result = await ensureWindowForPanel("right", requestedWidth, "half");
					if (result === "busy") return;
					if (useAppStore.getState().workspaceWidth < requestedWidth) {
						useAppStore.getState().setWorkspaceWidth(requestedWidth, undefined, "none");
					}
					const key = useSubagentStore.getState().openTab(sessionId, target);
					if (!key) return;
					useWorkspaceStore.getState().setActiveSurface("subagent");
					useAppStore.getState().setWorkspaceMode("half");
					if (useAppStore.getState().workspaceMode === "collapsed" && useSettingsStore.getState().settings?.ui?.narrowWindowPanelMode === "direct") {
						useAppStore.getState().setWorkspaceMode("full");
					}
					return;
				}
				const key = useSubagentStore.getState().openTab(sessionId, target);
				if (!key) return;
				useWorkspaceStore.getState().setActiveSurface("subagent");
			})();
		},
		[sessionId, enabled],
	);
	return enabled && sessionId ? handleInspect : undefined;
}

/**
 * Connected wrapper mounting the L2 Composer-top `SubagentStatusPill` and
 * opening right-pane `subagent` tabs strictly on explicit user clicks.
 */
const LiveSubagentStatusPill = memo(function LiveSubagentStatusPill({
	messages,
	activeTools = EMPTY_TOOLS,
	completedTools = EMPTY_TOOLS,
}: {
	messages: readonly ChatMessage[];
	activeTools?: readonly ChatToolRecord[];
	completedTools?: readonly ChatToolRecord[];
}) {
	const sessionId = useSessionsStore((s) => (s.isWelcomeView() ? null : s.currentSessionId));
	const enabled = useSettingsStore((s) => s.settings?.subagents?.enabled === true);
	const overview = useSubagentStore((s) => (sessionId ? s.overviewsBySession[sessionId] ?? null : null));
	const dismissedTurnKey = useSubagentStore((s) => (sessionId ? s.dismissedTurnKeyBySession[sessionId] ?? null : null));

	useEffect(() => {
		useSubagentStore.getState().connectSession(sessionId, enabled);
		return () => {
			if (useSubagentStore.getState().streamSessionId === sessionId) useSubagentStore.getState().disconnectStream();
		};
	}, [sessionId, enabled]);

	useEffect(() => {
		if (!enabled || !sessionId) return;
		useSubagentStore.getState().recordCompletions(sessionId, collectSubagentCompletions(messages, completedTools));
	}, [enabled, sessionId, messages, completedTools]);

	const summary = useMemo(
		() => deriveSubagentPillSummary({ messages, activeTools, completedTools, overview }),
		[messages, activeTools, completedTools, overview],
	);

	// Key dismiss state to the latest user message + run ids so sending a new
	// turn or starting a fresh delegation immediately reveals the pill again.
	const lastUserKey = useMemo(() => {
		for (let i = messages.length - 1; i >= 0; i -= 1) {
			if (messages[i].role === "user") return messages[i].entryId ?? messages[i].renderKey ?? String(i);
		}
		return "init";
	}, [messages]);
	const turnKey = `${lastUserKey}:${summary.groups.map((g) => g.id).join(",")}`;
	const isActive = summary.running > 0 || summary.waiting > 0;

	const handleInspect = useInspectSubagent(sessionId);

	const handleStop = useCallback(
		(runId: string, childId?: string) => {
			if (!sessionId) return;
			return useSubagentStore.getState().stopRun(sessionId, runId, childId ? { childId } : undefined);
		},
		[sessionId],
	);

	const handleDismiss = useCallback(() => {
		if (!sessionId) return;
		useSubagentStore.getState().dismissCompletedPill(sessionId, turnKey);
	}, [sessionId, turnKey]);

	if (!sessionId || !enabled || summary.total === 0) return null;
	if (!isActive && dismissedTurnKey === turnKey) return null;

	return (
		<SubagentStatusPill
			key={sessionId}
			summary={summary}
			onDismissCompleted={handleDismiss}
			onInspect={handleInspect}
			onStopRun={enabled && sessionId ? handleStop : undefined}
		/>
	);
});

/** Co-located Composer-top status row holding todo and subagent pills side by side. */
export const ComposerStatusPillRow = memo(function ComposerStatusPillRow({
	messages,
	activeTools,
	completedTools,
}: {
	messages: ChatMessage[];
	activeTools?: ChatToolRecord[];
	completedTools?: ChatToolRecord[];
}) {
	const storeTools = useChatStore(
		useShallow((s) => ({
			activeTools: s.activeTools,
			completedTools: s.completedTools,
		})),
	);
	const resolvedActiveTools = activeTools ?? storeTools.activeTools;
	const resolvedCompletedTools = completedTools ?? storeTools.completedTools;
	const sessionId = useSessionsStore((s) => (s.isWelcomeView() ? null : s.currentSessionId));
	const [dismissedTodoKey, setDismissedTodoKey] = useState<string | null>(null);
	const todoTasks = useMemo(
		() => extractTodoTasks({
			messages,
			activeTools: resolvedActiveTools,
			completedTools: resolvedCompletedTools,
		}),
		[messages, resolvedActiveTools, resolvedCompletedTools],
	);
	const lastUserKey = useMemo(() => {
		for (let i = messages.length - 1; i >= 0; i -= 1) {
			if (messages[i].role === "user") return messages[i].entryId ?? messages[i].renderKey ?? String(i);
		}
		return "init";
	}, [messages]);
	const visibleTodoCount = todoTasks ? todoTasks.filter((task) => task.status !== "deleted").length : 0;
	const completedTodoCount = todoTasks ? todoTasks.filter((task) => task.status === "completed").length : 0;
	const todoTurnKey = `${sessionId ?? ""}:${lastUserKey}:${visibleTodoCount}:${completedTodoCount}`;
	const showTodo = Boolean(todoTasks) && (completedTodoCount < visibleTodoCount || dismissedTodoKey !== todoTurnKey);
	const handleDismissTodo = useCallback(() => setDismissedTodoKey(todoTurnKey), [todoTurnKey]);
	return (
		<div className="inno-composer-status-row relative mb-2 flex flex-wrap items-center justify-center gap-2 empty:hidden [&>.inno-todo-widget]:mb-0">
			{showTodo && todoTasks ? <TodoWidget tasks={todoTasks} onDismissCompleted={handleDismissTodo} /> : null}
			<LiveSubagentStatusPill messages={messages} activeTools={resolvedActiveTools} completedTools={resolvedCompletedTools} />
		</div>
	);
});
