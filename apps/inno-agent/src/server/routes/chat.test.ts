import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createIdleAgentExecutor, getAgentExecutor, setAgentExecutor, type AgentExecutor } from "../../agent/executor.js";
import { createEmptySessionFile } from "../../agent/pi-runner.js";
import { streamRegistry } from "../../chat/stream-registry.js";
import { resolveRuntimePaths } from "../../runtime.js";
import { flushAllJsonWrites } from "../../storage/file-store.js";
import { TEMP_WORKSPACE_ID, WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import { TEMP_WORKSPACE_REL_PATH } from "../../workspace/workspace-registry-types.js";
import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { registerChatRoutes, type ChatRouteContext } from "./chat.js";

describe("POST /api/chat standalone session & TurnOrchestrator behavior", () => {
	const prevExecutor = getAgentExecutor();
	const tempDirs: string[] = [];

	afterEach(async () => {
		setAgentExecutor(prevExecutor);
		await flushAllJsonWrites();
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	async function setupChatApp() {
		const root = await mkdtemp(join(tmpdir(), "inno-chat-route-"));
		tempDirs.push(root);
		const paths = resolveRuntimePaths({
			home: root,
			configDir: join(root, "config"),
			dataDir: join(root, "data"),
			skillsDir: join(root, "skills"),
			workspaceDir: join(root, "workspace"),
		});
		await mkdir(paths.sessionDir, { recursive: true });
		await mkdir(paths.workspaceDir, { recursive: true });
		const workspaceRegistry = new WorkspaceRegistry(paths.workspaceDir, paths.dataDir);
		await workspaceRegistry.ensureBootstrappedAsync();

		const recordedChannels: Array<{ channel: string; sessionId?: string; setOriginIfEmpty?: boolean }> = [];
		const topicCalls: string[] = [];
		const ctx = {
			workspaceRegistry,
			dataDir: paths.dataDir,
			paths,
			sessionFileFromId: (sessionDir: string, id: string) => join(sessionDir, id),
			updateSessionQuestionMetadata: vi.fn(async () => {}),
			recordCurrentSessionChannel: (channel: string, explicitSessionId?: string, options?: { setOriginIfEmpty?: boolean }) => {
				recordedChannels.push({ channel, sessionId: explicitSessionId, setOriginIfEmpty: options?.setOriginIfEmpty });
			},
			maybeAutoGenerateTopic: (sessionId: string) => {
				topicCalls.push(sessionId);
			},
			parseSessionFile: () => null,
			sessionRevision: () => "initial",
		} as unknown as ChatRouteContext;

		const app = routeTestApp((router) => registerChatRoutes(router, ctx));
		return { app, paths, workspaceRegistry, recordedChannels, topicCalls };
	}

	it("returns 404 when an explicit sessionId does not exist without invoking executor", async () => {
		const { app, paths } = await setupChatApp();
		const runStreaming = vi.fn();
		setAgentExecutor({
			...createIdleAgentExecutor(),
			runPromptStreamingInSession: runStreaming,
		});

		const res = await requestJson(app, "POST", "/api/chat", {
			sessionId: "missing.jsonl",
			prompt: "你好",
		});
		expect(res.status).toBe(404);
		expect(runStreaming).not.toHaveBeenCalled();
		expect(await readdir(paths.sessionDir)).toEqual([]);
	});

	it("allocates a temporary session file and runs via TurnOrchestrator when sessionId is omitted", async () => {
		const { app, paths, workspaceRegistry, recordedChannels, topicCalls } = await setupChatApp();
		const runStreaming = vi.fn<AgentExecutor["runPromptStreamingInSession"]>(async (_sessionPath, prompt, _onEvent, _images, lifecycle) => {
			await lifecycle?.onStart?.();
			await lifecycle?.onFinish?.({ type: "completed", fullText: `reply:${prompt}` });
			return `reply:${prompt}`;
		});
		setAgentExecutor({
			...createIdleAgentExecutor(),
			runPromptStreamingInSession: runStreaming,
		});

		const res = await requestJson(app, "POST", "/api/chat", {
			prompt: "帮我总结一下",
			images: [{ data: Buffer.from("fake-png").toString("base64"), mimeType: "image/png" }],
		});
		expect(res.status).toBe(200);
		const body = res.body as { response: string; sessionId: string };
		expect(body.response).toBe("reply:帮我总结一下");
		expect(body.sessionId.endsWith(".jsonl")).toBe(true);

		expect(runStreaming).toHaveBeenCalledTimes(1);
		expect(basename(runStreaming.mock.calls[0]![0])).toBe(body.sessionId);
		expect(await workspaceRegistry.getSessionWorkspaceIdAsync(body.sessionId)).toBe(TEMP_WORKSPACE_ID);
		expect(recordedChannels).toEqual([{ channel: "web", sessionId: body.sessionId, setOriginIfEmpty: true }]);
		expect(topicCalls).toEqual([body.sessionId]);
		expect(streamRegistry.getActiveForSession(body.sessionId)).toBeUndefined();
		const tmpFiles = await readdir(join(paths.workspaceDir, TEMP_WORKSPACE_REL_PATH, ".chat-images"));
		expect(tmpFiles).toHaveLength(1);
	});

	it("returns 409 when target session already has an active turn and cleans up TurnOrchestrator slot on error", async () => {
		const { app, paths } = await setupChatApp();
		const sessionId = await createEmptySessionFile({ sessionDir: paths.sessionDir, cwd: paths.workspaceDir });

		const existingTurn = streamRegistry.createTurn({
			sessionId,
			clientRequestId: "active-1",
			workspaceId: TEMP_WORKSPACE_ID,
			workspaceRoot: paths.workspaceDir,
			inputSnapshot: { prompt: "busy", submittedAt: new Date().toISOString(), images: [] },
			baselineMessageCount: 0,
			baselineSessionRevision: "initial",
		});

		try {
			const conflict = await requestJson(app, "POST", "/api/chat", { sessionId, prompt: "hi" });
			expect(conflict.status).toBe(409);
		} finally {
			streamRegistry.finishTurn(existingTurn, "aborted", { type: "aborted", message: "cleanup" }, { persisted: false });
		}

		setAgentExecutor({
			...createIdleAgentExecutor(),
			runPromptStreamingInSession: vi.fn(async () => {
				throw new Error("worker failed");
			}),
		});
		const failed = await requestJson(app, "POST", "/api/chat", { sessionId, prompt: "retry" });
		expect(failed.status).toBe(500);
		expect(failed.body).toMatchObject({ error: "worker failed" });
		expect(streamRegistry.getActiveForSession(sessionId)).toBeUndefined();
	});
});
