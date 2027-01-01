/**
 * Lightweight fetch wrapper that logs HTTP requests to LLM providers.
 *
 * Installed once at startup via {@link installFetchLogger}. It wraps
 * `globalThis.fetch` so that any SDK (OpenAI, Anthropic, etc.) that uses
 * `fetch` under the hood will have its request URL and timing logged through
 * the shared Pino logger.
 *
 * Every LLM request gets a unique {@code seq/timestamp} identifier so that
 * request and response log lines can be correlated even when concurrent
 * calls produce interleaved output.
 *
 * Logs metadata only. Neither payloads nor exception text are safe to persist.
 */

import { logger } from "../logger.js";

/** URL path segments that identify an LLM API call. */
const LLM_API_PATTERNS = [
  "/chat/completions",       // OpenAI & OpenAI-compatible providers
  "/responses",              // OpenAI Responses API
  "/messages",               // Anthropic Messages API
  ":generateContent",        // Google Gemini API
  ":streamGenerateContent",  // Google Gemini streaming API
  "/api/stream",             // PI proxy mode
];

/** Non-LLM endpoints whose paths happen to share segments like `/messages`. */
const NON_LLM_API_EXCLUSIONS = [
  "/open-apis/", // Feishu/Lark IM APIs (e.g. /open-apis/im/v1/messages)
];

/** Return true when `url` matches a known LLM completion/streaming endpoint. */
export function isLlmApiUrl(url: string): boolean {
  if (NON_LLM_API_EXCLUSIONS.some((ex) => url.includes(ex))) return false;
  return LLM_API_PATTERNS.some((p) => url.includes(p));
}

type FetchFn = typeof globalThis.fetch;

/** Monotonically-increasing sequence number for LLM request correlation. */
let nextSeq = 1;

/** Build a {@code seq/unixTimestamp} request identifier. */
function nextReqId(): string {
  const seq = nextSeq++;
  const ts = Math.floor(Date.now() / 1000);
  return `${seq}/${ts}`;
}

/**
 * Wrap `globalThis.fetch` to log POST requests whose URL matches a known
 * LLM API pattern. The original `fetch` is called transparently so this
 * wrapper has no effect on request behaviour.
 */
function sanitizeUrlForLog(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "[invalid URL]";
  }
}

export function installFetchLogger(): void {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async function (
    input: Parameters<FetchFn>[0],
    init?: Parameters<FetchFn>[1],
  ): ReturnType<FetchFn> {
    const url = resolveURL(input);
    const safeUrl = sanitizeUrlForLog(url);
    const method = (init?.method ?? "GET").toString().toUpperCase();
    const isLlmCall = method === "POST" && isLlmApiUrl(url);
    const reqId = isLlmCall ? nextReqId() : "";
    const startTime = isLlmCall ? Date.now() : 0;

    if (isLlmCall) {
      const body = init?.body;
      const requestBodyBytes = typeof body === "string" ? Buffer.byteLength(body)
        : body instanceof ArrayBuffer || ArrayBuffer.isView(body) ? body.byteLength : undefined;
      const fields = { reqId, url: safeUrl, requestBodyBytes };
      logger.info(fields, `[LLM ${reqId}] REQ → POST ${safeUrl}`);
    }

    let response: Awaited<ReturnType<FetchFn>>;
    try {
      response = (await originalFetch.call(
        globalThis,
        input,
        init,
      )) as Awaited<ReturnType<FetchFn>>;
    } catch (err) {
      if (isLlmCall) {
        const elapsedMs = Date.now() - startTime;
        const error = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")
          ? err.name : "FetchError";
        logger.warn(
          { reqId, url: safeUrl, elapsedMs, error },
          `[LLM ${reqId}] FETCH ERROR after ${elapsedMs}ms`,
        );
      }
      throw err;
    }

    // Log response for LLM API calls
    if (isLlmCall) {
      const elapsedMs = Date.now() - startTime;
      const { status } = response;
      const level = status >= 400 ? "warn" : "info";
      const contentLength = response.headers.get("content-length");
      const responseBodyBytes = contentLength ? Number.parseInt(contentLength, 10) : undefined;
      logger[level](
        { reqId, url: safeUrl, status, elapsedMs, responseBodyBytes },
        "[LLM " + reqId + "] RESP ← " + status + " (" + elapsedMs + "ms)",
      );
    }

    return response;
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resolveURL(input: Parameters<FetchFn>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  // Request object — check .url before falling back to string coercion.
  if (input != null && typeof input === "object" && "url" in input) {
    return String((input as { url: unknown }).url);
  }
  return String(input);
}
