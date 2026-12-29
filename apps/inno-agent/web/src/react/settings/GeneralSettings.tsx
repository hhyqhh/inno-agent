import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { isDesktopApp } from "../../platform/desktop-bridge.js";
import { useShallow } from "zustand/react/shallow";
import { useThemeStore, THEME_IDS, THEME_PREVIEW_COLORS } from "../../stores/theme-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { setLocale } from "../../i18n/index.js";
import {
	HOME_BRIEF_DISPLAY_MODE_CHANGED_EVENT,
	type HomeBriefDisplayMode,
	isHomeBriefDisplayMode,
	readHomeBriefDisplayMode,
	writeHomeBriefDisplayMode,
} from "../home/home-brief-prefs.js";
import {
	readSidebarRowMode,
	SIDEBAR_ROW_MODE_CHANGED_EVENT,
	writeSidebarRowMode,
	type SidebarRowMode,
} from "../sidebar/sidebar-prefs.js";
import type { InteractionBehavior, MaxConcurrentSessions, NarrowWindowPanelMode, PermissionPolicyMode, ReduceMotionPreference, SendKeyBehavior, TaskProcessDisplay, UiScale, WindowCloseBehavior } from "../../types/settings.js";
import { PermissionRiskDialog } from "../chat/PermissionModeShared.js";
import { SettingsSection, SettingsGroup, SettingsCard, SettingsRow } from "./primitives.js";
import { Select, SelectContent, SelectOption, SelectTrigger, SelectValue, Switch, Button, filterPillClass } from "../ui/index.js";

function ThemePicker() {
	const { t } = useTranslation();
	const state = useThemeStore(useShallow((s) => ({ current: s.current, preference: s.preference })));
	return (
		<div className="flex flex-wrap gap-2">
			{THEME_IDS.map((id) => {
				const active = state.current === id;
				return (
					<Button
						key={id}
						variant="ghost"
						size="xs"
						shape="pill"
						aria-label={t(`settings.themeOptions.${id}`)}
						aria-pressed={active}
						disabled={state.preference === "system"}
						className={filterPillClass(active)}
						onClick={() => void useThemeStore.getState().save(id)}
					>
						<span className="h-3.5 w-3.5 rounded-full border border-[var(--inno-border-strong)]" style={{ backgroundColor: THEME_PREVIEW_COLORS[id] }} />
						{t(`settings.themeOptions.${id}`)}
					</Button>
				);
			})}
		</div>
	);
}

function FollowSystemToggle() {
	const { t } = useTranslation();
	const followsSystem = useThemeStore((s) => s.preference === "system");
	return (
		<Switch
			checked={followsSystem}
			aria-label={t("settings.followSystem")}
			onChange={(enabled) => void useThemeStore.getState().save(enabled ? "system" : useThemeStore.getState().current)}
		/>
	);
}

function LanguageSelect() {
	const { t, i18n } = useTranslation();
	return (
		<Select
			value={i18n.language}
			onValueChange={(value) => setLocale(value as "zh-CN" | "en")}
		>
			<SelectTrigger className="min-w-28 text-xs" aria-label={t("settings.language")}><SelectValue /></SelectTrigger>
			<SelectContent align="end">
				<SelectOption value="zh-CN" label={t("settings.languageOptions.zh-CN")} />
				<SelectOption value="en" label={t("settings.languageOptions.en")} />
			</SelectContent>
		</Select>
	);
}

