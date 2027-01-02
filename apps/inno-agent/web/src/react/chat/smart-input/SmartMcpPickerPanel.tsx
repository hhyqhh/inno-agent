import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Plug, Settings } from "lucide-react";
import type { TFunction } from "i18next";
import type { ComposerMcpItem } from "../composer-action-menu-utils.js";
import { Button, IconButton, MenuOption, PopoverSurface } from "../../ui/index.js";

export function formatMcpServerStatus(server: ComposerMcpItem, t: TFunction): string {
	const parts: string[] = [];
	switch (server.status) {
		case "connected":
			parts.push(t("chat.actionMenu.mcpStatusConnected", "已连接"));
			break;
		case "cached":
			parts.push(t("chat.actionMenu.mcpStatusCached", "已缓存"));
			break;
		case "needs-auth":
			parts.push(t("chat.actionMenu.mcpStatusNeedsAuth", "需要授权"));
			break;
		case "failed":
			parts.push(t("chat.actionMenu.mcpStatusFailed", "连接失败"));
			break;
		default:
			parts.push(t("chat.actionMenu.mcpStatusLazy", "按需连接"));
			break;
	}
	if (typeof server.toolCount === "number" && server.toolCount > 0) {
		parts.push(t("chat.actionMenu.mcpToolCount", "{{count}} 个工具", { count: server.toolCount }));
	}
	return parts.join(" · ");
}

export interface SmartMcpPickerPanelProps {
	panelRef: RefObject<HTMLDivElement | null>;
	className: string;
	headClassName: string;
	titleClassName: string;
	iconBtnClassName: string;
	pickClassName: string;
	isSwitch: boolean;
	mcpServers: ComposerMcpItem[];
	mcpEnabled: boolean;
	mcpLoading: boolean;
	onMouseEnter: () => void;
	onMouseLeave: () => void;
	onSelectServer?: (serverName: string) => void;
	onOpenSettings?: () => void;
	onClose: () => void;
}

export function SmartMcpPickerPanel({
	panelRef,
	className,
	headClassName,
	titleClassName,
	iconBtnClassName,
	pickClassName,
	isSwitch,
	mcpServers,
	mcpEnabled,
	mcpLoading,
	onMouseEnter,
	onMouseLeave,
	onSelectServer,
	onOpenSettings,
	onClose,
}: SmartMcpPickerPanelProps) {
	const { t } = useTranslation();

	return (
		<PopoverSurface
			ref={panelRef}
			className={className}
			onMouseEnter={onMouseEnter}
			onMouseLeave={onMouseLeave}
		>
			<div className={headClassName}>
				<div className={titleClassName}>
					{t(isSwitch ? "chat.smartInput.switchMcpTitle" : "chat.smartInput.chooseMcpTitle", isSwitch ? "切换 MCP 服务" : "选择 MCP 服务")}
				</div>
				{onOpenSettings ? (
					<IconButton
						variant="ghost"
						size="compact"
						className={iconBtnClassName}
						title={t("chat.actionMenu.mcpManage", "管理 MCP 服务")}
						aria-label={t("chat.actionMenu.mcpManage", "管理 MCP 服务")}
						onClick={() => {
							onClose();
							onOpenSettings();
						}}
					>
						<Settings size={13} aria-hidden="true" />
					</IconButton>
				) : null}
			</div>
			{mcpLoading ? (
				<div className="inno-smart-panel-empty is-loading px-2.5 py-2 text-xs text-inno-text-muted">{t("chat.actionMenu.mcpLoading", "正在加载 MCP 服务…")}</div>
			) : mcpServers.length === 0 ? (
				<div className="space-y-1.5 px-1.5 py-1">
					<div className="inno-smart-panel-empty text-xs text-inno-text-subtle">
						{mcpEnabled
							? t("chat.actionMenu.mcpEmpty", "暂无已启用的 MCP 服务")
							: t("chat.actionMenu.mcpDisabled", "MCP 总开关未开启")}
					</div>
					{onOpenSettings ? (
						<Button
							type="button"
							variant="secondary"
							size="compact"
							onClick={() => {
								onClose();
								onOpenSettings();
							}}
						>
							<Settings size={12} aria-hidden="true" />
							{t("chat.actionMenu.mcpManage", "管理 MCP 服务")}
						</Button>
					) : null}
				</div>
			) : (
				<div className="inno-smart-panel-list inno-smart-mcp-list inno-stable-scroll grid max-h-[212px] gap-0.5 overflow-y-auto overscroll-contain">
					{mcpServers.map((server) => (
						<MenuOption
							key={server.name}
							className={pickClassName}
							onClick={() => {
								onSelectServer?.(server.name);
								onClose();
							}}
						>
							<Plug size={14} className="shrink-0 text-[var(--inno-smart-mcp-bc)]" aria-hidden="true" />
							<span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--inno-font-size-caption)] font-medium text-inno-text">{server.name}</span>
							<span className="shrink-0 whitespace-nowrap text-inno-micro text-inno-text-subtle">{formatMcpServerStatus(server, t)}</span>
						</MenuOption>
					))}
				</div>
			)}
		</PopoverSurface>
	);
}
