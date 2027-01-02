import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { opt, str } from "@earendil-works/pi-schema";
import { ChannelRegistry, FileSendNotSupportedError, type OutboundTargetAuthorizer } from "./channel.js";
import type { ChannelName } from "./types.js";
import type { StateDb } from "../storage/state-db.js";
import type { WorkspaceRegistry } from "../workspace/workspace-registry.js";
import { defineInnoTool, toolObj } from "../shared/define-inno-tool.js";
import { incCounter } from "../telemetry/local-telemetry.js";
import { resolveContainedPathAsync } from "../utils/path-safety.js";
import { channelsLogger as logger } from "../logger.js";

interface ChannelOutboxResult {
	text: string;
	details: Record<string, unknown>;
}

interface ChannelOutboxRecord {
	status: "pending" | "completed" | "failed";
	result?: ChannelOutboxResult;
}

/**
 * Lightweight outbox ledger for `send_file_to_channel` so replayed tool calls
 * with the same `(sessionId, toolCallId)` return the cached delivery outcome
 * instead of sending a duplicate file.
 */
export interface ChannelOutboxStore {
	load(sessionId: string, operationId: string): ChannelOutboxRecord | null;
	prepare(input: {
		sessionId: string;
		operationId: string;
		channel: ChannelName;
		chatId: string;
		filePath: string;
		fileName?: string;
	}): void;
	complete(sessionId: string, operationId: string, result: ChannelOutboxResult): void;
	fail(sessionId: string, operationId: string, error: string): void;
}

export function createStateDbChannelOutbox(getDb: () => StateDb | null): ChannelOutboxStore {
	return {
		load(sessionId, operationId) {
			const db = getDb();
			if (!db || db.isClosed()) return null;
			const row = db.getOperation("channel_outbox", sessionId, operationId);
			if (!row) return null;
			let result: ChannelOutboxResult | undefined;
			if (row.resultJson) {
				try {
					const parsed = JSON.parse(row.resultJson) as Partial<ChannelOutboxResult>;
					if (typeof parsed.text === "string" && parsed.details && typeof parsed.details === "object") {
						result = { text: parsed.text, details: parsed.details };
					}
				} catch {
					// Ignore malformed cached result.
				}
			}
			const status = row.status === "completed" ? "completed" : row.status === "failed" ? "failed" : "pending";
			return { status, ...(result ? { result } : {}) };
		},
		prepare(input) {
			const db = getDb();
			if (!db || db.isClosed()) return;
			db.upsertOperationPending({
				kind: "channel_outbox",
				sessionId: input.sessionId,
				operationId: input.operationId,
				payloadJson: JSON.stringify({
					channel: input.channel,
					chatId: input.chatId,
					filePath: input.filePath,
					...(input.fileName ? { fileName: input.fileName } : {}),
				}),
			});
		},
		complete(sessionId, operationId, result) {
			const db = getDb();
			if (!db || db.isClosed()) return;
			db.completeOperation({
				kind: "channel_outbox",
				sessionId,
				operationId,
				status: "completed",
				resultJson: JSON.stringify(result),
			});
		},
		fail(sessionId, operationId, error) {
			const db = getDb();
			if (!db || db.isClosed()) return;
			db.completeOperation({
				kind: "channel_outbox",
				sessionId,
				operationId,
				status: "failed",
				resultJson: JSON.stringify({ error }),
			});
		},
	};
}

export interface ChannelToolsDeps {
	channelRegistry: ChannelRegistry;
	/** Resolve workspace files for the active session (server mode). */
	workspaceRegistry?: WorkspaceRegistry;
	getCurrentSessionId?: () => string;
	/** Fallback workspace root (CLI / no registry). */
	workspaceDir: string;
	/**
	 * Tag the active session as having interacted with a channel. Called after a
	 * successful file send so the session picks up the channel badge in the UI.
	 */
	recordChannelInteraction?: (channel: ChannelName) => void;
	/** Optional durable outbox preventing duplicate sends for replayed toolCallIds. */
	outbox?: ChannelOutboxStore;
	/** Optional interactive approval callback for explicit chatIds outside the verified allowlist. */
	authorizeOutboundTarget?: OutboundTargetAuthorizer;
}

/**
 * Resolve the active session's workspace directory. Falls back to the runtime
 * workspace root when no registry/session mapping is available (CLI mode).
 */
