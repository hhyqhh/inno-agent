/** Local card guide and submission. Only the receipt enters model context. */
import { StringEnum } from "@earendil-works/pi-ai";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { arr, opt, str } from "@earendil-works/pi-schema";
import {
	createParser,
	dataSources,
	isElementNode,
	tokenize,
	type ParseResult,
	type Parser,
} from "@openuidev/lang-core";
import {
	getGenerativeUiCapabilities,
	type ResolvedGenerativeUiCapabilities,
} from "../config.js";
import { createLogger } from "../logger.js";
import { defineInnoTool, toolObj } from "../shared/define-inno-tool.js";
import type { ConfigHolder } from "./config-holder.js";
import { buildOpenUiGuide, getOpenUiSymbolCapability, OPENUI_SCENES } from "./generative-ui-guide.js";
import { checkComponent, checkProgram, type OpenUiSample } from "./generative-ui-checks.js";
import { normalizeOpenUiProgram } from "./generative-ui-normalize.js";
import {
	buildGenerativeUiSchemaForCapabilities,
	GENERATIVE_UI_BASE_SCHEMA,
	getGenerativeUiCapabilityMask,
} from "./generative-ui-schema.js";

export const OPENUI_GUIDE_TOOL_NAME = "openui_guide";
export const RENDER_OPENUI_TOOL_NAME = "render_openui";
export const GENERATIVE_UI_TOOL_NAMES = [
	OPENUI_GUIDE_TOOL_NAME,
	RENDER_OPENUI_TOOL_NAME,
] as const;

const openuiLogger = createLogger("generative-ui");

// Token discriminants from `@openuidev/lang-core` (`const enum T`).
const TOKEN_LPAREN = 1;
const TOKEN_STATE_VAR = 18;
const TOKEN_BUILTIN_CALL = 35;

const MAX_REPORTED_ERRORS = 4;
/** The stream registry compacts serialized tool results above 64k. Keep space for the receipt and metadata, including JSON escaping. */
export const MAX_OPENUI_PROGRAM_JSON_CHARS = 60_000;

const CORE_BUILTINS = [
	"Count",
	"First",
	"Last",
	"Sum",
	"Avg",
	"Min",
	"Max",
	"Sort",
	"Filter",
	"Round",
	"Abs",
	"Floor",
	"Ceil",
	"Each",
	"Set",
	"Reset",
	"OpenUrl",
	"ToAssistant",
];

const KNOWN_AT_FUNCTIONS_BY_LOWER: ReadonlyMap<string, string> = (() => {
	const map = new Map<string, string>();
	for (const name of CORE_BUILTINS) {
		map.set(name.toLowerCase(), name);
	}
	for (const name of Object.keys(GENERATIVE_UI_BASE_SCHEMA.functions ?? {})) {
		map.set(name.toLowerCase(), name);
	}
	return map;
})();

const parserCache = new Map<number, Parser>();

function getParserForCapabilities(capabilities: ResolvedGenerativeUiCapabilities): Parser {
	const mask = getGenerativeUiCapabilityMask(capabilities);
	const cached = parserCache.get(mask);
	if (cached) return cached;
	const parser = createParser(buildGenerativeUiSchemaForCapabilities(capabilities));
	parserCache.set(mask, parser);
	return parser;
}

