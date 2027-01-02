import { memo, useCallback, useEffect, useMemo } from "react";
import type { SendKeyBehavior } from "../../types/settings.js";
import type { SubagentTabView } from "../../types/subagent.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { subagentTabSnapshot, useSubagentStore, type SubagentOpenTab } from "../../stores/subagent-store.js";
import { SubagentDetailView } from "./SubagentDetailView.js";

const MAX_KEEP_ALIVE_TABS = 6;

const SubagentTabPane = memo(function SubagentTabPane({
	sessionId,
	tab,
	active,
	enabled,
	sendKeyBehavior,
	defaultMode,
}: {
	sessionId: string;
	tab: SubagentOpenTab;
	active: boolean;
	enabled: boolean;
	sendKeyBehavior: SendKeyBehavior;
	defaultMode: "steer" | "follow_up";
}) {
	const overview = useSubagentStore((s) => s.overviewsBySession[sessionId]);
	const detailState = useSubagentStore((s) => s.detailFor(tab.key));

	useEffect(() => {
		if (!active) return;
		if (!detailState.detail && !detailState.loading && !detailState.error) {
			void useSubagentStore.getState().loadDetail(sessionId, tab);
		}
	}, [active, sessionId, tab, detailState.detail, detailState.loading, detailState.error]);

	const handleRefresh = useCallback(() => {
		void useSubagentStore.getState().loadDetail(sessionId, tab);
	}, [sessionId, tab]);

	const snapshot = useMemo(() => subagentTabSnapshot(tab, overview), [tab, overview]);
	const steps = snapshot.steps?.length ? snapshot.steps : detailState.detail?.steps;
	const selected = useMemo(
		() => snapshot.step ?? steps?.find((step, i) => (step.index ?? i) === (tab.index ?? 0)),
		[snapshot.step, steps, tab.index],
	);
	const handleStop = useCallback(
		(interrupt: boolean) => {
			// Interrupt targets the entire run. A stop on an indexed step must never fall through to the parent.
			const childId = tab.childId ?? selected?.childId ?? selected?.id;
			const target = childId && /^[a-z0-9._:-]{1,128}$/i.test(childId) ? childId
				: tab.index !== undefined ? "step:" + tab.index : undefined;
			void useSubagentStore.getState().stopRun(sessionId, tab.runId, interrupt ? { interrupt: true } : { childId: target });
		},
		[sessionId, tab, selected],
	);
	const saveView = useCallback((view: SubagentTabView) => {
		useSubagentStore.getState().saveTabView(tab.key, view);
	}, [tab.key]);

	const canSteer = enabled && overview?.ready && snapshot.status === "running"
		&& (!steps?.length || Boolean(snapshot.step))
		&& (snapshot.step?.index === undefined || snapshot.step.index === tab.index);
	const handleSteer = useCallback(
		(message: string, mode: "steer" | "follow_up") =>
			useSubagentStore.getState().steerRun(sessionId, tab.runId, message, {
				mode, index: tab.index, tabKey: tab.key,
			}),
		[sessionId, tab.runId, tab.index, tab.key],
	);

	const detail = detailState.detail;
	const mergedDetail = useMemo(
		() => (detail && !detail.notFound ? {
			...detail,
			steps,
			status: snapshot.status ?? detail.status,
			agent: selected?.agent ?? detail.agent,
			label: tab.label || selected?.label || detail.label,
		} : detail),
		[detail, steps, snapshot.status, selected?.agent, selected?.label, tab.label],
	);

	return (
		<div
			className="h-full min-h-0"
			hidden={!active}
			aria-hidden={!active || undefined}
			inert={!active || undefined}
		>
			<SubagentDetailView
				sendKeyBehavior={sendKeyBehavior}
				defaultMode={defaultMode}
				onSteer={canSteer ? handleSteer : undefined}
				runId={tab.runId}
				agentFallback={tab.agent}
				labelFallback={tab.label}
				detail={mergedDetail}
				loading={detailState.loading}
				error={detailState.error}
				actionBusy={detailState.actionBusy}
				initialView={detailState.view}
				onSaveView={saveView}
				onRefresh={handleRefresh}
				onStop={handleStop}
			/>
		</div>
	);
});

/** Connected L3 container mounted inside the right `WorkspacePanel` when `activeSurface === "subagent"`. */
export const SubagentDockedPanel = memo(function SubagentDockedPanel() {
	const sessionId = useSessionsStore((s) => (s.isWelcomeView() ? null : s.currentSessionId));
	const tabs = useSubagentStore((s) => (sessionId ? s.tabsFor(sessionId) : null));
	const activeTab = useSubagentStore((s) => (sessionId ? s.activeTabFor(sessionId) : null));
	const sendKeyBehavior = useSettingsStore((s) => s.settings?.ui?.sendKeyBehavior ?? "enter");
	const defaultMode = useSettingsStore((s) => s.settings?.ui?.interactionBehavior === "steer" ? "steer" : "follow_up");
	const enabled = useSettingsStore((s) => s.settings?.subagents?.enabled === true);

	// Keep a bounded window of open tabs mounted (hidden + inert) so switching back
	// skips full MarkdownArtifact/Streamdown remounts and preserves native scroll.
	const keptTabs = useMemo(() => {
		if (!tabs || tabs.length === 0 || !activeTab) return [];
		const tail = tabs.slice(-MAX_KEEP_ALIVE_TABS);
		if (tail.some((tab) => tab.key === activeTab.key)) return tail;
		return [activeTab, ...tail.slice(-(MAX_KEEP_ALIVE_TABS - 1))];
	}, [tabs, activeTab]);

	if (!sessionId || !activeTab || keptTabs.length === 0) return null;

	return (
		<>
			{keptTabs.map((tab) => (
				<SubagentTabPane
					key={tab.key}
					sessionId={sessionId}
					tab={tab}
					active={tab.key === activeTab.key}
					enabled={enabled}
					sendKeyBehavior={sendKeyBehavior}
					defaultMode={defaultMode}
				/>
			))}
		</>
	);
});
