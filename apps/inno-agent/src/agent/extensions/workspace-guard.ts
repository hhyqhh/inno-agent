/**
 * Tool-call boundary guards & centralized tool-error logging.
 *
 * Extracted from `inno-extension.ts` so workspace containment checks,
 * linked-workspace bash/subagent restrictions, and `open`/`xdg-open` launch
 * guards stay isolated and testable.
 */
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ConfigHolder } from "../config-holder.js";
import {
	permissionBridge as defaultPermissionBridge,
	type PermissionBridge,
} from "../permission-bridge.js";
import {
	checkWorkspaceMutationPath,
	classifyDangerousWorkspacePath,
} from "../workspace-path-guard.js";
import { isGuardedSubagentTool } from "../../shared/subagent-tools.js";
import { logger } from "../../logger.js";
import type { RuntimePaths } from "../../runtime.js";
import { findExistingAncestor, isWithin } from "../../utils/path-safety.js";
import { resolveActiveWorkspaceDirAsync, type WorkspaceContextDeps } from "./workspace-context.js";

export interface WorkspaceGuardDeps extends WorkspaceContextDeps {
	permissionBridge?: PermissionBridge;
}

/**
 * Detect whether a bash command tries to launch a file/URL via `open` (macOS)
 * or `xdg-open` (Linux). In browser-accessible deployments these execute on
 * the server host where the user can't see them; the web file panel already
 * auto-opens a preview when files are written.
 */
const OPEN_LAUNCH_CMD_RE = /(?:^|[;&|]|\s&&\s)\s*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:xdg-)?open\s+\S/;

function isOpenLaunchCommand(command: string): boolean {
	return OPEN_LAUNCH_CMD_RE.test(command);
}

type MutationTargetExtraction =
	| { kind: "none" }
	| { kind: "invalid"; reason: string }
	| { kind: "paths"; paths: string[] };

/**
 * Extract target workspace mutation paths for every built-in and custom tool
 * that writes files into the active workspace so none can bypass Git metadata
 * blocking or sensitive-path approval cards.
 */
function extractWorkspaceMutationTargets(
	toolName: string,
	input: Record<string, unknown> | undefined,
): MutationTargetExtraction {
	if (toolName === "write" || toolName === "edit") {
		if (typeof input?.path !== "string") {
			return { kind: "invalid", reason: "文件路径无效，请使用当前工作区内的相对路径。" };
		}
		return { kind: "paths", paths: [input.path] };
	}
	if (toolName === "create_practice_lab") {
		const files = input?.files;
		if (!Array.isArray(files) || files.length === 0) {
			return { kind: "invalid", reason: "create_practice_lab 缺少有效的文件列表。" };
		}
		const paths: string[] = [];
		for (const item of files) {
			if (!item || typeof item !== "object" || typeof (item as { path?: unknown }).path !== "string") {
				return { kind: "invalid", reason: "create_practice_lab 包含无效文件路径。" };
			}
			paths.push((item as { path: string }).path);
		}
		return { kind: "paths", paths };
	}
	if (toolName === "office_create_document") {
		if (typeof input?.path !== "string") return { kind: "none" };
		return { kind: "paths", paths: [input.path] };
	}
	if (toolName === "office_edit_document") {
		if (typeof input?.saveAs !== "string" || !input.saveAs.trim()) return { kind: "none" };
		return { kind: "paths", paths: [input.saveAs] };
	}
	if (toolName === "office_render_document") {
		if (input?.mode !== "export") return { kind: "none" };
		const outDir = typeof input?.outDir === "string" && input.outDir.trim() ? input.outDir : ".";
		return { kind: "paths", paths: [outDir] };
	}
	return { kind: "none" };
}

function intersectsConfigDir(configDir: string | undefined, workspaceDir: string, requestedPath: string, recursive: boolean): boolean {
	if (!configDir || !existsSync(configDir)) return false;
	const trimmed = requestedPath.trim();
	if (!trimmed || trimmed.includes("\0")) return false;
	try {
		let normalized = trimmed;
		if (normalized.startsWith("@")) normalized = normalized.slice(1);
		if (normalized === "~") normalized = homedir();
		else if (normalized.startsWith("~/") || (process.platform === "win32" && normalized.startsWith("~\\"))) {
			normalized = join(homedir(), normalized.slice(2));
		} else if (/^file:\/\//.test(normalized)) {
			normalized = fileURLToPath(normalized);
		}
		// Discovery tools authorize a root once, before walking its descendants.
		const intersects = (root: string, target: string) => isWithin(root, target) || (recursive && isWithin(target, root));
		const canonicalConfigDir = realpathSync(configDir);
		const resolvedTarget = resolve(workspaceDir, normalized);
		const existingAncestor = findExistingAncestor(resolvedTarget);
		if (!existingAncestor) return intersects(resolve(configDir), resolvedTarget);
		const canonicalAncestor = realpathSync(existingAncestor);
		const canonicalTarget = resolve(canonicalAncestor, relative(existingAncestor, resolvedTarget));
		return intersects(canonicalConfigDir, canonicalTarget) || intersects(resolve(configDir), resolvedTarget);
	} catch {
		return true;
	}
}

