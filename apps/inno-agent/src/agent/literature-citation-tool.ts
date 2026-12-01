import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";

export const LITERATURE_CITATIONS_TOOL = "pi-literature-citations";

type CitationDirection = "both" | "back" | "forward";
type CitationPayload = { query?: string; generated: string };

export interface LiteratureCitationDeps {
	runSearch: (options: {
		query: string;
		snowball: { seeds: string[]; direction: CitationDirection };
		snowballOnly: true;
		onWarn: (message: string) => void;
		signal?: AbortSignal;
	}) => Promise<CitationPayload>;
	renderHtml: (payload: CitationPayload) => string;
	writeRunOutputs: (html: string, payload: CitationPayload) => { htmlPath: string; jsonPath: string };
	renderDigest: (payload: CitationPayload, htmlPath: string | null) => string;
}

/** Headless citation snowballing over the same deterministic OpenAlex pipeline. */
export function createLiteratureCitationTool(deps: LiteratureCitationDeps): ToolDefinition {
	return {
		name: LITERATURE_CITATIONS_TOOL,
		label: "Literature Citations",
		description:
			"Follow citation links from exact DOI/arXiv seed papers through OpenAlex: references (back), works citing them (forward), or both. " +
			"Use for citation chasing and related-work discovery after a literature search. Requires a topical query because found papers pass the same relevance gates as search results. " +
			"Runs one deterministic round without a terminal wizard or model-generated bibliographic data. Copy identifiers and result lines exactly; never invent citations.",
		promptSnippet: "Follow references and citing papers from exact DOI/arXiv seeds through OpenAlex",
		parameters: Type.Object({
			identifiers: Type.Array(Type.String({ minLength: 1 }), {
				minItems: 1,
				maxItems: 25,
				description: "Exact DOI and/or arXiv identifiers from search results or the user's message (at most 25).",
			}),
			query: Type.String({ minLength: 1, description: "Research topic used to filter citation results for relevance, in the user's wording." }),
			direction: Type.Optional(Type.Union([
				Type.Literal("both"), Type.Literal("back"), Type.Literal("forward"),
			], { description: "back: references; forward: citing works; both (default)." })),
		}),
		async execute(_toolCallId, params, signal, onUpdate) {
			const input = params as { identifiers: string[]; query: string; direction?: CitationDirection };
			const diagnostics: string[] = [];
			const onWarn = (message: string) => {
				diagnostics.push(message);
				onUpdate?.({ content: [{ type: "text", text: message }], details: undefined });
			};
			try {
				const payload = await deps.runSearch({
					query: input.query,
					snowball: {
						seeds: input.identifiers.map((value) => value.trim()).filter(Boolean),
						direction: input.direction ?? "both",
					},
					snowballOnly: true,
					onWarn,
					signal,
				});
				let htmlPath: string | null = null;
				try {
					const written = deps.writeRunOutputs(deps.renderHtml(payload), payload);
					htmlPath = written.htmlPath;
					diagnostics.push(`wrote HTML rendering to ${written.htmlPath} and JSON copy to ${written.jsonPath}`);
				} catch (error) {
					diagnostics.push(`writing citation outputs failed: ${error instanceof Error ? error.message : String(error)}`);
				}
				return {
					content: [{ type: "text", text: deps.renderDigest(payload, htmlPath) }],
					details: { diagnostics },
				};
			} catch (error) {
				return {
					content: [{ type: "text", text: `Citation search failed: ${error instanceof Error ? error.message : String(error)}` }],
					details: { diagnostics },
				};
			}
		},
	};
}

/** Load upstream's named exports through the same jiti instance as the extension. */
export async function loadLiteratureCitationTool(
	importModule: (subpath: string) => Promise<unknown>,
): Promise<ToolDefinition> {
	const [search, render, output, digest] = await Promise.all([
		importModule("src/search.ts"),
		importModule("src/render.ts"),
		importModule("src/output.ts"),
		importModule("src/digest.ts"),
	]);
	const deps = {
		runSearch: (search as Record<string, unknown>).runSearch,
		renderHtml: (render as Record<string, unknown>).renderHtml,
		writeRunOutputs: (output as Record<string, unknown>).writeRunOutputs,
		renderDigest: (digest as Record<string, unknown>).renderDigest,
	};
	for (const [name, value] of Object.entries(deps)) {
		if (typeof value !== "function") throw new Error(`pi-literature-review citation dependency missing: ${name}`);
	}
	return createLiteratureCitationTool(deps as unknown as LiteratureCitationDeps);
}
