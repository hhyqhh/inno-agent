import type {
	AgentToolResult,
	AgentToolUpdateCallback,
	ExtensionToolContext,
	ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
	obj,
	type Annotations,
	type Properties,
	type Schema,
	type Static,
	type StaticObject,
} from "@earendil-works/pi-schema";
import { createLogger } from "../logger.js";

const toolLogger = createLogger("tools");

/**
 * Fallback upper bound for a single text block returned by an Inno tool.
 * Prevents accidentally returning megabytes of raw text and triggering HTTP 413.
 * Individual content-extraction tools (parse_document, ocr_image, etc.) enforce
 * tighter domain-specific pagination budgets.
 */
const DEFAULT_MAX_TOOL_OUTPUT_CHARS = 120_000;

function applyFallbackTextTruncation<TDetails>(
	result: AgentToolResult<TDetails>,
	maxChars: number,
	toolName: string,
): AgentToolResult<TDetails> {
	if (!Number.isFinite(maxChars) || maxChars <= 0 || !Array.isArray(result.content)) {
		return result;
	}
	let changed = false;
	const nextContent = result.content.map((block) => {
		if (block.type !== "text" || typeof block.text !== "string" || block.text.length <= maxChars) {
			return block;
		}
		changed = true;
		const originalLen = block.text.length;
		const notice = `\n\n[输出超出安全上限已截断：原始 ${originalLen} 字符，已保留前 ${maxChars} 字符]`;
		toolLogger.debug({ tool: toolName, originalLen, maxChars }, "truncated oversized tool text output");
		return { ...block, text: block.text.slice(0, maxChars) + notice };
	});
	return changed ? { ...result, content: nextContent } : result;
}

interface InnoToolAnnotations {
	/** Tool only reads state and never mutates workspace files, stores, or external systems. */
	readOnly: boolean;
	/** Repeated invocations with identical arguments produce the same outcome without duplicate side effects. */
	idempotent: boolean;
	/** Tool can overwrite, delete, or irreversibly alter local or external state. */
	destructive?: boolean;
	/** Tool communicates with external network APIs or messaging platforms. */
	external?: boolean;
}

export type NormalizedInnoToolAnnotations = Required<InnoToolAnnotations>;

const toolAnnotationsRegistry = new WeakMap<ToolDefinition, NormalizedInnoToolAnnotations>();

/** Read structured safety/idempotency annotations attached via `defineInnoTool`. */
export function getInnoToolAnnotations(tool: ToolDefinition): NormalizedInnoToolAnnotations | undefined {
	return toolAnnotationsRegistry.get(tool);
}

type InnoToolDefinition<
	TParams extends Schema,
	TDetails = unknown,
	TState = any,
> = Omit<
	ToolDefinition<TParams, TDetails, TState>,
	"parameters" | "prepareArguments" | "execute" | "renderCall" | "renderResult"
> & {
	parameters: TParams;
	annotations?: InnoToolAnnotations;
	/** Fallback per-text-block character cap (default 120_000; set 0 or Infinity to opt out). */
	maxOutputChars?: number;
	prepareArguments?: (args: unknown) => Static<TParams>;
	execute(
		toolCallId: string,
		params: Static<TParams>,
		signal: AbortSignal | undefined,
		onUpdate: AgentToolUpdateCallback<TDetails> | undefined,
		ctx: ExtensionToolContext,
	): Promise<AgentToolResult<TDetails>>;
};

/**
 * Build an open JSON Schema object (`open: true`, omitting `additionalProperties: false`).
 *
 * `@earendil-works/pi-schema`'s `obj()` emits `additionalProperties: false` by default,
 * whereas TypeBox's `Type.Object()` was open. Keeping tool parameter objects open preserves
 * compatibility with LLM tool calls that include extra metadata keys.
 */
export function toolObj<const P extends Properties>(
	properties: P,
	options?: Annotations<StaticObject<P>>,
): Schema<StaticObject<P>> {
	return obj(properties, { open: true, ...options });
}

/**
 * Define a PI extension tool with `@earendil-works/pi-schema` parameter typing.
 *
 * `@earendil-works/pi-ai` validates tool arguments with `@earendil-works/pi-schema` at runtime,
 * while `@earendil-works/pi-coding-agent`'s `ToolDefinition` still types `execute` via
 * TypeBox's `Static<TParams>`. This helper restores full `pi-schema` `Static<TParams>` inference
 * and localizes the single structural cast to `ToolDefinition`.
 */
export function defineInnoTool<
	TParams extends Schema,
	TDetails = unknown,
	TState = any,
>(tool: InnoToolDefinition<TParams, TDetails, TState>): ToolDefinition {
	const { annotations, maxOutputChars, ...definition } = tool;
	const effectiveMaxChars = maxOutputChars ?? DEFAULT_MAX_TOOL_OUTPUT_CHARS;
	const normalizedAnnotations: NormalizedInnoToolAnnotations | undefined = annotations
		? {
			readOnly: annotations.readOnly,
			idempotent: annotations.idempotent,
			destructive: annotations.destructive ?? false,
			external: annotations.external ?? false,
		}
		: undefined;
	const originalExecute = definition.execute;
	const wrapped: InnoToolDefinition<TParams, TDetails, TState> = {
		...definition,
		async execute(toolCallId, params, signal, onUpdate, ctx) {
			const startedAt = performance.now();
			try {
				const rawResult = await originalExecute.call(this, toolCallId, params, signal, onUpdate, ctx);
				const result = applyFallbackTextTruncation(rawResult, effectiveMaxChars, definition.name);
				toolLogger.debug(
					{
						tool: definition.name,
						toolCallId,
						durationMs: Math.round(performance.now() - startedAt),
						...(normalizedAnnotations
							? { readOnly: normalizedAnnotations.readOnly, idempotent: normalizedAnnotations.idempotent }
							: {}),
					},
					"tool executed",
				);
				return result;
			} catch (err) {
				toolLogger.warn(
					{ err, tool: definition.name, toolCallId, durationMs: Math.round(performance.now() - startedAt) },
					"tool execution failed",
				);
				throw err;
			}
		},
	};
	const registered = wrapped as unknown as ToolDefinition;
	if (normalizedAnnotations) {
		toolAnnotationsRegistry.set(registered, normalizedAnnotations);
	}
	return registered;
}
