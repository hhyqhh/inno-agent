import { currentWikiDate } from "./wiki-date.js";
import { buildWikiLanguageDirective } from "./wiki-output-language.js";

const LONG_SOURCE_MIN_BUDGET = 8_000;
const LONG_SOURCE_MAX_SINGLE_PASS_BUDGET = 300_000;

function clamp(value: number, minimum: number, maximum: number): number {
	return Math.max(minimum, Math.min(maximum, value));
}

/** Select a bounded generation budget from the model context window. */
export function computeWikiGenerationMaxTokens(maxContextSize: number | undefined): number {
	const maxContext = maxContextSize && maxContextSize > 0 ? maxContextSize : 128_000;
	if (maxContext >= 512_000) return 32_768;
	if (maxContext >= 256_000) return 24_576;
	if (maxContext >= 128_000) return 16_384;
	return 8_192;
}

/** Reserve context and output space before sending source text to the model. */
export function computeWikiSourceBudget(maxContextSize: number | undefined, stableContextLength: number): number {
	const maxContext = maxContextSize && maxContextSize > 0 ? maxContextSize : 128_000;
	const responseReserve = computeWikiGenerationMaxTokens(maxContextSize);
	const stableReserve = Math.min(Math.floor(maxContext * 0.25), Math.max(12_000, stableContextLength));
	const instructionReserve = Math.max(12_000, Math.floor(maxContext * 0.08));
	const available = maxContext - responseReserve - stableReserve - instructionReserve;
	const upper = Math.min(LONG_SOURCE_MAX_SINGLE_PASS_BUDGET, Math.max(LONG_SOURCE_MIN_BUDGET, Math.floor(maxContext * 0.6)));
	return clamp(Math.floor(available), LONG_SOURCE_MIN_BUDGET, upper);
}

export function trimForPrompt(value: string, maximum: number): string {
	return value.length <= maximum ? value : `${value.slice(0, maximum).trimEnd()}\n\n[...trimmed for prompt budget...]`;
}

export function buildPrompt(
	sourceIdentity: string,
	sourcePagePath: string,
	schema: string,
	purpose: string,
	index: string,
	overview: string,
): string {
	const today = currentWikiDate();
	return [
		"Act as the L2 wiki maintainer for this one source and its preceding analysis.",
		"The response is a parser input: emit only FILE blocks followed, if needed, by REVIEW blocks. Do not expose private reasoning or explanatory prose.",
		"",
		buildWikiLanguageDirective(),
		"",
		"## Run constants",
		`source = ${sourceIdentity}`,
		`source_page = ${sourcePagePath}`,
		`date = ${today}`,
		"Use these values literally. Every generated knowledge page must list the source value in frontmatter `sources`.",
		"",
		"## Required deliverables",
		`- First, one complete source-summary page at exactly \`${sourcePagePath}\`.`,
		"- Separate pages for the important named subjects and ideas identified by the analysis; use schema-specific entity/concept destinations when available.",
		"- A `wiki/log.md` FILE block containing only the new ingest entry headed `## [YYYY-MM-DD] ingest | Title`.",
		"Do not emit `wiki/index.md` or `wiki/overview.md`; Inno maintains those files deterministically.",
		"",
		schema ? `## Routing contract\n${schema}\n\nThe schema is authoritative. Use its page types and directories whenever they fit the source. Fall back to \`wiki/entities/\` for named subjects and \`wiki/concepts/\` for ideas. The frontmatter type and FILE directory must agree.` : "",
		"",
		"## Page contract",
		"Each knowledge page starts with YAML frontmatter on the first line and then a Markdown body:",
		"The fenced example below illustrates the contents only; do not include the Markdown fence in a FILE block.",
		"",
		"```yaml",
		"---",
		"type: entity",
		"title: Example subject",
		`created: ${today}`,
		`updated: ${today}`,
		"tags: [example]",
		"related: [related-page]",
		`sources: ["${sourceIdentity}"]`,
		"---",
		"```",
		"",
		"Every page must contain the keys `type`, `title`, `created`, `updated`, `tags`, `related`, and `sources`. Quote YAML strings when needed. Arrays use inline YAML with bare slugs in `related`; put `[[wikilinks]]` only in the body.",
		"Use `[[wikilink]]` references when the source or current index supports a real relationship. Keep every claim, result, limit, and recommendation attached to the subject and evidence it describes; shared terminology alone is not evidence that claims transfer between subjects.",
		"When a page links to another generated page, use only that page's emitted FILE basename as a bare wikilink target (no `wiki/`, directory prefix, or `.md`). The target must exactly match the basename. Do not link to an English, pinyin, or provisional slug if the target FILE uses a CJK title-derived basename; choose one basename and use it consistently in the FILE path, body links, and related slugs.",
		"Follow the analysis for emphasis and de-emphasis, but do not manufacture details that are absent from source evidence.",
		"Keep source structure that would be damaged by prose summarization, including tables, schemas, DDL, API signatures, configuration, identifiers, types, constraints, keys, and indexes.",
		"Use wiki-root-relative media paths. For filenames, use kebab-case for Latin prose, readable CJK for CJK titles, and standard spellings for proper nouns or technical identifiers. Never place URLs, citations, or absolute paths in a filename.",
		"",
		"## Optional review contract",
		"After FILE blocks, create reviews only for consequential contradictions, likely duplicates, important missing pages, or worthwhile follow-up questions. Use type `contradiction`, `duplicate`, `missing-page`, or `suggestion`.",
		"Every review uses `OPTIONS: Create Page | Skip`. A suggestion or missing page also supplies two or three concise search queries separated by ` | `.",
		"Keep the review set small and high-signal (at most five items); emit none when no human decision is useful.",
		"",
		purpose ? `## Wiki Purpose\n${purpose}` : "",
		index ? `## Existing Page Index\n${index}` : "",
		overview ? `## Existing Wiki Overview\n${overview}` : "",
		"",
		"## Response grammar",
		"```",
		"---FILE: wiki/path/to/page.md---",
		"<complete page>",
		"---END FILE---",
		"",
		"---REVIEW: type | Title---",
		"<why human attention is needed>",
		"OPTIONS: Create Page | Skip",
		"PAGES: wiki/example.md",
		"SEARCH: query one | query two",
		"---END REVIEW---",
		"```",
		"",
		"The first character must begin `---FILE:`. Put the source page first, then other FILE blocks, then optional REVIEW blocks. Outside blocks use only blank lines. Every requested block must be complete and closed; do not add any text after the final closer. Preserve standard names, identifiers, URLs, filenames, citations, and technical terms even when surrounding prose is localized.",
		"",
		buildWikiLanguageDirective(),
	].filter(Boolean).join("\n");
}

export function buildUserPrompt(sourceIdentity: string, analysis: string, sourceContent: string): string {
	return [
		`Build the L2 pages for source \`${sourceIdentity}\` from the following evidence.`,
		"The analysis guides selection and routing; it is not itself output.",
		"## Analysis",
		analysis,
		"## Source material",
		sourceContent,
		`Emit the complete FILE sequence for \`${sourceIdentity}\` now. Start with \`---FILE:\`.`,
	].join("\n");
}
