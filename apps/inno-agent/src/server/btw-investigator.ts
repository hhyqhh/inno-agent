import { open } from "node:fs/promises";
import { extname } from "node:path";
import type { RuntimePaths } from "../runtime.js";
import { resolveContainedPathAsync } from "../utils/path-safety.js";
import type { WorkspaceRegistry } from "../workspace/workspace-registry.js";
import { searchConversations, searchKnowledge, searchWorkspaceFiles, type SearchRouteContext } from "./routes/search.js";

export interface BtwTraceStepState {
	id: string;
	kind: "tool";
	toolName: string;
	title: string;
	status: "completed";
	startedAt: number;
	finishedAt: number;
	args?: string;
	text?: string;
}

export interface BtwReference {
	type: "file" | "session";
	label: string;
	path?: string;
	workspaceId?: string | null;
	sessionId?: string;
}

export interface GlobalInvestigationResult {
	contextDigest: string;
	traceSteps: BtwTraceStepState[];
	refs: BtwReference[];
}

const READABLE_TEXT_EXTS = new Set([
	".md", ".txt", ".json", ".yaml", ".yml", ".toml", ".csv",
	".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".sh", ".css", ".html", ".sql", ".xml",
]);

const MAX_EXCERPT_READ_BYTES = 16_384;
const MAX_EXCERPT_CHARS = 2_000;

/**
 * Read at most `maxBytes` from the head of a UTF-8 text file so inspecting a
 * large `.json`/`.csv`/`.sql` workspace file during `/btw` never spikes RAM.
 */
export async function readBoundedTextHeadAsync(filePath: string, maxBytes = MAX_EXCERPT_READ_BYTES): Promise<{ text: string; truncated: boolean }> {
	const handle = await open(filePath, "r");
	try {
		const buf = Buffer.allocUnsafe(maxBytes + 1);
		const { bytesRead } = await handle.read(buf, 0, maxBytes + 1, 0);
		const truncated = bytesRead > maxBytes;
		const slice = buf.subarray(0, Math.min(bytesRead, maxBytes));
		// Use streaming UTF-8 decode when truncated so a multi-byte character
		// straddling `maxBytes` does not emit a trailing U+FFFD replacement char.
		const text = truncated
			? new TextDecoder("utf-8").decode(slice, { stream: true })
			: slice.toString("utf-8");
		return { text, truncated };
	} finally {
		await handle.close();
	}
}

const CASUAL_RE = /^(你好|您好|hi|hello|hey|嗨|哈喽|在吗|谢谢|感谢|好的|ok|okay|收到)[!！。.~～\s]*$/i;
const OVERVIEW_RE = /(最近|近期|一周|工作区|概览|梳理|盘点|汇总|总结|有哪些文件|缺什么|全部文件)/;

