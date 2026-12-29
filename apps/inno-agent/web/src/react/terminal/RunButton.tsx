import { Play } from "lucide-react";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../../stores/app-store.js";
import { useTerminalStore } from "../../stores/terminal-store.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import { Tooltip } from "../ui/index.js";

function defaultCommand(relPath: string): string | null {
	const lower = relPath.toLowerCase();
	const quoted = /[\s'"]/.test(relPath) ? `"${relPath.replace(/"/g, '\\"')}"` : relPath;
	if (lower.endsWith(".py")) return `python ${quoted}`;
	if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) return `node ${quoted}`;
	if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return `npx tsx ${quoted}`;
	if (lower.endsWith(".sh") || lower.endsWith(".bash") || lower.endsWith(".zsh")) return `bash ${quoted}`;
	return null;
}

interface RunButtonProps {
	filePath: string;
	className?: string;
}

export function RunButton({ filePath, className }: RunButtonProps) {
	const { t } = useTranslation();
	const command = defaultCommand(filePath);
	const handleClick = useCallback(() => {
		if (!command) return;
		if (useAppStore.getState().workspaceMode !== "collapsed") {
			useTerminalStore.getState().runCommand(command, filePath, undefined, "docked");
			useWorkspaceStore.getState().setActiveSurface("terminal");
		} else {
			useTerminalStore.getState().setOpen(true);
			useTerminalStore.getState().runCommand(command, filePath, undefined, "drawer");
		}
	}, [command, filePath]);

	if (!command) return null;

	return (
		<Tooltip label={t("terminal.runCommandTooltip", "运行：{{command}}", { command })}>
			<button
				type="button"
				onClick={handleClick}
				className={
					className ??
					"flex h-7 items-center gap-1 rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3 text-xs font-medium text-[var(--inno-text)] transition-colors hover:border-[var(--inno-success-border)] hover:bg-[var(--inno-success-bg)] hover:text-[var(--inno-success)]"
				}
			>
				<Play size={12} />
				{t("terminal.run", "运行")}
			</button>
		</Tooltip>
	);
}
