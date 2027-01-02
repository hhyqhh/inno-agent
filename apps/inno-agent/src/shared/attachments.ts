/**
 * Structured chat attachment types shared across server routes, session models,
 * and the stream registry.
 */

export type AttachmentFileKind = "pdf" | "doc" | "xls" | "ppt" | "image" | "file";

export interface AttachmentRef {
	/** Workspace-relative path using forward slashes. */
	path: string;
	kind: AttachmentFileKind;
	source: "workspace" | "upload";
}

export interface AttachmentBinding {
	/** The literal keyword the user converted into a bubble. */
	word: string;
	/** Occurrence index of `word` in the visible message text (0-based). */
	wordIndex: number;
	files: AttachmentRef[];
}

export interface SessionReference {
	/** Referenced historical session ID (e.g. `2026-07-12_abc.jsonl`). */
	sessionId: string;
	/** Session display title captured when the bubble was sent. */
	name: string;
	/** Exact visible text placed in the prompt (e.g. `参考对话「...」`). */
	word: string;
	/** Occurrence index of `word` in the visible message text (0-based). */
	wordIndex: number;
}

export interface McpReference {
	/** Configured MCP server name (e.g. `github` or `weather`). */
	serverName: string;
	/** Exact visible text placed in the prompt (e.g. `使用 MCP「github」`). */
	word: string;
	/** Occurrence index of `word` in the visible message text (0-based). */
	wordIndex: number;
}

export interface CommandReference {
	/** Slash command name without the leading `/` (e.g. `wiki`, `skill:ppt`, or a registered prompt template). */
	command: string;
	/** Exact visible token placed in the prompt (e.g. `/wiki` or `/skill:ppt`). */
	word: string;
	/** Occurrence index of `word` in the visible message text (0-based). */
	wordIndex: number;
}

export interface ChatAttachments {
	bindings: AttachmentBinding[];
	loose: AttachmentRef[];
	sessionRefs?: SessionReference[];
	mcpRefs?: McpReference[];
	commandRefs?: CommandReference[];
}

export function hasChatAttachments(attachments?: ChatAttachments | null): boolean {
	if (!attachments) return false;
	return attachments.bindings.length > 0
		|| attachments.loose.length > 0
		|| (attachments.sessionRefs?.length ?? 0) > 0
		|| (attachments.mcpRefs?.length ?? 0) > 0
		|| (attachments.commandRefs?.length ?? 0) > 0;
}