function CloseBehaviorSelect() {
	const { t } = useTranslation();
	const state = useSettingsStore(
		useShallow((s) => ({
			behavior: s.settings?.ui?.closeBehavior ?? "ask",
			isSaving: s.isSavingCloseBehavior,
			isReady: s.settings !== null,
		})),
	);

	function handleChange(value: string) {
		if (value !== "ask" && value !== "hide" && value !== "quit") return;
		void useSettingsStore.getState().saveCloseBehavior(value as WindowCloseBehavior).catch(() => undefined);
	}

	return (
		<Select
			value={state.behavior}
			disabled={!state.isReady || state.isSaving}
			onValueChange={handleChange}
		>
			<SelectTrigger className="min-w-36 text-xs" aria-label={t("settings.closeBehavior.title")}><SelectValue /></SelectTrigger>
			<SelectContent align="end">
				<SelectOption value="ask" label={t("settings.closeBehavior.options.ask")} />
				<SelectOption value="hide" label={t("settings.closeBehavior.options.hide")} />
				<SelectOption value="quit" label={t("settings.closeBehavior.options.quit")} />
			</SelectContent>
		</Select>
	);
}

function NarrowWindowPanelModeSelect() {
	const { t } = useTranslation();
	const state = useSettingsStore(
		useShallow((s) => ({
			mode: s.settings?.ui?.narrowWindowPanelMode ?? "expand",
			isSaving: s.isSavingNarrowWindowPanelMode,
			isReady: s.settings !== null,
		})),
	);

	function handleChange(value: string) {
		if (value !== "expand" && value !== "direct") return;
		void useSettingsStore.getState().saveNarrowWindowPanelMode(value as NarrowWindowPanelMode).catch(() => undefined);
	}

	return (
		<Select
			value={state.mode}
			disabled={!state.isReady || state.isSaving}
			onValueChange={handleChange}
		>
			<SelectTrigger className="min-w-44 text-xs" aria-label={t("settings.narrowWindowPanelMode.title")}><SelectValue /></SelectTrigger>
			<SelectContent align="end">
				<SelectOption value="expand" label={t("settings.narrowWindowPanelMode.options.expand")} />
				<SelectOption value="direct" label={t("settings.narrowWindowPanelMode.options.direct")} />
			</SelectContent>
		</Select>
	);
}

function UiScaleSelect() {
	const { t } = useTranslation();
	const state = useSettingsStore(
		useShallow((s) => ({
			scale: s.settings?.ui?.uiScale ?? "comfortable",
			isSaving: s.isSavingUiScale,
			isReady: s.settings !== null,
		})),
	);

	function handleChange(value: string) {
		if (value !== "comfortable" && value !== "compact") return;
		void useSettingsStore.getState().saveUiScale(value as UiScale).catch(() => undefined);
	}

	return (
		<Select
			value={state.scale}
			disabled={!state.isReady || state.isSaving}
			onValueChange={handleChange}
		>
			<SelectTrigger className="min-w-28 text-xs" aria-label={t("settings.uiScale.title")}><SelectValue /></SelectTrigger>
			<SelectContent align="end">
				<SelectOption value="comfortable" label={t("settings.uiScale.options.comfortable")} />
				<SelectOption value="compact" label={t("settings.uiScale.options.compact")} />
			</SelectContent>
		</Select>
	);
}

function ReduceMotionSelect() {
	const { t } = useTranslation();
	const state = useSettingsStore(
		useShallow((s) => ({
			preference: s.settings?.ui?.reduceMotion ?? "system",
			isSaving: s.isSavingReduceMotion,
			isReady: s.settings !== null,
		})),
	);

	function handleChange(value: string) {
		if (value !== "system" && value !== "on" && value !== "off") return;
		void useSettingsStore.getState().saveReduceMotion(value as ReduceMotionPreference).catch(() => undefined);
	}

	return (
		<Select
			value={state.preference}
			disabled={!state.isReady || state.isSaving}
			onValueChange={handleChange}
		>
			<SelectTrigger className="min-w-28 text-xs" aria-label={t("settings.reduceMotion.title")}><SelectValue /></SelectTrigger>
			<SelectContent align="end">
				<SelectOption value="system" label={t("settings.reduceMotion.options.system")} />
				<SelectOption value="on" label={t("settings.reduceMotion.options.on")} />
				<SelectOption value="off" label={t("settings.reduceMotion.options.off")} />
			</SelectContent>
		</Select>
	);
}