/** Strip an accidental outer ```openui-lang ... ``` markdown fence if present. */
export function stripOpenUiFence(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed.startsWith("```") || !trimmed.endsWith("```")) return trimmed;
	const match = /^```(?:openui-lang)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed);
	return match ? match[1].trim() : trimmed;
}

function isOversizedOpenUiProgram(code: string): boolean {
	return code.length > MAX_OPENUI_PROGRAM_JSON_CHARS
		|| JSON.stringify(code).length > MAX_OPENUI_PROGRAM_JSON_CHARS;
}

function isSafeOpenUiUrl(raw: string): boolean {
	const trimmed = raw.trim();
	if (!trimmed) return false;
	try {
		const parsed = new URL(trimmed);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

function resolveStaticString(node: unknown, result: ParseResult): string | undefined {
	if (typeof node === "string") return node;
	if (!node || typeof node !== "object") return undefined;
	const rec = node as Record<string, unknown>;
	if (rec.k === "Str" && typeof rec.v === "string") return rec.v;
	if (rec.k === "StateRef" && typeof rec.n === "string") {
		const declared = result.stateDeclarations[rec.n];
		if (typeof declared === "string") return declared;
	}
	return undefined;
}

function inspectTokenHazards(
	code: string,
	capabilities: ResolvedGenerativeUiCapabilities,
): string[] {
	const tokens = tokenize(code);
	const issues: string[] = [];
	const seen = new Set<string>();
	const pushUnique = (msg: string) => {
		if (!seen.has(msg)) {
			seen.add(msg);
			issues.push(msg);
		}
	};

	for (let i = 0; i < tokens.length; i += 1) {
		const token = tokens[i];
		const next = tokens[i + 1];
		if (
			token.t === TOKEN_STATE_VAR
			&& next?.t === TOKEN_LPAREN
			&& typeof token.v === "string"
			&& token.v.startsWith("$")
		) {
			const bare = token.v.slice(1);
			const suggested = KNOWN_AT_FUNCTIONS_BY_LOWER.get(bare.toLowerCase());
			if (suggested) {
				pushUnique(
					`Invalid call "${token.v}(...)": $variables are values, not functions. Use "@${suggested}(...)" instead.`,
				);
			} else {
				pushUnique(
					`Invalid call "${token.v}(...)": $variables are values, not functions. Check the @-prefixed built-in functions in openui_guide.`,
				);
			}
		}

		if (
			!capabilities.forms
			&& token.t === TOKEN_BUILTIN_CALL
			&& typeof token.v === "string"
			&& (token.v === "ToAssistant" || token.v === "@ToAssistant")
		) {
			pushUnique(
				"@ToAssistant is disabled because the Interactive Forms capability is off; use @Set, @Reset, or @OpenUrl instead.",
			);
		}
	}

	return issues;
}

// Detect single-backslash escape corruption inside `Math(...)` strings:
// openui-lang's lexer decodes `\b`, `\f`, `\r`, `\t`, `\n` into ASCII control
// characters, silently breaking `\beta`, `\frac`, `\rightarrow`, `\theta`,
// `\times`, `\text`, `\nabla`, `\neq`, etc. unless backslashes are doubled.
const MATH_CONTROL_CHAR_RE = /[\u0008\u000c\r\t]/;
const MATH_NEWLINE_TEX_RE = /\n(?:abla|eq\b|e\b|ot|in\b|i\b|u\b|ewline|mid|less|gtr|sim|cong|subset|supset|parallel|vdash)/;

function hasUnescapedMathBackslash(value: unknown): boolean {
	if (typeof value === "string") {
		return MATH_CONTROL_CHAR_RE.test(value) || MATH_NEWLINE_TEX_RE.test(value);
	}
	if (!value || typeof value !== "object") return false;
	if (Array.isArray(value)) return value.some(hasUnescapedMathBackslash);
	const rec = value as Record<string, unknown>;
	if (rec.k === "Str" && typeof rec.v === "string") {
		return MATH_CONTROL_CHAR_RE.test(rec.v) || MATH_NEWLINE_TEX_RE.test(rec.v);
	}
	for (const key of ["left", "right", "args", "els", "cond", "then", "else", "expr"]) {
		if (key in rec && hasUnescapedMathBackslash(rec[key])) return true;
	}
	return false;
}

function hasDirectNestedEachInChildren(children: unknown): boolean {
	const items = Array.isArray(children)
		? children
		: (children && typeof children === "object" && (children as { k?: unknown }).k === "Arr" && Array.isArray((children as { els?: unknown }).els))
			? ((children as { els: unknown[] }).els)
			: null;
	if (!items) return false;
	return items.some(
		(item) =>
			Boolean(item && typeof item === "object" && (item as { k?: unknown }).k === "Comp" && (item as { name?: unknown }).name === "Each")
			|| Array.isArray(item)
			|| Boolean(item && typeof item === "object" && (item as { k?: unknown }).k === "Arr"),
	);
}

/**
 * Semantic checks on the parsed tree beyond schema validation:
 * 1. Dead Slider detection: a Slider outside Form whose bound `$variable` is
 *    not read by any non-Slider component prop (actions like `@Set` do not
 *    update live visuals while dragging).
 * 2. Direct nested `@Each` / nested arrays inside `Svg([...])` or `G([...])`.
 * 3. Single-backslash control-char corruption inside `Math(...)` strings.
 */
function inspectSemanticHazards(result: ParseResult): string[] {
	const issues: string[] = [];
	const seen = new Set<string>();
	const pushUnique = (msg: string) => {
		if (!seen.has(msg)) {
			seen.add(msg);
			issues.push(msg);
		}
	};

	const samples: OpenUiSample[] = [];
	const componentTypeById = new Map<string, string>();
	const sliderIdsOutsideForm = new Set<string>();
	const visited = new Set<unknown>();

	const visit = (node: unknown, insideForm: boolean) => {
		if (!node || typeof node !== "object" || visited.has(node)) return;
		visited.add(node);
		if (Array.isArray(node)) {
			for (const item of node) visit(item, insideForm);
			return;
		}

		if (isElementNode(node)) {
			const typeName = node.typeName;
			checkComponent(typeName, node.props, insideForm, result, samples, pushUnique);
			const compId = (node as { componentId?: unknown }).componentId;
			if (typeof compId === "string" && compId) {
				componentTypeById.set(compId, typeName);
				if (typeName === "Slider" && !insideForm) sliderIdsOutsideForm.add(compId);
			}
			const nextInsideForm = insideForm || typeName === "Form";
			if ((typeName === "Svg" || typeName === "G") && hasDirectNestedEachInChildren(node.props?.children)) {
				pushUnique(
					`${typeName} children array directly nests @Each(...) or a sub-array. Flatten dynamic shapes with @Concat(staticShapes, @Each(...)) so every shape renders inside the same <svg>.`,
				);
			}
			if (typeName === "Math" && hasUnescapedMathBackslash(node.props?.tex)) {
				pushUnique(
					'Math(...) contains a single-backslash control character (e.g. \\frac, \\nabla, \\theta, \\beta, \\rightarrow). Double every backslash inside Math("...") strings (e.g. "\\\\frac{1}{2}").',
				);
			}
			if (node.props && typeof node.props === "object") {
				for (const propVal of Object.values(node.props)) visit(propVal, nextInsideForm);
			}
			return;
		}

		const rec = node as Record<string, unknown>;
		if (rec.k === "Comp" && typeof rec.name === "string") {
			const compName = rec.name;
			const compId = rec.componentId;
			if (typeof compId === "string" && compId) {
				componentTypeById.set(compId, compName);
				if (compName === "Slider" && !insideForm) sliderIdsOutsideForm.add(compId);
			}
			const nextInsideForm = insideForm || compName === "Form";
			const mapped = rec.mappedProps as Record<string, unknown> | undefined;
			if ((compName === "Svg" || compName === "G") && hasDirectNestedEachInChildren(mapped?.children ?? (Array.isArray(rec.args) ? rec.args[0] : undefined))) {
				pushUnique(
					`${compName} children array directly nests @Each(...) or a sub-array. Flatten dynamic shapes with @Concat(staticShapes, @Each(...)) so every shape renders inside the same <svg>.`,
				);
			}
			if (compName === "Math" && hasUnescapedMathBackslash(mapped?.tex ?? (Array.isArray(rec.args) ? rec.args[0] : undefined))) {
				pushUnique(
					'Math(...) contains a single-backslash control character (e.g. \\frac, \\nabla, \\theta, \\beta, \\rightarrow). Double every backslash inside Math("...") strings (e.g. "\\\\frac{1}{2}").',
				);
			}
			if (compName === "OpenUrl") {
				const urlArg = mapped?.url ?? (Array.isArray(rec.args) ? rec.args[0] : undefined);
				const resolvedUrl = resolveStaticString(urlArg, result);
				if (resolvedUrl !== undefined && !isSafeOpenUiUrl(resolvedUrl)) {
					pushUnique('@OpenUrl(...) only accepts absolute http:// or https:// URLs.');
				}
			}
			for (const value of Object.values(rec)) visit(value, nextInsideForm);
			return;
		}

		if (rec.type === "open_url" && typeof rec.url === "string" && !isSafeOpenUiUrl(rec.url)) {
			pushUnique('@OpenUrl(...) only accepts absolute http:// or https:// URLs.');
		}

		for (const value of Object.values(rec)) visit(value, insideForm);
	};

	if (result.root) visit(result.root, false);
	if (result.rootExpression) visit(result.rootExpression, false);

	checkProgram(result, samples, pushUnique);
	const sources = dataSources(result);
	if (sources && sliderIdsOutsideForm.size > 0) {
		const observedByDisplay = new Set<string>();
		for (const [compId, compSources] of Object.entries(sources.components)) {
			if (componentTypeById.get(compId) === "Slider") continue;
			for (const propSource of Object.values(compSources.props)) {
				for (const stateVar of propSource.state) {
					observedByDisplay.add(stateVar);
				}
			}
		}

		for (const sliderId of sliderIdsOutsideForm) {
			const sliderSources = sources.components[sliderId];
			const boundVars = sliderSources?.props?.value?.state ?? [];
			for (const stateVar of boundVars) {
				if (!observedByDisplay.has(stateVar)) {
					pushUnique(
						`Slider bound to "${stateVar}" does not update any visible component (Button @Set actions only run on click). Reference "${stateVar}" in a live chart/Svg marker, Text, Badge, or KPI so dragging gives immediate feedback.`,
					);
				}
			}
		}
	}

	return issues;
}

export interface RenderOpenUiResult {
	ok: boolean;
	errors: string[];
	warnings: string[];
	statementCount: number;
	summaryText: string;
}

function rejectedProgram(message: string): RenderOpenUiResult {
	return {
		ok: false,
		errors: [message],
		warnings: [],
		statementCount: 0,
		summaryText: formatValidationSummary([message], [], 0),
	};
}

/**
 * Pure local executor for `render_openui`: strips an accidental fence, validates
 * against the active capabilities and produces the receipt the model sees.
 * Decoupled from `ConfigHolder` and PI wrappers so unit tests and callers can
 * invoke it directly.
 */
export function executeRenderOpenUi(
	rawCode: string,
	capabilities: ResolvedGenerativeUiCapabilities,
): RenderOpenUiResult {
	const code = stripOpenUiFence(rawCode);
	if (!code) return rejectedProgram("Program is empty. Provide a complete program starting with `root = Col(...)`.");
	if (isOversizedOpenUiProgram(code)) return rejectedProgram("Program too large. Simplify the card.");
	try {
		return validateProgram(code, capabilities);
	} catch (error) {
		// Malformed or deeply nested model output must never become a successful receipt.
		// Parser exceptions can quote the program, so only the error class reaches the log.
		openuiLogger.warn({ errorName: error instanceof Error ? error.name : typeof error }, "render_openui validation threw");
		return rejectedProgram("Could not parse the program. Simplify the expressions and check syntax.");
	}
}

function validateProgram(code: string, capabilities: ResolvedGenerativeUiCapabilities): RenderOpenUiResult {
	const parser = getParserForCapabilities(capabilities);
	const result = parser.parse(code);
	const errors: string[] = [];
	const warnings: string[] = [];

	if (result.meta.incomplete) {
		errors.push("Program has an unclosed string, bracket, or parenthesis.");
	}
	if (!result.root) {
		errors.push("Missing root statement: every program must define `root = Col(...)`.");
	}

	for (const err of result.meta.errors) {
		const prefix = [err.statementId, err.component, err.path].filter(Boolean).join(" ");
		let line = prefix ? `${prefix}: ${err.message}` : err.message;
		const owner = err.code === "unknown-component" ? getOpenUiSymbolCapability(err.component) : undefined;
		if (owner && !capabilities[owner]) {
			line += ` (${err.component} is disabled in plugin settings; use Svg, Chart, or standard local components instead.)`;
		}
		errors.push(line);
	}

	for (const name of result.meta.unresolved) {
		errors.push(
			`Undefined reference "${name}": define \`${name} = ...\` in this program (earlier turns are not carried over).`,
		);
	}

	for (const hazard of inspectTokenHazards(code, capabilities)) {
		errors.push(hazard);
	}

	if (result.root) {
		for (const semanticIssue of inspectSemanticHazards(result)) {
			errors.push(semanticIssue);
		}
	}

	if (result.meta.orphaned.length > 0) {
		warnings.push(
			`Unreferenced statement(s) will not render unless included from root: ${result.meta.orphaned.join(", ")}.`,
		);
	}

	return {
		ok: errors.length === 0,
		errors,
		warnings,
		statementCount: result.meta.statementCount,
		summaryText: formatValidationSummary(errors, warnings, result.meta.statementCount),
	};
}

