import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { bindTerminalWs } from "./terminal-ws.js";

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
		expect(pty.write).toHaveBeenCalledWith("ls\n");
		expect(pty.resize).toHaveBeenCalledWith(120, 40);

		// Emitting both error and close must clean up idempotently.
		ws.emit("error", new Error("drop"));
		ws.emit("close");
		expect(offData).toHaveBeenCalledOnce();
		expect(offExit).toHaveBeenCalledOnce();
		expect(manager.finishActiveRun).toHaveBeenCalledExactlyOnceWith(ts, null);
	});
});