/** Register workspace mutation guards, `open` command guard, and tool-error logging. */
export function registerWorkspaceGuards(
	pi: ExtensionAPI,
	paths: RuntimePaths,
	deps?: WorkspaceGuardDeps,
	configHolder?: ConfigHolder,
): void {
	pi.on("tool_call", async (event) => {
		if (event.toolName === "bash" || isGuardedSubagentTool(event.toolName)) {
			const snapshot = deps?.getTurnWorkspaceSnapshot?.();
			if (snapshot) {
				if (!snapshot.hasLinkedWorkspaces) return undefined;
				return {
					block: true,
					reason: "当前工作区启用了只读关联，无法安全执行 Bash 或委派子代理。请用 read、grep、find、ls 查阅资料，用 write 或 edit 修改当前工作区文件。",
				};
			}
			// Fail closed in worker-pool mode when Master did not supply a workspace
			// snapshot so missing IPC metadata can never bypass read-only linked guards.
			if (deps?.requireWorkspaceGuard) {
				logger.warn({ toolName: event.toolName }, "blocked tool call: missing worker workspace snapshot");
				return { block: true, reason: "无法确认当前工作区的安全上下文，已阻止执行。" };
			}
			const sessionId = deps?.getCurrentSessionId?.();
			if (!sessionId || !deps?.workspaceRegistry) return undefined;
			try {
				const configuration = await deps.workspaceRegistry.getWorkspaceConfigurationForSession(sessionId);
				if (!configuration?.linkedWorkspaceIds?.length) return undefined;
			} catch {
				logger.warn("failed to check linked workspace permissions");
				return { block: true, reason: "无法确认当前工作区的只读关联配置，已阻止执行。" };
			}
			return {
				block: true,
				reason: "当前工作区启用了只读关联，无法安全执行 Bash 或委派子代理。请用 read、grep、find、ls 查阅资料，用 write 或 edit 修改当前工作区文件。",
			};
		}

		// Protect secret-bearing runtime configuration files (`config.json`,
		// `web-search.json`, `pi-literature-review/config.json`, `mcp-adapter.json`,
		// `auth.json`, `models.json`) under any custom `INNO_CONFIG_DIR` from direct and recursive reads.
		const recursive = event.toolName === "grep" || event.toolName === "find";
		if (recursive || event.toolName === "read" || event.toolName === "ls") {
			const path = typeof event.input?.path === "string" && event.input.path.trim() ? event.input.path : ".";
			const workspaceDir = deps?.getTurnWorkspaceSnapshot?.()?.workspaceDir
				?? (deps?.workspaceRegistry && deps?.getCurrentSessionId
					? await resolveActiveWorkspaceDirAsync(paths, deps)
					: paths.workspaceDir);
			if (intersectsConfigDir(paths.configDir, workspaceDir, path, recursive)) {
				logger.warn({ toolName: event.toolName }, "blocked access to runtime configDir");
				return {
					block: true,
					reason: "为保护 API 密钥与运行凭据安全，禁止直接读取 Inno 运行时配置目录中的文件。",
				};
			}
			return undefined;
		}

		// Require server-side user approval before `skill_generator_save` persists a
		// global or workspace skill; never trust the model's self-reported `confirmed`
		// boolean alone (mirrors `.skills/**` write approval above).
		if (event.toolName === "skill_generator_save") {
			const confirmed = event.input?.confirmed === true;
			if (!confirmed) return undefined;
			const scope = event.input?.scope === "workspace" ? "workspace" : "global";
			if (scope === "workspace" && deps?.requireWorkspaceGuard && !deps?.getTurnWorkspaceSnapshot?.()?.workspaceDir) {
				logger.warn({ toolName: event.toolName }, "blocked workspace skill save: missing worker workspace snapshot");
				return { block: true, reason: "无法确认当前工作区边界，已阻止保存工作区技能。" };
			}
			const rawName = typeof event.input?.name === "string" ? event.input.name.trim() : "unknown";
			const targetLabel = scope === "workspace" ? `.skills/${rawName}/SKILL.md` : `global:skills/${rawName}/SKILL.md`;
			const mode = configHolder?.current.plugins?.permissionSystem?.mode;
			if (mode !== "yolo") {
				const pBridge = deps?.permissionBridge ?? defaultPermissionBridge;
				const verdict = await pBridge.authorize({
					source: "tool_call",
					toolName: event.toolName,
					surface: "path",
					path: targetLabel,
					value: targetLabel,
					toolInputPreview: `skill_generator_save (${scope}) ${rawName}`,
				});
				if (verdict.kind !== "allow") {
					logger.warn({ toolName: event.toolName, scope, name: rawName }, "blocked skill_generator_save pending approval");
					return {
						block: true,
						reason: (verdict.kind === "deny" && verdict.reason)
							|| `保存技能 "${rawName}" (${scope}) 未获用户批准。`,
					};
				}
			}
			return undefined;
		}

		const targets = extractWorkspaceMutationTargets(event.toolName, event.input as Record<string, unknown> | undefined);
		if (targets.kind === "none") return undefined;

		if (deps?.requireWorkspaceGuard && !deps?.getTurnWorkspaceSnapshot?.()?.workspaceDir) {
			logger.warn({ toolName: event.toolName }, "blocked file mutation: missing worker workspace snapshot");
			return { block: true, reason: "无法确认当前工作区边界，已阻止写入。" };
		}

		if (targets.kind === "invalid") {
			return { block: true, reason: targets.reason };
		}

		const workspaceDir = deps?.getTurnWorkspaceSnapshot?.()?.workspaceDir
			?? (deps?.workspaceRegistry && deps?.getCurrentSessionId
				? await resolveActiveWorkspaceDirAsync(paths, deps)
				: paths.workspaceDir);
		const dangerousRelativePaths: Array<{ relativePath: string; reason?: string }> = [];

		for (const requestedPath of targets.paths) {
			const check = checkWorkspaceMutationPath(workspaceDir, requestedPath);
			if (!check.allowed) {
				logger.warn(
					{ toolName: event.toolName, reason: check.reason },
					"blocked unsafe file mutation",
				);
				return {
					block: true,
					// Git metadata (`.git`, `.gitmodules`, `.gitattributes`) is blocked outright rather
					// than routed to an approval card: repository config can execute commands on
					// `git status` / `git diff`, so a one-click allow is never safe (upstream #269).
					reason: check.reason === "git_metadata"
						? "为保护仓库安全，不允许修改 .git、.gitmodules 或 .gitattributes。Git 元数据可能触发命令执行，请让用户自行处理。"
						: `文件路径不在当前工作区内。当前工作区是 ${workspaceDir}，请改用相对路径后重试。`,
				};
			}

			// Sensitive workspace paths (e.g. .mcp.json, .pi/**, .git/**, .vscode/**,
			// .skills/**, agent.md) require an explicit user approval card unless the
			// user opted into YOLO mode (aligned with minimax-code fs-permission.ts).
			const relativePath = check.relativePath ?? "";
			const danger = classifyDangerousWorkspacePath(relativePath);
			if (danger.dangerous) {
				dangerousRelativePaths.push({ relativePath, reason: danger.reason });
			}
		}

		if (dangerousRelativePaths.length > 0) {
			const mode = configHolder?.current.plugins?.permissionSystem?.mode;
			if (mode !== "yolo") {
				const pBridge = deps?.permissionBridge ?? defaultPermissionBridge;
				for (const item of dangerousRelativePaths) {
					const verdict = await pBridge.authorize({
						source: "tool_call",
						toolName: event.toolName,
						surface: "path",
						path: item.relativePath,
						value: item.relativePath,
						toolInputPreview: `${event.toolName} ${item.relativePath} (${item.reason ?? "sensitive workspace path"})`,
					});
					if (verdict.kind !== "allow") {
						logger.warn(
							{ toolName: event.toolName, path: item.relativePath, dangerReason: item.reason },
							"blocked sensitive workspace file mutation pending approval",
						);
						return {
							block: true,
							reason: (verdict.kind === "deny" && verdict.reason)
								|| `修改工作区敏感路径 "${item.relativePath}" 未获用户批准。`,
						};
					}
				}
			}
		}

		return undefined;
	});

	pi.on("tool_call", async (event) => {
		if (event.toolName !== "bash") return undefined;
		const command = event.input?.command;
		if (typeof command !== "string" || !isOpenLaunchCommand(command)) return undefined;
		logger.warn({ toolName: "bash" }, "blocked open/xdg-open command in bash tool");
		return {
			block: true,
			reason: "不要使用 open/xdg-open 命令打开文件。文件生成后用户会在浏览器右侧的文件预览面板自动看到结果；如需引导用户查看，在回复里说明文件路径即可。",
		};
	});

	pi.on("tool_result", async (event) => {
		if (!event.isError) return;
		const text = Array.isArray(event.content)
			? event.content.map((c) => (c as { text?: string }).text ?? "").join(" ").slice(0, 500)
			: String(event.content ?? "").slice(0, 500);
		const inputKeys = event.input && typeof event.input === "object"
			? Object.keys(event.input as Record<string, unknown>)
			: undefined;
		logger.warn(
			{ toolName: event.toolName, toolCallId: event.toolCallId, inputKeys },
			"Tool call failed: %s — %s",
			event.toolName,
			text || "(no error text)",
		);
	});
}