function SidebarRowModeSelect() {
	const { t } = useTranslation();
	const [rowMode, setRowMode] = useState<SidebarRowMode>(readSidebarRowMode);

	useEffect(() => {
		const onRowModeChanged = (event: Event) => {
			const detail = (event as CustomEvent<unknown>).detail;
			if (detail === "single" || detail === "double") setRowMode(detail);
		};
		window.addEventListener(SIDEBAR_ROW_MODE_CHANGED_EVENT, onRowModeChanged);
		return () => window.removeEventListener(SIDEBAR_ROW_MODE_CHANGED_EVENT, onRowModeChanged);
	}, []);

	function handleChange(value: string) {
		if (value !== "single" && value !== "double") return;
		setRowMode(value);
		writeSidebarRowMode(value);
	}

	return (
		<Select value={rowMode} onValueChange={handleChange}>
			<SelectTrigger className="min-w-28 text-xs" aria-label={t("settings.sidebarRowMode.title")}><SelectValue /></SelectTrigger>
			<SelectContent align="end">
				<SelectOption value="single" label={t("sidebar.singleLine")} />
				<SelectOption value="double" label={t("sidebar.doubleLine")} />
			</SelectContent>
		</Select>
	);
}

function HomeBriefDisplayModeSelect() {
	const { t } = useTranslation();
	const [mode, setMode] = useState<HomeBriefDisplayMode>(readHomeBriefDisplayMode);

	useEffect(() => {
		const onModeChanged = (event: Event) => {
			const detail = (event as CustomEvent<unknown>).detail;
			if (isHomeBriefDisplayMode(detail)) setMode(detail);
		};
		window.addEventListener(HOME_BRIEF_DISPLAY_MODE_CHANGED_EVENT, onModeChanged);
		return () => window.removeEventListener(HOME_BRIEF_DISPLAY_MODE_CHANGED_EVENT, onModeChanged);
	}, []);

	function handleChange(value: string) {
		if (!isHomeBriefDisplayMode(value)) return;
		setMode(value);
		writeHomeBriefDisplayMode(value);
	}

	return (
		<Select value={mode} onValueChange={handleChange}>
			<SelectTrigger className="min-w-36 text-xs" aria-label={t("settings.homeBriefDisplay.title")}><SelectValue /></SelectTrigger>
			<SelectContent align="end">
				<SelectOption value="collapsed" label={t("settings.homeBriefDisplay.options.collapsed")} />
				<SelectOption value="expanded" label={t("settings.homeBriefDisplay.options.expanded")} />
				<SelectOption value="remember" label={t("settings.homeBriefDisplay.options.remember")} />
				<SelectOption value="hidden" label={t("settings.homeBriefDisplay.options.hidden")} />
			</SelectContent>
		</Select>
	);
}

function TaskProcessDisplaySelect() {
	const { t } = useTranslation();
	const state = useSettingsStore(
		useShallow((s) => ({
			mode: s.settings?.ui?.taskProcessDisplay ?? "summary",
			isSaving: s.isSavingTaskProcessDisplay,
			isReady: s.settings !== null,
		})),
	);

	function handleChange(value: string) {
		if (value !== "summary" && value !== "expanded") return;
		void useSettingsStore.getState().saveTaskProcessDisplay(value as TaskProcessDisplay).catch(() => undefined);
	}

	return (
		<Select
			value={state.mode}
			disabled={!state.isReady || state.isSaving}
			onValueChange={handleChange}
		>
			<SelectTrigger className="min-w-36 text-xs" aria-label={t("settings.taskProcessDisplay.title")}><SelectValue /></SelectTrigger>
			<SelectContent align="end">
				<SelectOption value="summary" label={t("settings.taskProcessDisplay.options.summary")} />
				<SelectOption value="expanded" label={t("settings.taskProcessDisplay.options.expanded")} />
			</SelectContent>
		</Select>
	);
}