function formatValidationSummary(
	errors: string[],
	warnings: string[],
	statementCount: number,
): string {
	if (errors.length === 0) {
		const note = warnings.length ? " " + warnings[0].slice(0, 160) : "";
		return `OK (${statementCount} statements). Card displayed. Do not repeat the code.${note}`;
	}
	const shown = errors.slice(0, MAX_REPORTED_ERRORS).map((item) => "- " + item.slice(0, 240));
	return [`Rejected (${errors.length} errors). Fix and retry render_openui.`, ...shown].join("\n");
}

/** Classify validation errors into stable, low-cardinality categories for structured logging. */
export function classifyValidationErrors(errors: readonly string[]): Record<string, number> {
	const counts: Record<string, number> = {};
	const bump = (key: string) => {
		counts[key] = (counts[key] ?? 0) + 1;
	};
	for (const err of errors) {
		if (err.startsWith("Program is empty")) bump("empty");
		else if (err.startsWith("Program has an unclosed")) bump("incomplete");
		else if (err.startsWith("Missing root statement")) bump("missing_root");
		else if (err.includes("is disabled in plugin settings") || err.includes("@ToAssistant is disabled")) bump("disabled_capability");
		else if (err.includes("Unknown component")) bump("unknown_component");
		else if (err.startsWith("Undefined reference")) bump("undefined_ref");
		else if (err.startsWith("Invalid call")) bump("dollar_func_typo");
		else if (err.startsWith("Slider bound to")) bump("dead_slider");
		else if (err.includes("directly nests @Each")) bump("nested_svg_each");
		else if (err.startsWith("Math(...)")) bump("math_backslash");
		else if (err.startsWith("@OpenUrl(...)")) bump("unsafe_url");
		else bump("schema");
	}
	return counts;
}

