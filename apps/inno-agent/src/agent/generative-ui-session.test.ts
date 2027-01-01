import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { piEventToSseEvent } from "../chat/pi-sse-mapper.js";
import type { InnoConfig } from "../config.js";
import { parseSessionContent } from "../shared/session-parser.js";
import { sanitizeDisplayPiEvent } from "../utils/display-sanitize.js";
import { createGenerativeUiTools, GENERATIVE_UI_TOOL_NAMES } from "./generative-ui-tools.js";

it("carries one approved program from streamed PI arguments through IPC, SSE and JSONL replay", async () => {
	const dir = await mkdtemp(join(tmpdir(), "inno-openui-"));
	try {
		const provider = fauxProvider({ provider: "faux-openui", tokenSize: { min: 6, max: 9 } });
		const credentials = new InMemoryCredentialStore();
		await credentials.modify(provider.models[0].provider, async () => ({ type: "api_key", key: "test-key" }));
		const modelRuntime = await ModelRuntime.create({ credentials, modelsPath: null, refreshOnCreate: false });
		const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false } });
		const resourceLoader = new DefaultResourceLoader({
			cwd: dir, agentDir: dir, settingsManager,
			extensionFactories: [(pi) => { pi.registerProvider(provider.provider); }],
			noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
			systemPrompt: "OpenUI test",
		});
		await resourceLoader.reload();
		const tools = createGenerativeUiTools({ current: { providers: {}, plugins: { generativeUi: { enabled: true } } } as InnoConfig });
		const { session } = await createAgentSession({
			cwd: dir, agentDir: dir, model: provider.models[0], thinkingLevel: "off", modelRuntime,
			resourceLoader, settingsManager, sessionManager: SessionManager.create(dir, dir), customTools: tools,
		});
		try {
			await session.bindExtensions({ onError: (error) => { throw error; } });
			session.setActiveToolsByName([...GENERATIVE_UI_TOOL_NAMES]);
			const code = 'root = Col([Text("一张卡片", "xl")])';
			const approved = code.replace('"xl"', '"lg"');
			const intro = "我用一张卡片来演示。";
			const events: unknown[] = [];
			session.subscribe((event) => events.push(piEventToSseEvent(sanitizeDisplayPiEvent(event))));
			provider.setResponses([
				fauxAssistantMessage([
					fauxText(intro),
					fauxToolCall("openui_guide", { scene: "basic", include: ["drawing", "Math"] }, { id: "guide" }),
				], { stopReason: "toolUse" }),
				fauxAssistantMessage(fauxToolCall("render_openui", { code }, { id: "ui" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("已生成。"),
			]);
			await session.prompt("演示卡片");
			expect(events).toContainEqual(expect.objectContaining({
				type: "tool_end", toolCallId: "guide", isError: false,
				result: expect.objectContaining({ content: [expect.objectContaining({ text: expect.stringContaining("Svg(") })] }),
			}));
			expect(events).toContainEqual(expect.objectContaining({ type: "tool_call_delta", toolName: "render_openui" }));
			expect(events).toContainEqual(expect.objectContaining({
				type: "tool_end", toolCallId: "ui", isError: false,
				result: expect.objectContaining({ details: expect.objectContaining({ ok: true, code: approved }) }),
			}));
			const path = session.sessionFile!;
			const history = parseSessionContent(path, await readFile(path, "utf8"), "", (messages) => messages);
			expect(history?.messages.at(-1)?.content).toBe(intro + "\n已生成。");
			expect(history?.messages.at(-1)?.tools?.find((tool) => tool.toolCallId === "ui")).toMatchObject({
				contentOffset: intro.length, result: { ok: true, code: approved },
			});
		} finally {
			session.dispose();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
