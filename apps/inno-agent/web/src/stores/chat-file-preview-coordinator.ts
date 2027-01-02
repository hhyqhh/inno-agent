import type { ChatStreamEvent } from "../types/chat.js";
import {
	extractToolContent,
	extractToolFilePath,
	fileToolActionLabel,
	fileToolExecutionLabel,
	isFileWritingTool,
	languageFromPath,
	pickOpenableWorkspaceChange,
} from "../utils/chat-tool-stream.js";
import { isOfficePreviewAsset, officeFileType } from "../utils/office-deliverables.js";
import { WORKSPACE_PREVIEW_DEFAULT_WIDTH } from "./app-layout.js";
import { useAppStore } from "./app-store.js";
import { ensureWindowForPanel } from "./window-expansion.js";
import { useWorkspaceStore, type StreamingWorkspacePreview } from "./workspace-store.js";

export type StreamingTarget = "chat" | "workspace";

export type StreamingPreviewPatch = Partial<
	Pick<StreamingWorkspacePreview, "title" | "path" | "language" | "content" | "status" | "stage">
>;

export interface FilePreviewCoordinatorHost {
	setActivity: (label: string, detail?: string) => void;
	setStreamingTarget: (target: StreamingTarget) => void;
	intervalMs: number;
}

async function revealWorkspacePreview(): Promise<void> {
	const currentMode = useAppStore.getState().workspaceMode;
	const opensSplitPanel = currentMode !== "full";
	const targetMode = currentMode === "collapsed" || currentMode === "quarter" ? "half" : currentMode;
	const currentWidth = useAppStore.getState().workspaceWidth;
	const targetWidth = currentWidth < WORKSPACE_PREVIEW_DEFAULT_WIDTH ? WORKSPACE_PREVIEW_DEFAULT_WIDTH : currentWidth;

	if (opensSplitPanel) {
		await ensureWindowForPanel("right", targetWidth, targetMode);
	}

	useAppStore.getState().setRightPanelTab("preview");
	// Auto-opening a generated file preview must not overwrite the user's saved manual resize preference.
	if (useAppStore.getState().workspaceWidth < WORKSPACE_PREVIEW_DEFAULT_WIDTH) {
		useAppStore.getState().setWorkspaceWidth(WORKSPACE_PREVIEW_DEFAULT_WIDTH, undefined, "none");
	}
	if (useAppStore.getState().workspaceMode === "collapsed" || useAppStore.getState().workspaceMode === "quarter") {
		useAppStore.getState().setWorkspaceMode("half");
	}
}

async function openChangedWorkspacePath(
	filePath?: string,
	previewId?: string,
	isCurrent: () => boolean = () => true,
): Promise<void> {
	try {
		if (!isCurrent()) return;
		const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
		if (filePath) await revealWorkspacePreview();
		if (!isCurrent() || useWorkspaceStore.getState().activeWorkspaceId !== workspaceId) return;
		if (previewId) useWorkspaceStore.getState().clearStreamingPreview(previewId);
		await Promise.all([
			useWorkspaceStore.getState().loadTree(() => useWorkspaceStore.getState().activeWorkspaceId === workspaceId),
			useWorkspaceStore.getState().loadActivity(),
		]);
		if (!isCurrent() || useWorkspaceStore.getState().activeWorkspaceId !== workspaceId) return;
		if (filePath) await useWorkspaceStore.getState().selectFile(filePath, isCurrent);
	} catch {
		if (previewId && isCurrent()) useWorkspaceStore.getState().finishStreamingPreview(previewId, "error");
	}
}

/**
 * Coordinates live workspace file previews during file-writing tool calls
 * (`write` / `edit` / `workspace_change`), debouncing preview patches and
 * handing off to the canonical workspace file once the tool finishes.
 */
export class ChatFilePreviewCoordinator {
	private workspacePreviewId: string | null = null;
	private fileToolPaths = new Map<string, string>();
	private fileToolArgText = new Map<string, string>();
	private completedFileToolIds = new Set<string>();
	private previewChangeTimer: ReturnType<typeof setTimeout> | null = null;
	private pendingPreviewUpdate: { id: string; patch: StreamingPreviewPatch } | null = null;