async function resolveWorkspaceDirAsync(deps: ChannelToolsDeps): Promise<string> {
	if (deps.workspaceRegistry && deps.getCurrentSessionId) {
		try {
			const sessionId = deps.getCurrentSessionId();
			if (sessionId) {
				const workspaceId = await deps.workspaceRegistry.getSessionWorkspaceIdAsync(sessionId);
				const dir = await deps.workspaceRegistry.resolveWorkspaceDirByIdAsync(workspaceId);
				if (dir) return dir;
			}
		} catch (err) {
			logger.warn({ err }, "failed to resolve workspace dir, falling back to root");
			// fall through to runtime workspace root
		}
	}
	return deps.workspaceDir;
}

/**
 * Create channel-facing tools. Currently exposes `send_file_to_channel`, which
 * pushes a workspace file out to a chat channel (Feishu, etc.).
 */
export function createChannelTools(deps: ChannelToolsDeps): ToolDefinition[] {
	const sendFileTool = defineInnoTool({
		name: "send_file_to_channel",
		label: "发送文件到渠道",
		exposure: "deferred",
		namespace: { name: "channels", description: "Send workspace files to connected chat channels (Feishu, QQ, WeChat, WeCom)" },
		annotations: { readOnly: false, idempotent: true, external: true },
		description:
			"把工作区里的某个文件发送到聊天渠道（支持 feishu/wechat/qq/wecom）。" +
			"当用户说「把 xxx 文件发给我」「发送到飞书/微信」「整理好后推给我」时调用。" +
			"filePath 必须是相对于当前工作区的路径，发送前先确认文件确实存在。" +
			"channel 缺省时：若只启用一个渠道或消息带 `[消息来源渠道: …]` 则自动使用，否则按用户自然语言指定；多渠道且无法判断时先询问用户。" +
			"注意：微信(iLink) 暂不支持发送文件（明确告知限制并可建议改用飞书）；若未配置任何渠道，如实转达工具提示，不要假装已发送。",
		parameters: toolObj({
			filePath: str({ description: "要发送的文件路径（相对于当前工作区）" }),
			channel: opt(
				StringEnum(["feishu", "wechat", "qq", "wecom"] as const, {
					description: "目标渠道（可选）。缺省时使用已注册渠道的默认推送目标。",
				}),
			),
			chatId: opt(
				str({ description: "推送目标 chat_id（可选）。缺省时使用该渠道的默认目标。" }),
			),
			fileName: opt(
				str({ description: "发送时显示的文件名（可选），默认用文件本身的名字。" }),
			),
		}),
		async execute(toolCallId, params) {
			const sessionId = deps.getCurrentSessionId?.() ?? "";
			const operationId = sessionId && toolCallId
				? `send_file_to_channel:${sessionId}:${toolCallId}`
				: "";

			// Replay-safe outbox check: return the cached delivery result without
			// sending the file a second time when this tool call already completed.
			if (operationId && deps.outbox) {
				try {
					const prior = deps.outbox.load(sessionId, operationId);
					if (prior?.status === "completed" && prior.result) {
						incCounter("inno_channel_file_send_deduped_total");
						return {
							content: [{ type: "text" as const, text: prior.result.text }],
							details: prior.result.details,
						};
					}
				} catch (err) {
					logger.warn({ err, operationId }, "channel outbox lookup failed; proceeding with send");
				}
			}

			const registered = deps.channelRegistry.all();
			if (registered.length === 0) {
				return {
					content: [{
						type: "text" as const,
						text: "你还没有配置任何消息渠道，无法发送文件。请先在设置里启用并配置飞书或微信等渠道后重试。",
					}],
					details: { error: "no_channels_configured" } as Record<string, unknown>,
				};
			}

			// Resolve the target channel: explicit param → unique registered channel.
			let channelName: ChannelName | undefined = params.channel as ChannelName | undefined;
			if (!channelName) {
				if (registered.length === 1) {
					channelName = registered[0].name as ChannelName;
				} else {
					const names = registered.map((c) => c.name).join("、");
					return {
						content: [{
							type: "text" as const,
							text: `你启用了多个渠道（${names}）。请告诉我要发送到哪个渠道，或在调用时指定 channel 参数。`,
						}],
						details: { error: "channel_ambiguous", available: registered.map((c) => c.name) } as Record<string, unknown>,
					};
				}
			}

			const channel = deps.channelRegistry.get(channelName);
			if (!channel) {
				return {
					content: [{
						type: "text" as const,
						text: `渠道「${channelName}」尚未启用或配置，无法发送文件。请先在设置里启用并配置该渠道。`,
					}],
					details: { error: "channel_not_registered", channel: channelName } as Record<string, unknown>,
				};
			}

			if (!channel.sendFile) {
				return {
					content: [{
						type: "text" as const,
						text: `渠道「${channelName}」暂不支持发送文件。`,
					}],
					details: { error: "file_send_not_supported", channel: channelName } as Record<string, unknown>,
				};
			}

			// Resolve the push target and guard explicit overrides outside the verified inbound allowlist.
			const explicitChatId = params.chatId?.trim();
			const chatId = explicitChatId
				|| deps.channelRegistry.getDefaultTarget(channelName)?.chatId;
			if (!chatId) {
				return {
					content: [{
						type: "text" as const,
						text: `还不知道该把文件发到「${channelName}」的哪个会话。请先从该渠道给我发一条消息（用于绑定默认目标），或在调用时指定 chatId。`,
					}],
					details: { error: "no_target", channel: channelName } as Record<string, unknown>,
				};
			}
			if (explicitChatId && !deps.channelRegistry.isAuthorizedTarget(channelName, explicitChatId)) {
				const approval = deps.authorizeOutboundTarget
					? await deps.authorizeOutboundTarget({ toolName: "send_file_to_channel", channel: channelName, chatId: explicitChatId })
					: { allowed: false, reason: "该 chatId 不在已验证的历史入站会话白名单中，且当前会话不支持交互审批。" };
				if (!approval.allowed) {
					return {
						content: [{
							type: "text" as const,
							text: approval.reason || `目标会话「${explicitChatId}」不在「${channelName}」已授权白名单内，已拒绝发送文件。请先从该会话发送一条消息以完成授权，或在 Web 会话中审批。`,
						}],
						details: { error: "unauthorized_target", channel: channelName, chatId: explicitChatId } as Record<string, unknown>,
					};
				}
			}

			// Resolve and validate the file path within the workspace (including symlink containment).
			const workspaceDir = await resolveWorkspaceDirAsync(deps);
			const resolved = params.filePath.trim()
				? await resolveContainedPathAsync(workspaceDir, params.filePath.trim())
				: null;
			if (!resolved) {
				return {
					content: [{
						type: "text" as const,
						text: `文件路径不合法或超出了工作区范围：${params.filePath}`,
					}],
					details: { error: "invalid_path", filePath: params.filePath } as Record<string, unknown>,
				};
			}
			let isRegularFile = false;
			try {
				isRegularFile = (await stat(resolved)).isFile();
			} catch {
				isRegularFile = false;
			}
			if (!isRegularFile) {
				return {
					content: [{
						type: "text" as const,
						text: `工作区里找不到这个文件：${params.filePath}`,
					}],
					details: { error: "file_not_found", filePath: params.filePath } as Record<string, unknown>,
				};
			}

			if (operationId && deps.outbox) {
				try {
					deps.outbox.prepare({
						sessionId,
						operationId,
						channel: channelName,
						chatId,
						filePath: params.filePath,
						...(params.fileName ? { fileName: params.fileName } : {}),
					});
				} catch (err) {
					logger.warn({ err, operationId }, "channel outbox prepare failed; proceeding with send");
				}
			}

			incCounter("inno_channel_file_sends_total");
			try {
				await channel.sendFile({ channel: channelName, chatId }, resolved, params.fileName);
			} catch (err) {
				incCounter("inno_channel_file_send_errors_total");
				if (operationId && deps.outbox) {
					try {
						deps.outbox.fail(sessionId, operationId, err instanceof Error ? err.message : String(err));
					} catch {
						// Best effort.
					}
				}
				logger.warn({ err, channel: channelName, fileName: basename(resolved) }, "send_file_to_channel tool failed");
				if (err instanceof FileSendNotSupportedError) {
					return {
						content: [{ type: "text" as const, text: err.message }],
						details: { error: "file_send_not_supported", channel: channelName } as Record<string, unknown>,
					};
				}
				const msg = err instanceof Error ? err.message : String(err);
				return {
					content: [{
						type: "text" as const,
						text: `发送文件到「${channelName}」失败：${msg}`,
					}],
					details: { error: "send_failed", channel: channelName, message: msg } as Record<string, unknown>,
				};
			}

			const completion: ChannelOutboxResult = {
				text: `已把文件 ${params.fileName ?? params.filePath} 发送到「${channelName}」。`,
				details: { channel: channelName, chatId, filePath: params.filePath },
			};
			if (operationId && deps.outbox) {
				try {
					deps.outbox.complete(sessionId, operationId, completion);
				} catch (err) {
					logger.warn({ err, operationId }, "channel outbox complete commit failed");
				}
			}

			// Tag the active session as having interacted with this channel so the
			// UI shows the channel badge (best-effort — never fail the send on this).
			try {
				deps.recordChannelInteraction?.(channelName);
			} catch (err) {
				logger.warn({ err }, "failed to tag session channel interaction");
				// ignore tagging failures
			}

			return {
				content: [{
					type: "text" as const,
					text: completion.text,
				}],
				details: completion.details,
			};
		},
	});

	return [sendFileTool];
}
