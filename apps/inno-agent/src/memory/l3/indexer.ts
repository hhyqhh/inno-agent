/**
 * L3 session indexer.
 *
 * Reads PI session JSONL files from the session directory, extracts user and
 * assistant text into retrievable chunks, and upserts them into the L3 store.
 *
 * PI owns the JSONL format (external package), so we only read it. Each line is
 * an event; we care about `message` events with role user/assistant and pull
 * their text blocks (thinking and toolCall noise are skipped — they bloat the
 * index and rarely help cross-conversation recall).
 *
 * Indexing is incremental at the file level: a session is re-indexed only when
 * its mtime changes. Chunk ids are stable (`${sessionId}:${ordinal}`) and
 * upserts are idempotent, so a full re-index of a changed file is safe and
 * cheap at personal scale.
 */

import { logger } from "../../logger.js";
import { open as openFile, readdir, stat as statFile } from "node:fs/promises";
import { readJsonlAsync } from "../../storage/file-store.js";
import { resolveContainedPathAsync } from "../../utils/path-safety.js";
import { basename } from "node:path";
import { selectActiveSessionEntries } from "../../shared/session-model.js";
import type { L3Chunk, L3Store } from "./sqlite-store.js";

/** Bump when the indexed conversation branch/message metadata changes. */
const SESSION_INDEX_VERSION = 3;
/** Cap a single chunk so one huge message can't dominate the index. */
const MAX_CHUNK_CHARS = 4000;

interface ExtractedMessage {
	role: "user" | "assistant";
	text: string;
	ts: number;
	entryId?: string;
}

/** Pull plain text out of a PI message content value (array of blocks or string). */
function textFromMessageContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const part of content) {
		if (!part || typeof part !== "object") continue;
		const block = part as Record<string, unknown>;
		// Index user-visible text only; skip thinking / toolCall / toolResult.
		if (block.type === "text" && typeof block.text === "string") {
			parts.push(block.text);
		}
	}
	return parts.join("\n").trim();
}

/**
 * Parse a session JSONL file into ordered user/assistant text messages.
 * Consecutive assistant text fragments (PI splits a turn across several lines)
 * are merged into one message per turn boundary.
 */
function extractMessages(entries: Record<string, unknown>[]): ExtractedMessage[] {
	const out: ExtractedMessage[] = [];

	let pendingAssistant: { text: string; ts: number; entryId?: string } | null = null;
	const flushAssistant = () => {
		if (pendingAssistant && pendingAssistant.text.trim()) {
			out.push({ role: "assistant", text: pendingAssistant.text.trim(), ts: pendingAssistant.ts, entryId: pendingAssistant.entryId });
		}
		pendingAssistant = null;
	};

	for (const entry of selectActiveSessionEntries(entries)) {
		if (entry.type !== "message" || !entry.message || typeof entry.message !== "object") continue;
		const message = entry.message as Record<string, unknown>;
		const entryId = typeof entry.id === "string" ? entry.id : undefined;
		const role = message.role;
		const tsStr = typeof entry.timestamp === "string" ? entry.timestamp : "";
		const ts = tsStr ? Date.parse(tsStr) : Date.now();

		if (role === "user") {
			flushAssistant();
			const text = textFromMessageContent(message.content);
			if (text) out.push({ role: "user", text, ts, entryId });
			continue;
		}
		if (role === "assistant") {
			const text = textFromMessageContent(message.content);
			if (text) {
				if (!pendingAssistant) pendingAssistant = { text, ts, entryId };
				else pendingAssistant.text += `\n${text}`;
			}
			if (pendingAssistant) {
				// The visible session parser uses the last assistant entry even when
				// it has no text. Keeping an earlier ID makes UI search drop the hit.
				pendingAssistant.ts = ts;
				pendingAssistant.entryId = entryId ?? pendingAssistant.entryId;
			}
			// Turn ended (not a tool-use continuation) → flush.
			if (typeof message.stopReason === "string" && message.stopReason !== "toolUse") {
				flushAssistant();
			}
			continue;
		}
		// toolResult and other roles are ignored for L3 indexing.
	}
	flushAssistant();
	return out;
}

/** Split overly long text into bounded chunks on paragraph/sentence edges. */
function splitLong(text: string): string[] {
	if (text.length <= MAX_CHUNK_CHARS) return [text];
	const pieces: string[] = [];
	let rest = text;
	while (rest.length > MAX_CHUNK_CHARS) {
		// Prefer a break near the limit (newline, then space).
		const window = rest.slice(0, MAX_CHUNK_CHARS);
		const nl = window.lastIndexOf("\n");
		const sp = window.lastIndexOf(" ");
		const cut = nl > MAX_CHUNK_CHARS * 0.6 ? nl : sp > MAX_CHUNK_CHARS * 0.6 ? sp : MAX_CHUNK_CHARS;
		pieces.push(rest.slice(0, cut).trim());
		rest = rest.slice(cut).trim();
	}
	if (rest) pieces.push(rest);
	return pieces.filter((p) => p.length > 0);
}