function InteractionBehaviorSelect() {
	const { t } = useTranslation();
	const state = useSettingsStore(
		useShallow((s) => ({
			mode: s.settings?.ui?.interactionBehavior ?? "queue",
			isSaving: s.isSavingInteractionBehavior,
			isReady: s.settings !== null,
		})),
	);

	function handleChange(value: string) {
		if (value !== "queue" && value !== "steer") return;
		void useSettingsStore.getState().saveInteractionBehavior(value as InteractionBehavior).catch(() => undefined);
	}

	return (
		<Select
			value={state.mode}
			disabled={!state.isReady || state.isSaving}
			onValueChange={handleChange}
		>
			<SelectTrigger className="min-w-28 text-xs" aria-label={t("settings.interactionBehavior.title")}><SelectValue /></SelectTrigger>
			<SelectContent align="end">
				<SelectOption value="queue" label={t("settings.interactionBehavior.options.queue")} />
				<SelectOption value="steer" label={t("settings.interactionBehavior.options.steer")} />
			</SelectContent>
		</Select>
	);
}

function SendKeyBehaviorSelect() {
	const { t } = useTranslation();
	const state = useSettingsStore(
		useShallow((s) => ({
			mode: s.settings?.ui?.sendKeyBehavior ?? "enter",
			isSaving: s.isSavingSendKeyBehavior,
			isReady: s.settings !== null,
		})),
	);

	function handleChange(value: string) {
		if (value !== "enter" && value !== "mod-enter") return;
		void useSettingsStore.getState().saveSendKeyBehavior(value as SendKeyBehavior).catch(() => undefined);
	}

	return (
		<Select
			value={state.mode}
			disabled={!state.isReady || state.isSaving}
			onValueChange={handleChange}
		>
			<SelectTrigger className="min-w-40 text-xs" aria-label={t("settings.sendKeyBehavior.title")}><SelectValue /></SelectTrigger>
			<SelectContent align="end">
				<SelectOption value="enter" label={t("settings.sendKeyBehavior.options.enter")} />
				<SelectOption value="mod-enter" label={t("settings.sendKeyBehavior.options.mod-enter")} />
			</SelectContent>
		</Select>
	);
}

function PermissionsCard() {
	const { t } = useTranslation();
	const [enabledChanged, setEnabledChanged] = useState(false);
	const [riskOpen, setRiskOpen] = useState(false);
	const [riskAccepted, setRiskAccepted] = useState(false);
	const state = useSettingsStore(
		useShallow((s) => ({
			enabled: s.settings?.plugins?.permissionSystem?.enabled !== false,
			mode: s.settings?.plugins?.permissionSystem?.mode ?? "default",
			executionMode: s.settings?.executionMode,
			isSaving: s.isSavingPermissionMode,
			isReady: s.settings !== null,
		})),
	);
	const isWorkerPool = state.executionMode === "worker-pool";

	function handleToggle(enabled: boolean) {
		useSettingsStore
			.getState()
			.savePermissionSettings({ enabled })
			.then(() => setEnabledChanged(true))
			.catch(() => undefined);
	}

	function handleModeChange(value: string) {
		if (value !== "default" && value !== "auto" && value !== "yolo") return;
		if (value === state.mode) return;
		if (value === "yolo") {
			setRiskAccepted(false);
			setRiskOpen(true);
			return;
		}
		void useSettingsStore.getState().savePermissionSettings({ mode: value as PermissionPolicyMode }).catch(() => undefined);
	}

	function confirmRisk() {
		if (!riskAccepted) return;
		setRiskOpen(false);
		setRiskAccepted(false);
		void useSettingsStore.getState().savePermissionSettings({ mode: "yolo" }).catch(() => undefined);
	}

	return (
		<>
			<SettingsCard divided>
				<SettingsRow
					label={t("settings.permissions.enabledTitle")}
					description={t("settings.permissions.enabledDesc")}
					hint={
						enabledChanged
							? t(isWorkerPool ? "settings.permissions.sessionReloadHint" : "settings.permissions.restartHint")
							: undefined
					}
					hintTone={isWorkerPool ? "muted" : "warning"}
					control={
						<Switch
							checked={state.enabled}
							disabled={!state.isReady || state.isSaving}
							aria-label={t("settings.permissions.enabledTitle")}
							onChange={handleToggle}
						/>
					}
				/>
				<SettingsRow
					label={t("settings.permissions.title")}
					description={t("settings.permissions.description")}
					disabled={!state.enabled}
					control={
						<Select
							value={state.mode}
							disabled={!state.isReady || !state.enabled || state.isSaving}
							onValueChange={handleModeChange}
						>
							<SelectTrigger className="min-w-32 text-xs" aria-label={t("settings.permissions.title")}><SelectValue /></SelectTrigger>
							<SelectContent align="end">
								<SelectOption value="default" label={t("settings.permissions.modes.default")} />
								<SelectOption value="auto" label={t("settings.permissions.modes.auto")} />
								<SelectOption value="yolo" label={t("settings.permissions.modes.yolo")} />
							</SelectContent>
						</Select>
					}
				/>
			</SettingsCard>
			{riskOpen ? (
				<PermissionRiskDialog
					accepted={riskAccepted}
					saving={state.isSaving}
					onAcceptedChange={setRiskAccepted}
					onCancel={() => {
						setRiskOpen(false);
						setRiskAccepted(false);
					}}
					onConfirm={confirmRisk}
				/>
			) : null}
		</>
	);
}

