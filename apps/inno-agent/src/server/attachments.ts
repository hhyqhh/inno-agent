import { stat } from "node:fs/promises";
import { logger } from "../logger.js";
import { resolveContainedPathAsync } from "../utils/path-safety.js";
import { normalizeWorkspaceRelativePath } from "../utils/file-helpers.js";
import type { AttachmentBinding, AttachmentFileKind, AttachmentRef, ChatAttachments, CommandReference, McpReference, SessionReference } from "../shared/attachments.js";

export type { ChatAttachments };

/**
 * Structured chat attachments (便捷输入 / plain file attachments).
 *
 * The web composer sends bindings (keyword bubbles with explicitly bound
 * workspace files) and loose attachments (plainly attached files) alongside
 * the untouched user prompt. The chat routes validate every path against the
 * session workspace before the turn starts; the agent later receives the
 * validated list as an appended context block while the persisted session
 * keeps the user's original text verbatim.
 */

/** Hard caps so a malformed client cannot smuggle in unbounded payloads. */
const MAX_BINDINGS = 32;
const MAX_FILES_PER_BINDING = 16;
const MAX_LOOSE = 64;
const MAX_SESSION_REFS = 16;
const MAX_MCP_REFS = 16;
const MAX_MCP_SERVER_NAME_LEN = 128;
const MAX_COMMAND_REFS = 16;
const MAX_COMMAND_NAME_LEN = 128;

