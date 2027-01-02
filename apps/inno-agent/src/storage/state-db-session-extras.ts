/**
 * Storage queries and transactional writes for session commands, attachments,
 * IM channel chat-session bindings, and full per-session SQLite cleanup
 * (`SCHEMA_V5`).
 *
 * Leaf-level `storage/` module: MUST NOT import outside `storage/` or `node:*`.
 */

import type {
	SessionAgentCommandRow,
	SessionAttachmentStateRow,
	SqliteDatabase,
} from "./state-db-schema.js";

type PrepareExtrasStmt = (sql: string) => ReturnType<SqliteDatabase["prepare"]>;
type RunExtrasTx = <T>(fn: () => T) => T;

const SQL_LIST_AGENT_COMMANDS = `
	SELECT command_content, expanded_content
	FROM session_agent_commands
	WHERE session_id = ?
	ORDER BY id ASC
`;
const SQL_ALL_AGENT_COMMANDS = `
	SELECT session_id, command_content, expanded_content
	FROM session_agent_commands
	ORDER BY id ASC
`;
const SQL_INSERT_AGENT_COMMAND = `
	INSERT INTO session_agent_commands(session_id, command_content, expanded_content, created_at)
	VALUES (?, ?, ?, ?)
`;
const SQL_DELETE_AGENT_COMMANDS = "DELETE FROM session_agent_commands WHERE session_id = ?";

const SQL_LIST_ATTACHMENTS = `
	SELECT prompt_content, attachments_json, timestamp, workspace_id
	FROM session_attachments
	WHERE session_id = ?
	ORDER BY id ASC
`;
const SQL_ALL_ATTACHMENTS = `
	SELECT session_id, prompt_content, attachments_json, timestamp, workspace_id
	FROM session_attachments
	ORDER BY id ASC
`;
const SQL_INSERT_ATTACHMENT = `
	INSERT INTO session_attachments(session_id, prompt_content, attachments_json, timestamp, workspace_id)
	VALUES (?, ?, ?, ?, ?)
`;
const SQL_DELETE_ATTACHMENTS = "DELETE FROM session_attachments WHERE session_id = ?";

const SQL_GET_CHAT_SESSION = "SELECT session_id FROM channel_chat_sessions WHERE chat_key = ?";
const SQL_ALL_CHAT_SESSIONS = "SELECT chat_key, session_id FROM channel_chat_sessions";
const SQL_UPSERT_CHAT_SESSION = `
	INSERT INTO channel_chat_sessions(chat_key, session_id, updated_at)
	VALUES (?, ?, ?)
	ON CONFLICT(chat_key) DO UPDATE SET
		session_id = excluded.session_id,
		updated_at = excluded.updated_at
`;
const SQL_DELETE_CHAT_SESSION = "DELETE FROM channel_chat_sessions WHERE chat_key = ?";
const SQL_DELETE_CHAT_SESSIONS_BY_SESSION = "DELETE FROM channel_chat_sessions WHERE session_id = ?";

const SESSION_SCOPED_DELETE_SQL = [
	"DELETE FROM session_topics WHERE session_id = ?",
	"DELETE FROM session_channels WHERE session_id = ?",
	"DELETE FROM session_questions WHERE session_id = ?",
	"DELETE FROM session_archives WHERE session_id = ?",
	"DELETE FROM session_context_usage WHERE session_id = ?",
	"DELETE FROM workspace_file_activities WHERE session_id = ?",
	"DELETE FROM workspace_activity_sessions WHERE session_id = ?",
	"DELETE FROM operation_ledger WHERE session_id = ?",
	SQL_DELETE_AGENT_COMMANDS,
	SQL_DELETE_ATTACHMENTS,
	SQL_DELETE_CHAT_SESSIONS_BY_SESSION,
	"DELETE FROM session_workspaces WHERE session_id = ?",
	"DELETE FROM turn_ledger WHERE session_id = ?",
] as const;

function mapAgentCommandRow(row: Record<string, unknown>): SessionAgentCommandRow {
	return {
		commandContent: String(row.command_content),
		expandedContent: String(row.expanded_content),
	};
}

