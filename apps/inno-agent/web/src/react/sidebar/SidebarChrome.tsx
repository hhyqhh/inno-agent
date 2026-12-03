import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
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
import { appStore } from "../../stores/app-store.js";
import { settingsStore } from "../../stores/settings-store.js";
import { themeStore } from "../../stores/theme-store.js";
import type { UiScale } from "../../types/settings.js";
import packageJson from "../../../package.json";
import { useStoreSnapshot } from "../hooks.js";
import {
	Button,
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
	morphNotice,
	upsertNotice,
} from "../ui/index.js";

export function NavItem({
	icon,
	label,
	active,
	onClick,
}: {
	icon: ReactNode;
	label: string;
	active: boolean;
	onClick: () => void;
}) {
	return (
		<Button
			variant="ghost"
			size="sm"
			className="inno-sidebar-nav-button"
			aria-current={active ? "page" : undefined}
			onClick={onClick}
		>
			<span className="shrink-0 text-[var(--inno-text-muted)]">{icon}</span>
			<span className="min-w-0 truncate text-sm">{label}</span>
		</Button>
	);
}

export function SidebarUserMenu({ compact = false }: { compact?: boolean }) {
	const { t, i18n } = useTranslation();
	const [open, setOpen] = useState(false);
	const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
	const theme = useStoreSnapshot(themeStore, () => themeStore.preference);
	const uiState = useStoreSnapshot(settingsStore, () => ({
		uiScale: settingsStore.settings?.ui?.uiScale ?? "comfortable",
		isSavingUiScale: settingsStore.isSavingUiScale,
		skipUpdateCheck: settingsStore.settings?.ui?.skipUpdateCheck === true,
	}));

	const currentLanguage = i18n.language === "en" ? "en" : "zh-CN";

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
			const desktop = typeof window !== "undefined" ? window.innoDesktop : undefined;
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
				appStore.openSettings("about");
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
				appStore.openSettings("about");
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

	return (
		<DropdownMenu open={open} onOpenChange={setOpen}>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					className={`inno-sidebar-user-trigger${compact ? " inno-sidebar-user-trigger--compact" : ""}${open ? " is-open" : ""}`}
					aria-label={compact ? t("nav.settings") : undefined}
				>
					<span className="flex h-7 w-7 shrink-0 select-none items-center justify-center rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface)] text-[length:var(--inno-font-size-2xs)] font-semibold text-[var(--inno-text)]">IA</span>
					{!compact ? <>
						<span className="min-w-0 flex-1 truncate text-[length:var(--inno-font-size-caption)] font-medium text-[var(--inno-text)]">Inno Agent</span>
						<SettingsIcon size={14} className="shrink-0 text-[var(--inno-text-subtle)]" />
					</> : null}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent side={compact ? "right" : "top"} align={compact ? "end" : "start"} sideOffset={6} aria-label={t("nav.settings")} className="inno-sidebar-user-menu">
				<div className="inno-sidebar-user-menu-header">
					<span className="inno-sidebar-user-menu-avatar" aria-hidden="true">IA</span>
					<div className="inno-sidebar-user-menu-meta">
						<span className="inno-sidebar-user-menu-name">Inno Agent</span>
						<span className="inno-sidebar-user-menu-version">v{packageJson.version}</span>
					</div>
				</div>
				<DropdownMenuSeparator />
				<DropdownMenuSub>
					<DropdownMenuSubItem
						icon={<Palette size={15} />}
						label={t("nav.preferences")}
						className="inno-sidebar-user-menu-option"
					/>
					<DropdownMenuSubContent className="inno-sidebar-user-submenu" sideOffset={8} alignOffset={-4}>
						<DropdownMenuSub>
							<DropdownMenuSubItem
								icon={<Globe size={15} />}
								label={t("nav.language")}
								value={t(`settings.languageOptions.${currentLanguage}`)}
								className="inno-sidebar-user-menu-option"
							/>
							<DropdownMenuSubContent className="inno-sidebar-user-sub-options" sideOffset={8} alignOffset={-4}>
								<DropdownMenuRadioGroup value={currentLanguage} onValueChange={(value) => setLocale(value as "zh-CN" | "en")}>
									{(["zh-CN", "en"] as const).map((lng) => (
										<DropdownMenuOptionItem
											key={lng}
											value={lng}
											label={t(`settings.languageOptions.${lng}`)}
											className="inno-sidebar-user-menu-option"
											onSelect={(event) => event.preventDefault()}
										/>
									))}
								</DropdownMenuRadioGroup>
							</DropdownMenuSubContent>
						</DropdownMenuSub>
						<DropdownMenuSub>
							<DropdownMenuSubItem
								icon={<Palette size={15} />}
								label={t("nav.theme")}
								value={t(`settings.themeOptions.${theme}`)}
								className="inno-sidebar-user-menu-option"
							/>
							<DropdownMenuSubContent className="inno-sidebar-user-sub-options" sideOffset={8} alignOffset={-4}>
								<DropdownMenuRadioGroup value={theme} onValueChange={(value) => void themeStore.save(value as "light" | "dark" | "system")}>
									{(["light", "dark", "system"] as const).map((id) => (
										<DropdownMenuOptionItem
											key={id}
											value={id}
											icon={id === "system" ? <Monitor size={14} /> : id === "light" ? <Sun size={14} /> : <Moon size={14} />}
											label={t(`settings.themeOptions.${id}`)}
											className="inno-sidebar-user-menu-option"
											onSelect={(event) => event.preventDefault()}
										/>
									))}
								</DropdownMenuRadioGroup>
							</DropdownMenuSubContent>
						</DropdownMenuSub>
						<DropdownMenuSub>
							<DropdownMenuSubItem
								icon={<Maximize2 size={15} />}
								label={t("settings.uiScale.title")}
								value={t(`settings.uiScale.options.${uiState.uiScale}`)}
								className="inno-sidebar-user-menu-option"
							/>
							<DropdownMenuSubContent className="inno-sidebar-user-sub-options" sideOffset={8} alignOffset={-4}>
								<DropdownMenuRadioGroup
									value={uiState.uiScale}
									onValueChange={(value) => {
										if (value !== "comfortable" && value !== "compact") return;
										void settingsStore.saveUiScale(value as UiScale).catch(() => undefined);
									}}
								>
									{(["comfortable", "compact"] as const).map((scale) => (
										<DropdownMenuOptionItem
											key={scale}
											value={scale}
											disabled={uiState.isSavingUiScale}
											label={t(`settings.uiScale.options.${scale}`)}
											className="inno-sidebar-user-menu-option"
											onSelect={(event) => event.preventDefault()}
										/>
									))}
								</DropdownMenuRadioGroup>
							</DropdownMenuSubContent>
						</DropdownMenuSub>
					</DropdownMenuSubContent>
				</DropdownMenuSub>
				<DropdownMenuActionItem
					icon={<SettingsIcon size={15} />}
					label={t("nav.settings")}
					className="inno-sidebar-user-menu-option"
					onSelect={() => appStore.openSettings("general")}
				/>
				<DropdownMenuSeparator />
				<DropdownMenuActionItem
					icon={<ArrowUpCircle size={15} />}
					label={t("nav.checkUpdates")}
					disabled={isCheckingUpdate}
					className="inno-sidebar-user-menu-option"
					onSelect={() => void handleCheckUpdates()}
				/>
				<DropdownMenuActionItem
					icon={<Info size={15} />}
					label={t("nav.about")}
					className="inno-sidebar-user-menu-option"
					onSelect={() => appStore.openSettings("about")}
				/>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