/** Build stable chunks for a single session file starting at `startOrdinal`. */
function buildChunks(sessionId: string, messages: ExtractedMessage[], startOrdinal = 0): L3Chunk[] {
	const chunks: L3Chunk[] = [];
	let ordinal = startOrdinal;
	for (const m of messages) {
		for (const piece of splitLong(m.text)) {
			chunks.push({
				id: `${sessionId}:${ordinal}`,
				sessionId,
				role: m.role,
				text: piece,
				ts: m.ts,
				entryId: m.entryId,
			});
			ordinal++;
		}
	}
	return chunks;
}

/**
 * Attempt to read only newly appended JSONL lines starting at `offset`.
 * Returns parsed entries and the new tip entry ID when the tail is a clean
 * linear append linked directly onto `expectedPrevEntryId`, or `null` to fall
 * back to a full re-index.
 */
async function readLinearTailEntries(
	filePath: string,
	offset: number,
	fileSize: number,
	expectedPrevEntryId: string,
): Promise<{ entries: Record<string, unknown>[]; lastEntryId: string } | null> {
	const byteLength = fileSize - offset;
	if (byteLength <= 0) return { entries: [], lastEntryId: expectedPrevEntryId };
	const handle = await openFile(filePath, "r");
	try {
		const buf = Buffer.allocUnsafe(byteLength);
		let totalRead = 0;
		while (totalRead < byteLength) {
			const { bytesRead } = await handle.read(buf, totalRead, byteLength - totalRead, offset + totalRead);
			if (bytesRead === 0) break;
			totalRead += bytesRead;
		}
		const text = buf.subarray(0, totalRead).toString("utf-8");
		const entries: Record<string, unknown>[] = [];
		for (const rawLine of text.split("\n")) {
			const trimmed = rawLine.trim();
			if (!trimmed) continue;
			const parsed = JSON.parse(trimmed) as Record<string, unknown>;
			if (!parsed || typeof parsed !== "object") return null;
			// Fall back to full re-index on any tree branch, edit branch, compaction, or session header event.
			if (
				parsed.type === "branch_summary"
				|| parsed.type === "compaction"
				|| parsed.type === "session"
				|| (parsed.type === "custom" && parsed.customType === "inno_edit_branch")
			) {
				return null;
			}
			entries.push(parsed);
		}
		if (entries.length === 0) return { entries: [], lastEntryId: expectedPrevEntryId };
		// Verify linear parent chain across BOTH the previous tip and within the tail,
		// and ensure the first message starts on a clean user turn boundary so it cannot
		// merge with a previous assistant message or append onto an abandoned branch.
		let firstMessageRole: unknown;
		let prevId = expectedPrevEntryId || undefined;
		for (const entry of entries) {
			const id = typeof entry.id === "string" ? entry.id : undefined;
			const parentId = typeof entry.parentId === "string" ? entry.parentId : undefined;
			if (parentId !== undefined && prevId !== parentId) {
				// Non-linear branch (including PI-native branch off an ancestor) -> full tree walk.
				return null;
			}
			if (id) {
				prevId = id;
			}
			if (firstMessageRole === undefined && entry.type === "message" && entry.message && typeof entry.message === "object") {
				firstMessageRole = (entry.message as Record<string, unknown>).role;
			}
		}
		// Only incremental-append when the tail starts with a user message (or has no messages at all).
		if (firstMessageRole !== undefined && firstMessageRole !== "user") {
			return null;
		}
		return { entries, lastEntryId: prevId ?? "" };
	} catch {
		return null;
	} finally {
		await handle.close();
	}
}

async function confirmFileUnchangedBeforeCommit(
	store: L3Store,
	sessionId: string,
	filePath: string,
	expectedSize: number,
	expectedMtimeMs: number,
): Promise<"commit" | "deleted" | "changed"> {
	let currentStat;
	try {
		currentStat = await statFile(filePath);
	} catch (err) {
		if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
			store.deleteSession(sessionId);
			return "deleted";
		}
		return "changed";
	}
	if (!currentStat.isFile() || currentStat.size === 0) {
		store.deleteSession(sessionId);
		return "deleted";
	}
	if (currentStat.size !== expectedSize || Math.floor(currentStat.mtimeMs) !== expectedMtimeMs) {
		return "changed";
	}
	return "commit";
}