export function createGenerativeUiTools(configHolder: ConfigHolder): ToolDefinition[] {
	const guideTool = defineInnoTool({
		name: OPENUI_GUIDE_TOOL_NAME,
		label: "OpenUI Guide",
		description: "Get one reusable card example and signatures. Combine needs in one call. Reuse previous results, reserve full for catalogue inspection.",
		parameters: toolObj({
			scene: opt(StringEnum(OPENUI_SCENES, { description: "Main example. drawing covers interactive math, SVG and Chart. chart for data only. Default basic." })),
			include: opt(arr(str({ minLength: 1, maxLength: 40 }), {
				maxItems: 16,
				description: 'Extra scene names or exact symbols, e.g. ["study","Math","@Abs"]. Omit scene for a signatures-only lookup by symbol.',
			})),
		}),
		defaultActive: false,
		annotations: { readOnly: true, idempotent: true, destructive: false, external: false },
		async execute(_toolCallId, params) {
			const capabilities = getGenerativeUiCapabilities(configHolder.current);
			const text = buildOpenUiGuide(capabilities, params.scene, params.include);
			return {
				content: [{ type: "text", text }],
				details: {
					capabilities,
					bytes: Buffer.byteLength(text, "utf8"),
				},
			};
		},
	});

	const renderTool = defineInnoTool({
		name: RENDER_OPENUI_TOOL_NAME,
		label: "Render OpenUI",
		description: "Validate and display one interactive card. On success it is already visible. Never repeat code in the answer. Correct rejected drafts at most twice.",
		parameters: toolObj({
			code: str({ description: "Complete OpenUI program starting with root = Col(...), without Markdown fences." }),
		}),
		defaultActive: false,
		annotations: { readOnly: true, idempotent: true, destructive: false, external: false },
		async execute(_toolCallId, params) {
			const capabilities = getGenerativeUiCapabilities(configHolder.current);
			const stripped = stripOpenUiFence(params.code);
			let code = stripped;
			let result: RenderOpenUiResult | undefined;
			if (isOversizedOpenUiProgram(stripped)) {
				result = rejectedProgram("Program too large. Simplify the card.");
			} else {
				try {
					code = normalizeOpenUiProgram(stripped);
				} catch (error) {
					openuiLogger.warn({ errorName: error instanceof Error ? error.name : typeof error }, "render_openui normalization threw");
					result = rejectedProgram("Could not parse the program. Simplify the expressions and check syntax.");
				}
				result ??= isOversizedOpenUiProgram(code)
					? rejectedProgram("Program too large. Simplify the card.")
					: executeRenderOpenUi(code, capabilities);
			}
			const categories = result.ok ? {} : classifyValidationErrors(result.errors);
			if (!result.ok) {
				openuiLogger.warn({ categories, errorCount: result.errors.length }, "render_openui rejected draft");
			}
			return {
				content: [{ type: "text", text: result.summaryText }],
				details: {
					ok: result.ok,
					errorCount: result.errors.length,
					warningCount: result.warnings.length,
					statementCount: result.statementCount,
					...(result.ok ? { code } : { categories }),
				},
			};
		},
	});

	return [guideTool, renderTool];
}
