import { getRequestListener } from "@hono/node-server";
import { once } from "node:events";
import { createServer, get } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { createPromptQueue } from "../agent/prompt-queue.js";
import { routeTestApp } from "./http-test-helpers.js";
import { queueBusyResponse, runQueueOpWithTimeout } from "./queue-guard.js";

function blockedQueue() {
	const queue = createPromptQueue();
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	void queue.enqueue(() => gate);
	const task = vi.fn(async () => "switched");
	const enqueue = vi.fn((signal: AbortSignal) => queue.enqueue(task, { signal }));
	return {
		task, enqueue,
		async drain() {
			release();
			await queue.enqueue(async () => {});
		},
	};
}

describe("HTTP queue cancellation", () => {
	it("cancels a timed-out task before its queue slot becomes available", async () => {
		const queue = blockedQueue();
		try {
			expect(await runQueueOpWithTimeout(new AbortController().signal, queue.enqueue, 5)).toBeNull();
		} finally {
			await queue.drain();
		}
		expect(queue.task).not.toHaveBeenCalled();
	});

	it("never enqueues work for an already disconnected request and propagates operation failures", async () => {
		const op = vi.fn(async () => { throw new Error("failed to switch"); });
		expect(await runQueueOpWithTimeout(AbortSignal.abort(), op)).toBeNull();
		expect(op).not.toHaveBeenCalled();
		await expect(runQueueOpWithTimeout(new AbortController().signal, op)).rejects.toThrow("failed to switch");
	});

	it("cancels a pending operation on a real client disconnect without running it later", async () => {
		const queue = blockedQueue();
		const cancelled = vi.fn();
		const app = routeTestApp((router) => {
			router.get("/test", async (c) => {
				const result = await runQueueOpWithTimeout(c.req.raw.signal, queue.enqueue);
				if (result !== null) return c.text(result);
				cancelled(c.req.raw.signal.aborted);
				return queueBusyResponse(c);
			});
		});
		const server = createServer(getRequestListener(app.fetch, { overrideGlobalObjects: false }));
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		try {
			const address = server.address();
			if (!address || typeof address === "string") throw new Error("missing server address");
			const req = get({ host: "127.0.0.1", port: address.port, path: "/test" });
			req.on("error", () => { /* expected client reset */ });
			await vi.waitFor(() => expect(queue.enqueue).toHaveBeenCalledOnce());
			req.destroy();
			await vi.waitFor(() => expect(cancelled).toHaveBeenCalledExactlyOnceWith(true));
		} finally {
			await queue.drain();
			server.closeAllConnections();
			server.close();
		}
		expect(queue.task).not.toHaveBeenCalled();
	});
});
