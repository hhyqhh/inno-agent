import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { getDesktopBridge } from "../../platform/desktop-bridge.js";
import {
	ArrowUpCircle,
	Globe,
	Info,
	Maximize2,
	Monitor,
	Moon,
	Palette,
	Settings as SettingsIcon,
	Sun,
} from "lucide-react";
import { checkAppVersion } from "../../api/settings.js";
import { setLocale } from "../../i18n/index.js";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../../stores/app-store.js";
import { DESKTOP_SIDEBAR_RAIL_WIDTH } from "../../stores/app-layout.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { useThemeStore } from "../../stores/theme-store.js";
import type { UiScale } from "../../types/settings.js";
import packageJson from "../../../package.json";
import {
	BrandLogo,
	BrandMark,
	Button,
	cn,
	DropdownMenu,
	DropdownMenuActionItem,
	DropdownMenuContent,
	DropdownMenuOptionItem,
	DropdownMenuRadioGroup,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubItem,
	DropdownMenuTrigger,
	ResizeHandle,
	Tooltip,
	morphNotice,
	upsertNotice,
} from "../ui/index.js";

/** Formats the clamped `--sidebar-content-w` CSS length for a sidebar width. */
export function formatSidebarContentWidth(width: number): string {
	return `min(${width}px, calc(100vw - ${DESKTOP_SIDEBAR_RAIL_WIDTH + 8}px))`;
}

/** Applies `--sidebar-content-w` imperatively to an `.app-layout` container. */
export function applySidebarContentWidth(layoutEl: HTMLElement | null | undefined, width: number): void {
	layoutEl?.style.setProperty("--sidebar-content-w", formatSidebarContentWidth(width));
}

/** Subscribes `.app-layout` `--sidebar-content-w` directly to `appStore.sidebarWidth`. */
export function subscribeSidebarContentWidth(getLayoutEl: () => HTMLElement | null): () => void {
	let prevWidth = useAppStore.getState().sidebarWidth;
	return useAppStore.subscribe((state) => {
		if (state.sidebarWidth === prevWidth) return;
		prevWidth = state.sidebarWidth;
		applySidebarContentWidth(getLayoutEl(), prevWidth);
	});
}

/**
 * ResizeHandle synced imperatively to `appStore.sidebarWidth` so dragging or
 * committing a sidebar width only updates this leaf control without triggering
 * React re-renders in App, SessionSidebar, or Notebook.
 */
export function SidebarWidthResizeHandle(
	props: Omit<ComponentProps<typeof ResizeHandle>, "value">,
) {
	const [sidebarWidth, setSidebarWidth] = useState(() => useAppStore.getState().sidebarWidth);
	useEffect(() => {
		setSidebarWidth(useAppStore.getState().sidebarWidth);
		return useAppStore.subscribe((state) => {
			setSidebarWidth((prev) => (prev === state.sidebarWidth ? prev : state.sidebarWidth));
		});
	}, []);
	return <ResizeHandle {...props} value={sidebarWidth} />;
}

export function NavItem({
	icon,
	label,
	active,
	className,
	trailing,
	onClick,
}: {
	icon: ReactNode;
	label: string;
	active: boolean;
	className?: string;
	trailing?: ReactNode;
	onClick: () => void;
}) {
	return (
		<Button
			variant="ghost"
			size="sm"
			className={cn(
				"inno-sidebar-nav-button w-full min-h-8 justify-start gap-2 rounded-lg px-2 py-1.5 text-left text-inno-caption font-normal leading-[18px] text-[var(--inno-sidebar-title-rest)]",
				"[html[data-ui-scale=compact]_&]:min-h-7 [html[data-ui-scale=compact]_&]:py-1 [html[data-ui-scale=compact]_&]:leading-[16px]",
				"enabled:hover:bg-inno-surface-muted enabled:hover:text-[var(--inno-sidebar-title-active)] enabled:hover:[&>span:first-child]:text-current",
				"aria-[current=page]:bg-inno-sidebar-active aria-[current=page]:text-[var(--inno-sidebar-title-active)] aria-[current=page]:[&>span:first-child]:text-current",
				"aria-[current=page]:enabled:hover:bg-inno-sidebar-active aria-[current=page]:enabled:hover:text-[var(--inno-sidebar-title-active)]",
				className,
			)}
			aria-current={active ? "page" : undefined}
			onClick={onClick}
		>
			<span className="shrink-0 text-[var(--inno-text-muted)]">{icon}</span>
			<span className="min-w-0 truncate">{label}</span>
			{trailing}
		</Button>
	);
}

