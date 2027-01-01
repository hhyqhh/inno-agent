/**
 * Workspace context resolution & prompt injection (`before_agent_start`).
 *
 * Extracted from `inno-extension.ts` so workspace path resolution, `agent.md`
 * loading, linked-workspace skill fingerprinting, and per-turn prompt assembly
 * live in one focused module.
 */
import { readdir, readFile, stat } from "node:fs/promises";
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
import {
	INNO_SYSTEM_PROMPT,
	L1_PROMPT_HINT,
	L2_PROMPT_HINT,
	L3_PROMPT_HINT,
	OFFICE_PROMPT_HINT,
	TODO_PROMPT_HINT,
	WEB_ACCESS_PROMPT_HINT,
} from "../system-prompt.js";
import { fingerprintAssembly } from "../assembly-fingerprint.js";
import { isGenerativeUiEnabled } from "../../config.js";
import { GENERATIVE_UI_SHORT_HINT } from "../generative-ui-prompt.js";
import { GENERATIVE_UI_TOOL_NAMES } from "../generative-ui-tools.js";
import { resolvePluginFile } from "../permission-system-config.js";
import { logger } from "../../logger.js";
import type { RuntimePaths } from "../../runtime.js";
import type { LinkedWorkspaceContext, WorkspaceRegistry, WorkspaceSkillScope } from "../../workspace/workspace-registry.js";
import type { RunRecordStore } from "../../terminal/run-record-store.js";
import type { TurnWorkspaceSnapshot } from "../worker-protocol.js";

/** File name for per-workspace agent context, loaded into the prompt each turn. */
const WORKSPACE_AGENT_FILE = "agent.md";
/** Directory holding per-workspace private skills (merged with global skills). */
const WORKSPACE_SKILLS_DIR = ".skills";
/** Custom message type for per-turn volatile context appended after the user message. */
export const INNO_TURN_CONTEXT_CUSTOM_TYPE = "inno:turn-context";

export interface WorkspaceContextDeps {
	workspaceRegistry?: WorkspaceRegistry;
	runRecordStore?: RunRecordStore;
	getCurrentSessionId?: () => string;
	/** Per-turn immutable workspace snapshot supplied by Master in worker-pool mode. */
	getTurnWorkspaceSnapshot?: () => TurnWorkspaceSnapshot | null;
	/** Fail closed in workspace guards when active workspace context cannot be verified (worker-pool mode). */
	requireWorkspaceGuard?: boolean;
}

/**
 * Resolve the directory of the workspace bound to the active session.
 * Worker: uses the per-turn Master-supplied workspace snapshot.
 * Server: maps the current session id → workspace via the registry.
 * CLI / no registry: falls back to the runtime workspace root.
 */
export async function resolveActiveWorkspaceDirAsync(paths: RuntimePaths, deps?: WorkspaceContextDeps): Promise<string> {
	const snapshotDir = deps?.getTurnWorkspaceSnapshot?.()?.workspaceDir;
	if (snapshotDir) return snapshotDir;
	if (deps?.workspaceRegistry && deps.getCurrentSessionId) {
		try {
			const sessionId = deps.getCurrentSessionId();
			if (sessionId) {
				const workspaceId = await deps.workspaceRegistry.getSessionWorkspaceIdAsync(sessionId);
				const dir = await deps.workspaceRegistry.resolveWorkspaceDirByIdAsync(workspaceId);
				if (dir) return dir;
			}
		} catch (err) {
			logger.warn({ err }, "failed to resolve active workspace dir, falling back to root");
		}
	}
	return paths.workspaceDir;
}

