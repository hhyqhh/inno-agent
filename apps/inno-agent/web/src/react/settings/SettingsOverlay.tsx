import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Settings2, FlaskConical, Cpu, Brain, Plug, Radio, Blocks, Info, X } from "lucide-react";
import { appStore, type SettingsTab } from "../../stores/app-store.js";
import { settingsStore } from "../../stores/settings-store.js";
import { useStoreSnapshot } from "../hooks.js";
import { GeneralSettings } from "./GeneralSettings.js";
import { ModelsSettings } from "./ModelsSettings.js";
import { MemorySettings } from "./MemorySettings.js";
import { IntegrationsSettings } from "./IntegrationsSettings.js";
import { ChannelsSettings } from "./ChannelsSettings.js";
import { McpSettings } from "./McpSettings.js";
import { AboutSettings } from "./AboutSettings.js";
import { LabSettings } from "./LabSettings.js";
import { IconButton, Tooltip } from "../ui/index.js";

interface NavTabItem {
	id: SettingsTab;
	icon: ReactNode;
}

interface NavGroup {
	id: "basic" | "intelligence" | "extensions" | "system";
	items: NavTabItem[];
}

const NAV_GROUPS: NavGroup[] = [
	{
		id: "basic",
		items: [
			{ id: "general", icon: <Settings2 size={16} /> },
		],
	},
	{
		id: "intelligence",
		items: [
			{ id: "models", icon: <Cpu size={16} /> },
			{ id: "memory", icon: <Brain size={16} /> },
			{ id: "lab", icon: <FlaskConical size={16} /> },
		],
	},
	{
		id: "extensions",
		items: [
			{ id: "integrations", icon: <Plug size={16} /> },
			{ id: "mcp", icon: <Blocks size={16} /> },
			{ id: "channels", icon: <Radio size={16} /> },
		],
	},
	{
		id: "system",
		items: [
			{ id: "about", icon: <Info size={16} /> },
		],
	},
];

