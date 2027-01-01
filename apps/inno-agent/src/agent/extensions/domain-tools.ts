/**
 * Inno domain tools, slash commands, and turn-end L3 indexing registration.
 *
 * Extracted from `inno-extension.ts` so domain tool wiring (capabilities,
 * document/OCR/Tavily/Office/Practice) and slash commands are decoupled from
 * third-party plugin loading and workspace prompt assembly.
 */
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { isSmartCompactEnabled } from "../../config.js";
import type { AgentCapabilityBundle } from "../capabilities.js";
import type { ConfigHolder } from "../config-holder.js";
import { createDocumentTools } from "../document-tools.js";
import { createGenerativeUiTools } from "../generative-ui-tools.js";
import { createOcrTools } from "../ocr-tools.js";
import { createOfficeTools, type UnoCaller } from "../office-tools.js";
import { createPracticeTools } from "../practice-tools.js";
import { isSmartCompactLoaded } from "../smart-compact-extension.js";
import { createTavilyTools } from "../tavily-tools.js";
import {
	COMPACT_NOW_COMMAND,
	COMPACT_NOW_SLASH_COMMAND,
	INNO_SLASH_COMMANDS,
} from "../../shared/inno-slash-commands.js";
import { logger } from "../../logger.js";
import type { RuntimePaths } from "../../runtime.js";
import {
	resolveActiveWorkspaceDirAsync,
	resolveAllowedReadDirs,
	type WorkspaceContextDeps,
} from "./workspace-context.js";

export interface DomainToolsOptions {
	extraTools?: ToolDefinition[];
	unoCaller?: UnoCaller;
	/** In worker-pool mode, Master owns L3 indexing after `turn:done` to avoid SQLITE_BUSY. */
	disableL3TurnIndexing?: boolean;
}

export function registerDomainTools(
	pi: ExtensionAPI,
	configHolder: ConfigHolder,
	paths: RuntimePaths,
	capabilities: AgentCapabilityBundle,
	deps?: WorkspaceContextDeps & DomainToolsOptions,
): void {
	for (const tool of capabilities.tools) {
		pi.registerTool(tool);
	}
	// In worker-pool mode, Master owns startup L2/L3 index backfill so newly
	// spawned workers never contend on SQLite WAL writes during boot.
	if (!deps?.disableL3TurnIndexing) {
		capabilities.onBoot?.();
	}

	for (const command of INNO_SLASH_COMMANDS) {
		pi.registerCommand(command.name, {
			description: command.description,
			handler: async (args) => {
				pi.sendUserMessage(command.buildMessage(args.trim()));
			},
		});
	}
	pi.registerCommand(COMPACT_NOW_COMMAND, {
		description: "立即压缩当前会话上下文；优先使用 Smart Compact Fast，未加载时使用 Pi 原生压缩",
		handler: async (args, ctx) => {
			if (args.trim()) {
				if (ctx.hasUI) ctx.ui.notify(`用法: ${COMPACT_NOW_SLASH_COMMAND}`, "warning");
				return;
			}
			if (isSmartCompactEnabled(configHolder.current) && isSmartCompactLoaded()) {
				pi.sendUserMessage("/smart-compact fast", { expandPromptTemplates: true });
				return;
			}
			ctx.compact();
		},
	});

	for (const tool of deps?.extraTools ?? []) {
		pi.registerTool(tool);
	}

	const getAllowedReadDirs = () => resolveAllowedReadDirs(paths, deps);
	for (const tool of createDocumentTools(getAllowedReadDirs)) {
		pi.registerTool(tool);
	}
	for (const tool of createOcrTools(configHolder, getAllowedReadDirs)) {
		pi.registerTool(tool);
	}
	for (const tool of createTavilyTools(configHolder)) {
		pi.registerTool(tool);
	}
	for (const tool of createGenerativeUiTools(configHolder)) {
		pi.registerTool(tool);
	}

	if (configHolder.current.plugins?.officeEngine?.enabled !== false) {
		const officeTools = createOfficeTools(() => resolveActiveWorkspaceDirAsync(paths, deps), deps?.unoCaller);
		for (const tool of officeTools) {
			pi.registerTool(tool);
		}
	}

	if ((deps?.workspaceRegistry && deps.getCurrentSessionId) || deps?.getTurnWorkspaceSnapshot) {
		const practiceTools = createPracticeTools({
			registry: deps?.workspaceRegistry,
			getCurrentSessionId: deps?.getCurrentSessionId,
			dangerousPathsGuarded: true,
			resolveActiveWorkspace: deps?.getTurnWorkspaceSnapshot
				? () => {
					const snap = deps.getTurnWorkspaceSnapshot?.();
					return snap ? { workspaceId: snap.workspaceId, workspaceRoot: snap.workspaceDir } : null;
				}
				: undefined,
		});
		for (const tool of practiceTools) {
			pi.registerTool(tool);
		}
	}

	if (!deps?.disableL3TurnIndexing) {
		pi.on("turn_end", async (_event, ctx) => {
			try {
				const sessionFile = ctx.sessionManager.getSessionFile?.();
				const sessionId = sessionFile ? sessionFile.split(/[\\/]/).pop() ?? "" : "";
				if (sessionId && capabilities.onAgentEnd) await capabilities.onAgentEnd(sessionId);
			} catch (err) {
				logger.warn({ err }, "L3 turn_end indexing failed (non-fatal)");
			}
		});
	}
}
