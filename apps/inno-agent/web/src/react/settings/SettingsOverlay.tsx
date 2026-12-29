import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { isMacDesktop } from "../../platform/desktop-bridge.js";
import { Settings2, FlaskConical, Cpu, Brain, Plug, Radio, Blocks, Info, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore, type SettingsTab } from "../../stores/app-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { GeneralSettings } from "./GeneralSettings.js";
import { ModelsSettings } from "./ModelsSettings.js";
import { MemorySettings } from "./MemorySettings.js";
import { IntegrationsSettings } from "./IntegrationsSettings.js";
import { ChannelsSettings } from "./ChannelsSettings.js";
import { McpSettings } from "./McpSettings.js";
import { AboutSettings } from "./AboutSettings.js";
import { LabSettings } from "./LabSettings.js";
import { hasOpenModalDialog, IconButton, Tooltip } from "../ui/index.js";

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
	const { settingsOpen, activeSettingsTab } = useAppStore(
		useShallow((s) => ({
			settingsOpen: s.settingsOpen,
			activeSettingsTab: s.activeSettingsTab,
		})),
	);
	const { settings, isLoading } = useSettingsStore(
		useShallow((s) => ({
			settings: s.settings,
			isLoading: s.isLoading,
		})),
	);

	const scrollRef = useRef<HTMLDivElement | null>(null);
	const backdropPointerDownRef = useRef(false);
	const [isScrolled, setIsScrolled] = useState(false);
	const [footerHost, setFooterHost] = useState<HTMLDivElement | null>(null);

	// Revalidate settings each time the overlay opens.
	useEffect(() => {
		if (settingsOpen) void useSettingsStore.getState().load();
	}, [settingsOpen]);

	// Reset scroll position and sticky header state when switching tabs or reopening.
	useEffect(() => {
		if (!settingsOpen) return;
		if (scrollRef.current) scrollRef.current.scrollTop = 0;
		setIsScrolled(false);
	}, [settingsOpen, activeSettingsTab]);

	// ESC closes the overlay only when no nested modal dialog (such as
	// AddProviderWizard or PromptHost) is currently open above it.
	useEffect(() => {
		if (!settingsOpen) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || e.defaultPrevented) return;
			if (hasOpenModalDialog()) return;
			useAppStore.getState().closeSettings();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [settingsOpen]);

	if (!settingsOpen) return null;

	// macOS Electron keeps native traffic lights in the top-left window chrome;
	// reserve top clearance on desktop so the floating modal never covers them,
	// and reserve a drag titlebar strip if a tiny phone viewport (<=440px) goes full-screen.
	const hasMacWindowControls = Boolean(
		isMacDesktop(),
	);

	return (
		<div
			className={`inno-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-[clamp(10px,2.5vw,16px)] backdrop-blur-[2px] max-[440px]:p-0 ${
				hasMacWindowControls ? "min-[441px]:pt-[var(--inno-window-chrome-height)]" : ""
			}`}
			onPointerDown={(event) => {
				backdropPointerDownRef.current = event.target === event.currentTarget;
			}}
			onClick={(event) => {
				// Require pointerdown on the backdrop too so dragging text selection out of an input never dismisses Settings.
				const startedOnBackdrop = backdropPointerDownRef.current;
				backdropPointerDownRef.current = false;
				if (event.target === event.currentTarget && startedOnBackdrop) {
					useAppStore.getState().closeSettings();
				}
			}}
		>
			{/* 980x680 floating modal with a grouped left nav.
				Narrow desktop windows (>=441px, including Electron's 480px minimum)
				stay a floating rounded two-column modal with a fluid vertical sidebar.
				Only tiny phone viewports (<=440px) switch to a full-screen horizontal tab strip. */}
			<div
				role="dialog"
				aria-modal="true"
				aria-label={t("settings.title")}
				className="inno-settings-dialog relative flex h-[min(680px,100%)] w-[min(980px,100%)] overflow-hidden rounded-2xl border border-[var(--inno-settings-divider)] bg-[var(--inno-settings-bg)] shadow-[var(--inno-shadow-panel)] max-[440px]:h-[var(--inno-viewport-height,100dvh)] max-[440px]:w-full max-[440px]:flex-col max-[440px]:rounded-none max-[440px]:border-0"
			>
				{hasMacWindowControls ? (
					<div
						aria-hidden="true"
						className="hidden h-[var(--inno-window-chrome-height)] shrink-0 bg-[var(--inno-settings-bg)] max-[440px]:block"
						style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
					/>
				) : null}

				{/* Phone-only floating close button (wrapped so unlayered .inno-ui-icon-button display:inline-flex cannot override hidden on desktop) */}
				<div className="hidden max-[440px]:block">
					<IconButton
						size="xs"
						shape="pill"
						onClick={() => useAppStore.getState().closeSettings()}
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

				{/* Left nav — pure-surface grouped vertical sidebar on desktop & narrow windows, horizontal strip only on tiny phones */}
				<aside
					aria-label={t("settings.title")}
					className={`inno-stable-scroll flex w-[clamp(152px,30vw,220px)] shrink-0 flex-col overflow-y-auto bg-[var(--inno-settings-bg)] px-[clamp(8px,1.8vw,14px)] py-5 max-[440px]:w-full max-[440px]:flex-row max-[440px]:items-center max-[440px]:gap-1 max-[440px]:overflow-x-auto max-[440px]:overflow-y-hidden max-[440px]:border-b max-[440px]:border-[var(--inno-settings-divider)] max-[440px]:px-3 max-[440px]:pb-2 max-[440px]:pr-14 max-[440px]:[scrollbar-width:none] max-[440px]:[&::-webkit-scrollbar]:hidden ${
						hasMacWindowControls
							? "max-[440px]:pt-2"
							: "max-[440px]:pt-[calc(8px+env(safe-area-inset-top,0px))]"
					}`}
				>
					<div className="px-3 pb-4 text-sm font-semibold text-[var(--inno-text)] max-[440px]:hidden">
						{t("settings.title")}
					</div>

					<nav className="flex flex-col max-[440px]:flex-row max-[440px]:items-center max-[440px]:gap-1">
						{NAV_GROUPS.map((group, groupIndex) => (
							<div
								key={group.id}
								className="flex flex-col gap-0.5 max-[440px]:flex-row max-[440px]:items-center max-[440px]:gap-1"
							>
								{groupIndex > 0 ? (
									<div
										aria-hidden="true"
										className="mx-3 my-2.5 h-px bg-[var(--inno-settings-divider)] max-[440px]:hidden"
									/>
								) : null}
								<div className="px-3 pb-1.5 text-xs font-medium text-[var(--inno-text-subtle)] max-[440px]:hidden">
									{t(`settings.navGroups.${group.id}`)}
								</div>
								{group.items.map(({ id, icon }) => {
									const active = activeSettingsTab === id;
									return (
										<Tooltip key={id} label={t(`settings.tabs.${id}`)} side="right">
											<button
												type="button"
												onClick={() => useAppStore.getState().setSettingsTab(id)}
												aria-label={t(`settings.tabs.${id}`)}
												aria-current={active ? "page" : undefined}
												className={`flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-2.5 py-2 text-sm transition-colors ${
													active
														? "bg-[var(--inno-settings-nav-active)] font-medium text-[var(--inno-text)]"
														: "text-[var(--inno-text-muted)] hover:bg-[var(--inno-settings-nav-hover)] hover:text-[var(--inno-text)]"
												}`}
											>
												<span className={active ? "text-[var(--inno-text)]" : "text-[var(--inno-text-subtle)]"}>{icon}</span>
												<span className="truncate">{t(`settings.tabs.${id}`)}</span>
												{id === "lab" ? (
													<span className="ml-auto max-[440px]:hidden">
														<span className="inno-smart-beta ml-0.5 inline-flex select-none items-center rounded-full bg-[color-mix(in_srgb,var(--inno-accent)_9%,transparent)] px-[7px] py-0.5 align-[0.14em] text-inno-2xs font-semibold leading-none tracking-[0.04em] text-inno-accent uppercase -translate-y-[1.5px]">Beta</span>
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
						className="inno-settings-sticky-bar relative flex h-14 shrink-0 items-center border-b border-transparent bg-inno-settings-bg px-[clamp(14px,3.5vw,32px)] transition-[border-color] duration-[var(--inno-dur-ui)] ease-inno-out data-[scrolled=true]:border-b-inno-settings-divider motion-reduce:transition-none max-[440px]:hidden"
					>
						<div className="mx-auto flex w-full max-w-[680px] items-center pr-8">
							<span
								aria-hidden={!isScrolled}
								className={`inno-settings-sticky-title truncate text-sm font-semibold text-[var(--inno-text)] transition-[opacity,transform,translate] duration-[var(--inno-dur-ui)] ease-inno-out motion-reduce:transition-none ${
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
							onClick={() => useAppStore.getState().closeSettings()}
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
						className="inno-centered-scroll inno-scroll-corner-fade min-w-0 flex-1 overflow-y-auto [overflow-anchor:none] px-[clamp(14px,3.5vw,32px)] pb-10 pt-1 max-[440px]:px-4 max-[440px]:pt-5 max-[440px]:pb-[calc(32px+env(safe-area-inset-bottom,0px))]"
					>
						<div className="mx-auto w-full max-w-[680px]">
							{!settings && isLoading ? (
								<div className="text-sm text-[var(--inno-text-muted)]">{t("settings.loading")}</div>
							) : (
								<>
									{activeSettingsTab === "general" && <GeneralSettings />}
									{activeSettingsTab === "lab" && <LabSettings />}
									{activeSettingsTab === "models" && settings && <ModelsSettings settings={settings} footerHost={footerHost} />}
									{activeSettingsTab === "memory" && settings && <MemorySettings settings={settings} />}
									{activeSettingsTab === "integrations" && settings && <IntegrationsSettings settings={settings} footerHost={footerHost} />}
									{activeSettingsTab === "channels" && settings && <ChannelsSettings settings={settings} />}
									{activeSettingsTab === "mcp" && settings && <McpSettings settings={settings} footerHost={footerHost} />}
									{activeSettingsTab === "about" && <AboutSettings />}
								</>
							)}
						</div>
					</div>
					<div ref={setFooterHost} className="shrink-0" />
				</div>
			</div>
		</div>
	);
}
