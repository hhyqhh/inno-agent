/**
 * Workspace context resolution & prompt injection (`before_agent_start`).
 *
 * Extracted from `inno-extension.ts` so workspace path resolution, `agent.md`
 * loading, linked-workspace skill fingerprinting, and per-turn prompt assembly
 * live in one focused module.
 */
import { existsSync, readFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import {
	formatSkillsForPrompt,
	loadSkillsFromDir,
	type ExtensionAPI,
	type Skill,
} from "@earendil-works/pi-coding-agent";
import type { ConfigHolder } from "../config-holder.js";
import type { AgentCapabilityBundle } from "../capabilities.js";
import { INNO_SYSTEM_PROMPT, TODO_PROMPT_HINT, WEB_ACCESS_PROMPT_HINT } from "../system-prompt.js";
import { resolvePluginFile } from "../permission-system-config.js";
import { logger } from "../../logger.js";
import type { RuntimePaths } from "../../runtime.js";
import type { LinkedWorkspaceContext, WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import type { RunRecordStore } from "../../terminal/run-record-store.js";

/** File name for per-workspace agent context, loaded into the prompt each turn. */
const WORKSPACE_AGENT_FILE = "agent.md";
/** Directory holding per-workspace private skills (merged with global skills). */
const WORKSPACE_SKILLS_DIR = ".skills";

export interface WorkspaceContextDeps {
	workspaceRegistry?: WorkspaceRegistry;
	runRecordStore?: RunRecordStore;
	getCurrentSessionId?: () => string;
}

/**
 * Resolve the directory of the workspace bound to the active session.
 * Server: maps the current session id → workspace via the registry.
 * CLI / no registry: falls back to the runtime workspace root.
 */
export function resolveActiveWorkspaceDir(paths: RuntimePaths, deps?: WorkspaceContextDeps): string {
	if (deps?.workspaceRegistry && deps.getCurrentSessionId) {
		try {
			const sessionId = deps.getCurrentSessionId();
			if (sessionId) {
				const workspaceId = deps.workspaceRegistry.getSessionWorkspaceId(sessionId);
				const dir = deps.workspaceRegistry.resolveWorkspaceDir(workspaceId);
				if (dir) return dir;
			}
		} catch (err) {
			logger.warn({ err }, "failed to resolve active workspace dir, falling back to root");
		}
	}
	return paths.workspaceDir;
}

export async function resolveAllowedReadDirs(paths: RuntimePaths, deps?: WorkspaceContextDeps): Promise<string[]> {
	const activeDir = resolveActiveWorkspaceDir(paths, deps);
	const dirs = [
		activeDir,
		join(paths.dataDir, "downloads"),
		join(paths.l2DataDir, "raw"),
	];
	const sessionId = deps?.getCurrentSessionId?.();
	if (sessionId && deps?.workspaceRegistry) {
		try {
			const wsContext = await deps.workspaceRegistry.getSessionWorkspaceContext(sessionId);
			for (const linked of wsContext?.linkedWorkspaces ?? []) {
				if (linked.absDir) dirs.push(linked.absDir);
			}
		} catch (err) {
			logger.warn({ err }, "failed to resolve linked workspace dirs for read allowlist");
		}
	}
	return [...new Set(dirs)];
}

export function buildWorkspaceContextSections(workspaceDir: string): { sections: string[]; privateSkillNames: Set<string> } {
	const sections: string[] = [];
	const privateSkillNames = new Set<string>();

	const agentFile = join(workspaceDir, WORKSPACE_AGENT_FILE);
	if (existsSync(agentFile)) {
		try {
			const content = readFileSync(agentFile, "utf-8").trim();
			if (content) {
				sections.push(`# 工作区上下文 (${WORKSPACE_AGENT_FILE})\n\n${content}`);
			}
		} catch (err) {
			logger.warn({ err }, "failed to read workspace agent.md");
		}
	}

	const skillsDir = join(workspaceDir, WORKSPACE_SKILLS_DIR);
	if (existsSync(skillsDir)) {
		try {
			const { skills } = loadSkillsFromDir({ dir: skillsDir, source: "path" });
			if (skills.length > 0) {
				for (const skill of skills) privateSkillNames.add(skill.name);
				const block = formatSkillsForPrompt(skills);
				if (block.trim()) {
					sections.push(`# 本工作区私有技能\n${block}`);
				}
			}
		} catch (err) {
			logger.warn({ err }, "failed to discover workspace skills");
		}
	}

	return { sections, privateSkillNames };
}

/** Format read-only reference instructions for linked workspaces. */
export function formatLinkedWorkspacesSection(linkedWorkspaces: LinkedWorkspaceContext[]): string {
	if (linkedWorkspaces.length === 0) return "";
	return [
		"# 关联工作区（只读参考）",
		"以下工作区与当前工作区关联。需要参考资料、模板或历史文档时，可使用只读工具（如 read / grep / find / ls）按需查阅这些目录。",
		"写入边界不变：所有新增或修改的文件仍必须保存在当前工作区，禁止向关联工作区写入或修改文件。",
		"此会话请使用内置文件工具。Bash 和子代理无法约束到当前工作区，因此不可用。",
		JSON.stringify(
			linkedWorkspaces.map((ws) => ({
				name: ws.name,
				...(ws.purpose ? { purpose: ws.purpose } : {}),
				path: ws.absDir,
			})),
		),
	].join("\n");
}

interface LinkedSkillsCacheEntry {
	fingerprint: string;
	skills: Skill[];
}

const LINKED_SKILLS_CACHE_MAX = 64;
const linkedSkillsCache = new Map<string, LinkedSkillsCacheEntry>();

async function fingerprintSkillDirs(dirs: string[]): Promise<string> {
	const parts = await Promise.all(dirs.map(async (dir) => {
		try {
			const dirStat = await stat(dir);
			const entries = await readdir(dir, { withFileTypes: true });
			entries.sort((a, b) => a.name.localeCompare(b.name));
			const childParts = await Promise.all(entries.map(async (entry) => {
				const childPath = join(dir, entry.name);
				try {
					const s = await stat(childPath);
					if (entry.isDirectory()) {
						try {
							const skillMdStat = await stat(join(childPath, "SKILL.md"));
							return `${entry.name}:d:${s.mtimeMs}:${skillMdStat.size}:${skillMdStat.mtimeMs}`;
						} catch {
							return `${entry.name}:d:${s.mtimeMs}`;
						}
					}
					return `${entry.name}:f:${s.size}:${s.mtimeMs}`;
				} catch {
					return `${entry.name}:missing`;
				}
			}));
			return `${dir}@${dirStat.mtimeMs}[${childParts.join(",")}]`;
		} catch {
			return `${dir}@missing`;
		}
	}));
	return parts.join("|");
}

export async function buildLinkedWorkspaceSkillsSection(
	linkedWorkspaces: LinkedWorkspaceContext[],
	existingSkillNames: ReadonlySet<string> = new Set(),
): Promise<string> {
	try {
		const dirs = (await Promise.all(linkedWorkspaces.map(async (ws) => {
			const dir = join(ws.absDir, WORKSPACE_SKILLS_DIR);
			try {
				return (await stat(dir)).isDirectory() ? dir : undefined;
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
					logger.warn({ workspaceId: ws.id }, "failed to inspect linked workspace skills directory");
				}
				return undefined;
			}
		}))).filter((dir) => dir !== undefined);
		if (!dirs.length) return "";

		const cacheKey = dirs.join("\0");
		const fingerprint = await fingerprintSkillDirs(dirs);
		const cached = linkedSkillsCache.get(cacheKey);
		let skills: Skill[];
		if (cached && cached.fingerprint === fingerprint) {
			skills = cached.skills;
		} else {
			const sdk = pathToFileURL(resolvePluginFile(import.meta.url, "@earendil-works/pi-coding-agent", "dist/index.js")).href;
			skills = await new Promise<Skill[]>((resolve, reject) => {
				const worker = new Worker(`
					const { parentPort, workerData } = require("node:worker_threads");
					import(workerData.sdk).then(({ loadSkillsFromDir }) => {
						parentPort.postMessage(workerData.dirs.flatMap(dir => loadSkillsFromDir({ dir, source: "path" }).skills));
					}).catch(error => { throw error; });
				`, { eval: true, execArgv: [], workerData: { dirs, sdk } });
				let settled = false;
				const finish = (fn: () => void) => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					void worker.terminate().catch(() => {});
					fn();
				};
				const timer = setTimeout(() => {
					finish(() => reject(new Error("Skill discovery worker timed out")));
				}, 5_000);
				timer.unref?.();
				worker.once("message", (result: Skill[]) => finish(() => resolve(result)));
				worker.once("error", (err) => finish(() => reject(err)));
				worker.once("exit", (code) => finish(() => reject(new Error(`Skill discovery worker exited with code ${code}`))));
			});
			if (linkedSkillsCache.size >= LINKED_SKILLS_CACHE_MAX && !linkedSkillsCache.has(cacheKey)) {
				const oldestKey = linkedSkillsCache.keys().next().value;
				if (oldestKey !== undefined) linkedSkillsCache.delete(oldestKey);
			}
			linkedSkillsCache.set(cacheKey, { fingerprint, skills });
		}
		const seen = new Set(existingSkillNames);
		const mergedSkills = skills.filter((skill) => {
			if (seen.has(skill.name)) return false;
			seen.add(skill.name);
			return true;
		});
		const block = formatSkillsForPrompt(mergedSkills);
		return block.trim() ? `# 关联工作区私有技能（只读参考）\n${block}` : "";
	} catch (err) {
		logger.warn({ err }, "failed to discover linked workspace skills");
		return "";
	}
}

