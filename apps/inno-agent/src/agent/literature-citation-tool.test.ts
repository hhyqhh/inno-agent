import { describe, expect, it, vi } from "vitest";
import { createLiteratureCitationTool, type LiteratureCitationDeps } from "./literature-citation-tool.js";

function makeDeps(overrides: Partial<LiteratureCitationDeps> = {}): LiteratureCitationDeps {
	return {
		runSearch: vi.fn(async () => ({ query: "retrieval augmented generation", generated: "2026-12-01" })),
		renderHtml: vi.fn(() => "<html>citations</html>"),
		writeRunOutputs: vi.fn(() => ({ htmlPath: "/tmp/citations.html", jsonPath: "/tmp/citations.json" })),
		renderDigest: vi.fn(() => "citation digest"),
		...overrides,
	};
}

describe("literature citation tool", () => {
	it("runs one headless OpenAlex snowball round and writes deterministic outputs", async () => {
		const deps = makeDeps();
		const tool = createLiteratureCitationTool(deps);
		const result = await tool.execute("call", {
			identifiers: ["10.1000/example", "arXiv:2401.00001"], query: "retrieval augmented generation", direction: "forward",
		}, undefined, undefined, {} as never);
		expect(deps.runSearch).toHaveBeenCalledWith(expect.objectContaining({
			query: "retrieval augmented generation",
			snowball: { seeds: ["10.1000/example", "arXiv:2401.00001"], direction: "forward" },
			snowballOnly: true,
		}));
		expect(deps.renderDigest).toHaveBeenCalledWith(expect.anything(), "/tmp/citations.html");
		expect(result.content).toEqual([{ type: "text", text: "citation digest" }]);
		expect(result.details).toEqual({ diagnostics: [expect.stringContaining("/tmp/citations.json")] });
	});

	it("returns a useful error instead of hiding citation backend failures", async () => {
		const deps = makeDeps({ runSearch: vi.fn(async () => { throw new Error("OpenAlex unavailable"); }) });
		const tool = createLiteratureCitationTool(deps);
		const result = await tool.execute("call", {
			identifiers: ["10.1000/example"], query: "topic",
		}, undefined, undefined, {} as never);
		expect(result.content[0]).toEqual({ type: "text", text: "Citation search failed: OpenAlex unavailable" });
		expect(deps.writeRunOutputs).not.toHaveBeenCalled();
	});
});
