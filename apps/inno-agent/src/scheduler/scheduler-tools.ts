import { StringEnum } from "@earendil-works/pi-ai";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { bool, opt, str } from "@earendil-works/pi-schema";
import { defineInnoTool, toolObj } from "../shared/define-inno-tool.js";
import { JobStore } from "./job-store.js";
import type { ScheduledJob } from "./types.js";
import type { ChannelRegistry, OutboundTargetAuthorizer } from "../channels/channel.js";
import type { ChannelName } from "../channels/types.js";
import { validateCron } from "./cron-utils.js";
import { isLearningJob, type CheckInStorePort } from "../shared/checkin-contract.js";

interface ScheduledJobRunOutcome {
	jobId: string;
	success: boolean;
	output?: string;
	error?: string;
	pushedToChannel?: string;
	runId: string;
}

export type ScheduledJobExecutor = (
	job: ScheduledJob,
	jobStore: JobStore,
	channelRegistry: ChannelRegistry,
	trigger: "scheduled" | "manual" | "api",
	checkInStore?: CheckInStorePort,
	options?: { occurrenceId?: string },
) => Promise<ScheduledJobRunOutcome>;

export interface DeferredRunHooks {
	cancelDeferredRun: (occurrenceId: string) => unknown;
	cancelDeferredRunsForJob: (jobId: string) => number;
	isDeferredExecuting: (occurrenceId: string) => boolean;
}

let registeredJobExecutor: ScheduledJobExecutor | null = null;
let registeredDeferredHooks: DeferredRunHooks | null = null;

/**
 * Dependency-inversion hook registered by `job-runner.ts` at module load time,
 * breaking the `inno-extension -> scheduler-tools -> job-runner -> pi-runner -> inno-extension` cycle.
 */
export function registerJobExecutor(executor: ScheduledJobExecutor): void {
	registeredJobExecutor = executor;
}

/**
 * Dependency-inversion hook registered by `deferred-runs.ts` at module load time,
 * breaking the `scheduler-tools -> deferred-runs -> job-runner -> scheduler-tools` cycle.
 */
export function registerDeferredRunHooks(hooks: DeferredRunHooks): void {
	registeredDeferredHooks = hooks;
}

const SCHEDULER_NAMESPACE = {
	name: "scheduler",
	description: "Create, list, update, delete, and run scheduled learning jobs and reminders",
} as const;
const MAX_SCHEDULED_JOB_OUTPUT_CHARS = 16_000;

export interface SchedulerToolsOptions {
	/** Resolve the calling session's IM channel preference (e.g. from `StateDb.session_channels`). */
	resolveSessionChannel?: () => ChannelName | undefined;
	/** Optional interactive approval callback for explicit chatIds outside the verified allowlist. */
	authorizeOutboundTarget?: OutboundTargetAuthorizer;
}

/**
 * Create scheduler tools that allow the agent to manage scheduled jobs.
 * Works in both CLI and server contexts.
 */