const NARROW_MENU_MAX_WIDTH = 580;
const SUBMENU_OPEN_DELAY_MS = 90;

/**
 * Adds a short hover open delay so fast pointer sweeps across a trigger do not
 * pop open a submenu, while letting Radix's built-in pointer grace handle closing
 * immediately when another sibling item is targeted (preventing dual highlights).
 */
function DelayedDropdownMenuSub({
	rootOpen,
	children,
}: {
	rootOpen: boolean;
	children: (handlers: {
		onPointerEnter: () => void;
		onPointerLeave: () => void;
		onKeyDown: () => void;
	}) => ReactNode;
}) {
	const [subOpen, setSubOpen] = useState(false);
	const openTimerRef = useRef<number | null>(null);
	const keyboardIntentRef = useRef(false);

	function clearOpenTimer() {
		if (openTimerRef.current !== null) {
			window.clearTimeout(openTimerRef.current);
			openTimerRef.current = null;
		}
	}

	useEffect(() => {
		if (!rootOpen) {
			clearOpenTimer();
			setSubOpen(false);
		}
	}, [rootOpen]);

	useEffect(() => () => clearOpenTimer(), []);

	function handleOpenChange(nextOpen: boolean) {
		clearOpenTimer();
		if (nextOpen) {
			if (keyboardIntentRef.current) {
				keyboardIntentRef.current = false;
				setSubOpen(true);
				return;
			}
			openTimerRef.current = window.setTimeout(() => {
				openTimerRef.current = null;
				setSubOpen(true);
			}, SUBMENU_OPEN_DELAY_MS);
			return;
		}
		keyboardIntentRef.current = false;
		setSubOpen(false);
	}

	return (
		<DropdownMenuSub open={subOpen} onOpenChange={handleOpenChange}>
			{children({
				onPointerEnter: () => {
					keyboardIntentRef.current = false;
				},
				onPointerLeave: () => {
					clearOpenTimer();
				},
				onKeyDown: () => {
					keyboardIntentRef.current = true;
				},
			})}
		</DropdownMenuSub>
	);
}

