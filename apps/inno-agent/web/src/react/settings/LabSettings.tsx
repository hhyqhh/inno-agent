import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "../../stores/settings-store.js";
import { Switch } from "../ui/index.js";
import { SettingsSection, SettingsGroup, SettingsCard, SettingsRow } from "./primitives.js";
import { PromptAssistSettingsContent } from "./PromptAssistSettings.js";
import { SmartInputContent } from "./SmartInputSettings.js";

function AgentCapabilitiesCard() {
	const { t } = useTranslation();
	const [computerUseChanged, setComputerUseChanged] = useState(false);
	const [subagentsChanged, setSubagentsChanged] = useState(false);
	const [codemodeChanged, setCodemodeChanged] = useState(false);

	const state = useSettingsStore(
		useShallow((s) => ({
			computerUseEnabled: s.settings?.computerUse?.enabled === true,
			isSavingComputerUse: s.isSavingComputerUse,
			subagentsEnabled: s.settings?.subagents?.enabled === true,
			isSavingSubagents: s.isSavingSubagents,
			codemodeEnabled: s.settings?.codemode?.enabled === true,
			codemodeReadOnly: (s.settings?.codemode?.readOnly ?? s.settings?.plugins?.codemode?.readOnly) !== false,
			isSavingCodemode: s.isSavingCodemode,
			isSavingCodemodeReadOnly: s.isSavingCodemodeReadOnly,
			executionMode: s.settings?.executionMode,
			isReady: s.settings !== null,
		})),
	);
	const isWorkerPool = state.executionMode === "worker-pool";

	function handleComputerUseChange(enabled: boolean) {
		useSettingsStore
			.getState()
			.saveComputerUse(enabled)
			.then(() => setComputerUseChanged(true))
			.catch(() => undefined);
	}

	function handleSubagentsChange(enabled: boolean) {
		useSettingsStore
			.getState()
			.saveSubagents(enabled)
			.then(() => setSubagentsChanged(true))
			.catch(() => undefined);
	}

	function handleCodemodeChange(enabled: boolean) {
		useSettingsStore
			.getState()
			.saveCodemode(enabled)
			.then(() => setCodemodeChanged(true))
			.catch(() => undefined);
	}

	function handleCodemodeReadOnlyChange(readOnly: boolean) {
		void useSettingsStore.getState().saveCodemodeReadOnly(readOnly).catch(() => undefined);
	}

	return (
		<SettingsCard divided>
			<SettingsRow
				label={t("settings.computerUse.title")}
				description={t("settings.computerUse.description")}
				hint={
					computerUseChanged
						? t(isWorkerPool ? "settings.computerUse.sessionReloadHint" : "settings.computerUse.restartHint")
						: undefined
				}
				hintTone={isWorkerPool ? "muted" : "warning"}
				control={
					<Switch
						checked={state.computerUseEnabled}
						disabled={!state.isReady || state.isSavingComputerUse}
						aria-label={t("settings.computerUse.title")}
						onChange={handleComputerUseChange}
					/>
				}
			/>
			<SettingsRow
				label={t("settings.subagents.title")}
				description={t("settings.subagents.description")}
				hint={
					subagentsChanged
						? t(isWorkerPool ? "settings.subagents.sessionReloadHint" : "settings.subagents.restartHint")
						: undefined
				}
				hintTone={isWorkerPool ? "muted" : "warning"}
				control={
					<Switch
						checked={state.subagentsEnabled}
						disabled={!state.isReady || state.isSavingSubagents}
						aria-label={t("settings.subagents.title")}
						onChange={handleSubagentsChange}
					/>
				}
			/>
			<SettingsRow
				label={t("settings.codemode.title")}
				description={t("settings.codemode.description")}
				hint={
					codemodeChanged
						? t(isWorkerPool ? "settings.codemode.sessionReloadHint" : "settings.codemode.restartHint")
						: undefined
				}
				hintTone={isWorkerPool ? "muted" : "warning"}
				control={
					<Switch
						checked={state.codemodeEnabled}
						disabled={!state.isReady || state.isSavingCodemode}
						aria-label={t("settings.codemode.title")}
						onChange={handleCodemodeChange}
					/>
				}
			/>
			<SettingsRow
				label={t("settings.codemode.readOnlyTitle")}
				description={t("settings.codemode.readOnlyDescription")}
				disabled={!state.codemodeEnabled}
				control={
					<Switch
						checked={state.codemodeReadOnly}
						disabled={!state.isReady || !state.codemodeEnabled || state.isSavingCodemodeReadOnly}
						aria-label={t("settings.codemode.readOnlyTitle")}
						onChange={handleCodemodeReadOnlyChange}
					/>
				}
			/>
		</SettingsCard>
	);
}

export function LabSettings() {
	const { t } = useTranslation();
	return (
		<SettingsSection
			title={
				<span className="inline-flex items-center gap-2">
					{t("settings.tabs.lab")}
					<span className="inno-smart-beta inno-smart-beta--settings ml-1.5 inline-flex select-none items-center rounded-full bg-[color-mix(in_srgb,var(--inno-accent)_9%,transparent)] px-[7px] py-0.5 align-[0.14em] text-inno-2xs font-semibold leading-none tracking-[0.04em] text-inno-accent uppercase -translate-y-[1.5px]">Beta</span>
				</span>
			}
			description={t("settings.sections.lab.desc", "实验性 Agent 能力与便捷输入设置")}
		>
			<SettingsGroup title={t("settings.groups.agentCapabilities", "Agent 能力")}>
				<AgentCapabilitiesCard />
			</SettingsGroup>

			<SettingsGroup
				title={t("settings.promptAssist.title", "输入辅助")}
				description={t("settings.promptAssist.desc", "配置下一次输入预测与提示词优化按钮所使用的模型与思考强度")}
			>
				<PromptAssistSettingsContent />
			</SettingsGroup>

			<SettingsGroup
				title={t("settings.smartInput.title", "便捷输入")}
				description={t("settings.smartInput.desc", "在输入框输入关键词即可转为文件气泡，把文件明确绑定到指代词")}
			>
				<SmartInputContent />
			</SettingsGroup>
		</SettingsSection>
	);
}