export function createSchedulerTools(
	jobStore: JobStore,
	channelRegistry?: ChannelRegistry,
	checkInStore?: CheckInStorePort,
	options?: SchedulerToolsOptions,
): ToolDefinition[] {
	const createJobTool = defineInnoTool({
		name: "create_scheduled_job",
		label: "Create Scheduled Job",
		exposure: "deferred",
		namespace: SCHEDULER_NAMESPACE,
		annotations: { readOnly: false, idempotent: false },
		description:
			"创建一个定时任务。用户说「每天晚上9点提醒我复习」「每天提醒我打卡」或「设置一个每周总结」时调用。" +
			"channel 规则：push_reminder 必须指定 channel；check_in_reminder 会在今日学习计划全部完成后自动跳过提醒（打卡由学习任务完成自动记录），未指定 channel 时保留为站内提醒。" +
			"渠道选择顺序：用户自然语言指定 > 消息带 `[消息来源渠道: ...]` > 来源为 web/cli 且未指定时调用 ask_user_question 询问已启用的渠道（支持 feishu/qq/wechat/wecom）。" +
			"cron 表达式示例：'0 21 * * *' 表示每天21:00，'0 9 * * 1' 表示每周一9:00。",
		parameters: toolObj({
			name: str({ description: "任务名称" }),
			cron: str({ description: "Cron 表达式，如 '0 21 * * *'" }),
			taskType: StringEnum([
				"daily_review",
				"weekly_summary",
				"learner_profile_reflection",
				"spaced_review",
				"check_in_reminder",
				"push_reminder",
				"custom_prompt",
			] as const, { description: "任务类型" }),
			prompt: str({ description: "执行时发送给 agent 的提示词" }),
			channel: opt(StringEnum(["feishu", "qq", "wechat", "wecom"] as const, {
				description: "结果推送的频道（可选）",
			})),
			chatId: opt(str({ description: "推送目标的 chat_id（可选）" })),
		}),
		async execute(_toolCallId, params) {
			const cronCheck = validateCron(params.cron);
			if (!cronCheck.ok) {
				return {
					content: [{
						type: "text" as const,
						text: `Cron 表达式不合法：${cronCheck.error}。请改用形如 '30 14 28 2 *' 的 5 段表达式后重试。`,
					}],
					details: { error: "invalid_cron" } as Record<string, unknown>,
				};
			}
			const inferredChannel = !params.channel && params.taskType === "push_reminder"
				? options?.resolveSessionChannel?.()
				: undefined;
			const resolvedChannel = params.channel ?? (inferredChannel && channelRegistry?.get(inferredChannel) ? inferredChannel : undefined);
			if (resolvedChannel && !channelRegistry?.get(resolvedChannel)) {
				return {
					content: [{
						type: "text" as const,
						text: `频道「${resolvedChannel}」尚未注册（用户未启用该 channel）。请提示用户先在设置里启用并配置 ${resolvedChannel}，或者把任务改为不指定 channel（仅站内提醒）。`,
					}],
					details: { error: "channel_not_registered", channel: resolvedChannel } as Record<string, unknown>,
				};
			}
			const explicitChatId = params.chatId?.trim();
			if (resolvedChannel && explicitChatId && !channelRegistry?.isAuthorizedTarget(resolvedChannel, explicitChatId)) {
				const approval = options?.authorizeOutboundTarget
					? await options.authorizeOutboundTarget({ toolName: "create_scheduled_job", channel: resolvedChannel, chatId: explicitChatId })
					: { allowed: false, reason: "该 chatId 不在已验证的历史入站会话白名单中，且当前会话不支持交互审批。" };
				if (!approval.allowed) {
					return {
						content: [{
							type: "text" as const,
							text: approval.reason || `目标会话「${explicitChatId}」不在「${resolvedChannel}」已授权白名单内，已拒绝创建推送任务。请先从该会话发送一条消息以完成授权，或在 Web 会话中审批。`,
						}],
						details: { error: "unauthorized_target", channel: resolvedChannel, chatId: explicitChatId } as Record<string, unknown>,
					};
				}
			}
			const defaultTarget = resolvedChannel ? channelRegistry?.getDefaultTarget(resolvedChannel) : undefined;
			const job = await jobStore.createAsync({
				name: params.name,
				cron: params.cron,
				timezone: jobStore.defaultTimezone,
				enabled: true,
				taskType: params.taskType,
				prompt: params.prompt,
				channel: resolvedChannel,
				target: resolvedChannel && explicitChatId
					? { channel: resolvedChannel, chatId: explicitChatId }
					: defaultTarget,
			});

			return {
				content: [{
					type: "text" as const,
					text: `定时任务已创建：${job.name} (${job.id})\nCron: ${job.cron}\n类型: ${job.taskType}\n下次执行: ${job.nextRunAt ?? "无法计算，请检查 cron 表达式"}\n\n你可以说「执行这个任务」来立即运行，或等待后台调度器自动触发。`,
				}],
				details: { jobId: job.id } as Record<string, unknown>,
			};
		},
	});

	const listJobsTool = defineInnoTool({
		name: "list_scheduled_jobs",
		label: "List Scheduled Jobs",
		exposure: "deferred",
		namespace: SCHEDULER_NAMESPACE,
		annotations: { readOnly: true, idempotent: true },
		description: "列出所有定时任务。用户问「我有哪些定时任务」或「查看定时任务」时调用。",
		parameters: toolObj({}),
		async execute() {
			const jobs = await jobStore.listAsync();
			if (jobs.length === 0) {
				return {
					content: [{ type: "text" as const, text: "当前没有定时任务。" }],
					details: {},
				};
			}

			const lines = jobs.map((j: ScheduledJob) =>
				`- [${j.enabled ? "启用" : "禁用"}] ${j.name} (${j.id})\n  Cron: ${j.cron} | 类型: ${j.taskType}\n  状态: ${j.lastStatus ?? "未运行"} | 成功/失败: ${Math.max(0, j.runCount - j.failureCount)}/${j.failureCount}\n  上次执行: ${j.lastRunAt ?? "从未"}\n  下次执行: ${j.nextRunAt ?? "未计算"}`,
			);

			return {
				content: [{ type: "text" as const, text: `定时任务列表 (${jobs.length})：\n\n${lines.join("\n\n")}` }],
				details: {},
			};
		},
	});

	const updateJobTool = defineInnoTool({
		name: "update_scheduled_job",
		label: "Update Scheduled Job",
		exposure: "deferred",
		namespace: SCHEDULER_NAMESPACE,
		annotations: { readOnly: false, idempotent: true },
		description: "更新或禁用一个定时任务。可以修改名称、cron、启用状态、提示词等。",
		parameters: toolObj({
			id: str({ description: "任务 ID" }),
			name: opt(str({ description: "新名称" })),
			cron: opt(str({ description: "新 Cron 表达式" })),
			enabled: opt(bool({ description: "是否启用" })),
			prompt: opt(str({ description: "新提示词" })),
		}),
		async execute(_toolCallId, params) {
			const { id, ...patch } = params;
			if (patch.cron !== undefined) {
				const cronCheck = validateCron(patch.cron);
				if (!cronCheck.ok) {
					return {
						content: [{
							type: "text" as const,
							text: `Cron 表达式不合法：${cronCheck.error}。任务未更新。`,
						}],
						details: { error: "invalid_cron" } as Record<string, unknown>,
					};
				}
			}
			const updated = await jobStore.mutate(id, () => patch);
			if (!updated) {
				return {
					content: [{ type: "text" as const, text: `未找到任务 ${id}` }],
					details: {} as Record<string, unknown>,
				};
			}
			if (!updated.enabled || patch.cron !== undefined) {
				registeredDeferredHooks?.cancelDeferredRunsForJob(id);
			}
			return {
				content: [{ type: "text" as const, text: `任务 ${updated.name} (${updated.id}) 已更新。` }],
				details: {} as Record<string, unknown>,
			};
		},
	});

	const deleteJobTool = defineInnoTool({
		name: "delete_scheduled_job",
		label: "Delete Scheduled Job",
		exposure: "deferred",
		namespace: SCHEDULER_NAMESPACE,
		annotations: { readOnly: false, idempotent: true, destructive: true },
		description: "删除一个定时任务。",
		parameters: toolObj({
			id: str({ description: "要删除的任务 ID" }),
		}),
		async execute(_toolCallId, params) {
			const deleted = await jobStore.deleteAsync(params.id);
			if (deleted) registeredDeferredHooks?.cancelDeferredRunsForJob(params.id);
			return {
				content: [{
					type: "text" as const,
					text: deleted ? `任务 ${params.id} 已删除。` : `未找到任务 ${params.id}`,
				}],
				details: {},
			};
		},
	});

	const runJobTool = defineInnoTool({
		name: "run_scheduled_job",
		label: "Run Scheduled Job",
		exposure: "deferred",
		namespace: SCHEDULER_NAMESPACE,
		annotations: { readOnly: false, idempotent: false, external: true },
		description:
			"立即执行一个定时任务。当用户说「执行那个复习任务」或「现在就运行每日总结」时调用。执行 job 中定义的 prompt 并返回结果。",
		parameters: toolObj({
			id: str({ description: "要执行的任务 ID" }),
		}),
		async execute(_toolCallId, params) {
			const job = jobStore.get(params.id);
			if (!job) {
				return {
					content: [{ type: "text" as const, text: `未找到任务 ${params.id}` }],
					details: {},
				};
			}
			if (!channelRegistry) {
				return {
					content: [{
						type: "text" as const,
						text: "当前运行环境没有可用的后台 ChannelRegistry，无法真正执行任务。",
					}],
					details: {},
				};
			}

			if (!registeredJobExecutor) {
				return {
					content: [{
						type: "text" as const,
						text: "当前运行环境尚未初始化定时任务执行器，无法手动触发任务。",
					}],
					details: {},
				};
			}

			const occurrenceId = isLearningJob(job) && checkInStore
				? (await (checkInStore.resolveOccurrenceAsync
					? checkInStore.resolveOccurrenceAsync(job.id)
					: Promise.resolve(checkInStore.resolveOccurrence(job.id))))?.occurrenceId
				: undefined;
			let claimed = false;
			if (occurrenceId && checkInStore) {
				registeredDeferredHooks?.cancelDeferredRun(occurrenceId);
				const ok = checkInStore.claimOccurrenceAsync
					? await checkInStore.claimOccurrenceAsync(occurrenceId)
					: checkInStore.claimOccurrence(occurrenceId);
				if (registeredDeferredHooks?.isDeferredExecuting(occurrenceId) || !ok) {
					if (ok) {
						if (checkInStore.releaseOccurrenceClaimAsync) await checkInStore.releaseOccurrenceClaimAsync(occurrenceId);
						else checkInStore.releaseOccurrenceClaim(occurrenceId);
					}
					return {
						content: [{
							type: "text" as const,
							text: `任务「${job.name}」的今日计划时段正在执行中，无需重复触发。`,
						}],
						details: { error: "slot_busy", jobId: job.id, occurrenceId } as Record<string, unknown>,
					};
				}
				claimed = true;
			}

			let result: ScheduledJobRunOutcome;
			try {
				result = await registeredJobExecutor(
					job,
					jobStore,
					channelRegistry,
					"manual",
					checkInStore,
					occurrenceId ? { occurrenceId } : undefined,
				);
				if (claimed && !result.success) {
					if (checkInStore?.releaseOccurrenceClaimAsync) await checkInStore.releaseOccurrenceClaimAsync(occurrenceId!);
					else checkInStore?.releaseOccurrenceClaim(occurrenceId!);
				}
			} catch (err) {
				if (claimed) {
					if (checkInStore?.releaseOccurrenceClaimAsync) await checkInStore.releaseOccurrenceClaimAsync(occurrenceId!);
					else checkInStore?.releaseOccurrenceClaim(occurrenceId!);
				}
				throw err;
			}
			const rawOutput = result.output ?? "";
			const outputTruncated = rawOutput.length > MAX_SCHEDULED_JOB_OUTPUT_CHARS;
			const displayedOutput = outputTruncated
				? `${rawOutput.slice(0, MAX_SCHEDULED_JOB_OUTPUT_CHARS)}\n\n[定时任务输出已截断：原始 ${rawOutput.length} 字符，已保留前 ${MAX_SCHEDULED_JOB_OUTPUT_CHARS} 字符]`
				: rawOutput;
			return {
				content: [{
					type: "text" as const,
					text: result.success
						? `任务「${job.name}」已执行完成。\nRun: ${result.runId}\n${result.pushedToChannel ? `已推送到: ${result.pushedToChannel}\n` : ""}\n输出：\n${displayedOutput}`
						: `任务「${job.name}」执行失败。\nRun: ${result.runId}\n错误：${result.error}`,
				}],
				details: { ...result, ...(outputTruncated ? { outputTruncated: true } : {}) } as Record<string, unknown>,
			};
		},
	});

	return [createJobTool, listJobsTool, updateJobTool, deleteJobTool, runJobTool];
}
