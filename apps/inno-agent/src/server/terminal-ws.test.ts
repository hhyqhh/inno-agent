import { EventEmitter } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachTerminalWebSocket, bindTerminalWs } from "./terminal-ws.js";

describe("bindTerminalWs", () => {
	it("streams PTY output, handles input/resize, and cleans up once on close/error", () => {
		const sent: unknown[] = [];
		const ws = Object.assign(new EventEmitter(), {
			OPEN: 1,
			readyState: 1,
			send: vi.fn((payload: string) => { sent.push(JSON.parse(payload)); }),
			close: vi.fn(),
		});

		const offData = vi.fn();
		const offExit = vi.fn();
		let onDataCb: ((chunk: string) => void) | undefined;
		const pty = {
			write: vi.fn(),
			resize: vi.fn(),
			onData: vi.fn((cb: (chunk: string) => void) => { onDataCb = cb; return offData; }),
			onExit: vi.fn(() => offExit),
		};
		const ts = { sessionId: "t1", cwd: "/tmp", workspaceId: "w1", pty };
		const manager = {
			get: vi.fn(() => ts),
			attachClient: vi.fn(),
			detachClient: vi.fn(),
			touch: vi.fn(),
			processOutput: vi.fn((_ts, chunk: string) => ({ cleaned: chunk, finishedRun: null })),
			recordOutput: vi.fn(),
			finishActiveRun: vi.fn(),
			startRun: vi.fn(() => ({ id: "r1" })),
		};

		bindTerminalWs(ws as any, manager as any, "t1");
		expect(sent[0]).toEqual({ type: "ready", sessionId: "t1", cwd: "/tmp", workspaceId: "w1" });
		expect(manager.attachClient).toHaveBeenCalledExactlyOnceWith(ts);

		onDataCb?.("hello\n");
		expect(sent[1]).toEqual({ type: "output", data: "hello\n" });

		ws.emit("message", Buffer.from(JSON.stringify({ type: "input", data: "ls\n" })));
		ws.emit("message", Buffer.from(JSON.stringify({ type: "resize", cols: 120, rows: 40 })));
		ws.emit("message", Buffer.from(JSON.stringify({ type: "resize", cols: -1, rows: 40 })));
		ws.emit("message", Buffer.from(JSON.stringify({ type: "resize", cols: 120, rows: 9999 })));
		expect(pty.write).toHaveBeenCalledWith("ls\n");
		expect(pty.resize).toHaveBeenCalledTimes(1);
		expect(pty.resize).toHaveBeenCalledWith(120, 40);

		// Emitting both error and close must clean up idempotently.
		ws.emit("error", new Error("drop"));
		ws.emit("close");
		expect(offData).toHaveBeenCalledOnce();
		expect(offExit).toHaveBeenCalledOnce();
		expect(manager.finishActiveRun).toHaveBeenCalledExactlyOnceWith(ts, null);
		expect(manager.detachClient).toHaveBeenCalledExactlyOnceWith(ts);
		expect(manager.touch).toHaveBeenCalledTimes(3);
	});

	it("coalesces burst output frames and applies PTY pause/resume backpressure above high watermark", async () => {
		vi.useFakeTimers();
		try {
			const sent: Array<{ type: string; data?: string }> = [];
			const ws = Object.assign(new EventEmitter(), {
				OPEN: 1,
				readyState: 1,
				bufferedAmount: 0,
				send: vi.fn((payload: string) => { sent.push(JSON.parse(payload)); }),
				close: vi.fn(),
			});
			let onDataCb: ((chunk: string) => void) | undefined;
			const pty = {
				write: vi.fn(),
				resize: vi.fn(),
				pause: vi.fn(),
				resume: vi.fn(),
				onData: vi.fn((cb: (chunk: string) => void) => { onDataCb = cb; return vi.fn(); }),
				onExit: vi.fn(() => vi.fn()),
			};
			const ts = { sessionId: "t2", cwd: "/tmp", workspaceId: "w1", pty };
			const manager = {
				get: vi.fn(() => ts),
				attachClient: vi.fn(),
				detachClient: vi.fn(),
				touch: vi.fn(),
				processOutput: vi.fn((_ts, chunk: string) => ({ cleaned: chunk, finishedRun: null })),
				recordOutput: vi.fn(),
				finishActiveRun: vi.fn(),
				startRun: vi.fn(() => ({ id: "r1" })),
			};

			bindTerminalWs(ws as any, manager as any, "t2");
			expect(manager.attachClient).toHaveBeenCalledExactlyOnceWith(ts);
			// Leading-edge sends first frame immediately; burst chunks coalesce into one frame after 16ms.
			onDataCb?.("a");
			onDataCb?.("b");
			onDataCb?.("c");
			expect(sent.filter((m) => m.type === "output")).toEqual([{ type: "output", data: "a" }]);

			await vi.advanceTimersByTimeAsync(16);
			expect(sent.filter((m) => m.type === "output")).toEqual([
				{ type: "output", data: "a" },
				{ type: "output", data: "bc" },
			]);

			// High bufferedAmount pauses PTY until drained below low watermark.
			ws.bufferedAmount = 300 * 1024;
			onDataCb?.("flood");
			expect(pty.pause).toHaveBeenCalledOnce();

			ws.bufferedAmount = 0;
			await vi.advanceTimersByTimeAsync(25);
			expect(pty.resume).toHaveBeenCalledOnce();

			ws.emit("close");
			expect(manager.detachClient).toHaveBeenCalledExactlyOnceWith(ts);
		} finally {
			vi.useRealTimers();
		}
	});

	it("fans out a single PTY consumer across multiple clients with ref-counted backpressure and last-client teardown (B8)", async () => {
		vi.useFakeTimers();
		try {
			const sentA: Array<{ type: string; data?: string; code?: number }> = [];
			const sentB: Array<{ type: string; data?: string; code?: number }> = [];
			const wsA = Object.assign(new EventEmitter(), {
				OPEN: 1,
				readyState: 1,
				bufferedAmount: 0,
				send: vi.fn((payload: string) => { sentA.push(JSON.parse(payload)); }),
				close: vi.fn(),
			});
			const wsB = Object.assign(new EventEmitter(), {
				OPEN: 1,
				readyState: 1,
				bufferedAmount: 0,
				send: vi.fn((payload: string) => { sentB.push(JSON.parse(payload)); }),
				close: vi.fn(),
			});

			const offData = vi.fn();
			const offExit = vi.fn();
			let onDataCb: ((chunk: string) => void) | undefined;
			const pty = {
				write: vi.fn(),
				resize: vi.fn(),
				pause: vi.fn(),
				resume: vi.fn(),
				onData: vi.fn((cb: (chunk: string) => void) => { onDataCb = cb; return offData; }),
				onExit: vi.fn(() => offExit),
			};
			const ts = { sessionId: "t-multi", cwd: "/tmp", workspaceId: "w1", pty };
			const manager = {
				get: vi.fn(() => ts),
				attachClient: vi.fn(),
				detachClient: vi.fn(),
				touch: vi.fn(),
				processOutput: vi.fn((_ts, chunk: string) => ({ cleaned: chunk, finishedRun: null })),
				recordOutput: vi.fn(),
				finishActiveRun: vi.fn(),
				startRun: vi.fn(() => ({ id: "r1" })),
			};

			bindTerminalWs(wsA as any, manager as any, "t-multi");
			bindTerminalWs(wsB as any, manager as any, "t-multi");
			// Single PTY consumer despite two attached WebSockets.
			expect(pty.onData).toHaveBeenCalledTimes(1);
			expect(pty.onExit).toHaveBeenCalledTimes(1);

			onDataCb?.("shared-line\n");
			expect(manager.processOutput).toHaveBeenCalledTimes(1);
			expect(manager.recordOutput).toHaveBeenCalledTimes(1);
			expect(sentA.filter((m) => m.type === "output")).toEqual([{ type: "output", data: "shared-line\n" }]);
			expect(sentB.filter((m) => m.type === "output")).toEqual([{ type: "output", data: "shared-line\n" }]);

			// Both sockets hit high water: pty.pause is called once; closing wsA keeps PTY paused for wsB.
			await vi.advanceTimersByTimeAsync(20);
			wsA.bufferedAmount = 300 * 1024;
			wsB.bufferedAmount = 300 * 1024;
			onDataCb?.("burst\n");
			expect(pty.pause).toHaveBeenCalledTimes(1);

			wsA.emit("close");
			expect(offData).not.toHaveBeenCalled();
			expect(offExit).not.toHaveBeenCalled();
			expect(manager.finishActiveRun).not.toHaveBeenCalled();
			expect(pty.resume).not.toHaveBeenCalled();

			// Draining wsB drops paused count to 0 -> resumes PTY once.
			wsB.bufferedAmount = 0;
			await vi.advanceTimersByTimeAsync(25);
			expect(pty.resume).toHaveBeenCalledTimes(1);

			// Closing the last client tears down PTY listeners and finalizes active run once.
			wsB.emit("close");
			expect(offData).toHaveBeenCalledTimes(1);
			expect(offExit).toHaveBeenCalledTimes(1);
			expect(manager.finishActiveRun).toHaveBeenCalledExactlyOnceWith(ts, null);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("attachTerminalWebSocket", () => {
	const servers: Array<ReturnType<typeof createServer>> = [];
	afterEach(async () => {
		await Promise.all(servers.splice(0).map((srv) => new Promise<void>((resolve) => srv.close(() => resolve()))));
	});

	async function startWsServer(loopbackOnly = true) {
		const srv = createServer();
		servers.push(srv);
		attachTerminalWebSocket(srv, () => ({ get: () => null } as any), { loopbackOnly });
		await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
		return (srv.address() as AddressInfo).port;
	}

	function upgradeRequest(port: number, headers: Record<string, string>, path = "/api/terminal/sessions/t1/ws"): Promise<number> {
		return new Promise((resolve, reject) => {
			const req = httpRequest({
				host: "127.0.0.1",
				port,
				path,
				headers: {
					Connection: "Upgrade",
					Upgrade: "websocket",
					"Sec-WebSocket-Version": "13",
					"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
					...headers,
				},
			});
			req.on("response", (res) => {
				res.resume();
				resolve(res.statusCode ?? 0);
			});
			req.on("upgrade", (_res, socket) => {
				socket.destroy();
				resolve(101);
			});
			req.on("error", reject);
			req.end();
		});
	}

	it("returns real HTTP 403 status lines for cross-origin and DNS-rebinding upgrades", async () => {
		const port = await startWsServer(true);
		expect(await upgradeRequest(port, { Host: `127.0.0.1:${port}`, Origin: "https://evil.example" })).toBe(403);
		expect(await upgradeRequest(port, { Host: `evil.example:${port}`, Origin: `http://evil.example:${port}` })).toBe(403);
		// Same-origin passes security check and reaches terminal lookup -> 404.
		expect(await upgradeRequest(port, { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}` })).toBe(404);
	});

	it("enforces apiToken on WebSocket upgrades when configured", async () => {
		const srv = createServer();
		servers.push(srv);
		attachTerminalWebSocket(srv, () => ({ get: () => null } as any), { loopbackOnly: true, apiToken: "tok-xyz" });
		await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
		const port = (srv.address() as AddressInfo).port;

		expect(await upgradeRequest(port, { Host: `127.0.0.1:${port}` })).toBe(401);
		expect(await upgradeRequest(port, { Host: `127.0.0.1:${port}`, Authorization: "Bearer tok-xyz" })).toBe(404);
	});
});