function MaxConcurrentSessionsSelect() {
	const { t } = useTranslation();
	const state = useSettingsStore(
		useShallow((s) => ({
			limit: s.settings?.maxConcurrentSessions ?? 3,
			isSaving: s.isSavingMaxConcurrentSessions,
			isReady: s.settings !== null,
		})),
	);

	function handleChange(value: string) {
		const parsed: MaxConcurrentSessions | null = value === "unlimited"
			? "unlimited"
			: value === "1"
				? 1
				: value === "3"
					? 3
					: value === "5"
						? 5
						: null;
		if (parsed === null) return;
		void useSettingsStore.getState().saveMaxConcurrentSessions(parsed).catch(() => undefined);
	}

	return (
		<Select
			value={String(state.limit)}
			disabled={!state.isReady || state.isSaving}
			onValueChange={handleChange}
		>
			<SelectTrigger className="min-w-36 text-xs" aria-label={t("settings.maxConcurrentSessions.title")}><SelectValue /></SelectTrigger>
			<SelectContent align="end">
				<SelectOption value="1" label={t("settings.maxConcurrentSessions.options.1")} />
				<SelectOption value="3" label={t("settings.maxConcurrentSessions.options.3")} />
				<SelectOption value="5" label={t("settings.maxConcurrentSessions.options.5")} />
				<SelectOption value="unlimited" label={t("settings.maxConcurrentSessions.options.unlimited")} />
			</SelectContent>
		</Select>
	);
}

function MarkdownMathToggle() {
	const { t } = useTranslation();
	const state = useSettingsStore(
		useShallow((s) => ({
			enabled: s.settings?.ui?.mathSingleDollar === true,
			isSaving: s.isSavingMarkdown,
			isReady: s.settings !== null,
		})),
	);
	return (
		<Switch
			checked={state.enabled}
			disabled={!state.isReady || state.isSaving}
			aria-label={t("settings.markdownMath.title")}
			onChange={(enabled) => void useSettingsStore.getState().saveMathSingleDollar(enabled).catch(() => undefined)}
		/>
	);
}

