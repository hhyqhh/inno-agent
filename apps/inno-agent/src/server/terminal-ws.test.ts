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
			processOutput: vi.fn((_ts, chunk: string) => ({ cleaned: chunk, finishedRun: null })),
			recordOutput: vi.fn(),
			finishActiveRun: vi.fn(),
			startRun: vi.fn(() => ({ id: "r1" })),
		};

		bindTerminalWs(ws as any, manager as any, "t1");
		expect(sent[0]).toEqual({ type: "ready", sessionId: "t1", cwd: "/tmp", workspaceId: "w1" });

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
});