function mapAttachmentRow(row: Record<string, unknown>): SessionAttachmentStateRow {
	return {
		promptContent: String(row.prompt_content),
		attachmentsJson: typeof row.attachments_json === "string" ? row.attachments_json : "{}",
		timestamp: Number(row.timestamp ?? 0),
		...(typeof row.workspace_id === "string" && row.workspace_id ? { workspaceId: row.workspace_id } : {}),
	};
}

export function createSessionExtrasStore(stmt: PrepareExtrasStmt, runTx: RunExtrasTx) {
	return {
		listAgentCommands(sessionId: string): SessionAgentCommandRow[] {
			if (!sessionId) return [];
			return stmt(SQL_LIST_AGENT_COMMANDS).all(sessionId).map(mapAgentCommandRow);
		},

		listAllAgentCommands(): Record<string, SessionAgentCommandRow[]> {
			const out: Record<string, SessionAgentCommandRow[]> = {};
			for (const row of stmt(SQL_ALL_AGENT_COMMANDS).all()) {
				const sessionId = String(row.session_id);
				(out[sessionId] ??= []).push(mapAgentCommandRow(row));
			}
			return out;
		},

		appendAgentCommand(sessionId: string, entry: SessionAgentCommandRow, createdAt = new Date().toISOString()): void {
			if (!sessionId) return;
			runTx(() => {
				stmt(SQL_INSERT_AGENT_COMMAND).run(sessionId, entry.commandContent, entry.expandedContent, createdAt);
			});
		},

		deleteAgentCommands(sessionId: string): number {
			if (!sessionId) return 0;
			return runTx(() => stmt(SQL_DELETE_AGENT_COMMANDS).run(sessionId).changes);
		},

		listAttachments(sessionId: string): SessionAttachmentStateRow[] {
			if (!sessionId) return [];
			return stmt(SQL_LIST_ATTACHMENTS).all(sessionId).map(mapAttachmentRow);
		},

		listAllAttachments(): Record<string, SessionAttachmentStateRow[]> {
			const out: Record<string, SessionAttachmentStateRow[]> = {};
			for (const row of stmt(SQL_ALL_ATTACHMENTS).all()) {
				const sessionId = String(row.session_id);
				(out[sessionId] ??= []).push(mapAttachmentRow(row));
			}
			return out;
		},

		appendAttachment(sessionId: string, entry: SessionAttachmentStateRow): void {
			if (!sessionId) return;
			runTx(() => {
				stmt(SQL_INSERT_ATTACHMENT).run(
					sessionId,
					entry.promptContent,
					entry.attachmentsJson,
					entry.timestamp,
					entry.workspaceId ?? null,
				);
			});
		},

		deleteAttachments(sessionId: string): number {
			if (!sessionId) return 0;
			return runTx(() => stmt(SQL_DELETE_ATTACHMENTS).run(sessionId).changes);
		},

		getChatSession(chatKey: string): string | null {
			if (!chatKey) return null;
			const row = stmt(SQL_GET_CHAT_SESSION).get(chatKey);
			return typeof row?.session_id === "string" && row.session_id ? row.session_id : null;
		},

		listChatSessions(): Record<string, string> {
			const out: Record<string, string> = {};
			for (const row of stmt(SQL_ALL_CHAT_SESSIONS).all()) {
				if (typeof row.chat_key === "string" && typeof row.session_id === "string" && row.chat_key && row.session_id) {
					out[row.chat_key] = row.session_id;
				}
			}
			return out;
		},

		setChatSession(chatKey: string, sessionId: string, updatedAt = new Date().toISOString()): void {
			if (!chatKey || !sessionId) return;
			runTx(() => {
				stmt(SQL_UPSERT_CHAT_SESSION).run(chatKey, sessionId, updatedAt);
			});
		},

		deleteChatSession(chatKey: string): number {
			if (!chatKey) return 0;
			return runTx(() => stmt(SQL_DELETE_CHAT_SESSION).run(chatKey).changes);
		},

		deleteChatSessionsForSession(sessionId: string): number {
			if (!sessionId) return 0;
			return runTx(() => stmt(SQL_DELETE_CHAT_SESSIONS_BY_SESSION).run(sessionId).changes);
		},

		deleteAllForSession(sessionId: string): void {
			if (!sessionId) return;
			runTx(() => {
				for (const sql of SESSION_SCOPED_DELETE_SQL) {
					stmt(sql).run(sessionId);
				}
			});
		},
	};
}
