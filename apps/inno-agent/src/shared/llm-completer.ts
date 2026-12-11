/**
 * SDK-agnostic LLM text completion interface.
 *
 * Allows domain modules (e.g. L2 memory summarizer / wiki generator / linker)
 * to invoke LLM completions without depending on `@earendil-works/pi-*`.
 */

export interface LlmCompletionRequest {
	systemPrompt?: string;
	userPrompt: string;
	maxTokens?: number;
	temperature?: number;
	timeoutMs?: number;
	reasoningOff?: boolean;
	signal?: AbortSignal;
	/** Apply Anthropic-compatible payload alignment (used by wiki generation). */
	alignWikiPayload?: boolean;
}

export interface LlmCompletionResult {
	text: string;
	/** False when the provider returned an unrecoverable error stopReason. */
	accepted: boolean;
	stopReason?: string;
	errorMessage?: string;
}

export interface LlmCompleter {
	readonly contextWindow?: number;
	complete(request: LlmCompletionRequest): Promise<LlmCompletionResult>;
}