/**
 * Index a single session file into the store. Skips work when the file's mtime
 * is unchanged since the last index. Uses incremental tail indexing when the
 * session grew by a linear turn append, falling back to full atomic re-index
 * on branch/truncation/version changes. Returns the number of chunks written.
 */
export async function indexSession(store: L3Store, filePath: string): Promise<number> {
	const sessionId = basename(filePath);

	for (let attempt = 0; attempt < 2; attempt++) {
		let stat;
		try {
			stat = await statFile(filePath);
		} catch (err) {
			if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
				store.deleteSession(sessionId);
				return 0;
			}
			logger.warn("failed to stat session file for indexing");
			return 0;
		}
		if (!stat.isFile() || stat.size === 0) return 0;

		const mtimeMs = Math.floor(stat.mtimeMs);
		const prev = store.getIndexState(sessionId);
		if (
			prev
			&& prev.lastMtimeMs === mtimeMs
			&& prev.lastOffset === stat.size
			&& prev.indexVersion === SESSION_INDEX_VERSION
		) return 0; // unchanged

		// Fast path: linear tail append on an already-indexed session whose tip entryId is known.
		if (
			prev
			&& prev.indexVersion === SESSION_INDEX_VERSION
			&& prev.lastEntryId !== undefined
			&& prev.lastOffset > 0
			&& stat.size > prev.lastOffset
		) {
			const tail = await readLinearTailEntries(filePath, prev.lastOffset, stat.size, prev.lastEntryId);
			if (tail !== null) {
				const tailMessages = extractMessages(tail.entries);
				const newChunks = buildChunks(sessionId, tailMessages, prev.chunkCount);
				const status = await confirmFileUnchangedBeforeCommit(store, sessionId, filePath, stat.size, mtimeMs);
				if (status === "deleted") return 0;
				if (status === "changed") continue;
				store.appendSessionChunksAtomic(
					sessionId,
					newChunks,
					stat.size,
					mtimeMs,
					prev.chunkCount + newChunks.length,
					SESSION_INDEX_VERSION,
					tail.lastEntryId,
				);
				return newChunks.length;
			}
		}

		let messages: ExtractedMessage[];
		let lastEntryId = "";
		try {
			const rawEntries = await readJsonlAsync<Record<string, unknown>>(filePath);
			for (let i = rawEntries.length - 1; i >= 0; i -= 1) {
				const id = rawEntries[i]?.id;
				if (typeof id === "string" && id) {
					lastEntryId = id;
					break;
				}
			}
			messages = extractMessages(rawEntries);
		} catch (err) {
			if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
				store.deleteSession(sessionId);
				return 0;
			}
			logger.warn("[L3] failed to read session for indexing");
			return 0;
		}

		const status = await confirmFileUnchangedBeforeCommit(store, sessionId, filePath, stat.size, mtimeMs);
		if (status === "deleted") return 0;
		if (status === "changed") continue;

		const chunks = buildChunks(sessionId, messages);
		// Full atomic re-index in a single transaction (delete + upsert + index_state).
		store.replaceSessionAtomic(sessionId, chunks, stat.size, mtimeMs, SESSION_INDEX_VERSION, lastEntryId);
		return chunks.length;
	}

	logger.warn({ sessionId }, "[L3] skipped indexing after concurrent file updates");
	return 0;
}

/**
 * Backfill the store from all session files in the directory. Returns a summary
 * of how many sessions were (re)indexed and total chunks written.
 */
export async function indexAllSessions(store: L3Store, sessionDir: string): Promise<{ sessions: number; chunks: number }> {
	let entries: string[];
	try {
		entries = await readdir(sessionDir);
	} catch {
		logger.warn("failed to read session directory for backfill");
		return { sessions: 0, chunks: 0 };
	}
	let sessions = 0;
	let chunks = 0;
	for (const name of entries) {
		if (!name.endsWith(".jsonl")) continue;
		const path = await resolveContainedPathAsync(sessionDir, name);
		if (!path) continue;
		const written = await indexSession(store, path);
		if (written > 0) {
			sessions++;
			chunks += written;
		}
	}
	// Refresh the live directory snapshot immediately before pruning so a session
	// created while the scan was running is never treated as an orphan.
	let pruneEntries: string[];
	try {
		pruneEntries = await readdir(sessionDir);
	} catch {
		pruneEntries = entries;
	}
	const liveSessionIds = new Set(pruneEntries.filter((name) => name.endsWith(".jsonl")));
	for (const indexedId of store.listIndexedSessionIds()) {
		if (!liveSessionIds.has(indexedId)) {
			store.deleteSession(indexedId);
		}
	}
	return { sessions, chunks };
}
