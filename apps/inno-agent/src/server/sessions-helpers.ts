import { stat } from "node:fs/promises";
import { join } from "node:path";
import {
	mergeChannels,
	TOPIC_UPGRADE_MESSAGE_THRESHOLD,
	type SessionChannel,
	type SessionChannelMetadata,
	type SessionMessageSummary,
	type SessionSummary,
	type SessionTopicMetadata,
} from "../shared/session-model.js";
import { readJsonAsync, scheduleJsonUpdate } from "../storage/file-store.js";
import { getOpenStateDb, getOrOpenStateDbSync, openStateDb } from "../storage/state-db.js";
import type { WorkspaceRegistry } from "../workspace/workspace-registry.js";

function sessionArchiveMetadataPath(dataDir: string): string {
	return join(dataDir, "sessions", "archives.json");
}

export async function readSessionArchiveMetadataFallbackAsync(dataDir: string): Promise<Record<string, boolean>> {
	const db = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: false });
	if (db) return db.getAllSessionArchives();
	return readJsonAsync<Record<string, boolean>>(sessionArchiveMetadataPath(dataDir), {});
}

export async function setSessionArchivedFallbackAsync(dataDir: string, id: string, archived: boolean): Promise<void> {
	const db = archived
		? (getOpenStateDb(dataDir) ?? await openStateDb(dataDir))
		: (getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: false }));
	if (db) {
		db.setSessionArchived(id, archived);
		return;
	}
	const path = sessionArchiveMetadataPath(dataDir);
	const current = await readJsonAsync<Record<string, boolean>>(path, {});
	if (!archived && !(id in current)) return;
	void scheduleJsonUpdate<Record<string, boolean>>(
		path,
		{},
		(disk) => {
			if (archived) return { ...disk, [id]: true };
			if (!(id in disk)) return disk;
			const next = { ...disk };
			delete next[id];
			return next;
		},
	);
}

export async function fileExistsAsync(filePath: string): Promise<boolean> {
	try {
		await stat(filePath);
		return true;
	} catch {
		return false;
	}
}

export async function mapWithLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const results = new Array<R>(items.length);
	let cursor = 0;
	const workerCount = Math.min(limit, items.length);
	await Promise.all(Array.from({ length: workerCount }, async () => {
		while (cursor < items.length) {
			const idx = cursor++;
			results[idx] = await fn(items[idx]!);
		}
	}));
	return results;
}

/** Format an ISO date string for display; returns "—" on invalid input. */
function safeFormatDate(iso: string): string {
	const t = Date.parse(iso);
	if (Number.isNaN(t)) return "—";
	return new Date(t).toISOString().replace("T", " ").replace(/\.\d+Z$/, "Z");
}

/** Pretty JSON.stringify with a fallback for non-serializable values. */
function safeStringify(value: unknown): string {
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		return String(value);
	}
}

/**
 * Serialize a parsed session (summary + merged messages) into a review-friendly
 * Markdown document.
 */
export function sessionToMarkdown(
	summary: SessionSummary,
	messages: SessionMessageSummary[],
): string {
	const lines: string[] = [];
	const title = summary.name?.trim() || "未命名对话";
	lines.push(`# ${title}`, "");
	const createdAt = safeFormatDate(summary.createdAt);
	const updatedAt = safeFormatDate(summary.updatedAt);
	const channels = summary.channels.length > 0 ? summary.channels.join("、") : "—";
	lines.push(
		`> 共 ${messages.length} 条消息 · 渠道：${channels}`,
		`> 创建：${createdAt} · 更新：${updatedAt}`,
		`> 导出：${new Date().toISOString()}`,
		"",
		"---",
		"",
	);
	for (const msg of messages) {
		const time = safeFormatDate(new Date(msg.timestamp).toISOString());
		if (msg.role === "user") {
			lines.push(`## 🧑 用户`, "");
			lines.push(`*${time}*`, "");
		} else {
			lines.push(`## 🤖 助手`, "");
			lines.push(`*${time}*`, "");
		}
		if (msg.content.trim()) {
			lines.push(msg.content.trim(), "");
		}
		if (msg.images && msg.images.length > 0) {
			for (const img of msg.images) {
				if (img.previewUrl) {
					lines.push(`![image](${img.previewUrl})`, "");
				}
			}
		}
		if (msg.thinking && msg.thinking.trim()) {
			lines.push(
				"<details><summary>💭 思考过程</summary>",
				"",
				msg.thinking.trim(),
				"",
				"</details>",
				"",
			);
		}
		if (msg.tools && msg.tools.length > 0) {
			for (const tool of msg.tools) {
				const tag = tool.isError ? "❌" : "🔧";
				lines.push(
					`<details><summary>${tag} 工具调用：${tool.toolName}</summary>`,
					"",
					"**参数：**",
					"",
					"```json",
					safeStringify(tool.args),
					"```",
					"",
				);
				if (tool.result !== undefined) {
					lines.push("**结果：**", "", "```json", safeStringify(tool.result), "```", "");
				}
				lines.push("</details>", "");
			}
		}
	}
	return lines.join("\n");
}

