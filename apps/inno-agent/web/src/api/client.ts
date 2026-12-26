export class ApiError extends Error {
	constructor(
		public status: number,
		message: string,
		/** Parsed error response body, when the server sent one (e.g. 409 session_busy carries `blocking`). */
		public data?: Record<string, unknown>,
	) {
		super(message);
		this.name = "ApiError";
	}
}

const BASE_URL = ""; // Same origin — Vite proxy in dev

function normalizeHeadersRecord(initHeaders?: HeadersInit): Record<string, string> {
	const out: Record<string, string> = {};
	if (!initHeaders) return out;
	if (initHeaders instanceof Headers) {
		initHeaders.forEach((value, key) => {
			out[key] = value;
		});
		return out;
	}
	if (Array.isArray(initHeaders)) {
		for (const [key, value] of initHeaders) {
			out[key] = value;
		}
		return out;
	}
	for (const [key, value] of Object.entries(initHeaders)) {
		if (value !== undefined) out[key] = value;
	}
	return out;
}

export async function apiRawFetch(url: string, options?: RequestInit): Promise<Response> {
	return options === undefined ? fetch(url) : fetch(url, options);
}

export async function checkBackendHealth(signal?: AbortSignal): Promise<boolean> {
	try {
		const res = await apiRawFetch("/api/health", signal ? { signal } : undefined);
		return res.ok;
	} catch {
		return false;
	}
}

export async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
	// Spread `options` BEFORE `headers` so caller-supplied headers merge with
	// the JSON default instead of silently overwriting `Content-Type`. Keep a
	// plain object record for callers/tests inspecting `init.headers["Content-Type"]`.
	const isRawBinaryBody = typeof FormData !== "undefined" && options?.body instanceof FormData
		|| typeof Blob !== "undefined" && options?.body instanceof Blob;
	const headers = normalizeHeadersRecord(options?.headers);
	const hasContentType = Object.keys(headers).some((key) => key.toLowerCase() === "content-type");
	if (!isRawBinaryBody && !hasContentType) {
		headers["Content-Type"] = "application/json";
	}
	const res = await fetch(`${BASE_URL}${path}`, {
		...options,
		headers,
	});
	if (!res.ok) {
		const rawText = await res.text().catch(() => "");
		let body: Record<string, unknown> = {};
		if (rawText) {
			try {
				const parsed = JSON.parse(rawText);
				if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
			} catch {
				// Preserve plain-text / proxy HTML error snippets when response isn't JSON.
			}
		}
		const message = (typeof body.error === "string" && body.error)
			|| (rawText.trim() ? rawText.trim().slice(0, 200) : "")
			|| res.statusText;
		throw new ApiError(res.status, message, body);
	}
	// 204 No Content or empty 200/202 body
	if (res.status === 204 || res.headers.get("content-length") === "0") return undefined as T;
	const text = await res.text();
	if (!text.trim()) return undefined as T;
	return JSON.parse(text) as T;
}

/** Reject with `message` if the promise doesn't settle within `ms`. */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(message)), ms);
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Shared SSE body-reading loop. Yields parsed JSON objects from `data:` lines.
 * When the signal is aborted the generator returns normally.
 *
 * Connection hygiene: when the caller aborts (e.g. via detach()), we
 * proactively cancel the reader via an abort listener so the underlying TCP
 * connection is released immediately, rather than waiting for the pending
 * reader.read() to reject on the next chunk. Without this, rapidly switching
 * sessions can accumulate stale SSE connections that exhaust Chromium's
 * 6-connection-per-origin pool, causing all subsequent fetch() calls to hang.
 */
function parseSseDataLine<T>(line: string): { done?: true; value?: T } | null {
	const clean = line.endsWith("\r") ? line.slice(0, -1) : line;
	if (!clean.startsWith("data:")) return null;
	// Per SSE spec, strip at most one optional leading space after `data:`.
	const raw = clean.startsWith("data: ") ? clean.slice(6) : clean.slice(5);
	const json = raw.trim();
	if (!json) return null;
	if (json === "[DONE]") return { done: true };
	try {
		return { value: JSON.parse(json) as T };
	} catch {
		return null;
	}
}

async function* readSSEStream<T>(res: Response, signal?: AbortSignal): AsyncGenerator<T> {
	if (signal?.aborted || !res.body) return;
	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";

	const onAbort = () => { void reader.cancel().catch(() => {}); };
	signal?.addEventListener("abort", onAbort, { once: true });

	try {
		while (true) {
			if (signal?.aborted) return;
			let chunk: ReadableStreamReadResult<Uint8Array>;
			try {
				chunk = await reader.read();
			} catch (err) {
				if (signal?.aborted) return;
				throw err;
			}
			if (chunk.done) break;
			buffer += decoder.decode(chunk.value, { stream: true });
			const lines = buffer.split("\n");
			buffer = lines.pop()!;
			for (const line of lines) {
				const parsed = parseSseDataLine<T>(line);
				if (!parsed) continue;
				if (parsed.done) return;
				yield parsed.value as T;
			}
		}
		// Flush remaining multi-byte UTF-8 decoder bytes and any trailing line lacking `\n`.
		buffer += decoder.decode();
		if (buffer.trim()) {
			for (const line of buffer.split("\n")) {
				const parsed = parseSseDataLine<T>(line);
				if (!parsed) continue;
				if (parsed.done) return;
				yield parsed.value as T;
			}
		}
	} finally {
		signal?.removeEventListener("abort", onAbort);
		try {
			await reader.cancel();
		} catch {
			// already closed
		}
	}
}

/**
 * SSE stream parser. Yields parsed JSON objects from `data:` lines.
 * Pass an AbortSignal to allow callers to stop the stream early (e.g. user
 * clicks Stop). When aborted the generator returns normally instead of
 * surfacing the underlying AbortError.
 */
export async function* streamSSE<T>(url: string, body: unknown, signal?: AbortSignal): AsyncGenerator<T> {
	let res: Response;
	try {
		res = await fetch(url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
			signal,
		});
	} catch (err) {
		if (signal?.aborted) return;
		throw err;
	}
	if (!res.ok) {
		const errBody = await res.json().catch(() => ({}));
		throw new ApiError(res.status, (errBody as Record<string, string>).error || res.statusText, errBody as Record<string, unknown>);
	}
	yield* readSSEStream<T>(res, signal);
}

/**
 * SSE stream via GET. Returns silently on 404 (no active stream).
 * Yields parsed JSON objects from `data:` lines.
 */
export async function* streamSSEGet<T>(url: string, signal?: AbortSignal, options: { allowNotFound?: boolean } = {}): AsyncGenerator<T> {
	let res: Response;
	try {
		res = await fetch(url, { method: "GET", signal });
	} catch (err) {
		if (signal?.aborted) return;
		throw err;
	}
	if (res.status === 404) {
		// Consume the body so the connection is returned to the pool immediately
		// rather than lingering until GC. A 404 here is expected (no active
		// backend stream for this session) but the response still holds a socket.
		void res.body?.cancel().catch(() => {});
		if (options.allowNotFound !== false) return;
		throw new ApiError(404, "Stream not found");
	}
	if (!res.ok) {
		const errBody = await res.json().catch(() => ({}));
		throw new ApiError(res.status, (errBody as Record<string, string>).error || res.statusText, errBody as Record<string, unknown>);
	}
	yield* readSSEStream<T>(res, signal);
}
