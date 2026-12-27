/**
 * Default singleton facade over `PiSessionRuntime`.
 *
 * Preserves the module-level API consumed across routes, worker-entry, and
 * tests while delegating all mutable runtime state to an instantiable
 * `PiSessionRuntime` instance (and its attached `ModelRuntimeProvider`).
 */
import type { ImageContent, Model } from "@earendil-works/pi-ai";
import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { ChannelRegistry } from "../channels/channel.js";
import type { InnoConfig } from "../config.js";
import type { RuntimePaths } from "../runtime.js";
import { compactSessionManually } from "./compaction-runner.js";
import type { InnoExtensionDeps } from "./inno-extension.js";
import { ModelRuntimeProvider, type ModelRuntimeSource } from "./model-runtime-provider.js";
import {
	isNativeImageCapabilityError,
	isNativeImagePayloadError,
	isOversizedPayloadError,
	nativeImageModelKey,
	type NativeImageRetryCallbacks,
} from "./native-image-fallback.js";
import {
	PiSessionRuntime,
	type RuntimeChannelHint,
	type SlashCommandItem,
	type StreamEventCallback,
} from "./pi-session-runtime.js";
import {
	syncCodemodeDefaultTools,
	syncCodemodeDefaultToolsAsync,
	syncProgressiveDefaultToolsAsync,
} from "./pi-settings-sync.js";
import {
	finalizePromptRun,
	isQueueTaskCancelled,
	QueueTaskCancelledError,
	type PromptRunLifecycle,
	type PromptRunOutcome,
} from "./prompt-queue.js";
import { SessionEditError, type SessionEditErrorCode } from "./session-file-ops.js";
import type {
	SideQuestionInput,
	SideQuestionResult,
	SideQuestionStreamCallbacks,
	SideThinking,
} from "./side-completion.js";

export {
	compactSessionManually,
	finalizePromptRun,
	isNativeImageCapabilityError,
	isNativeImagePayloadError,
	isOversizedPayloadError,
	isQueueTaskCancelled,
	ModelRuntimeProvider,
	nativeImageModelKey,
	PiSessionRuntime,
	QueueTaskCancelledError,
	SessionEditError,
	syncCodemodeDefaultTools,
	syncCodemodeDefaultToolsAsync,
	syncProgressiveDefaultToolsAsync,
	type ModelRuntimeSource,
	type NativeImageRetryCallbacks,
	type PromptRunLifecycle,
	type PromptRunOutcome,
	type RuntimeChannelHint,
	type SessionEditErrorCode,
	type SideQuestionInput,
	type SideQuestionResult,
	type SideQuestionStreamCallbacks,
	type SideThinking,
	type SlashCommandItem,
	type StreamEventCallback,
};

/** Default singleton runtime instance backing the module-level facade exports. */
export const defaultPiRuntime = new PiSessionRuntime();

export const completePromptOnce = defaultPiRuntime.completePromptOnce;
export const completeSideQuestion = defaultPiRuntime.completeSideQuestion;
export const completeSideQuestionDetailed = defaultPiRuntime.completeSideQuestionDetailed;
export const streamSideQuestion = defaultPiRuntime.streamSideQuestion;

export function setWorkspaceCwdResolver(fn: ((sessionPath: string) => string | null) | null): void {
	defaultPiRuntime.setWorkspaceCwdResolver(fn);
}

export function setPromptEventObserver(
	observer: ((event: AgentSessionEvent, sessionPath: string | null) => void) | null,
): void {
	defaultPiRuntime.setPromptEventObserver(observer);
}

export function initStandaloneRuntime(config: InnoConfig, paths: RuntimePaths): Promise<void> {
	return defaultPiRuntime.initStandalone(config, paths);
}

export function initSession(
	config: InnoConfig,
	paths: RuntimePaths,
	channelRegistry?: ChannelRegistry,
	options?: { sandbox?: boolean; extensionDeps?: InnoExtensionDeps; disableLocalMcp?: boolean },
): Promise<AgentSession> {
	return defaultPiRuntime.initSession(config, paths, channelRegistry, options);
}

export function refreshConfiguredProviders(config: InnoConfig): Promise<void> {
	return defaultPiRuntime.refreshConfiguredProviders(config);
}

export function syncConfig(config: InnoConfig): void {
	defaultPiRuntime.syncConfig(config);
}

export function getSessionIfInitialized(): AgentSession | null {
	return defaultPiRuntime.getSessionIfInitialized();
}

export function getSession(): AgentSession {
	return defaultPiRuntime.getSession();
}

export function listSlashCommands(): SlashCommandItem[] {
	return defaultPiRuntime.listSlashCommands();
}

export function abortCurrentPrompt(): Promise<void> {
	return defaultPiRuntime.abortCurrentPrompt();
}

export function abortPromptForTurnToken(token: string): Promise<boolean> {
	return defaultPiRuntime.abortPromptForTurnToken(token);
}

export function steerPromptForTurnToken(
	token: string,
	prompt: string,
	images?: ImageContent[],
	attachmentContext?: string,
	steerId?: string,
): Promise<boolean> {
	return defaultPiRuntime.steerPromptForTurnToken(token, prompt, images, attachmentContext, steerId);
}

