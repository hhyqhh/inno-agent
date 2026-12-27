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

export interface InnoToolAnnotations {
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
	const { annotations, ...definition } = tool;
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
				const result = await originalExecute.call(this, toolCallId, params, signal, onUpdate, ctx);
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