function parseCommandRef(raw: unknown): CommandReference | null {
	if (!raw || typeof raw !== "object") return null;
	const record = raw as Record<string, unknown>;
	const rawCommand = typeof record.command === "string" ? record.command.trim().replace(/^\/+/, "") : "";
	const word = typeof record.word === "string" ? record.word.trim() : "";
	if (!rawCommand || !word || rawCommand.length > MAX_COMMAND_NAME_LEN) return null;
	if (!word.startsWith("/") || word.startsWith("//") || /\s/.test(word) || /[\r\n\t\0]/.test(word)) return null;
	if (/[\s/\\<>"[\]\0]/.test(rawCommand)) return null;
	if (rawCommand === "skill:") return null;
	const wordIndex = typeof record.wordIndex === "number" && Number.isInteger(record.wordIndex) && record.wordIndex >= 0
		? record.wordIndex
		: 0;
	return { command: rawCommand, word, wordIndex };
}

function parseMcpRef(raw: unknown): McpReference | null {
	if (!raw || typeof raw !== "object") return null;
	const record = raw as Record<string, unknown>;
	const serverName = typeof record.serverName === "string" ? record.serverName.trim() : "";
	const word = typeof record.word === "string" ? record.word.trim() : "";
	if (!serverName || !word || serverName.length > MAX_MCP_SERVER_NAME_LEN) return null;
	// Reject control characters and bracket/delimiter chars to keep the prompt context block unambiguous.
	if (/[\r\n\t\0[\]]/.test(serverName)) return null;
	const wordIndex = typeof record.wordIndex === "number" && Number.isInteger(record.wordIndex) && record.wordIndex >= 0
		? record.wordIndex
		: 0;
	return { serverName, word, wordIndex };
}

function parseSessionRef(raw: unknown): SessionReference | null {
	if (!raw || typeof raw !== "object") return null;
	const record = raw as Record<string, unknown>;
	const sessionId = typeof record.sessionId === "string" ? record.sessionId.trim() : "";
	const name = typeof record.name === "string" ? record.name.trim() : "";
	const word = typeof record.word === "string" ? record.word.trim() : "";
	if (!sessionId || !name || !word) return null;
	// Reject path separators / traversal tokens in session IDs.
	if (sessionId.includes("/") || sessionId.includes("\\") || sessionId.includes("..")) return null;
	const wordIndex = typeof record.wordIndex === "number" && Number.isInteger(record.wordIndex) && record.wordIndex >= 0
		? record.wordIndex
		: 0;
	return { sessionId, name, word, wordIndex };
}

function parseRef(raw: unknown): AttachmentRef | null {
	if (!raw || typeof raw !== "object") return null;
	const record = raw as Record<string, unknown>;
	if (typeof record.path !== "string") return null;
	const path = normalizeWorkspaceRelativePath(record.path);
	if (!path) return null;
	const kind = typeof record.kind === "string" ? record.kind : "file";
	const source = record.source === "upload" ? "upload" : "workspace";
	return {
		path,
		kind: (["pdf", "doc", "xls", "ppt", "image", "file"] as const).includes(kind as AttachmentFileKind)
			? (kind as AttachmentFileKind)
			: "file",
		source,
	};
}

/**
 * Shape-validate the request-body `attachments` field. Returns null for
 * anything that is not a well-formed attachments object — a broken payload
 * degrades to "no attachments" rather than failing the whole turn.
 */
export function parseChatAttachments(raw: unknown): ChatAttachments | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const record = raw as Record<string, unknown>;
	const bindingsRaw = Array.isArray(record.bindings) ? record.bindings : [];
	const looseRaw = Array.isArray(record.loose) ? record.loose : [];
	const sessionRefsRaw = Array.isArray(record.sessionRefs) ? record.sessionRefs : [];
	const mcpRefsRaw = Array.isArray(record.mcpRefs) ? record.mcpRefs : [];
	const commandRefsRaw = Array.isArray(record.commandRefs) ? record.commandRefs : [];

	const bindings: AttachmentBinding[] = [];
	for (const entry of bindingsRaw.slice(0, MAX_BINDINGS)) {
		if (!entry || typeof entry !== "object") continue;
		const binding = entry as Record<string, unknown>;
		if (typeof binding.word !== "string" || !binding.word.trim()) continue;
		const files = (Array.isArray(binding.files) ? binding.files : [])
			.slice(0, MAX_FILES_PER_BINDING)
			.map(parseRef)
			.filter((file): file is AttachmentRef => file !== null);
		if (files.length === 0) continue;
		const wordIndex = typeof binding.wordIndex === "number" && Number.isInteger(binding.wordIndex) && binding.wordIndex >= 0
			? binding.wordIndex
			: 0;
		bindings.push({ word: binding.word.trim(), wordIndex, files });
	}

	const loose = looseRaw
		.slice(0, MAX_LOOSE)
		.map(parseRef)
		.filter((file): file is AttachmentRef => file !== null);

	const sessionRefs = sessionRefsRaw
		.slice(0, MAX_SESSION_REFS)
		.map(parseSessionRef)
		.filter((ref): ref is SessionReference => ref !== null);

	const mcpRefs = mcpRefsRaw
		.slice(0, MAX_MCP_REFS)
		.map(parseMcpRef)
		.filter((ref): ref is McpReference => ref !== null);

	const commandRefs = commandRefsRaw
		.slice(0, MAX_COMMAND_REFS)
		.map(parseCommandRef)
		.filter((ref): ref is CommandReference => ref !== null);

	if (bindings.length === 0 && loose.length === 0 && sessionRefs.length === 0 && mcpRefs.length === 0 && commandRefs.length === 0) return null;
	return {
		bindings,
		loose,
		...(sessionRefs.length > 0 ? { sessionRefs } : {}),
		...(mcpRefs.length > 0 ? { mcpRefs } : {}),
		...(commandRefs.length > 0 ? { commandRefs } : {}),
	};
}

/** Async variant for request hot paths to avoid blocking `statSync` loops. */
export async function validateChatAttachmentsAsync(
	attachments: ChatAttachments,
	workspaceRoot: string,
): Promise<ChatAttachments> {
	const isUsable = async (path: string): Promise<boolean> => {
		const resolved = await resolveContainedPathAsync(workspaceRoot, path);
		if (!resolved) return false;
		try {
			return (await stat(resolved)).isFile();
		} catch {
			return false;
		}
	};

	const bindings = (await Promise.all(
		attachments.bindings.map(async (binding) => {
			const files = (await Promise.all(
				binding.files.map(async (file) => {
					const path = normalizeWorkspaceRelativePath(file.path);
					if (await isUsable(path)) return { ...file, path };
					logger.warn({ path: file.path, word: binding.word }, "chat attachment binding dropped: file missing or outside workspace");
					return null;
				}),
			)).filter((file): file is AttachmentRef => file !== null);
			return files.length > 0 ? { ...binding, files } : null;
		}),
	)).filter((binding): binding is AttachmentBinding => binding !== null);

	const loose = (await Promise.all(
		attachments.loose.map(async (file) => {
			const path = normalizeWorkspaceRelativePath(file.path);
			if (await isUsable(path)) return { ...file, path };
			logger.warn({ path: file.path }, "chat loose attachment dropped: file missing or outside workspace");
			return null;
		}),
	)).filter((file): file is AttachmentRef => file !== null);

	return {
		bindings,
		loose,
		...(attachments.sessionRefs?.length ? { sessionRefs: attachments.sessionRefs } : {}),
		...(attachments.mcpRefs?.length ? { mcpRefs: attachments.mcpRefs } : {}),
		...(attachments.commandRefs?.length ? { commandRefs: attachments.commandRefs } : {}),
	};
}

/**
 * Build the context block appended to the model-visible copy of the user's
 * message. Paths are workspace-relative (the agent's cwd), so tools such as
 * `parse_document` / `ocr_image` can open them directly. Also carries
 * referenced historical session metadata so the model receives real session IDs.
 */
export function buildAttachmentContext(attachments: ChatAttachments): string {
	const bindingLines = attachments.bindings.map((binding) => {
		const files = binding.files.map((file) => file.path).join("、");
		return `- 第${binding.wordIndex + 1}个「${binding.word}」→ ${files}`;
	});
	const looseLines = attachments.loose.map((file) => `- ${file.path}`);
	const sessionRefLines = (attachments.sessionRefs ?? []).map((ref) => `- 「${ref.name}」（sessionId: ${ref.sessionId}）`);
	const mcpRefLines = Array.from(new Set((attachments.mcpRefs ?? []).map((ref) => ref.serverName))).map((name) => `- ${name}`);

	const blocks: string[] = [];
	if (bindingLines.length > 0 || looseLines.length > 0) {
		const sections: string[] = [];
		if (bindingLines.length > 0) {
			sections.push(`绑定关系（按关键词在用户原文中的出现位置标记；关键词后列出的文件是用户明确指向的内容）：\n${bindingLines.join("\n")}`);
		}
		if (looseLines.length > 0) {
			sections.push(`普通附件：\n${looseLines.join("\n")}`);
		}
		blocks.push(`[用户本轮附带文件（路径均为当前工作区根目录下的相对路径；调用文件工具时请原样使用，不要添加工作区绝对路径、/ 或 ./ 前缀）：\n${sections.join("\n")}]`);
	}
	if (sessionRefLines.length > 0) {
		blocks.push(`[用户本轮引用的历史对话（如需查阅原对话详情，请结合标题与 sessionId 使用回忆/会话检索工具定位）：\n${sessionRefLines.join("\n")}]`);
	}
	if (mcpRefLines.length > 0) {
		blocks.push(`[用户本轮指定优先使用的 MCP 服务（请通过 mcp 工具按需发现并调用对应服务器的能力；若服务器尚未连接或需要授权，请按工具返回引导处理）：\n${mcpRefLines.join("\n")}]`);
	}
	return blocks.join("\n\n");
}