export function SettingsOverlay() {
	const { t } = useTranslation();
	const { settingsOpen, activeSettingsTab } = useStoreSnapshot(appStore, () => ({
		settingsOpen: appStore.settingsOpen,
		activeSettingsTab: appStore.activeSettingsTab,
	}));
	const { settings, isLoading } = useStoreSnapshot(settingsStore, () => ({
		settings: settingsStore.settings,
		isLoading: settingsStore.isLoading,
	}));

	const scrollRef = useRef<HTMLDivElement | null>(null);
	const [isScrolled, setIsScrolled] = useState(false);

	// Revalidate settings each time the overlay opens.
	useEffect(() => {
		if (settingsOpen) void settingsStore.load();
	}, [settingsOpen]);

	// Reset scroll position and sticky header state when switching tabs or reopening.
	useEffect(() => {
		if (!settingsOpen) return;
		if (scrollRef.current) scrollRef.current.scrollTop = 0;
		setIsScrolled(false);
	}, [settingsOpen, activeSettingsTab]);

	// ESC closes the overlay.
	useEffect(() => {
		if (!settingsOpen) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") appStore.closeSettings();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [settingsOpen]);

	if (!settingsOpen) return null;

	// macOS Electron keeps native traffic lights in the top-left window chrome;
	// when the overlay goes full-screen (< md), reserve the titlebar strip so
	// the horizontal tab bar never collides with the traffic lights.
	const hasMacWindowControls = Boolean(
		typeof window !== "undefined" && window.innoDesktop && /Mac/i.test(window.navigator.platform),
	);

	return (
		<div
			className="inno-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[rgba(32,33,36,0.45)] p-4 backdrop-blur-[2px] max-md:p-0"
			onClick={() => appStore.closeSettings()}
		>
			{/* 980x680 card with a 220px grouped left nav.
				Phones go full-screen with a horizontal tab strip; narrow desktops
				(<=820px, e.g. split screen) collapse the nav to an icon rail. */}
			<div
				role="dialog"
				aria-modal="true"
				aria-label={t("settings.title")}
				className="inno-settings-dialog relative flex h-[min(680px,88vh)] w-[min(980px,92vw)] overflow-hidden rounded-2xl border border-[var(--inno-settings-divider)] bg-[var(--inno-settings-bg)] shadow-[0_20px_60px_rgba(0,0,0,0.18)] max-md:h-[var(--inno-viewport-height,100dvh)] max-md:w-full max-md:flex-col max-md:rounded-none max-md:border-0"
				onClick={(event) => event.stopPropagation()}
			>
				{hasMacWindowControls ? (
					<div
						aria-hidden="true"
						className="hidden h-[var(--inno-window-chrome-height)] shrink-0 bg-[var(--inno-settings-bg)] max-md:block"
						style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
					/>
				) : null}

				{/* Mobile-only floating close button (wrapped so unlayered .inno-ui-icon-button display:inline-flex cannot override hidden on desktop) */}
				<div className="hidden max-md:block">
					<IconButton
						size="xs"
						shape="pill"
						onClick={() => appStore.closeSettings()}
						aria-label={t("common.close")}
						title={t("common.close")}
						className={`absolute right-2.5 z-[5] h-8 w-8 bg-[var(--inno-settings-bg)] ${
							hasMacWindowControls
								? "top-[calc(var(--inno-window-chrome-height)+10px)]"
								: "top-[calc(10px+env(safe-area-inset-top,0px))]"
						}`}
					>
						<X size={16} />
					</IconButton>
				</div>

				{/* Left nav — pure-surface grouped vertical sidebar on desktop, icon rail on narrow desktop, horizontal strip on phones */}
				<aside
					aria-label={t("settings.title")}
					className={`flex w-[220px] shrink-0 flex-col overflow-y-auto bg-[var(--inno-settings-bg)] px-3.5 py-5 md:max-[820px]:w-[64px] md:max-[820px]:px-2 max-md:w-full max-md:flex-row max-md:items-center max-md:gap-1 max-md:overflow-x-auto max-md:overflow-y-hidden max-md:border-b max-md:border-[var(--inno-settings-divider)] max-md:pb-2 max-md:pr-14 max-md:[scrollbar-width:none] max-md:[&::-webkit-scrollbar]:hidden ${
						hasMacWindowControls
							? "max-md:pt-2"
							: "max-md:pt-[calc(8px+env(safe-area-inset-top,0px))]"
					}`}
				>
					<div className="px-3 pb-4 text-sm font-semibold text-[var(--inno-text)] md:max-[820px]:hidden max-md:hidden">
						{t("settings.title")}
					</div>

					<nav className="flex flex-col md:max-[820px]:gap-2 max-md:flex-row max-md:items-center max-md:gap-1">
						{NAV_GROUPS.map((group, groupIndex) => (
							<div
								key={group.id}
								className="flex flex-col gap-0.5 max-md:flex-row max-md:items-center max-md:gap-1"
							>
								{groupIndex > 0 ? (
									<div
										aria-hidden="true"
										className="mx-3 my-2.5 h-px bg-[var(--inno-settings-divider)] md:max-[820px]:mx-2 md:max-[820px]:my-1 max-md:hidden"
									/>
								) : null}
								<div className="px-3 pb-1.5 text-xs font-medium text-[var(--inno-text-subtle)] md:max-[820px]:hidden max-md:hidden">
									{t(`settings.navGroups.${group.id}`)}
								</div>
								{group.items.map(({ id, icon }) => {
									const active = activeSettingsTab === id;
									return (
										<Tooltip key={id} label={t(`settings.tabs.${id}`)} side="right">
											<button
												type="button"
												onClick={() => appStore.setSettingsTab(id)}
												aria-label={t(`settings.tabs.${id}`)}
												aria-current={active ? "page" : undefined}
												className={`flex shrink-0 items-center gap-2.5 whitespace-nowrap rounded-full px-3 py-2 text-sm transition-colors md:max-[820px]:justify-center md:max-[820px]:rounded-lg md:max-[820px]:px-2 ${
													active
														? "bg-[var(--inno-settings-nav-active)] font-medium text-[var(--inno-text)]"
														: "text-[var(--inno-text-muted)] hover:bg-[var(--inno-settings-nav-hover)] hover:text-[var(--inno-text)]"
												}`}
											>
												<span className={active ? "text-[var(--inno-text)]" : "text-[var(--inno-text-subtle)]"}>{icon}</span>
												<span className="truncate md:max-[820px]:hidden">{t(`settings.tabs.${id}`)}</span>
												{/* Wrap with a plain span so unlayered `.inno-smart-beta { display: inline-flex }` does not override Tailwind's `hidden` utility on narrow viewports. */}
												{id === "lab" ? (
													<span className="ml-auto max-[820px]:hidden">
														<span className="inno-smart-beta">Beta</span>
													</span>
												) : null}
											</button>
										</Tooltip>
									);
								})}
							</div>
						))}
					</nav>
				</aside>

				{/* Right pane: sticky header bar (reveals compact title + hairline on scroll) + scrollable content */}
				<div className="flex min-w-0 flex-1 flex-col bg-[var(--inno-settings-bg)]">
					<header
						data-scrolled={isScrolled ? "true" : "false"}
						className="inno-settings-sticky-bar relative flex h-14 shrink-0 items-center px-8 max-md:hidden"
					>
						<div className="mx-auto flex w-full max-w-[680px] items-center pr-8">
							<span
								aria-hidden={!isScrolled}
								className={`inno-settings-sticky-title truncate text-sm font-semibold text-[var(--inno-text)] ${
									isScrolled
										? "translate-y-0 opacity-100"
										: "pointer-events-none translate-y-1 opacity-0"
								}`}
							>
								{t(`settings.tabs.${activeSettingsTab}`)}
							</span>
						</div>
						<IconButton
							size="xs"
							shape="pill"
							onClick={() => appStore.closeSettings()}
							aria-label={t("common.close")}
							title={t("common.close")}
							className="absolute right-4 top-1/2 -translate-y-1/2 text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
						>
							<X size={16} />
						</IconButton>
					</header>

					<div
						ref={scrollRef}
						onScroll={(event) => setIsScrolled(event.currentTarget.scrollTop > 32)}
						className="inno-centered-scroll min-w-0 flex-1 overflow-y-auto px-8 pb-10 pt-1 max-md:px-4 max-md:pt-5 max-md:pb-[calc(32px+env(safe-area-inset-bottom,0px))]"
					>
						<div className="mx-auto w-full max-w-[680px]">
							{!settings && isLoading ? (
								<div className="text-sm text-[var(--inno-text-muted)]">{t("settings.loading")}</div>
							) : (
								<>
									{activeSettingsTab === "general" && <GeneralSettings />}
									{activeSettingsTab === "lab" && <LabSettings />}
									{activeSettingsTab === "models" && settings && <ModelsSettings settings={settings} />}
									{activeSettingsTab === "memory" && settings && <MemorySettings settings={settings} />}
									{activeSettingsTab === "integrations" && settings && <IntegrationsSettings settings={settings} />}
									{activeSettingsTab === "channels" && settings && <ChannelsSettings settings={settings} />}
									{activeSettingsTab === "mcp" && settings && <McpSettings settings={settings} />}
									{activeSettingsTab === "about" && <AboutSettings />}
								</>
							)}
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}
