import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { normalizeConfig, type InnoModelConfig } from "../config.js";
import { resolveRuntimePaths } from "../runtime.js";
import { proposeWorkspaceDraft } from "../workspace/workspace-draft.js";
import { completePromptOnce, initSession } from "./pi-runner.js";

const reasoningOnly = { content: "Thinking reached the output limit" };
const draftAnswer = { content: JSON.stringify({ name: "备课", purpose: "准备教案" }) };

/**
 * Boot a real agent session against a stubbed provider. `defaultThinking`
 * marks an endpoint whose model thinks unless the request says otherwise; the
 * stub then answers with a reasoning-only chunk, so a side task that fails to
 * turn thinking off comes back empty.
 */
async function startSession(baseUrl: string, defaultThinking: boolean, model: Partial<InnoModelConfig> = {}) {
	const home = await mkdtemp(join(tmpdir(), "inno-draft-"));
	const paths = resolveRuntimePaths({
		home, configDir: join(home, "config"), dataDir: join(home, "data"),
		skillsDir: join(home, "skills"), workspaceDir: join(home, "workspace"),
	});
	await mkdir(paths.configDir);
	vi.stubEnv("PI_CODING_AGENT_DIR", paths.configDir);
	const fetchStub = vi.fn(async (_input: unknown, init?: RequestInit) => {
		const body = JSON.parse(String(init?.body));
		const thinking = defaultThinking && body.thinking?.type !== "disabled";
		const chunk = { choices: [{ index: 0, delta: thinking ? reasoningOnly : draftAnswer, finish_reason: thinking ? "length" : "stop" }] };
		return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
			headers: { "Content-Type": "text/event-stream" },
		});
	});
	vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
		// Model catalog discovery shares global fetch; keep its GETs out of completion assertions.
		if (!init?.body) return new Response("not found", { status: 404 });
		return fetchStub(input, init);
	});
	const session = await initSession(normalizeConfig({
		providers: {
			fixture: {
				baseUrl,
				apiKey: "fixture-key",
				models: [{ id: "deepseek-flash", name: "DeepSeek Flash", reasoning: false,
					input: ["text"], contextWindow: 128_000, maxTokens: 8192, ...model }],
			},
		},
		plugins: { smartCompact: { enabled: false } },
	}), paths);
	const sentPayload = () => JSON.parse(String(fetchStub.mock.calls[0]?.[1]?.body));
	const cleanup = async () => {
		session.dispose();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
	};
	return { session, fetchStub, sentPayload, cleanup };
}

it.each([
	{ baseUrl: "https://api.deepseek.com/v1", defaultThinking: true },
	{ baseUrl: "https://gateway.example.invalid/v1", defaultThinking: false },
])("generates a workspace draft through $baseUrl", async ({ baseUrl, defaultThinking }) => {
	const { session, fetchStub, sentPayload, cleanup } = await startSession(baseUrl, defaultThinking);
	try {
		expect(session.model?.reasoning).toBe(false);

		const draft = await proposeWorkspaceDraft("备课与教案编写", [], [], completePromptOnce);

		expect(draft).toMatchObject({ name: "备课", purpose: "准备教案" });
		expect(fetchStub).toHaveBeenCalledOnce();
		if (defaultThinking) {
			expect(sentPayload()).toMatchObject({ max_tokens: 2048, thinking: { type: "disabled" } });
		} else {
			expect(sentPayload()).not.toHaveProperty("thinking");
		}
		expect(session.model?.reasoning).toBe(false);
	} finally {
		await cleanup();
	}
});

describe("side-channel thinking levels", () => {
	it.each([
		["https://api.deepseek.com/v1", true],
		["https://gateway.example.invalid/v1", true],
	])("runs a title at the model's lowest thinking level through %s", async (baseUrl, defaultThinking) => {
		const { fetchStub, sentPayload, cleanup } = await startSession(baseUrl, defaultThinking, { reasoning: true });
		try {
			// The catalog turns DeepSeek's thinking off for the lowest level, whatever endpoint serves it.
			expect(await completePromptOnce("标题：", 64, 20_000, "lowest")).toBe(draftAnswer.content);
			expect(fetchStub).toHaveBeenCalledOnce();
			expect(sentPayload()).toMatchObject({ thinking: { type: "disabled" } });
		} finally {
			await cleanup();
		}
	});

	it("runs a side task at the model's configured default level", async () => {
		const { fetchStub, sentPayload, cleanup } = await startSession("https://api.deepseek.com/v1", true, { reasoning: true, thinkingLevel: "high" });
		try {
			await completePromptOnce("标题：", 64, 20_000);
			expect(fetchStub).toHaveBeenCalledOnce();
			expect(sentPayload()).toMatchObject({ thinking: { type: "enabled" }, reasoning_effort: "high" });
		} finally {
			await cleanup();
		}
	});
});