export async function resolveAllowedReadDirs(paths: RuntimePaths, deps?: WorkspaceContextDeps): Promise<string[]> {
	const activeDir = await resolveActiveWorkspaceDirAsync(paths, deps);
	const dirs = [
		activeDir,
		join(paths.dataDir, "downloads"),
		join(paths.l2DataDir, "raw"),
	];
	const snapshot = deps?.getTurnWorkspaceSnapshot?.();
	if (snapshot) {
		for (const linked of snapshot.linkedWorkspaces) {
			if (linked.absDir) dirs.push(linked.absDir);
		}
		return [...new Set(dirs)];
	}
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

interface AgentMdCacheEntry {
	stamp: string;
	content: string;
}

const AGENT_MD_CACHE_MAX = 64;
const agentMdCache = new Map<string, AgentMdCacheEntry>();

async function readWorkspaceAgentMdAsync(workspaceDir: string): Promise<string | null> {
	const agentFile = join(workspaceDir, WORKSPACE_AGENT_FILE);
	try {
		const info = await stat(agentFile);
		if (!info.isFile()) return null;
		const stamp = `${info.size}:${info.mtimeMs}`;
		const cached = agentMdCache.get(agentFile);
		if (cached && cached.stamp === stamp) {
			return cached.content || null;
		}
		const content = (await readFile(agentFile, "utf-8")).trim();
		if (agentMdCache.size >= AGENT_MD_CACHE_MAX && !agentMdCache.has(agentFile)) {
			const oldestKey = agentMdCache.keys().next().value;
			if (oldestKey !== undefined) agentMdCache.delete(oldestKey);
		}
		agentMdCache.set(agentFile, { stamp, content });
		return content || null;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") {
			agentMdCache.delete(agentFile);
			return null;
		}
		logger.warn({ err }, "failed to read workspace agent.md");
		return null;
	}
}

interface WorkspaceSkillsCacheEntry {
	fingerprint: string;
	block: string;
	skillNames: string[];
}

const WORKSPACE_SKILLS_CACHE_MAX = 64;
const workspaceSkillsCache = new Map<string, WorkspaceSkillsCacheEntry>();

async function loadWorkspacePrivateSkillsAsync(
	workspaceDir: string,
): Promise<{ block: string; privateSkillNames: Set<string> }> {
	const skillsDir = join(workspaceDir, WORKSPACE_SKILLS_DIR);
	try {
		const info = await stat(skillsDir);
		if (!info.isDirectory()) return { block: "", privateSkillNames: new Set() };
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
			logger.warn({ err }, "failed to inspect workspace skills directory");
		}
		workspaceSkillsCache.delete(skillsDir);
		return { block: "", privateSkillNames: new Set() };
	}

	try {
		const fingerprint = await fingerprintSkillDirs([skillsDir]);
		const cached = workspaceSkillsCache.get(skillsDir);
		if (cached && cached.fingerprint === fingerprint) {
			return { block: cached.block, privateSkillNames: new Set(cached.skillNames) };
		}
		const { skills } = loadSkillsFromDir({ dir: skillsDir, source: "path" });
		const skillNames = skills.map((skill) => skill.name);
		const formatted = skills.length > 0 ? formatSkillsForPrompt(skills) : "";
		const block = formatted.trim() ? `# 本工作区私有技能\n${formatted}` : "";
		if (workspaceSkillsCache.size >= WORKSPACE_SKILLS_CACHE_MAX && !workspaceSkillsCache.has(skillsDir)) {
			const oldestKey = workspaceSkillsCache.keys().next().value;
			if (oldestKey !== undefined) workspaceSkillsCache.delete(oldestKey);
		}
		workspaceSkillsCache.set(skillsDir, { fingerprint, block, skillNames });
		return { block, privateSkillNames: new Set(skillNames) };
	} catch (err) {
		logger.warn({ err }, "failed to discover workspace skills");
		return { block: "", privateSkillNames: new Set() };
	}
}

/**
 * Async, mtime-cached workspace context builder used on the `before_agent_start`
 * hot path so turns do not synchronously read `agent.md` or rescan `.skills/`.
 */