	constructor(private readonly host: FilePreviewCoordinatorHost) {}

	get activePreviewId(): string | null {
		return this.workspacePreviewId;
	}

	maybeStart(toolCallId: string, toolName: string, args: unknown): void {
		if (!isFileWritingTool(toolName)) {
			this.host.setActivity("正在执行工具", toolName);
			return;
		}
		this.maybePrepare(toolCallId, toolName, args);
		this.flushPreviewChange();
		const rawArgsText = this.fileToolArgText.get(toolCallId);
		const filePath = this.fileToolPaths.get(toolCallId) ?? extractToolFilePath(args) ?? extractToolFilePath(rawArgsText);
		this.host.setActivity(fileToolExecutionLabel(toolName), filePath ?? "");
		const previewId = `tool-${toolCallId}`;
		if (this.workspacePreviewId === previewId) {
			useWorkspaceStore.getState().updateStreamingPreview(previewId, {
				stage: fileToolExecutionLabel(toolName),
				status: "streaming",
			});
		}
	}

	maybePrepare(toolCallId: string, toolName: string, args: unknown, argsDelta?: string): void {
		if (!isFileWritingTool(toolName)) return;
		const rawArgsText = this.updateToolArgText(toolCallId, argsDelta);
		// Skip rescanning rawArgsText with path regexes once the target path is known.
		let resolvedPath = this.fileToolPaths.get(toolCallId);
		if (!resolvedPath) {
			const filePath = extractToolFilePath(args) ?? extractToolFilePath(rawArgsText);
			if (filePath) {
				this.fileToolPaths.set(toolCallId, filePath);
				resolvedPath = filePath;
			}
		}
		// Office writes used to steal focus before completion (and render output
		// opened a second PDF tab). Deliver them as chat cards after the turn.
		if (resolvedPath && (officeFileType(resolvedPath) || isOfficePreviewAsset(resolvedPath))) return;
		const content = extractToolContent(args) ?? extractToolContent(rawArgsText);
		if (!resolvedPath && content === undefined) return;
		const hasContent = typeof content === "string" && content.length > 0;
		const id = `tool-${toolCallId}`;
		const title = resolvedPath
			? `${fileToolActionLabel(toolName)} ${resolvedPath}`
			: `${fileToolActionLabel(toolName)}文件`;
		const language = resolvedPath ? languageFromPath(resolvedPath) : "plaintext";
		const stage = hasContent ? "正在生成内容" : "正在准备文件";
		this.host.setActivity(stage, resolvedPath ?? "");
		this.host.setStreamingTarget("workspace");
		this.workspacePreviewId = id;
		const currentStreamingPreview = useWorkspaceStore.getState().streamingPreview;
		if (currentStreamingPreview?.id === id) {
			this.schedulePreviewChange(id, {
				title,
				path: resolvedPath,
				language,
				content: content ?? currentStreamingPreview.content,
				status: "streaming",
				stage,
			});
		} else {
			this.flushPreviewChange();
			void revealWorkspacePreview();
			useWorkspaceStore.getState().startStreamingPreview({
				id,
				title,
				path: resolvedPath,
				language,
				content: content ?? "",
				stage,
				source: "tool",
			});
		}
	}