export function GeneralSettings() {
	const { t } = useTranslation();
	const isDesktopWindow = isDesktopApp();
	return (
		<SettingsSection
			title={t("settings.tabs.general")}
			description={t("settings.sections.general.desc", "外观、语言与应用基础偏好")}
		>
			<SettingsGroup title={t("settings.groups.appearance", "外观与语言")}>
				<SettingsCard divided>
					<SettingsRow
						label={t("settings.theme")}
						description={t("settings.sections.general.themeDesc", "选择界面配色主题")}
						control={<ThemePicker />}
					/>
					<SettingsRow
						label={t("settings.followSystem")}
						description={t("settings.followSystemDesc")}
						control={<FollowSystemToggle />}
					/>
					<SettingsRow
						label={t("settings.language")}
						description={t("settings.sections.general.languageDesc", "切换界面显示语言")}
						control={<LanguageSelect />}
					/>
					<SettingsRow
						label={t("settings.uiScale.title")}
						description={t("settings.sections.general.uiScaleDesc", "调整页面使用的基础字号和元素尺寸")}
						control={<UiScaleSelect />}
					/>
					<SettingsRow
						label={t("settings.reduceMotion.title")}
						description={t("settings.sections.general.reduceMotionDesc")}
						control={<ReduceMotionSelect />}
					/>
				</SettingsCard>
			</SettingsGroup>

			<SettingsGroup title={t("settings.groups.layout", "界面与布局")}>
				<SettingsCard divided>
					<SettingsRow
						label={t("settings.sidebarRowMode.title", "会话列表显示")}
						description={t("settings.sections.general.sidebarRowModeDesc", "选择侧边栏会话以单行或双行显示")}
						control={<SidebarRowModeSelect />}
					/>
					<SettingsRow
						label={t("settings.homeBriefDisplay.title", "最近对话与快捷区")}
						description={t("settings.sections.general.homeBriefDisplayDesc", "控制新对话首页“最近对话与快捷区”的显示方式；“记住上次状态”会自动记忆你在首页展开或收起的结果。")}
						control={<HomeBriefDisplayModeSelect />}
					/>
					{isDesktopWindow ? (
						<SettingsRow
							label={t("settings.narrowWindowPanelMode.title")}
							description={t("settings.sections.general.narrowWindowPanelModeDesc", "设置桌面窄窗口中打开左侧会话列表或右侧工作区的方式；选择“直接打开”时，左侧栏以浮层展开、右侧工作区以全宽打开。")}
							control={<NarrowWindowPanelModeSelect />}
						/>
					) : null}
				</SettingsCard>
			</SettingsGroup>

			<SettingsGroup title={t("settings.groups.conversation", "对话与运行")}>
				<SettingsCard divided>
					<SettingsRow
						label={t("settings.interactionBehavior.title")}
						description={t("settings.sections.general.interactionBehaviorDesc", "在对话运行时将后续消息加入队列，或引导至下一轮工具调用后运行。")}
						control={<InteractionBehaviorSelect />}
					/>
					<SettingsRow
						label={t("settings.sendKeyBehavior.title")}
						description={t("settings.sections.general.sendKeyBehaviorDesc")}
						control={<SendKeyBehaviorSelect />}
					/>
					<SettingsRow
						label={t("settings.taskProcessDisplay.title")}
						description={t("settings.sections.general.taskProcessDisplayDesc", "选择对话中展示的任务执行信息")}
						control={<TaskProcessDisplaySelect />}
					/>
					<SettingsRow
						label={t("settings.maxConcurrentSessions.title")}
						description={t("settings.sections.general.maxConcurrentSessionsDesc")}
						control={<MaxConcurrentSessionsSelect />}
					/>
				</SettingsCard>
			</SettingsGroup>

			<SettingsGroup title={t("settings.groups.permissions")}>
				<PermissionsCard />
			</SettingsGroup>

			<SettingsGroup title={t("settings.groups.windowAndFormatting", "窗口与排版")}>
				<SettingsCard divided>
					<SettingsRow
						label={t("settings.closeBehavior.title")}
						description={t("settings.sections.general.closeBehaviorDesc", "设置点击窗口关闭按钮时的处理方式；选择后会在所有平台记住。")}
						control={<CloseBehaviorSelect />}
					/>
					<SettingsRow
						label={t("settings.markdownMath.title")}
						description={t("settings.markdownMath.description")}
						control={<MarkdownMathToggle />}
					/>
				</SettingsCard>
			</SettingsGroup>
		</SettingsSection>
	);
}
