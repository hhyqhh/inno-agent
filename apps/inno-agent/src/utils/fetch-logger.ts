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
 * Privacy: by default only metadata (URL, status, elapsed time, body sizes)
 * is logged. Request/response bodies — which contain the system prompt,
 * learner profile, user messages and model output — are only logged when
 * LOG_LLM_BODY=1 is set explicitly.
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

/** Maximum characters of the request body to log (avoid blowing up log files). */
const MAX_BODY_LENGTH = 8000;

/** Maximum characters of the response body to log. */
const MAX_RESPONSE_BODY_LENGTH = 4000;

/**
 * Body logging is opt-in: request bodies contain the system prompt, learner
 * profile, user messages and uploaded document contents, and response bodies
 * contain model output — all of it private learning data that should not sit
 * in `log/server-*.log` by default. Set LOG_LLM_BODY=1 (or "true") to include
 * truncated bodies when actively debugging a provider issue. Read dynamically
 * so the toggle works without a restart (and stays testable).
 */
function shouldLogBodies(): boolean {
	return /^(1|true|yes)$/i.test(process.env.LOG_LLM_BODY ?? "");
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
    return rawUrl.split("?", 1)[0] ?? rawUrl;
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
      const bodyStr = extractBodyString(init?.body);
      // Default: metadata only (see shouldLogBodies). Strip query params/userinfo
      // from logged URLs so `?key=...` credentials are never persisted to logs.
      const fields: Record<string, unknown> = { reqId, url: safeUrl, requestBodyBytes: bodyStr.length };
      if (shouldLogBodies()) {
        fields.requestBody = bodyStr.length > MAX_BODY_LENGTH
          ? bodyStr.slice(0, MAX_BODY_LENGTH) + "...[truncated]"
          : bodyStr;
      }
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
        const error = err instanceof Error
          ? {
              name: err.name,
              message: err.message,
              stack: err.stack,
              cause: formatErrorCause(err.cause),
            }
          : { name: "Error", message: String(err), stack: undefined };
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
      logResponse(reqId, safeUrl, response, elapsedMs).catch(() => {
        // Silently ignore logging errors to avoid breaking the caller.
      });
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

function formatErrorCause(cause: unknown): Record<string, unknown> | undefined {
  if (cause == null) return undefined;
  if (cause instanceof Error) {
    return {
      name: cause.name,
      message: cause.message,
      stack: cause.stack,
      ...("code" in cause ? { code: cause.code } : {}),
    };
  }
  if (typeof cause === "object") {
    return Object.fromEntries(
      Object.entries(cause as Record<string, unknown>)
        .filter(([, value]) => typeof value !== "function"),
    );
  }
  return { message: String(cause) };
}

function extractBodyString(
  body: NonNullable<Parameters<FetchFn>[1]>["body"],
): string {
  if (body == null) return "";
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array || body instanceof ArrayBuffer) {
    return new TextDecoder().decode(body);
  }
  // ReadableStream / FormData / URLSearchParams / Blob — skip.
  return "[non-text body]";
}

/**
 * Read at most `maxChars` characters from a cloned response stream, cancelling
 * the cloned reader immediately once the cap is reached so SSE streams are not
 * buffered in full in memory when `LOG_LLM_BODY=1`.
 */
async function readBoundedResponseText(cloned: Response, maxChars: number): Promise<string> {
  const reader = cloned.body?.getReader();
  if (!reader) {
    const text = await cloned.text();
    return text.length > maxChars ? text.slice(0, maxChars) + "...[truncated]" : text;
  }
  const decoder = new TextDecoder();
  let collected = "";
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        collected += decoder.decode(value, { stream: true });
        if (collected.length > maxChars) {
          collected = collected.slice(0, maxChars);
          truncated = true;
          await reader.cancel().catch(() => {});
          break;
        }
      }
    }
    if (!truncated) {
      collected += decoder.decode();
    }
  } finally {
    reader.releaseLock();
  }
  return truncated ? collected + "...[truncated]" : collected;
}

async function logResponse(
  reqId: string,
  url: string,
  response: Response,
  elapsedMs: number,
): Promise<void> {
  const status = response.status;
  let bodyStr = "";

  if (shouldLogBodies()) {
    try {
      // Clone so we can sample a bounded prefix without consuming the caller's stream.
      const cloned = response.clone();
      bodyStr = await readBoundedResponseText(cloned, MAX_RESPONSE_BODY_LENGTH);
    } catch {
      bodyStr = "[unable to read response body]";
    }
  } else {
    // Content-Length keeps response-size observability without reading
    // (and persisting) the body itself.
    bodyStr = "";
  }

  const level = status >= 400 ? "warn" : "info";
  const elapsed = elapsedMs >= 1000
    ? `${(elapsedMs / 1000).toFixed(1)}s`
    : `${elapsedMs}ms`;
  const fields: Record<string, unknown> = { reqId, url, status, elapsedMs };
  if (shouldLogBodies()) {
    fields.responseBody = bodyStr;
  } else {
    const contentLength = response.headers.get("content-length");
    if (contentLength) fields.responseBodyBytes = Number.parseInt(contentLength, 10);
  }
  logger[level](
    fields,
    `[LLM ${reqId}] RESP ← ${status} (${elapsed})`,
  );
}
