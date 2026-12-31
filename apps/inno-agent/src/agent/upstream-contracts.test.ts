import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { fauxProvider, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
	type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { registerTurnContextHook, withAttachmentContext } from "./native-image-fallback.js";
import { resolvePluginFile } from "./permission-system-config.js";
import { clearSharedPluginLoaderCache, getSharedPluginLoader, importTsPlugin } from "./plugin-loader.js";

const tempDirs: string[] = [];
afterEach(() => {
	while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe("upstream SDK and pinned TS-plugin contracts", () => {
	it("loads all pinned third-party plugin internal entrypoints via jiti", async () => {
		const jiti = await getSharedPluginLoader();

		const permIndex = resolvePluginFile(import.meta.url, "@gotgenes/pi-permission-system", "src/index.ts");
		const permService = resolvePluginFile(import.meta.url, "@gotgenes/pi-permission-system", "src/service.ts");
		const [permExt, permSvc] = await Promise.all([
			importTsPlugin<unknown>(permIndex, { default: true }),
			importTsPlugin<Record<string, unknown>>(permService),
		]);
		expect(typeof permExt).toBe("function");
		expect(typeof permSvc.getPermissionsService).toBe("function");

		const rpivDir = dirname(fileURLToPath(import.meta.resolve("@juicesharp/rpiv-ask-user-question")));
		const [rpivTypes, rpivEnvelope, rpivValidate] = (await Promise.all([
			jiti.import(`${rpivDir}/tool/types.ts`),
			jiti.import(`${rpivDir}/tool/response-envelope.ts`),
			jiti.import(`${rpivDir}/tool/validate-questionnaire.ts`),
		])) as Array<Record<string, unknown>>;
		expect(rpivTypes.QuestionParamsSchema).toBeTruthy();
		expect(typeof rpivEnvelope.buildQuestionnaireResponse).toBe("function");
		expect(typeof rpivValidate.validateQuestionnaire).toBe("function");

		const todoExt = await importTsPlugin<unknown>("@juicesharp/rpiv-todo/index.ts", { default: true });
		expect(typeof todoExt).toBe("function");

		const webAccessEntry = "pi-web-access/dist/index.js";
		const webAccess = (await import(webAccessEntry)) as { default?: unknown };
		expect(typeof webAccess.default).toBe("function");

		const mcpMod = await importTsPlugin<{ createMcpAdapter?: unknown }>("pi-mcp-adapter");
		expect(typeof mcpMod.createMcpAdapter).toBe("function");

		const litSearch = await jiti.import("pi-literature-review/extensions/search.ts", { default: true });
		const litSelection = await jiti.import("pi-literature-review/extensions/selection.ts", { default: true });
		expect(typeof litSearch).toBe("function");
		expect(typeof litSelection).toBe("function");

		// Clearing cache must return a fresh jiti loader instance on next call.
		const beforeClear = getSharedPluginLoader();
		clearSharedPluginLoaderCache();
		const afterClear = getSharedPluginLoader();
		expect(afterClear).not.toBe(beforeClear);
	});

	it("preserves PI AgentSession steeringQueue internals and applies turn context overlays via pi.on('context')", async () => {
		const dir = mkdtempSync(join(tmpdir(), "inno-upstream-contract-"));
		tempDirs.push(dir);
		const provider = fauxProvider({
			provider: `faux-contract-${Date.now()}`,
			models: [{ id: "faux-model", contextWindow: 16_000, maxTokens: 1_024 }],
		});
		const credentials = new InMemoryCredentialStore();
		await credentials.modify(provider.models[0].provider, async () => ({ type: "api_key", key: "k" }));
		const modelRuntime = await ModelRuntime.create({ credentials, modelsPath: null, refreshOnCreate: false });
		const settingsManager = SettingsManager.create(dir, dir);
		const resourceLoader = new DefaultResourceLoader({
			cwd: dir,
			agentDir: dir,
			settingsManager,
			extensionFactories: [
				(pi: ExtensionAPI) => {
					pi.registerProvider(provider.provider);
					registerTurnContextHook(pi);
				},
			],
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			noContextFiles: true,
			systemPrompt: "Contract test.",
		});
		await resourceLoader.reload();

		const { session } = await createAgentSession({
			cwd: dir,
			agentDir: dir,
			model: provider.models[0],
			thinkingLevel: "off",
			modelRuntime,
			resourceLoader,
			sessionManager: SessionManager.inMemory(dir),
			settingsManager,
		});
		try {
			await session.bindExtensions({ onError: (e) => { throw e; } });

			// Verify TurnSteerTracker's upstream queue contract still holds.
			const internal = session as unknown as {
				agent?: { steeringQueue?: { messages?: unknown[] } };
				_steeringMessages?: unknown[];
				_emitQueueUpdate?: unknown;
			};
			expect(Array.isArray(internal.agent?.steeringQueue?.messages)).toBe(true);
			expect(Array.isArray(internal._steeringMessages)).toBe(true);
			expect(typeof internal._emitQueueUpdate).toBe("function");

			// Verify withAttachmentContext never mutates session.agent.transformContext
			// and transforms messages via the official pi.on("context") pipeline.
			const originalTransform = session.agent.transformContext;
			let observedInsideRun = false;
			await withAttachmentContext(session, "[ATTACHED: notes.md]", async () => {
				expect(session.agent.transformContext).toBe(originalTransform);
				const out = await session.agent.transformContext!(
					[{ role: "user", content: "Summarize this", timestamp: Date.now() }],
					undefined,
				);
				expect(String((out[0] as { content: unknown }).content)).toContain("[ATTACHED: notes.md]");
				observedInsideRun = true;
			});
			expect(observedInsideRun).toBe(true);
			expect(session.agent.transformContext).toBe(originalTransform);
		} finally {
			session.dispose();
		}
	});
});
