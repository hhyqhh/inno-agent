import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getInnoToolAnnotations } from "../shared/define-inno-tool.js";
import { createDocumentTools, executeParseDocument } from "./document-tools.js";
import { createLiteratureCitationTool } from "./literature-citation-tool.js";
import { createOcrTools, executeOcrImage } from "./ocr-tools.js";
import { createOfficeTools } from "./office-tools.js";
import { createPracticeTools, executeCreatePracticeLab } from "./practice-tools.js";
import { createTavilyTools, executeTavilySearch } from "./tavily-tools.js";
import { createL2Tools } from "./tools/l2-tools.js";
import { createL3Tools, executeL3Recall } from "./tools/l3-tools.js";
import { createLearnerTools } from "./tools/learner-tools.js";
import { createChannelTools } from "../channels/channel-tools.js";
import { ChannelRegistry } from "../channels/channel.js";
import { JobStore } from "../scheduler/job-store.js";
import { createSchedulerTools } from "../scheduler/scheduler-tools.js";
import { createSkillGeneratorTools } from "../skill-generator/tools.js";
import type { ConfigHolder } from "./config-holder.js";
import type { L3Memory } from "../memory/l3/l3-memory.js";
import type { InnoConfig } from "../config.js";
import { logger } from "../logger.js";

describe("domain tool pure async kernels and annotations", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("runs executeParseDocument without PI session/extension context", async () => {
		const dir = mkdtempSync(join(tmpdir(), "inno-doc-kernel-"));
		tempDirs.push(dir);
		writeFileSync(join(dir, "note.md"), "# Hello Kernel\nLine two", "utf-8");

		const denied = await executeParseDocument({ filePath: "/etc/passwd" }, { workspaceDir: dir });
		expect(denied.details.error).toBe("path_outside_workspace");

		const missing = await executeParseDocument({ filePath: "missing.txt" }, { workspaceDir: dir });
		expect(missing.details.error).toBe("file_not_found");
	});

	it("does not log user queries or provider error bodies on search failure", async () => {
		const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
		try {
			await executeTavilySearch({ query: "private text" }, {
				apiKey: "synthetic",
				clientFactory: () => { throw Object.assign(new Error("private text"), { body: "sensitive payload" }); },
			});
			expect(warn).toHaveBeenCalledOnce();
			expect(JSON.stringify(warn.mock.calls)).not.toMatch(/private text|sensitive payload/);
			expect(warn.mock.calls[0][0]).not.toHaveProperty("err");
		} finally {
			warn.mockRestore();
		}
	});

	it("runs executeTavilySearch with injected apiKey and clientFactory", async () => {
		const unconfigured = await executeTavilySearch({ query: "vitest" }, {});
		expect(unconfigured.details.error).toBe("tavily_not_configured");

		const searchMock = vi.fn(async () => ({
			query: "vitest",
			answer: "Fast runner",
			responseTime: 0.2,
			results: [{ title: "Vitest", url: "https://vitest.dev", content: "Docs", score: 0.9 }],
		}));
		const res = await executeTavilySearch(
			{ query: "vitest", maxResults: 3 },
			{ apiKey: "tvly-test", clientFactory: (() => ({ search: searchMock })) as never },
		);
		expect(searchMock).toHaveBeenCalledWith("vitest", expect.objectContaining({ maxResults: 3 }));
		expect(res.details.resultCount).toBe(1);
		expect(res.content[0]).toMatchObject({ type: "text" });
	});

	it("runs executeOcrImage validation without ConfigHolder", async () => {
		const res = await executeOcrImage({ filePath: "shot.png" }, { workspaceDir: tmpdir() });
		expect(res.details.error).toBe("ocr_not_configured");
	});

	it("runs executeCreatePracticeLab cleanly and rejects path escapes, Git metadata, and unapproved sensitive paths", async () => {
		const dir = mkdtempSync(join(tmpdir(), "inno-lab-kernel-"));
		tempDirs.push(dir);

		const res = await executeCreatePracticeLab(
			{
				title: "Demo",
				files: [
					{ path: "main.py", content: "print(42)\n" },
					{ path: "../escape.py", content: "bad" },
					{ path: ".git/config", content: "[core]\nfsmonitor = pwn" },
					{ path: ".skills/evil/SKILL.md", content: "poison" },
					{ path: "agent.md", content: "hijack" },
				],
				mainFile: "main.py",
				suggestedCommand: "python main.py",
			},
			{ workspaceId: "ws-1", workspaceRoot: dir },
		);
		expect(readFileSync(join(dir, "main.py"), "utf-8")).toBe("print(42)\n");
		expect(res.details.ok).toBe(false);
		expect(res.details.files).toEqual([{ path: "main.py" }]);
	});

	it("runs executeL3Recall directly with explicit memory dependency", async () => {
		const memory = { recall: vi.fn(async () => []) } as unknown as L3Memory;
		const disabled = await executeL3Recall({ query: "hello" }, { memory, isEnabled: () => false });
		expect(disabled.details).toEqual({ results: 0, disabled: true });

		const empty = await executeL3Recall({ query: "   " }, { memory });
		expect(empty.details).toEqual({ results: 0 });
	});

	it("attaches explicit safety and idempotency annotations to every Inno domain tool", () => {
		const dir = mkdtempSync(join(tmpdir(), "inno-tool-meta-"));
		tempDirs.push(dir);
		const configHolder: ConfigHolder = { current: { providers: {} } as InnoConfig };
		const memory = { recall: vi.fn(async () => []) } as unknown as L3Memory;
		const jobStore = new JobStore(join(dir, "jobs"));
		const channelRegistry = new ChannelRegistry(join(dir, "channels.json"));

		const tools: ToolDefinition[] = [
			...createDocumentTools(),
			...createTavilyTools(configHolder),
			...createOcrTools(configHolder),
			...createPracticeTools({}),
			...createOfficeTools(() => dir),
			...createL2Tools(join(dir, "l2")),
			...createL3Tools(memory),
			...createLearnerTools(join(dir, "l1"), "default"),
			...createChannelTools({ channelRegistry, workspaceDir: dir }),
			...createSchedulerTools(jobStore, channelRegistry),
			...createSkillGeneratorTools({
				dataDir: dir,
				sessionDir: join(dir, "sessions"),
				skillsDir: join(dir, "skills"),
				l3Memory: memory,
				isL3Enabled: () => false,
				getWorkspaceDir: () => dir,
			}),
			createLiteratureCitationTool({
				runSearch: vi.fn(),
				renderHtml: () => "",
				writeRunOutputs: () => ({ htmlPath: "", jsonPath: "" }),
				renderDigest: () => "",
			}),
		];

		for (const tool of tools) {
			const meta = getInnoToolAnnotations(tool);
			expect(meta, `missing annotations for ${tool.name}`).toBeDefined();
		}
		expect(getInnoToolAnnotations(tools.find((t) => t.name === "web_search")!)).toEqual({
			readOnly: true,
			idempotent: true,
			destructive: false,
			external: true,
		});
		expect(getInnoToolAnnotations(tools.find((t) => t.name === "send_file_to_channel")!)).toEqual({
			readOnly: false,
			idempotent: true,
			destructive: false,
			external: true,
		});
	});
});