export function SidebarUserMenu({ compact = false }: { compact?: boolean }) {
	const { t, i18n } = useTranslation();
	const [open, setOpen] = useState(false);
	const [isNarrowViewport, setIsNarrowViewport] = useState(
		() => typeof window !== "undefined" && window.innerWidth <= NARROW_MENU_MAX_WIDTH,
	);
	const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);

	useEffect(() => {
		if (!open || typeof window === "undefined") return;
		const updateViewport = () => setIsNarrowViewport(window.innerWidth <= NARROW_MENU_MAX_WIDTH);
		updateViewport();
		window.addEventListener("resize", updateViewport);
		return () => window.removeEventListener("resize", updateViewport);
	}, [open]);
	const theme = useThemeStore((s) => s.preference);
	const uiState = useSettingsStore(
		useShallow((s) => ({
			uiScale: s.settings?.ui?.uiScale ?? "comfortable",
			isSavingUiScale: s.isSavingUiScale,
			skipUpdateCheck: s.settings?.ui?.skipUpdateCheck === true,
		})),
	);

	const currentLanguage = i18n.language === "en" ? "en" : "zh-CN";

	const preferenceSections = [
		{
			id: "language" as const,
			icon: <Globe size={15} />,
			label: t("nav.language"),
			value: t(`settings.languageOptions.${currentLanguage}`),
			radioValue: currentLanguage,
			onValueChange: (value: string) => setLocale(value as "zh-CN" | "en"),
			options: (["zh-CN", "en"] as const).map((lng) => ({
				value: lng,
				label: t(`settings.languageOptions.${lng}`),
				icon: undefined as ReactNode,
				disabled: false,
			})),
		},
		{
			id: "theme" as const,
			icon: <Palette size={15} />,
			label: t("nav.theme"),
			value: t(`settings.themeOptions.${theme}`),
			radioValue: theme,
			onValueChange: (value: string) => void useThemeStore.getState().save(value as "light" | "dark" | "system"),
			options: (["light", "dark", "system"] as const).map((id) => ({
				value: id,
				label: t(`settings.themeOptions.${id}`),
				icon: id === "system" ? <Monitor size={14} /> : id === "light" ? <Sun size={14} /> : <Moon size={14} />,
				disabled: false,
			})),
		},
		{
			id: "scale" as const,
			icon: <Maximize2 size={15} />,
			label: t("settings.uiScale.title"),
			value: t(`settings.uiScale.options.${uiState.uiScale}`),
			radioValue: uiState.uiScale,
			onValueChange: (value: string) => {
				if (value !== "comfortable" && value !== "compact") return;
				void useSettingsStore.getState().saveUiScale(value as UiScale).catch(() => undefined);
			},
			options: (["comfortable", "compact"] as const).map((scale) => ({
				value: scale,
				label: t(`settings.uiScale.options.${scale}`),
				icon: undefined as ReactNode,
				disabled: uiState.isSavingUiScale,
			})),
		},
	];

	async function handleCheckUpdates() {
		if (isCheckingUpdate) return;
		if (uiState.skipUpdateCheck) {
			upsertNotice("app-update-check", {
				scope: "window",
				tone: "neutral",
				title: t("settings.update.skippedDesc", "已开启开发者模式，当前跳过所有更新检查"),
				duration: 3000,
			});
			return;
		}
		setIsCheckingUpdate(true);
		upsertNotice("app-update-check", {
			scope: "window",
			tone: "neutral",
			title: t("settings.update.checkingDesc", "正在从 GitHub Releases 检查最新版本…"),
			duration: 0,
		});
		try {
			const desktop = getDesktopBridge();
			const next = desktop?.checkForUpdates
				? await desktop.checkForUpdates({ skipUpdateCheck: false })
				: { ...(await checkAppVersion()), canAutoInstall: false };
			if (!next) {
				morphNotice("app-update-check", {
					scope: "window",
					tone: "success",
					title: t("settings.update.upToDateDesc", "当前已是最新版本 (v{{version}})", {
						version: packageJson.version,
					}),
					duration: 3000,
				});
				return;
			}
			if (next.status === "available") {
				morphNotice("app-update-check", {
					scope: "window",
					tone: "accent",
					title: t("settings.update.availableDesc", "发现新版本 v{{version}}，可下载更新", {
						version: next.latestVersion ?? "",
					}),
					duration: 4500,
				});
				useAppStore.getState().openSettings("about");
				return;
			}
			if (next.status === "downloaded") {
				morphNotice("app-update-check", {
					scope: "window",
					tone: "success",
					title: t("settings.update.downloadedDesc", "新版本 v{{version}} 已下载完成，重启应用即可安装", {
						version: next.latestVersion ?? "",
					}),
					duration: 4500,
				});
				useAppStore.getState().openSettings("about");
				return;
			}
			if (next.status === "skipped") {
				morphNotice("app-update-check", {
					scope: "window",
					tone: "neutral",
					title: t("settings.update.skippedDesc", "已开启开发者模式，当前跳过所有更新检查"),
					duration: 3000,
				});
				return;
			}
			if (next.status === "error") {
				morphNotice("app-update-check", {
					scope: "window",
					tone: "danger",
					title: t("settings.update.errorDesc", "检查失败：{{error}}", {
						error: next.error ?? "Network error",
					}),
					duration: 4500,
				});
				return;
			}
			morphNotice("app-update-check", {
				scope: "window",
				tone: "success",
				title: t("settings.update.upToDateDesc", "当前已是最新版本 (v{{version}})", {
					version: next.currentVersion || packageJson.version,
				}),
				duration: 3000,
			});
		} catch (err) {
			morphNotice("app-update-check", {
				scope: "window",
				tone: "danger",
				title: t("settings.update.errorDesc", "检查失败：{{error}}", {
					error: err instanceof Error ? err.message : t("settings.update.checkFailed", "检查更新失败"),
				}),
				duration: 4500,
			});
		} finally {
			setIsCheckingUpdate(false);
		}
	}

	const triggerButton = (
		<Button
			variant="ghost"
			size="sm"
			className={cn(
				"inno-sidebar-user-trigger w-full justify-start rounded-xl px-2.5 py-2 text-left text-inno-text enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text aria-[expanded=true]:bg-inno-surface-muted aria-[expanded=true]:text-inno-text [&.is-open]:bg-inno-surface-muted [&.is-open]:text-inno-text",
				compact && "inno-sidebar-user-trigger--compact h-9 w-9 min-h-9 justify-center rounded-full p-0 text-inno-text-muted",
				open && "is-open",
			)}
			aria-label={compact ? t("nav.settings") : undefined}
		>
			{compact ? (
				<SettingsIcon size={17} strokeWidth={1.85} aria-hidden="true" />
			) : (
				<>
					<BrandLogo className="h-7 w-7 rounded-lg" />
					<span className="min-w-0 flex-1 truncate text-[length:var(--inno-font-size-caption)] font-medium text-[var(--inno-text)]">Inno Agent</span>
					<SettingsIcon size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
				</>
			)}
		</Button>
	);

	return (
		<DropdownMenu
			open={open}
			onOpenChange={(nextOpen) => {
				setOpen(nextOpen);
				if (nextOpen && typeof window !== "undefined") {
					setIsNarrowViewport(window.innerWidth <= NARROW_MENU_MAX_WIDTH);
				}
			}}
		>
			{compact ? (
				<Tooltip label={t("nav.settings")} side="right" sideOffset={8} open={open ? false : undefined}>
					<DropdownMenuTrigger asChild>{triggerButton}</DropdownMenuTrigger>
				</Tooltip>
			) : (
				<DropdownMenuTrigger asChild>{triggerButton}</DropdownMenuTrigger>
			)}
			<DropdownMenuContent side={compact ? "right" : "top"} align={compact ? "end" : "start"} sideOffset={6} aria-label={t("nav.settings")} className="inno-sidebar-user-menu z-[100] w-[min(244px,calc(100vw-16px))] p-1.5 max-[580px]:w-[min(196px,calc(100vw-16px))]">
				<div className="inno-sidebar-user-menu-header flex items-center gap-2.5 px-2 pt-1.5 pb-2">
					<span className="inno-sidebar-user-menu-avatar flex h-[34px] w-[34px] flex-none select-none items-center justify-center" aria-hidden="true">
						<BrandMark className="h-[26px] w-[31px]" />
					</span>
					<div className="inno-sidebar-user-menu-meta flex min-w-0 flex-1 flex-col gap-px">
						<span className="inno-sidebar-user-menu-name overflow-hidden text-ellipsis whitespace-nowrap text-inno-caption font-medium leading-[1.35] text-inno-text">Inno Agent</span>
						<span className="inno-sidebar-user-menu-version text-inno-micro leading-[1.3] text-inno-text-subtle">v{packageJson.version}</span>
					</div>
				</div>
				<DropdownMenuSeparator />
				<DelayedDropdownMenuSub rootOpen={open}>
					{({ onPointerEnter, onPointerLeave, onKeyDown }) => (
						<>
							<DropdownMenuSubItem
								icon={<Palette size={15} />}
								label={t("nav.preferences")}
								className="inno-sidebar-user-menu-option min-h-9 px-2.5 py-1.5 text-inno-caption font-normal [&_.inno-ui-menu-item-icon]:text-inno-text"
								onPointerEnter={onPointerEnter}
								onPointerLeave={onPointerLeave}
								onKeyDown={onKeyDown}
							/>
							<DropdownMenuSubContent
								className="inno-sidebar-user-submenu w-[min(228px,var(--radix-dropdown-menu-content-available-width,calc(100vw-16px)))] max-w-[var(--radix-dropdown-menu-content-available-width,calc(100vw-16px))] p-1.5 max-[580px]:w-[min(204px,var(--radix-dropdown-menu-content-available-width,calc(100vw-16px)))]"
								style={{ zIndex: 101 }}
								sideOffset={isNarrowViewport ? 4 : 8}
								alignOffset={-4}
							>
								{preferenceSections.map((section) => (
									<DelayedDropdownMenuSub key={section.id} rootOpen={open}>
										{(subHandlers) => (
											<>
												<DropdownMenuSubItem
													icon={section.icon}
													label={section.label}
													value={section.value}
													className="inno-sidebar-user-menu-option min-h-9 px-2.5 py-1.5 text-inno-caption font-normal [&_.inno-ui-menu-item-icon]:text-inno-text"
													onPointerEnter={subHandlers.onPointerEnter}
													onPointerLeave={subHandlers.onPointerLeave}
													onKeyDown={subHandlers.onKeyDown}
												/>
												<DropdownMenuSubContent
													className="inno-sidebar-user-sub-options min-w-[156px] max-w-[var(--radix-dropdown-menu-content-available-width,calc(100vw-16px))] p-1.5 shadow-[var(--inno-shadow-medium,var(--inno-shadow-soft))]"
													style={{ zIndex: 102 }}
													sideOffset={isNarrowViewport ? 4 : 8}
													alignOffset={-4}
												>
													<DropdownMenuRadioGroup value={section.radioValue} onValueChange={section.onValueChange}>
														{section.options.map((opt) => (
															<DropdownMenuOptionItem
																key={opt.value}
																value={opt.value}
																icon={opt.icon}
																disabled={opt.disabled}
																label={opt.label}
																className="inno-sidebar-user-menu-option min-h-9 px-2.5 py-1.5 text-inno-caption font-normal [&_.inno-ui-menu-item-icon]:text-inno-text"
																onSelect={(event) => event.preventDefault()}
															/>
														))}
													</DropdownMenuRadioGroup>
												</DropdownMenuSubContent>
											</>
										)}
									</DelayedDropdownMenuSub>
								))}
							</DropdownMenuSubContent>
						</>
					)}
				</DelayedDropdownMenuSub>
				<DropdownMenuActionItem
					icon={<SettingsIcon size={15} />}
					label={t("nav.settings")}
					className="inno-sidebar-user-menu-option min-h-9 px-2.5 py-1.5 text-inno-caption font-normal [&_.inno-ui-menu-item-icon]:text-inno-text"
					onSelect={() => useAppStore.getState().openSettings("general")}
				/>
				<DropdownMenuSeparator />
				<DropdownMenuActionItem
					icon={<ArrowUpCircle size={15} />}
					label={t("nav.checkUpdates")}
					disabled={isCheckingUpdate}
					className="inno-sidebar-user-menu-option min-h-9 px-2.5 py-1.5 text-inno-caption font-normal [&_.inno-ui-menu-item-icon]:text-inno-text"
					onSelect={() => void handleCheckUpdates()}
				/>
				<DropdownMenuActionItem
					icon={<Info size={15} />}
					label={t("nav.about")}
					className="inno-sidebar-user-menu-option min-h-9 px-2.5 py-1.5 text-inno-caption font-normal [&_.inno-ui-menu-item-icon]:text-inno-text"
					onSelect={() => useAppStore.getState().openSettings("about")}
				/>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