	maybeFinish(
		toolCallId: string,
		toolName: string,
		result: unknown,
		isError: boolean,
		isCurrent: () => boolean,
	): void {
		if (!isFileWritingTool(toolName)) return;
		this.flushPreviewChange();
		const rawArgsText = this.fileToolArgText.get(toolCallId);
		const filePath = this.fileToolPaths.get(toolCallId) ?? extractToolFilePath(result) ?? extractToolFilePath(rawArgsText);
		if (filePath && (officeFileType(filePath) || isOfficePreviewAsset(filePath))) {
			this.fileToolArgText.delete(toolCallId);
			this.fileToolPaths.delete(toolCallId);
			return;
		}
		if (!filePath && this.workspacePreviewId !== `tool-${toolCallId}`) return;
		const previewId = `tool-${toolCallId}`;
		const isActivePreview = this.workspacePreviewId === previewId;
		if (isActivePreview) {
			useWorkspaceStore.getState().finishStreamingPreview(previewId, isError ? "error" : "done");
		}
		this.fileToolArgText.delete(toolCallId);
		this.fileToolPaths.delete(toolCallId);
		if (isActivePreview) this.workspacePreviewId = null;
		this.host.setStreamingTarget("chat");
		if (!isError && filePath) {
			this.completedFileToolIds.add(toolCallId);
			this.host.setActivity("正在刷新文件预览", filePath);
			void openChangedWorkspacePath(filePath, isActivePreview ? previewId : undefined, isCurrent);
		}
	}

	handleWorkspaceChange(
		event: Extract<ChatStreamEvent, { type: "workspace_change" }>,
		isCurrent: () => boolean,
	): void {
		if (!event.changes.length || (event.toolCallId && this.completedFileToolIds.has(event.toolCallId))) return;
		const eventPreviewId = event.toolCallId ? `tool-${event.toolCallId}` : null;
		const previewId = eventPreviewId && this.workspacePreviewId === eventPreviewId ? eventPreviewId : null;
		const quietOfficeChange = event.toolName?.startsWith("office_") === true;
		const target = quietOfficeChange
			? undefined
			: pickOpenableWorkspaceChange(
				event.changes.filter((change) => !officeFileType(change.path) && !isOfficePreviewAsset(change.path)),
			);
		this.host.setActivity(target ? "正在刷新文件预览" : "正在更新文件列表", target?.path ?? "");
		if (previewId) {
			useWorkspaceStore.getState().finishStreamingPreview(previewId, "done");
			this.host.setStreamingTarget("chat");
			this.workspacePreviewId = null;
		}
		void openChangedWorkspacePath(target?.path, previewId ?? undefined, isCurrent);
	}

	markActivePreviewError(): void {
		this.flushPreviewChange();
		if (this.workspacePreviewId) useWorkspaceStore.getState().finishStreamingPreview(this.workspacePreviewId, "error");
	}

	clearActivePreview(): void {
		if (this.workspacePreviewId) useWorkspaceStore.getState().clearStreamingPreview(this.workspacePreviewId);
	}

	flushPreviewChange(): void {
		if (this.previewChangeTimer) clearTimeout(this.previewChangeTimer);
		this.previewChangeTimer = null;
		const pending = this.pendingPreviewUpdate;
		this.pendingPreviewUpdate = null;
		if (pending) useWorkspaceStore.getState().updateStreamingPreview(pending.id, pending.patch);
	}

	reset(options: { flushPreview?: boolean } = {}): void {
		if (options.flushPreview) {
			this.flushPreviewChange();
		} else {
			if (this.previewChangeTimer) clearTimeout(this.previewChangeTimer);
			this.previewChangeTimer = null;
			this.pendingPreviewUpdate = null;
		}
		this.workspacePreviewId = null;
		this.fileToolPaths.clear();
		this.fileToolArgText.clear();
		this.completedFileToolIds.clear();
	}

	private updateToolArgText(toolCallId: string, argsDelta?: string): string {
		const previous = this.fileToolArgText.get(toolCallId) ?? "";
		const next = typeof argsDelta === "string" && argsDelta.length > 0 ? previous + argsDelta : previous;
		if (next !== previous) this.fileToolArgText.set(toolCallId, next);
		return next;
	}

	private schedulePreviewChange(id: string, patch: StreamingPreviewPatch): void {
		if (this.pendingPreviewUpdate && this.pendingPreviewUpdate.id !== id) this.flushPreviewChange();
		this.pendingPreviewUpdate = {
			id,
			patch: { ...(this.pendingPreviewUpdate?.patch ?? {}), ...patch },
		};
		if (this.previewChangeTimer) return;
		this.previewChangeTimer = setTimeout(() => this.flushPreviewChange(), this.host.intervalMs);
	}
}
