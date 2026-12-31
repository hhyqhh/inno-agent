import { StringEnum, validateToolArguments, type Tool } from "@earendil-works/pi-ai";
import { arr, bool, int, map, num, opt, str, unknown } from "@earendil-works/pi-schema";
import { describe, expect, it } from "vitest";
import { defineInnoTool, getInnoToolAnnotations, toolObj } from "./define-inno-tool.js";

describe("defineInnoTool and toolObj", () => {
	it("builds open JSON Schema objects matching TypeBox object semantics", () => {
		const emptySchema = toolObj({});
		expect(emptySchema).toEqual({
			type: "object",
			properties: {},
		});
		expect(emptySchema).not.toHaveProperty("additionalProperties");
		expect(emptySchema).not.toHaveProperty("required");

		const schema = toolObj(
			{
				name: str({ description: "Tool target name" }),
				count: opt(int({ minimum: 1 })),
			},
			{ description: "Sample payload" },
		);
		expect(schema).toEqual({
			type: "object",
			description: "Sample payload",
			properties: {
				name: { type: "string", description: "Tool target name" },
				count: { type: "integer", minimum: 1 },
			},
			required: ["name"],
		});
		expect(schema).not.toHaveProperty("additionalProperties");
	});

	it("preserves pi-schema static inference and validates via pi-ai validateToolArguments", async () => {
		const sampleTool = defineInnoTool({
			name: "sample_tool",
			label: "Sample Tool",
			description: "Sample tool for schema validation",
			parameters: toolObj({
				query: str({ minLength: 1 }),
				mode: StringEnum(["fast", "deep"] as const, { description: "Execution mode" }),
				limit: opt(num({ minimum: 1, maximum: 10 })),
				verbose: opt(bool()),
				tags: opt(arr(str())),
				meta: opt(map(unknown())),
			}),
			async execute(_toolCallId, params) {
				// Compile-time check: params fields are strongly typed via pi-schema Static<TParams>.
				const mode: "fast" | "deep" = params.mode;
				const limit: number = params.limit ?? 5;
				const tagsCount: number = params.tags?.length ?? 0;
				return {
					content: [{ type: "text" as const, text: `${params.query}:${mode}:${limit}:${tagsCount}` }],
					details: { ok: true, verbose: params.verbose ?? false, meta: params.meta },
				};
			},
		});

		const aiTool: Tool = {
			name: sampleTool.name,
			description: sampleTool.description,
			parameters: sampleTool.parameters,
		};

		// Valid call with extra undeclared key (open object) and coerced primitives
		const validated = validateToolArguments(aiTool, {
			type: "toolCall",
			id: "call_1",
			name: "sample_tool",
			arguments: {
				query: "hello",
				mode: "deep",
				limit: "3",
				verbose: "true",
				tags: ["a", "b"],
				meta: { nested: 1 },
				extraMetadataFromLlm: "ignored-safely",
			},
		}) as Record<string, unknown>;

		expect(validated.query).toBe("hello");
		expect(validated.mode).toBe("deep");
		expect(validated.limit).toBe(3);
		expect(validated.verbose).toBe(true);

		const result = await sampleTool.execute(
			"call_1",
			validated as never,
			undefined,
			undefined,
			{} as never,
		);
		expect(result.content).toEqual([{ type: "text", text: "hello:deep:3:2" }]);

		// Missing required field fails validation
		expect(() =>
			validateToolArguments(aiTool, {
				type: "toolCall",
				id: "call_2",
				name: "sample_tool",
				arguments: { mode: "fast" },
			}),
		).toThrow();

		// Invalid StringEnum value fails validation
		expect(() =>
			validateToolArguments(aiTool, {
				type: "toolCall",
				id: "call_3",
				name: "sample_tool",
				arguments: { query: "hello", mode: "invalid" },
			}),
		).toThrow();
	});

	it("rethrows tool execution errors unchanged after automatic logging", async () => {
		const boom = new Error("tool failure");
		const failingTool = defineInnoTool({
			name: "failing_tool",
			label: "Failing Tool",
			description: "Throws to test error propagation",
			parameters: toolObj({}),
			async execute() {
				throw boom;
			},
		});

		await expect(
			failingTool.execute("call_err", {} as never, undefined, undefined, {} as never),
		).rejects.toBe(boom);
	});

	it("stores normalized safety/idempotency annotations without polluting ToolDefinition shape", () => {
		const plain = defineInnoTool({
			name: "plain_tool",
			label: "Plain",
			description: "No annotations",
			parameters: toolObj({}),
			async execute() {
				return { content: [{ type: "text", text: "ok" }], details: {} };
			},
		});
		expect(getInnoToolAnnotations(plain)).toBeUndefined();

		const readOnlyTool = defineInnoTool({
			name: "ro_tool",
			label: "ReadOnly",
			description: "Annotated tool",
			annotations: { readOnly: true, idempotent: true },
			parameters: toolObj({}),
			async execute() {
				return { content: [{ type: "text", text: "ok" }], details: {} };
			},
		});
		expect(getInnoToolAnnotations(readOnlyTool)).toEqual({
			readOnly: true,
			idempotent: true,
			destructive: false,
			external: false,
		});
		expect(Object.keys(readOnlyTool)).not.toContain("annotations");
	});

	it("truncates oversized text outputs by default and respects maxOutputChars override", async () => {
		const loudTool = defineInnoTool({
			name: "loud_tool",
			label: "Loud",
			description: "Emits huge text",
			maxOutputChars: 100,
			parameters: toolObj({}),
			async execute() {
				return { content: [{ type: "text", text: "A".repeat(250) }], details: {} };
			},
		});
		const truncated = await loudTool.execute("call_loud", {} as never, undefined, undefined, {} as never);
		const text = (truncated.content[0] as { text: string }).text;
		expect(text.startsWith("A".repeat(100))).toBe(true);
		expect(text).toContain("原始 250 字符");

		const unboundedTool = defineInnoTool({
			name: "unbounded_tool",
			label: "Unbounded",
			description: "Opts out of truncation",
			maxOutputChars: 0,
			parameters: toolObj({}),
			async execute() {
				return { content: [{ type: "text", text: "B".repeat(250) }], details: {} };
			},
		});
		const full = await unboundedTool.execute("call_full", {} as never, undefined, undefined, {} as never);
		expect((full.content[0] as { text: string }).text).toBe("B".repeat(250));
	});
});
