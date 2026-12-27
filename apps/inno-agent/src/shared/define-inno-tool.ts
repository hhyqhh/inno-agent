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

type InnoToolDefinition<
	TParams extends Schema,
	TDetails = unknown,
	TState = any,
> = Omit<
	ToolDefinition<TParams, TDetails, TState>,
	"parameters" | "prepareArguments" | "execute" | "renderCall" | "renderResult"
> & {
	parameters: TParams;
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
	const originalExecute = tool.execute;
	const wrapped: InnoToolDefinition<TParams, TDetails, TState> = {
		...tool,
		async execute(toolCallId, params, signal, onUpdate, ctx) {
			const startedAt = performance.now();
			try {
				const result = await originalExecute.call(this, toolCallId, params, signal, onUpdate, ctx);
				toolLogger.debug(
					{ tool: tool.name, toolCallId, durationMs: Math.round(performance.now() - startedAt) },
					"tool executed",
				);
				return result;
			} catch (err) {
				toolLogger.warn(
					{ err, tool: tool.name, toolCallId, durationMs: Math.round(performance.now() - startedAt) },
					"tool execution failed",
				);
				throw err;
			}
		},
	};
	return wrapped as unknown as ToolDefinition;
}