function extractSearchTerms(question: string): string[] {
	const terms: string[] = [];
	// 1. Quoted phrases or backticked filenames/identifiers
	for (const match of question.matchAll(/[`"“「]([^`"”」]{2,40})[`"”」]/g)) {
		const candidate = match[1]?.trim();
		if (candidate) terms.push(candidate);
	}
	// 2. Explicit filenames (e.g. demo.docx, print_lab.py)
	for (const match of question.matchAll(/[A-Za-z0-9_\u4e00-\u9fa5-]+\.[A-Za-z0-9]{1,8}/g)) {
		terms.push(match[0]);
	}
	// 3. Latin/code tokens (length >= 2)
	for (const match of question.matchAll(/[A-Za-z][A-Za-z0-9_.-]{1,30}/g)) {
		terms.push(match[0]);
	}
	// 4. Meaningful CJK segments (split on common particles/punctuation)
	const cjkChunks = question
		.replace(/[，。？！、：；（）()【】\[\]`"“”‘’\s]+/g, " ")
		.split(" ")
		.map((s) => s.trim())
		.filter((s) => /[\u4e00-\u9fa5]/.test(s) && s.length >= 2);
	for (const chunk of cjkChunks) {
		const cleaned = chunk.replace(/^(请问|帮我|麻烦|查一下|找一下|看看|一下|我的|之前|那个|这个|哪些|什么|哪里|怎么|如何|关于|有没有|梳理|整理|对比)+/g, "")
			.replace(/(吗|呢|啊|吧|了|的|里|中|上|下|文件|笔记|文档)+$/g, "");
		if (cleaned.length >= 2 && cleaned.length <= 16) terms.push(cleaned);
	}
	const deduped = Array.from(new Set(terms.map((t) => t.trim()).filter((t) => t.length >= 2)));
	return deduped.slice(0, 4);
}

/**
 * Perform bounded, strictly read-only investigation across workspaces, files,
 * historical conversations, and L2 knowledge pages for `/btw` (both global
 * start-page mode and in-session workspace-scoped mode). Never writes any file
 * or mutates session state.
 */
export async function investigateGlobalContext(input: {
	dataDir: string;
	paths: RuntimePaths;
	workspaceRegistry: WorkspaceRegistry;
	question: string;
	scope?: "global" | "session";
	sessionId?: string;
	activeWorkspaceId?: string | null;
	scopedWorkspaceIds?: string[];
	signal?: AbortSignal;
	onStep?: (step: BtwTraceStepState) => void;
}): Promise<GlobalInvestigationResult> {
	const trimmed = input.question.trim();
	if (!trimmed || CASUAL_RE.test(trimmed) || input.signal?.aborted) {
		return { contextDigest: "", traceSteps: [], refs: [] };
	}

	const scope = input.scope ?? "global";
	const primaryWorkspaceId = input.scopedWorkspaceIds?.[0] ?? input.activeWorkspaceId ?? null;
	const preferredWorkspaceSet = new Set<string>(
		[...(input.scopedWorkspaceIds ?? []), ...(input.activeWorkspaceId ? [input.activeWorkspaceId] : [])].filter(Boolean),
	);
	const workspaceRank = (workspaceId: string | null | undefined): number => {
		if (!workspaceId) return 2;
		if (primaryWorkspaceId && workspaceId === primaryWorkspaceId) return 0;
		if (preferredWorkspaceSet.has(workspaceId)) return 1;
		return 2;
	};

	const ctx: SearchRouteContext = {
		dataDir: input.dataDir,
		paths: input.paths,
		workspaceRegistry: input.workspaceRegistry,
	};
	const terms = extractSearchTerms(trimmed);
	const isOverview = OVERVIEW_RE.test(trimmed) || terms.length === 0;
	const searchQueries = terms.length > 0 ? terms : [""];

	const traceSteps: BtwTraceStepState[] = [];
	const pushStep = (step: BtwTraceStepState) => {
		traceSteps.push(step);
		input.onStep?.(step);
	};
	const refs: BtwReference[] = [];
	const seenRefKeys = new Set<string>();
	const sections: string[] = [];

	const addRef = (ref: BtwReference) => {
		const key = ref.type === "file" ? `file:${ref.workspaceId ?? ""}:${ref.path ?? ref.label}` : `session:${ref.sessionId ?? ref.label}`;
		if (seenRefKeys.has(key)) return;
		seenRefKeys.add(key);
		refs.push(ref);
	};

	// Step 1: Workspaces & matching/recent files
	const filesStart = Date.now();
	const workspaces = await input.workspaceRegistry.listWorkspacesAsync();
	const fileMap = new Map<string, Awaited<ReturnType<typeof searchWorkspaceFiles>>[number]>();
	for (const term of searchQueries) {
		const found = await searchWorkspaceFiles(ctx, term);
		for (const item of found) {
			if (!fileMap.has(item.id)) fileMap.set(item.id, item);
		}
	}
	// If specific terms returned nothing and it looks like a broad question, fall back to listing recent files.
	if (fileMap.size === 0 && isOverview) {
		for (const item of await searchWorkspaceFiles(ctx, "")) {
			if (!fileMap.has(item.id)) fileMap.set(item.id, item);
		}
	}
	// Sort matches so current session's bound workspace & linked workspaces come first.
	const rankedFiles = [...fileMap.values()]
		.map((item, idx) => ({ item, idx, rank: workspaceRank(item.workspaceId) }))
		.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.idx - b.idx))
		.map((entry) => entry.item);
	const matchedFiles = rankedFiles.slice(0, 12);
	const filesEnd = Date.now();
	const scopeLabel = scope === "session" ? "当前会话关联工作区与全局" : "全局";
	pushStep({
		id: `btw-tool-files-${filesStart}`,
		kind: "tool",
		toolName: "workspace_search_files",
		title: isOverview && terms.length === 0 ? `浏览${scopeLabel}工作区文件` : `检索工作区文件（${terms.slice(0, 2).join(" / ") || "全部"}）`,
		status: "completed",
		startedAt: filesStart,
		finishedAt: filesEnd,
		args: JSON.stringify({
			queries: searchQueries,
			scope,
			...(preferredWorkspaceSet.size > 0 ? { preferredWorkspaces: [...preferredWorkspaceSet] } : {}),
			workspaces: workspaces.length,
			readonly: true,
		}, null, 2),
		text: matchedFiles.length > 0
			? `在 ${workspaces.length} 个工作区中命中 ${matchedFiles.length} 个文件：\n${matchedFiles.slice(0, 6).map((f) => `- ${f.subtitle ?? f.path ?? f.title}`).join("\n")}`
			: `在 ${workspaces.length} 个工作区中未匹配到相关文件名。`,
	});
	if (matchedFiles.length > 0) {
		sections.push(
			`【${scope === "session" ? "会话关联及工作区文件" : "全局工作区文件"}（只读检索结果）】\n` +
			matchedFiles.map((f) => `- [${f.subtitle ?? f.title}] (updatedAt: ${f.updatedAt ?? "unknown"})`).join("\n"),
		);
		for (const f of matchedFiles.slice(0, 4)) {
			if (f.path) {
				addRef({
					type: "file",
					label: f.path,
					path: f.path,
					workspaceId: f.workspaceId ?? null,
				});
			}
		}
	}

	if (input.signal?.aborted) return { contextDigest: "", traceSteps, refs };

	// Step 2: Read bounded text excerpts of top matched readable files
	const readableCandidates = matchedFiles.filter((f) => f.path && READABLE_TEXT_EXTS.has(extname(f.path).toLowerCase())).slice(0, 3);
	if (readableCandidates.length > 0) {
		const readStart = Date.now();
		const excerpts: string[] = [];
		for (const f of readableCandidates) {
			if (input.signal?.aborted) return { contextDigest: "", traceSteps, refs };
			const ws = workspaces.find((w) => w.id === f.workspaceId);
			const root = ws ? await input.workspaceRegistry.resolveWorkspaceDirAsync(ws) : null;
			const fullPath = root && f.path ? await resolveContainedPathAsync(root, f.path) : null;
			if (!fullPath) continue;
			try {
				const { text: raw, truncated: byteTruncated } = await readBoundedTextHeadAsync(fullPath);
				const isTruncated = byteTruncated || raw.length > MAX_EXCERPT_CHARS;
				const trimmedContent = isTruncated ? `${raw.slice(0, MAX_EXCERPT_CHARS)}\n…（已截断）` : raw;
				excerpts.push(`### ${f.subtitle ?? f.path}\n${trimmedContent}`);
			} catch {
				// Skip unreadable files.
			}
		}
		const readEnd = Date.now();
		if (excerpts.length > 0) {
			pushStep({
				id: `btw-tool-read-${readStart}`,
				kind: "tool",
				toolName: "read_file_excerpt",
				title: `读取 ${excerpts.length} 份文本文件内容`,
				status: "completed",
				startedAt: readStart,
				finishedAt: readEnd,
				args: JSON.stringify({ files: readableCandidates.map((f) => f.path), maxCharsPerFile: 2000 }, null, 2),
				text: readableCandidates.map((f) => `- ${f.subtitle ?? f.path}`).join("\n"),
			});
			sections.push("【文件内容节选（只读）】\n" + excerpts.join("\n\n"));
		}
	}

	if (input.signal?.aborted) return { contextDigest: "", traceSteps, refs };

	// Step 3: Search historical conversations & knowledge when we have concrete search terms
	if (terms.length > 0) {
		const convStart = Date.now();
		const convMap = new Map<string, Awaited<ReturnType<typeof searchConversations>>[number]>();
		for (const term of terms.slice(0, 2)) {
			for (const item of await searchConversations(ctx, term)) {
				if (!item.sessionId || item.sessionId === input.sessionId) continue;
				if (!convMap.has(item.sessionId)) convMap.set(item.sessionId, item);
			}
		}
		const matchedConvs = [...convMap.values()].slice(0, 5);
		const convEnd = Date.now();
		if (matchedConvs.length > 0) {
			pushStep({
				id: `btw-tool-sessions-${convStart}`,
				kind: "tool",
				toolName: "sessions_search",
				title: `检索历史对话（命中 ${matchedConvs.length} 条）`,
				status: "completed",
				startedAt: convStart,
				finishedAt: convEnd,
				args: JSON.stringify({ queries: terms.slice(0, 2), readonly: true }, null, 2),
				text: matchedConvs.map((c) => `- ${c.title}: ${c.snippet}`).join("\n"),
			});
			sections.push(
				"【历史对话匹配片段（只读）】\n" +
				matchedConvs.map((c) => `- 会话「${c.title}」(${c.updatedAt ?? ""}): ${c.snippet}`).join("\n"),
			);
			for (const c of matchedConvs.slice(0, 3)) {
				if (c.sessionId) addRef({ type: "session", label: c.title, sessionId: c.sessionId });
			}
		}

		if (input.signal?.aborted) return { contextDigest: "", traceSteps, refs };

		const kbStart = Date.now();
		const kbMap = new Map<string, Awaited<ReturnType<typeof searchKnowledge>>[number]>();
		for (const term of terms.slice(0, 2)) {
			for (const item of await searchKnowledge(ctx, term)) {
				if (!kbMap.has(item.id)) kbMap.set(item.id, item);
			}
		}
		const matchedKb = [...kbMap.values()].slice(0, 4);
		const kbEnd = Date.now();
		if (matchedKb.length > 0) {
			pushStep({
				id: `btw-tool-kb-${kbStart}`,
				kind: "tool",
				toolName: "knowledge_search",
				title: `检索知识库与记忆（命中 ${matchedKb.length} 篇）`,
				status: "completed",
				startedAt: kbStart,
				finishedAt: kbEnd,
				args: JSON.stringify({ queries: terms.slice(0, 2), readonly: true }, null, 2),
				text: matchedKb.map((k) => `- ${k.title}: ${k.snippet}`).join("\n"),
			});
			sections.push(
				"【知识库/记忆匹配（只读）】\n" +
				matchedKb.map((k) => `- 《${k.title}》(${k.subtitle ?? ""}): ${k.snippet}`).join("\n"),
			);
		}
	}

	const digestHeader = scope === "session"
		? "以下是系统为本次会话内“顺便问问”执行的只读调查结果（优先当前会话工作区、关联工作区与知识库；仅作参考，你没有写权限）："
		: "以下是系统为本次全局“随便问问”执行的只读调查结果（仅作参考，你没有写权限）：";
	const contextDigest = sections.length > 0
		? [
			digestHeader,
			"",
			...sections,
		].join("\n")
		: "";

	return { contextDigest, traceSteps, refs };
}

/** Alias highlighting that the investigator supports both global and session-scoped `/btw`. */
export const investigateBtwContext = investigateGlobalContext;
