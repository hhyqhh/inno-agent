import { describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { normalizeConfig } from "../../config.js";
import { resolveRuntimePaths } from "../../runtime.js";
import * as providers from "../provider-sync.js";
import {
	buildInnoQuestionParamsSchema,
	INNO_QUESTION_MAX_HEADER_LENGTH,
	installPermissionFailClosedGuard,
	registerBundledPlugins,
} from "./bundled-plugins.js";
import { wrapSandboxExtension } from "./sandbox-bash-adapter.js";

const registerSubagents = vi.hoisted(() => vi.fn());
vi.mock("pi-subagents", () => ({ default: registerSubagents }));

it("skips CLI subagent registration on provider conflicts without skipping other plugins", async () => {
	const current = normalizeConfig({
		providers: {},
		subagents: { enabled: true },
		plugins: { todo: { enabled: false }, webAccess: { enabled: false }, permissionSystem: { enabled: false } },
	});
	const registerTool = vi.fn();
	const sync = vi.spyOn(providers, "syncProvidersForSubagentsAsync").mockResolvedValue(false);
	try {
		await registerBundledPlugins({ registerTool } as unknown as ExtensionAPI, { current }, resolveRuntimePaths());
		expect(sync).toHaveBeenCalledOnce();
		expect(registerSubagents).not.toHaveBeenCalled();
		expect(registerTool).toHaveBeenCalledWith(expect.objectContaining({ name: "ask_user_question" }));
	} finally {
		sync.mockRestore();
	}
});

describe("buildInnoQuestionParamsSchema", () => {
	it("tightens header maxLength and description without mutating the upstream schema", () => {
		const baseSchema = {
			type: "object",
			properties: {
				questions: {
					type: "array",
					items: {
						type: "object",
						properties: {
							header: {
								type: "string",
								maxLength: 16,
								description: "Upstream English-only description",
							},
						},
					},
				},
			},
		};

		const tailored = buildInnoQuestionParamsSchema(baseSchema);
		const tailoredHeader = (
			((tailored.properties as Record<string, unknown>).questions as Record<string, unknown>).items as Record<string, unknown>
		).properties as Record<string, Record<string, unknown>>;
		const baseHeader = (
			((baseSchema.properties as Record<string, unknown>).questions as Record<string, unknown>).items as Record<string, unknown>
		).properties as Record<string, Record<string, unknown>>;

		expect(INNO_QUESTION_MAX_HEADER_LENGTH).toBe(12);
		expect(tailoredHeader.header?.maxLength).toBe(12);
		expect(tailoredHeader.header?.description).toContain("2-4 Chinese characters");
		expect(tailoredHeader.header?.description).toContain("1-2 short English words");
		expect(baseHeader.header?.maxLength).toBe(16);
		expect(baseHeader.header?.description).toBe("Upstream English-only description");
	});
});

describe("fail-closed security guards and sandbox bash wrapper", () => {
	it("installPermissionFailClosedGuard blocks high-risk tools while allowing read-only tools", async () => {
		const handlers: Array<(event: { toolName: string }) => Promise<{ block: boolean; reason?: string } | undefined>> = [];
		const pi = {
			on: (event: string, fn: (typeof handlers)[number]) => {
				if (event === "tool_call") handlers.push(fn);
			},
		} as unknown as ExtensionAPI;

		installPermissionFailClosedGuard(pi);
		expect(await handlers[0]({ toolName: "bash" })).toMatchObject({ block: true });
		expect(await handlers[0]({ toolName: "create_practice_lab" })).toMatchObject({ block: true });
		expect(await handlers[0]({ toolName: "skill_generator_save" })).toMatchObject({ block: true });
		expect(await handlers[0]({ toolName: "office_create_document" })).toMatchObject({ block: true });
		expect(await handlers[0]({ toolName: "office_edit_document" })).toMatchObject({ block: true });
		expect(await handlers[0]({ toolName: "office_render_document" })).toMatchObject({ block: true });
		expect(await handlers[0]({ toolName: "send_file_to_channel" })).toMatchObject({ block: true });
		expect(await handlers[0]({ toolName: "create_scheduled_job" })).toMatchObject({ block: true });
		expect(await handlers[0]({ toolName: "web_fetch" })).toMatchObject({ block: true });
		expect(await handlers[0]({ toolName: "mcp__demo__exec" })).toMatchObject({ block: true });
		expect(await handlers[0]({ toolName: "read" })).toBeUndefined();
	});

	it("wrapSandboxExtension enforces default/max bash timeout and strips description param", async () => {
		const upstreamExec = vi.fn(async () => ({ content: [{ type: "text" as const, text: "ok" }], details: {} }));
		const registered: ToolDefinition[] = [];
		const pi = {
			registerTool: (tool: ToolDefinition) => registered.push(tool),
		} as unknown as ExtensionAPI;

		const wrapped = wrapSandboxExtension((extPi) => {
			extPi.registerTool({
				name: "bash",
				label: "bash (sandboxed)",
				description: "Run bash.",
				parameters: {} as ToolDefinition["parameters"],
				execute: upstreamExec,
			});
		});
		wrapped(pi);

		const bashTool = registered.find((t) => t.name === "bash")!;
		await bashTool.execute("c1", { command: "echo hi", description: "Say hi" } as never, undefined, undefined, {} as never);
		expect(upstreamExec).toHaveBeenCalledWith("c1", { command: "echo hi", timeout: 60 }, undefined, undefined, {});

		await bashTool.execute("c2", { command: "sleep 1", timeout: 9999 } as never, undefined, undefined, {} as never);
		expect(upstreamExec).toHaveBeenLastCalledWith("c2", { command: "sleep 1", timeout: 600 }, undefined, undefined, {});
	});
});