function deriveOrigin(meta: { channels: SessionChannel[]; origin?: SessionChannel } | undefined): SessionChannel {
	if (meta?.origin) return meta.origin;
	const nonWeb = (meta?.channels ?? []).find((c) => c !== "web");
	return nonWeb ?? "web";
}

function fallbackChannelFromWorkspace(boundWorkspaceId?: string): SessionChannel {
	if (!boundWorkspaceId || boundWorkspaceId === "channel-cli") return "cli";
	if (boundWorkspaceId === "channel-feishu") return "feishu";
	if (boundWorkspaceId === "channel-wechat") return "wechat";
	if (boundWorkspaceId === "channel-qq") return "qq";
	return "web";
}

export async function boundWorkspaceIdForAsync(
	workspaceRegistry: WorkspaceRegistry,
	sessionId: string,
	sessionWorkspaceMap?: Record<string, string> | null,
): Promise<string | undefined> {
	if (sessionWorkspaceMap && typeof sessionWorkspaceMap === "object") {
		return Object.hasOwn(sessionWorkspaceMap, sessionId) ? sessionWorkspaceMap[sessionId] : undefined;
	}
	return await workspaceRegistry.isSessionBoundAsync(sessionId)
		? workspaceRegistry.getSessionWorkspaceIdAsync(sessionId)
		: undefined;
}

/** Exported for tests — pure merge of a listing summary with recorded channel metadata. */
export function withRecordedChannels(
	summary: SessionSummary,
	metadata: SessionChannelMetadata,
	boundWorkspaceId?: string,
): SessionSummary {
	const meta = metadata[summary.id];
	const explicit = meta?.channels ?? [];
	if (explicit.length > 0) {
		const contentChannels = summary.channels;
		return { ...summary, channels: mergeChannels(contentChannels, explicit), origin: deriveOrigin(meta) };
	}
	const channels = summary.channels.length > 0 ? summary.channels : [fallbackChannelFromWorkspace(boundWorkspaceId)];
	return {
		...summary,
		channels,
		origin: deriveOrigin({ channels }),
	};
}

/** Exported for tests — pure merge of a listing summary with recorded topic metadata. */
export function withRecordedTopic(summary: SessionSummary, metadata: SessionTopicMetadata): SessionSummary {
	const recorded = metadata[summary.id];
	const topic = recorded?.topic?.trim();
	if (!topic) return { ...summary, hasTopic: false, topicPendingUpgrade: false };
	const topicPendingUpgrade = recorded.generated === true
		&& recorded.upgraded !== true
		&& summary.messageCount >= TOPIC_UPGRADE_MESSAGE_THRESHOLD;
	return { ...summary, name: topic, hasTopic: true, topicPendingUpgrade };
}

export async function bindCliSessionWorkspaceAsync(
	workspaceRegistry: WorkspaceRegistry,
	summary: SessionSummary,
	sessionWorkspaceMap?: Record<string, string> | null,
): Promise<SessionSummary> {
	if (summary.origin !== "cli") return summary;
	try {
		const alreadyBound = sessionWorkspaceMap && typeof sessionWorkspaceMap === "object"
			? Object.hasOwn(sessionWorkspaceMap, summary.id)
			: await workspaceRegistry.isSessionBoundAsync(summary.id);
		if (!alreadyBound) {
			const ws = await workspaceRegistry.ensureChannelWorkspaceAsync("cli");
			await workspaceRegistry.bindSessionAsync(summary.id, ws.id);
		}
	} catch {
		// best-effort — never fail the listing on a binding hiccup
	}
	return summary;
}
