import { Play } from "lucide-react";
import { useCallback } from "react";
import { appStore } from "../../stores/app-store.js";
import { terminalStore } from "../../stores/terminal-store.js";
import { workspaceStore } from "../../stores/workspace-store.js";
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
	const command = defaultCommand(filePath);
	const handleClick = useCallback(() => {
		if (!command) return;
		if (appStore.workspaceMode !== "collapsed") {
			terminalStore.runCommand(command, filePath, undefined, "docked");
			workspaceStore.setActiveSurface("terminal");
		} else {
			terminalStore.setOpen(true);
			terminalStore.runCommand(command, filePath, undefined, "drawer");
		}
	}, [command, filePath]);

	if (!command) return null;

	return (
		<Tooltip label={`Run: ${command}`}>
			<button
				type="button"
				onClick={handleClick}
				className={
					className ??
					"flex h-7 items-center gap-1 rounded-md border border-[var(--inno-border)] bg-[var(--inno-surface)] px-2 text-xs font-medium text-[var(--inno-text)] transition-colors hover:border-[var(--inno-success-border)] hover:bg-[var(--inno-success-bg)] hover:text-[var(--inno-success)]"
				}
			>
				<Play size={12} />
				Run
			</button>
		</Tooltip>
	);
}
