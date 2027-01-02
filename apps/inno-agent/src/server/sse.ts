import { ByteLengthQueuingStrategy, ReadableStream, type ReadableStreamDefaultController } from "node:stream/web";
import { createLogger } from "../logger.js";
import type { HttpContext } from "./hono-helpers.js";

const log = createLogger("sse");
const encoder = new TextEncoder();
/** Maximum unread bytes buffered per SSE client before closing a stalled consumer. */
const MAX_SSE_BUFFER_BYTES = 4 * 1024 * 1024;

export interface SseStream {
	readonly response: Response;
	readonly closed: boolean;
	readonly signal: AbortSignal;
	onClose(fn: () => void): void;
	send(data: unknown, event?: "progress" | "complete"): boolean;
	finish(): void;
}

export function openSse(c: HttpContext, protocol: "default" | "install" = "default"): SseStream {
	const install = protocol === "install";
	const request = c.req.raw.signal;
	const outgoing = c.env?.outgoing;
	const disconnect = new AbortController();
	const cleanups = new Set<() => void>();
	let closed = false;
	let heartbeat: NodeJS.Timeout | undefined;
	let controller!: ReadableStreamDefaultController<Uint8Array>;
	const body = new ReadableStream<Uint8Array>({
		start(target) { controller = target; },
		cancel: () => close(true),
	}, new ByteLengthQueuingStrategy({ highWaterMark: MAX_SSE_BUFFER_BYTES }));

	function cleanup(fn: () => void) {
		try { fn(); } catch (err) { log.warn({ err }, "SSE cleanup failed"); }
	}

	function onDisconnect() {
		close(true);
	}

	function close(aborted: boolean) {
		if (closed) return;
		closed = true;
		clearInterval(heartbeat);
		request.removeEventListener("abort", onDisconnect);
		outgoing?.off("close", onDisconnect);
		outgoing?.off("error", onDisconnect);
		if (aborted) disconnect.abort();
		for (const fn of cleanups) cleanup(fn);
		cleanups.clear();
		try { controller.close(); } catch { /* The reader already cancelled. */ }
	}

	// All producers, including synchronous registry replay, enqueue into the
	// same FIFO. close() drains queued frames before the reader observes EOF.
	function write(frame: () => string) {
		if (closed) return false;
		if (controller.desiredSize !== null && controller.desiredSize <= 0) {
			log.warn({ desiredSize: controller.desiredSize }, "SSE client buffer exceeded high-water mark; closing slow consumer");
			close(true);
			return false;
		}
		try {
			controller.enqueue(encoder.encode(frame()));
			return true;
		} catch (err) {
			log.warn({ err }, "SSE frame write failed");
			close(true);
			return false;
		}
	}

	if (request.aborted || outgoing?.destroyed || outgoing?.writableEnded) {
		onDisconnect();
	} else {
		request.addEventListener("abort", onDisconnect, { once: true });
		outgoing?.once("close", onDisconnect);
		outgoing?.once("error", onDisconnect);
		heartbeat = setInterval(() => write(() => install ? ": ping\n\n" : ": heartbeat\n\n"), install ? 20_000 : 15_000);
		heartbeat.unref?.();
	}

	return {
		response: c.body(body, 200, {
			"Content-Type": install ? "text/event-stream; charset=utf-8" : "text/event-stream",
			"Cache-Control": install ? "no-cache, no-transform" : "no-cache",
			Connection: "keep-alive",
			...(install ? {} : { "X-Accel-Buffering": "no" }),
		}),
		get closed() { return closed; },
		signal: disconnect.signal,
		onClose(fn: () => void) {
			// A subscription can replay a terminal event before returning its disposer.
			if (closed) cleanup(fn);
			else cleanups.add(fn);
		},
		send(data: unknown, event?: "progress" | "complete") {
			return write(() => (event ? "event: " + event + "\n" : "") + "data: " + JSON.stringify(data) + "\n\n");
		},
		finish() {
			if (!install) write(() => "data: [DONE]\n\n");
			close(false);
		},
	};
}