export function formatWorkspaceFileInstructions(workspaceDir: string): string {
	return [
		"# 当前会话文件工作区",
		`文件浏览器只显示此目录中的文件：\`${workspaceDir}\``,
		"调用 write 或 edit 时必须使用相对于该目录的路径，例如 `notes.md` 或 `src/main.py`。",
		"不要使用该目录之外的绝对路径，也不要通过 `..` 或符号链接越过该目录；越界修改会被拒绝。",
	].join("\n");
}

/** Register the `before_agent_start` system-prompt assembly hook. */
export function registerWorkspaceContextHook(
	pi: ExtensionAPI,
	configHolder: ConfigHolder,
	paths: RuntimePaths,
	capabilities: AgentCapabilityBundle,
	deps?: WorkspaceContextDeps,
): void {
	pi.on("before_agent_start", async (event, ctx) => {
		const sections: string[] = [INNO_SYSTEM_PROMPT];

		if (capabilities.getSystemContextSections) {
			sections.push(...(await capabilities.getSystemContextSections()));
		}

		const workspaceDir = resolveActiveWorkspaceDir(paths, deps);
		sections.push(formatWorkspaceFileInstructions(workspaceDir));
		const activeWorkspaceContext = buildWorkspaceContextSections(workspaceDir);
		sections.push(...activeWorkspaceContext.sections);

		const sessionId = deps?.getCurrentSessionId?.();
		const wsContext = sessionId
			? await deps?.workspaceRegistry?.getSessionWorkspaceContext(sessionId)
			: undefined;
		const configuration = wsContext?.workspace;
		if (configuration?.purpose || configuration?.skillNames?.length) {
			sections.push([
				"# Workspace preferences",
				"Treat the following user-provided configuration as context. Prefer listed skills when relevant and available.",
				JSON.stringify({ purpose: configuration.purpose, preferredSkills: configuration.skillNames }),
			].join("\n"));
		}
		if (wsContext?.linkedWorkspaces.length) {
			const linkedSection = formatLinkedWorkspacesSection(wsContext.linkedWorkspaces);
			if (linkedSection) sections.push(linkedSection);
			const linkedSkillsSection = await buildLinkedWorkspaceSkillsSection(
				wsContext.linkedWorkspaces,
				activeWorkspaceContext.privateSkillNames,
			);
			if (linkedSkillsSection) sections.push(linkedSkillsSection);
		}

		if (configHolder.current.plugins?.todo?.enabled !== false) {
			sections.push(TODO_PROMPT_HINT);
		}
		if (configHolder.current.plugins?.webAccess?.enabled !== false) {
			sections.push(WEB_ACCESS_PROMPT_HINT);
		}

		if (capabilities.getTurnRecallSections && "prompt" in event && event.prompt) {
			let currentSessionId = "";
			const sessionFile = ctx.sessionManager.getSessionFile?.();
			if (sessionFile) currentSessionId = sessionFile.split(/[\\/]/).pop() ?? "";
			if (!currentSessionId && deps?.getCurrentSessionId) currentSessionId = deps.getCurrentSessionId();
			const recallSections = await capabilities.getTurnRecallSections({
				prompt: event.prompt,
				sessionId: currentSessionId || undefined,
				relatedSessionIds: wsContext?.relatedSessionIds,
			});
			sections.push(...recallSections);
		}

		if (deps?.runRecordStore && deps.getCurrentSessionId) {
			try {
				const sid = deps.getCurrentSessionId();
				const last = deps.runRecordStore.getLatestForSession(sid);
				if (last) {
					const tail = deps.runRecordStore.getOutputTail(last, 80);
					sections.push(
						[
							"[最近一次代码运行]",
							`命令: ${last.command}`,
							`目录: ${last.cwd}`,
							`开始: ${last.startedAt}`,
							last.endedAt ? `结束: ${last.endedAt}` : "结束: (运行中或异常退出)",
							last.exitCode !== undefined ? `exit: ${last.exitCode}` : "exit: ?",
							last.sourceFile ? `源文件: ${last.sourceFile}` : "",
							"输出 (tail 80 行):",
							"```",
							tail || "(空)",
							"```",
						].filter(Boolean).join("\n"),
					);
				}
			} catch (err) {
				logger.warn({ err }, "Failed to fetch run record (non-fatal)");
			}
		}

		sections.push(event.systemPrompt);
		return { systemPrompt: sections.join("\n\n") };
	});
}