async function buildWorkspaceContextSectionsAsync(
	workspaceDir: string,
): Promise<{ sections: string[]; privateSkillNames: Set<string> }> {
	const [agentMd, privateSkills] = await Promise.all([
		readWorkspaceAgentMdAsync(workspaceDir),
		loadWorkspacePrivateSkillsAsync(workspaceDir),
	]);
	const sections: string[] = [];
	if (agentMd) {
		sections.push(`# 工作区上下文 (${WORKSPACE_AGENT_FILE})\n\n${agentMd}`);
	}
	if (privateSkills.block) {
		sections.push(privateSkills.block);
	}
	return { sections, privateSkillNames: privateSkills.privateSkillNames };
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

function formatWorkspaceFileInstructions(workspaceDir: string): string {
	return [
		"# 当前会话文件工作区",
		`文件浏览器只显示此目录中的文件：\`${workspaceDir}\``,
		"调用 write 或 edit 时必须使用相对于该目录的路径，例如 `notes.md` 或 `src/main.py`。",
		"不要使用该目录之外的绝对路径，也不要通过 `..` 或符号链接越过该目录；越界修改会被拒绝。",
	].join("\n");
}

/** Track last static-prefix fingerprint per session to detect prompt-cache drift. */
const PREFIX_FINGERPRINT_CACHE_MAX = 128;
const lastPrefixFingerprints = new Map<string, string>();

/**
 * Resolve the effective global-skill scope for a workspace.
 * - Temporary (`isTemp` / `tmp`) and `channel-*` workspaces always keep `"all"`
 *   so stray files under `.skills/` can never strip global skills from workspaces
 *   that have no skill-scope settings UI.
 * - Explicit `skillScope` ("all" | "selected") always wins on normal/preset workspaces.
 * - Legacy workspaces without `skillScope`:
 *   - non-empty `skillNames` -> "selected" (enforce configured allowlist)
 *   - preset workspaces (`preset-*`) with private `.skills/` -> "selected"
 *     (avoid leaking unrelated global skills into focused preset templates)
 *   - otherwise -> "all" (adding a private skill to a normal workspace never
 *     silently hides all global skills)
 */
export function resolveEffectiveSkillScope(
	config: {
		workspaceId?: string;
		isTemp?: boolean;
		skillScope?: WorkspaceSkillScope;
		skillNames?: readonly string[];
	} | null | undefined,
	hasPrivateSkills: boolean,
): WorkspaceSkillScope {
	const workspaceId = config?.workspaceId;
	if (config?.isTemp || workspaceId === "tmp" || workspaceId?.startsWith("channel-")) {
		return "all";
	}
	if (config?.skillScope === "all" || config?.skillScope === "selected") {
		return config.skillScope;
	}
	if ((config?.skillNames?.length ?? 0) > 0) return "selected";
	if (hasPrivateSkills && workspaceId?.startsWith("preset-")) return "selected";
	return "all";
}

function unescapeXml(value: string): string {
	return value
		.replace(/&apos;/g, "'")
		.replace(/&quot;/g, "\"")
		.replace(/&gt;/g, ">")
		.replace(/&lt;/g, "<")
		.replace(/&amp;/g, "&");
}

/**
 * Filter the PI SDK `<skills>...</skills>` section in `event.systemPrompt` to
 * keep only global skills listed in `allowedSkillNames`. Removes the entire
 * `<skills>` section when no global skills remain.
 */
export function filterSystemPromptGlobalSkills(
	systemPrompt: string,
	allowedSkillNames: ReadonlySet<string>,
): string {
	const skillsBlockRe = /<skills>[\s\S]*?<\/skills>/;
	const skillsMatch = skillsBlockRe.exec(systemPrompt);
	if (!skillsMatch) return systemPrompt;

	const skillsBlock = skillsMatch[0];
	const availableRe = /<available_skills>([\s\S]*?)<\/available_skills>/;
	const availableMatch = availableRe.exec(skillsBlock);
	if (!availableMatch) return systemPrompt;

	const skillEntryRe = /[ \t]*<skill>[\s\S]*?<\/skill>/g;
	const keptEntries: string[] = [];
	let match: RegExpExecArray | null;
	while ((match = skillEntryRe.exec(availableMatch[1])) !== null) {
		const entry = match[0];
		const nameMatch = /<name>([\s\S]*?)<\/name>/.exec(entry);
		if (!nameMatch) continue;
		const skillName = unescapeXml(nameMatch[1].trim());
		if (allowedSkillNames.has(skillName)) {
			keptEntries.push(entry);
		}
	}

	if (keptEntries.length === 0) {
		// Remove the entire <skills> block and collapse redundant blank lines left behind.
		return systemPrompt
			.replace(/\n?<skills>[\s\S]*?<\/skills>\n?/, (matched) => (matched.startsWith("\n") && matched.endsWith("\n") ? "\n" : ""))
			.replace(/\n{3,}/g, "\n\n")
			.trim();
	}

	const filteredAvailable = `<available_skills>\n${keptEntries.join("\n")}\n</available_skills>`;
	// Use callback replacements so literal `$` sequences (e.g. `$1`, `$&`, `$$`)
	// inside skill descriptions/locations are never interpreted as replacement patterns.
	const filteredBlock = skillsBlock.replace(availableRe, () => filteredAvailable);
	return systemPrompt.replace(skillsBlockRe, () => filteredBlock);
}

/** Register the `before_agent_start` system-prompt assembly hook. */
export function registerWorkspaceContextHook(
	pi: ExtensionAPI,
	configHolder: ConfigHolder,
	paths: RuntimePaths,
	capabilities: AgentCapabilityBundle,
	deps?: WorkspaceContextDeps,
): void {
	const resolveSessionSnapshotKey = (ctx?: {
		sessionManager?: { getSessionFile?: () => string | undefined };
	}): string => {
		const directId = deps?.getCurrentSessionId?.();
		if (directId) return directId;
		const sessionFile = ctx?.sessionManager?.getSessionFile?.();
		return sessionFile ? (sessionFile.split(/[\\/]/).pop() ?? sessionFile) : "";
	};

	// Mirror ZCode's Prompt Snapshot lifecycle: refresh cached session-level
	// system context (e.g. L1 snapshot) after compaction so the post-compaction
	// turn picks up latest learner state cleanly without mid-session prefix churn.
	if (capabilities.invalidateSessionSnapshot) {
		pi.on("session_compact", (_event, ctx) => {
			const snapshotKey = resolveSessionSnapshotKey(ctx);
			capabilities.invalidateSessionSnapshot?.(snapshotKey || undefined);
		});
	}

	pi.on("before_agent_start", async (event, ctx) => {
		// Prefix-cache-friendly structured assembly (PI 1.12 native sections +
		// minimax-code / ZCode prefix-freeze design):
		// 1. Write byte-stable static/session-pinned sections directly into
		//    `event.systemPromptOptions.sections` (never returning `{ systemPrompt }`,
		//    which would set `forceSystemPrompt`, clobber downstream extensions such
		//    as `codemode` and `pi-permission-system`, and overwrite `messages[0]`).
		// 2. Deliver per-turn volatile context (L3 recall, latest terminal output)
		//    as a hidden `custom` message appended after the current turn's user
		//    message so `[Tools + System + Historical Messages 1..N-1]` remains
		//    byte-identical and preserves upstream LLM KV prefix caches.
		const workspaceDir = await resolveActiveWorkspaceDirAsync(paths, deps);
		const activeWorkspaceContext = await buildWorkspaceContextSectionsAsync(workspaceDir);

		const snapshot = deps?.getTurnWorkspaceSnapshot?.() ?? null;
		const sessionId = deps?.getCurrentSessionId?.();
		const wsContext = !snapshot && sessionId
			? await deps?.workspaceRegistry?.getSessionWorkspaceContext(sessionId)
			: undefined;
		const workspaceId = snapshot ? snapshot.workspaceId : wsContext?.workspace?.id;
		const isTemp = snapshot ? snapshot.isTemp : wsContext?.workspace?.isTemp;
		const purpose = snapshot ? snapshot.purpose : wsContext?.workspace?.purpose;
		const preferredSkills = snapshot ? snapshot.skillNames : wsContext?.workspace?.skillNames;
		const configuredSkillScope = snapshot ? snapshot.skillScope : wsContext?.workspace?.skillScope;
		const effectiveSkillScope = resolveEffectiveSkillScope(
			{ workspaceId, isTemp, skillScope: configuredSkillScope, skillNames: preferredSkills },
			activeWorkspaceContext.privateSkillNames.size > 0,
		);
		const linkedWorkspaces = snapshot ? snapshot.linkedWorkspaces : (wsContext?.linkedWorkspaces ?? []);
		const relatedSessionIds = snapshot ? snapshot.relatedSessionIds : wsContext?.relatedSessionIds;

		const instructionParts: string[] = [INNO_SYSTEM_PROMPT];

		const memoryCfg = configHolder.current.memory;
		if (memoryCfg?.l1Enabled !== false) {
			instructionParts.push(L1_PROMPT_HINT);
		}
		if (memoryCfg?.l2Enabled !== false) {
			instructionParts.push(L2_PROMPT_HINT);
		}
		if (memoryCfg?.l3Enabled !== false) {
			instructionParts.push(L3_PROMPT_HINT);
		}
		if (configHolder.current.plugins?.officeEngine?.enabled !== false) {
			instructionParts.push(OFFICE_PROMPT_HINT);
		}
		if (configHolder.current.plugins?.todo?.enabled !== false) {
			instructionParts.push(TODO_PROMPT_HINT);
		}
		if (configHolder.current.plugins?.webAccess?.enabled !== false) {
			instructionParts.push(WEB_ACCESS_PROMPT_HINT);
		}
		// Generative UI activates for any model when explicitly switched on in
		// a web session (unless this turn is an automatic plain-Markdown
		// fallback retry after a fatal card failure). Keep the static system
		// prompt light and toggle `openui_guide` / `render_openui`
		// dynamically so idle or non-web turns pay zero tool-schema overhead.
		const generativeUiEnabled = isGenerativeUiEnabled(configHolder.current);
		const allowGenerativeUi =
			generativeUiEnabled
			&& snapshot?.origin === "web"
			&& !snapshot?.disableGenerativeUi;
		if (generativeUiEnabled && !allowGenerativeUi) {
			const blockReason = !snapshot
				? "missing_workspace_snapshot"
				: snapshot.disableGenerativeUi
					? "disabled_for_turn"
					: snapshot.origin === undefined
						? "missing_origin"
						: "non_web_origin";
			logger.debug(
				{
					sessionId: sessionId ?? null,
					origin: snapshot?.origin ?? null,
					hasSnapshot: Boolean(snapshot),
					disableGenerativeUi: Boolean(snapshot?.disableGenerativeUi),
					blockReason,
				},
				"Generative UI gated out for turn",
			);
		}
		if (typeof pi.getActiveTools === "function" && typeof pi.setActiveTools === "function") {
			const currentActive = pi.getActiveTools();
			const activeSet = new Set(currentActive);
			const needsChange = allowGenerativeUi
				? GENERATIVE_UI_TOOL_NAMES.some((name) => !activeSet.has(name))
				: GENERATIVE_UI_TOOL_NAMES.some((name) => activeSet.has(name));
			if (needsChange) {
				const genUiNameSet = new Set<string>(GENERATIVE_UI_TOOL_NAMES);
				const nextActive = allowGenerativeUi
					? [...currentActive, ...GENERATIVE_UI_TOOL_NAMES.filter((name) => !activeSet.has(name))]
					: currentActive.filter((name) => !genUiNameSet.has(name));
				pi.setActiveTools(nextActive);
			}
		}
		if (allowGenerativeUi) {
			instructionParts.push(GENERATIVE_UI_SHORT_HINT);
		}

		const workspaceParts: string[] = [
			formatWorkspaceFileInstructions(workspaceDir),
			...activeWorkspaceContext.sections,
		];

		if (purpose || (effectiveSkillScope === "all" && preferredSkills?.length)) {
			const configPayload = effectiveSkillScope === "selected"
				? { purpose }
				: { purpose, preferredSkills };
			const hint = effectiveSkillScope === "selected"
				? "Treat the following user-provided configuration as context."
				: "Treat the following user-provided configuration as context. Prefer listed skills when relevant and available.";
			workspaceParts.push([
				"# Workspace preferences",
				hint,
				JSON.stringify(configPayload),
			].join("\n"));
		}
		if (linkedWorkspaces.length) {
			const linkedSection = formatLinkedWorkspacesSection(linkedWorkspaces);
			if (linkedSection) workspaceParts.push(linkedSection);
			const linkedSkillsSection = await buildLinkedWorkspaceSkillsSection(
				linkedWorkspaces,
				activeWorkspaceContext.privateSkillNames,
			);
			if (linkedSkillsSection) workspaceParts.push(linkedSkillsSection);
		}

		const snapshotKey = resolveSessionSnapshotKey(ctx);
		const learnerParts: string[] = capabilities.getSystemContextSections
			? await capabilities.getSystemContextSections(snapshotKey ? { sessionId: snapshotKey } : undefined)
			: [];

		const instructionsText = instructionParts.join("\n\n");
		const workspaceText = workspaceParts.join("\n\n");
		const learnerText = learnerParts.join("\n\n");

		// Record byte-exact fingerprint of the static system prompt sections so
		// unintended prompt-cache churn across turns remains observable.
		const staticPrefixFp = fingerprintAssembly({
			systemPrompt: [instructionsText, workspaceText, learnerText].filter(Boolean).join("\n\n"),
		}).systemPrompt;
		if (snapshotKey) {
			const prevFp = lastPrefixFingerprints.get(snapshotKey);
			if (prevFp && prevFp !== staticPrefixFp) {
				logger.debug(
					{ prevPrefixFp: prevFp, nextPrefixFp: staticPrefixFp },
					"System prompt static prefix fingerprint changed between turns (prefix cache miss expected)",
				);
			}
			if (lastPrefixFingerprints.size >= PREFIX_FINGERPRINT_CACHE_MAX && !lastPrefixFingerprints.has(snapshotKey)) {
				const oldestKey = lastPrefixFingerprints.keys().next().value;
				if (oldestKey !== undefined) lastPrefixFingerprints.delete(oldestKey);
			}
			lastPrefixFingerprints.set(snapshotKey, staticPrefixFp);
		}

		// Per-turn volatile sections are returned as a hidden custom message
		// appended after the turn's user message (never in `systemPrompt`).
		const volatileParts: string[] = [];
		if (capabilities.getTurnRecallSections && "prompt" in event && event.prompt) {
			let currentSessionId = "";
			const sessionFile = ctx.sessionManager.getSessionFile?.();
			if (sessionFile) currentSessionId = sessionFile.split(/[\\/]/).pop() ?? "";
			if (!currentSessionId && deps?.getCurrentSessionId) currentSessionId = deps.getCurrentSessionId();
			const recallSections = await capabilities.getTurnRecallSections({
				prompt: event.prompt,
				sessionId: currentSessionId || undefined,
				relatedSessionIds,
			});
			volatileParts.push(...recallSections);
		}

		if (snapshot?.latestRunSummary) {
			volatileParts.push(snapshot.latestRunSummary);
		} else if (deps?.runRecordStore && deps.getCurrentSessionId) {
			try {
				const sid = deps.getCurrentSessionId();
				const last = await deps.runRecordStore.getLatestForSession(sid);
				if (last) {
					const tail = await deps.runRecordStore.getOutputTail(last, 80);
					volatileParts.push(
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

		const volatileMessage = volatileParts.length > 0
			? {
				customType: INNO_TURN_CONTEXT_CUSTOM_TYPE,
				content: volatileParts.join("\n\n"),
				display: false,
			}
			: undefined;

		// Primary path (PI 1.12 runtime): populate structured `systemPromptOptions`
		// directly so `forceSystemPrompt` stays undefined and downstream extensions
		// (`codemode`, `pi-permission-system`) retain full control over their sections.
		const promptOptions = event.systemPromptOptions;
		if (promptOptions) {
			if (effectiveSkillScope === "selected" && Array.isArray(promptOptions.skills)) {
				const allowedSkillNames = new Set(preferredSkills ?? []);
				promptOptions.skills = promptOptions.skills.filter((skill) => allowedSkillNames.has(skill.name));
			}
			promptOptions.sections.inno_instructions = instructionsText;
			promptOptions.sections.workspace_context = workspaceText;
			if (learnerText) {
				promptOptions.sections.learner_profile = learnerText;
			} else {
				delete promptOptions.sections.learner_profile;
			}
			return volatileMessage ? { message: volatileMessage } : undefined;
		}

		// Legacy synthetic test fallback (when `systemPromptOptions` is absent):
		// still keep volatile sections out of `systemPrompt` and in `message`.
		const legacySections: string[] = [];
		if (event.systemPrompt) {
			const basePrompt = effectiveSkillScope === "selected"
				? filterSystemPromptGlobalSkills(event.systemPrompt, new Set(preferredSkills ?? []))
				: event.systemPrompt;
			if (basePrompt) legacySections.push(basePrompt);
		}
		legacySections.push(instructionsText, workspaceText);
		if (learnerText) legacySections.push(learnerText);
		return {
			systemPrompt: legacySections.join("\n\n"),
			...(volatileMessage ? { message: volatileMessage } : {}),
		};
	});
}