export function cancelSteerForTurnToken(token: string, steerId: string): Promise<boolean> {
	return defaultPiRuntime.cancelSteerForTurnToken(token, steerId);
}

export function abortJobPromptInSession(sessionPath: string): Promise<boolean> {
	return defaultPiRuntime.abortJobPromptInSession(sessionPath);
}

export function getCurrentSessionId(): string {
	return defaultPiRuntime.getCurrentSessionId();
}

export function getAvailableModels(): Model<any>[] {
	return defaultPiRuntime.getAvailableModels();
}

export function switchModel(provider: string, modelId: string): Promise<void> {
	return defaultPiRuntime.switchModel(provider, modelId);
}

export function applyChatThinkingLevel(provider: string, modelId: string): void {
	defaultPiRuntime.applyChatThinkingLevel(provider, modelId);
}

export function getCurrentSessionChannelHint(): RuntimeChannelHint {
	return defaultPiRuntime.getCurrentSessionChannelHint();
}

export function appendAssistantNotification(text: string, model = "scheduler"): void {
	defaultPiRuntime.appendAssistantNotification(text, model);
}

export function appendAssistantNotificationInSession(
	sessionPath: string,
	text: string,
	model = "scheduler",
): Promise<void> {
	return defaultPiRuntime.appendAssistantNotificationInSession(sessionPath, text, model);
}

export function runManualCompactionInSession(
	sessionPath: string,
	prompt: string,
	onEvent: StreamEventCallback,
	images?: ImageContent[],
	lifecycle?: PromptRunLifecycle,
	cwdOverride?: string,
): Promise<string> {
	return defaultPiRuntime.runManualCompactionInSession(sessionPath, prompt, onEvent, images, lifecycle, cwdOverride);
}

export function persistPendingUserTurn(expectedSessionId?: string): boolean {
	return defaultPiRuntime.persistPendingUserTurn(expectedSessionId);
}

export function persistCancelledQueuedTurn(
	prompt: string,
	expectedSessionId: string,
	images?: ImageContent[],
): boolean {
	return defaultPiRuntime.persistCancelledQueuedTurn(prompt, expectedSessionId, images);
}

export function reloadResources(): Promise<void> {
	return defaultPiRuntime.reloadResources();
}

export function switchSessionFile(sessionPath: string, opts?: { signal?: AbortSignal }): Promise<void> {
	return defaultPiRuntime.switchSessionFile(sessionPath, opts);
}

export function branchSessionBeforeUserMessage(
	sessionPath: string,
	entryId: string,
	opts?: { signal?: AbortSignal },
): Promise<{ replacedEntryId: string; branchMarkerId: string }> {
	return defaultPiRuntime.branchSessionBeforeUserMessage(sessionPath, entryId, opts);
}

export function applyWorkspaceCwd(sessionPath: string, opts?: { signal?: AbortSignal }): Promise<void> {
	return defaultPiRuntime.applyWorkspaceCwd(sessionPath, opts);
}

export function createNewSession(opts?: { signal?: AbortSignal }): Promise<string> {
	return defaultPiRuntime.createNewSession(opts);
}

export function detachActiveSession(opts?: { signal?: AbortSignal }): Promise<void> {
	return defaultPiRuntime.detachActiveSession(opts);
}

export function createEmptySessionFile(opts?: { cwd?: string; sessionDir?: string }): Promise<string> {
	return defaultPiRuntime.createEmptySessionFile(opts);
}

export function getActivePromptToken(): string | null {
	return defaultPiRuntime.getActivePromptToken();
}

export function getLoadedSkills() {
	return defaultPiRuntime.getLoadedSkills();
}

export function runPrompt(
	prompt: string,
	images?: ImageContent[],
	imageFallbackPrompt?: string,
	attachmentContext?: string,
): Promise<string> {
	return defaultPiRuntime.runPrompt(prompt, images, imageFallbackPrompt, attachmentContext);
}

export function runPromptSerialized(
	prompt: string,
	images?: ImageContent[],
	imageFallbackPrompt?: string,
	attachmentContext?: string,
): Promise<string> {
	return defaultPiRuntime.runPromptSerialized(prompt, images, imageFallbackPrompt, attachmentContext);
}

export function runPromptInSession(
	sessionPath: string,
	prompt: string,
	images?: ImageContent[],
	imageFallbackPrompt?: string,
	attachmentContext?: string,
): Promise<string> {
	return defaultPiRuntime.runPromptInSession(sessionPath, prompt, images, imageFallbackPrompt, attachmentContext);
}

export function runPromptStreaming(
	prompt: string,
	onEvent: StreamEventCallback,
	images?: ImageContent[],
	imageFallbackPrompt?: string,
): Promise<string> {
	return defaultPiRuntime.runPromptStreaming(prompt, onEvent, images, imageFallbackPrompt);
}

export function runPromptStreamingInSession(
	sessionPath: string,
	prompt: string,
	onEvent: StreamEventCallback,
	images?: ImageContent[],
	lifecycle?: PromptRunLifecycle,
	cwdOverride?: string,
	imageFallbackPrompt?: string,
	attachmentContext?: string,
): Promise<string> {
	return defaultPiRuntime.runPromptStreamingInSession(
		sessionPath,
		prompt,
		onEvent,
		images,
		lifecycle,
		cwdOverride,
		imageFallbackPrompt,
		attachmentContext,
	);
}
