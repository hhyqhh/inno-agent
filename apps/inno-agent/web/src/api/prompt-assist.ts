import { apiFetch } from "./client.js";

export interface PredictNextInputResponse {
	suggestion: string;
}

export interface OptimizePromptRequest {
	draft: string;
	sessionId?: string | null;
	placeholders?: string[];
}

export interface OptimizePromptResponse {
	optimized: string;
}

export async function predictNextInput(
	sessionId: string,
	signal?: AbortSignal,
): Promise<PredictNextInputResponse> {
	return apiFetch<PredictNextInputResponse>("/api/prompt-assist/predict", {
		method: "POST",
		body: JSON.stringify({ sessionId }),
		signal,
	});
}

export async function optimizePrompt(
	payload: OptimizePromptRequest,
	signal?: AbortSignal,
): Promise<OptimizePromptResponse> {
	return apiFetch<OptimizePromptResponse>("/api/prompt-assist/optimize", {
		method: "POST",
		body: JSON.stringify(payload),
		signal,
	});
}
