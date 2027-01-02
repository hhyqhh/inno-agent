import { describe, expect, it } from "vitest";
import { fingerprintAssembly } from "./assembly-fingerprint.js";

describe("fingerprintAssembly", () => {
	it("produces stable 16-char hex hashes for identical prompts and tools", () => {
		const a = fingerprintAssembly({
			systemPrompt: "You are Inno Agent.",
			tools: [{ name: "read", description: "Read file", parameters: { type: "object", properties: { path: { type: "string" } } } }],
		});
		const b = fingerprintAssembly({
			systemPrompt: "You are Inno Agent.",
			tools: [{ name: "read", description: "Read file", parameters: { properties: { path: { type: "string" } }, type: "object" } }],
		});
		expect(a.systemPrompt).toMatch(/^[a-f0-9]{16}$/);
		expect(a.tools).toMatch(/^[a-f0-9]{16}$/);
		expect(a).toEqual(b);
	});

	it("detects byte-level whitespace changes in systemPrompt", () => {
		const a = fingerprintAssembly({ systemPrompt: "Hello world" });
		const b = fingerprintAssembly({ systemPrompt: "Hello  world" });
		expect(a.systemPrompt).not.toBe(b.systemPrompt);
	});

	it("detects tool ordering changes while ignoring key order inside tool schemas", () => {
		const t1 = { name: "a", description: "A", parameters: { type: "object" } };
		const t2 = { name: "b", description: "B", parameters: { type: "object" } };
		const fp1 = fingerprintAssembly({ tools: [t1, t2] });
		const fp2 = fingerprintAssembly({ tools: [t2, t1] });
		expect(fp1.tools).not.toBe(fp2.tools);
	});

	it("throws on cyclic tool schema objects", () => {
		const cyclic: Record<string, unknown> = {};
		cyclic.self = cyclic;
		expect(() =>
			fingerprintAssembly({
				tools: [{ name: "bad", description: "cyclic", parameters: cyclic }],
			}),
		).toThrow(TypeError);
	});
});
