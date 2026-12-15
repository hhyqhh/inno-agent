import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server, type ServerResponse } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * End-to-end crash-recovery integration tests using real `SIGKILL` (`kill -9`)
 * against spawned server and worker subprocesses.
 *
 * Uses a local stub OpenAI-compatible HTTP provider — zero external API calls.
 */

const SERVER_ENTRY = resolve(import.meta.dirname, "server.ts");
const REPO_ROOT = resolve(import.meta.dirname, "../../..");

async function getFreePort(): Promise<number> {
	return new Promise((resolvePort, reject) => {
		const srv = createServer();
		srv.listen(0, "127.0.0.1", () => {
			const freePort = (srv.address() as AddressInfo).port;
			srv.close(() => resolvePort(freePort));
		});
		srv.on("error", reject);
	});
}

function findDirectChildPids(parentPid: number): number[] {
	if (process.platform === "win32") return [];
	try {
		const out = execFileSync("ps", ["-eo", "pid=,ppid="], { encoding: "utf-8" });
		const pids: number[] = [];
		for (const line of out.split("\n")) {
			const parts = line.trim().split(/\s+/);
			if (parts.length < 2) continue;
			const pid = Number(parts[0]);
			const ppid = Number(parts[1]);
			if (Number.isInteger(pid) && ppid === parentPid) {
				pids.push(pid);
			}
		}
		return pids;
	} catch {
		return [];
	}
}

interface StubProvider {
	port: number;
	setMode: (mode: "hang" | "complete") => void;
	getRequests: () => number;
	close: () => Promise<void>;
}

async function startStubProvider(): Promise<StubProvider> {
	let mode: "hang" | "complete" = "hang";
	let requests = 0;
	const openResponses = new Set<ServerResponse>();

	const server: Server = createHttpServer((req, res) => {
		requests += 1;
		req.resume();
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		if (mode === "complete") {
			res.write(`data: ${JSON.stringify({
				id: `stub-complete-${requests}`,
				object: "chat.completion.chunk",
				created: 0,
				model: "stub-model",
				choices: [{ index: 0, delta: { role: "assistant", content: "recovered-ok" }, finish_reason: null }],
			})}\n\n`);
			res.write(`data: ${JSON.stringify({
				id: `stub-complete-${requests}`,
				object: "chat.completion.chunk",
				created: 0,
				model: "stub-model",
				choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
			})}\n\n`);
			res.write("data: [DONE]\n\n");
			res.end();
			return;
		}
		// "hang" mode: emit one partial delta and hold the response open until killed.
		openResponses.add(res);
		res.on("close", () => openResponses.delete(res));
		res.write(`data: ${JSON.stringify({
			id: `stub-hang-${requests}`,
			object: "chat.completion.chunk",
			created: 0,
			model: "stub-model",
			choices: [{ index: 0, delta: { role: "assistant", content: "partial-before-kill" }, finish_reason: null }],
		})}\n\n`);
	});

	await new Promise<void>((resolveReady) => server.listen(0, "127.0.0.1", resolveReady));
	const port = (server.address() as AddressInfo).port;
	return {
		port,
		setMode: (next) => { mode = next; },
		getRequests: () => requests,
		close: async () => {
			for (const res of openResponses) {
				try { res.destroy(); } catch { /* ignore */ }
			}
			openResponses.clear();
			server.closeAllConnections();
			await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
		},
	};
}

interface SpawnedServer {
	child: ChildProcess;
	port: number;
	baseUrl: string;
	getLogs: () => string;
	stop: () => Promise<void>;
}

async function spawnInnoServer(opts: {
	home: string;
	workspace: string;
	env?: Record<string, string>;
}): Promise<SpawnedServer> {
	const port = await getFreePort();
	let logs = "";
	const childEnv: NodeJS.ProcessEnv = {
		...process.env,
		LOG_LEVEL: "warn",
		...opts.env,
	};
	delete childEnv.INNOAGENT_BASE_HOST;
	delete childEnv.INNOAGENT_BASE_API_TOKEN;

	const child = spawn(
		process.execPath,
		[
			"--import", "tsx", SERVER_ENTRY,
			"--home", opts.home,
			"--data-dir", join(opts.home, "data"),
			"--workspace", opts.workspace,
			"--port", String(port),
		],
		{ cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"], env: childEnv },
	);
	child.stdout?.on("data", (chunk) => { logs += String(chunk); });
	child.stderr?.on("data", (chunk) => { logs += String(chunk); });

	let exited: number | null = null;
	child.on("exit", (code) => { exited = code; });

	const baseUrl = `http://127.0.0.1:${port}`;
	const deadline = Date.now() + 60_000;
	let ready = false;
	while (Date.now() < deadline) {
		if (exited !== null) {
			throw new Error(`server exited early with code ${exited}\n--- logs ---\n${logs}`);
		}
		try {
			const res = await fetch(`${baseUrl}/healthz`, { signal: AbortSignal.timeout(2_000) });
			if (res.status === 200) {
				ready = true;
				break;
			}
		} catch {
			// Server still binding.
		}
		await new Promise((r) => setTimeout(r, 150));
	}
	if (!ready) {
		try { child.kill("SIGKILL"); } catch { /* ignore */ }
		throw new Error(`server did not become ready within 60s\n--- logs ---\n${logs}`);
	}

	return {
		child,
		port,
		baseUrl,
		getLogs: () => logs,
		stop: async () => {
			if (child.exitCode !== null || child.signalCode !== null) return;
			await new Promise<void>((resolveDone) => {
				const force = setTimeout(() => {
					try { child.kill("SIGKILL"); } catch { /* ignore */ }
					resolveDone();
				}, 5_000);
				child.once("exit", () => {
					clearTimeout(force);
					resolveDone();
				});
				try { child.kill("SIGTERM"); } catch { /* ignore */ }
			});
		},
	};
}

function writeTestConfig(home: string, providerPort: number): void {
	mkdirSync(join(home, "config"), { recursive: true });
	writeFileSync(
		join(home, "config", "config.json"),
		JSON.stringify({
			defaultProvider: "stub",
			defaultModel: "stub-model",
			providers: {
				stub: {
					baseUrl: `http://127.0.0.1:${providerPort}`,
					apiKey: "sk-crash-recovery-test",
					api: "openai-completions",
					models: [{ id: "stub-model" }],
				},
			},
		}),
		"utf-8",
	);
}

async function readSseUntilTerminal(res: Response): Promise<Array<{ event?: string; type?: string; data?: Record<string, unknown> }>> {
	const reader = res.body!.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	const frames: Array<{ event?: string; type?: string; data?: Record<string, unknown> }> = [];
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });
		const blocks = buffer.split("\n\n");
		buffer = blocks.pop() ?? "";
		for (const block of blocks) {
			let event: string | undefined;
			let dataLine = "";
			for (const line of block.split("\n")) {
				if (line.startsWith("event:")) event = line.slice(6).trim();
				else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
			}
			if (!dataLine) continue;
			try {
				const parsed = JSON.parse(dataLine) as Record<string, unknown>;
				const nested = parsed.event as { type?: unknown } | undefined;
				const type = typeof nested?.type === "string"
					? nested.type
					: typeof parsed.type === "string"
						? parsed.type
						: event;
				frames.push({ event, type, data: parsed });
				if (type === "done" || type === "error" || type === "aborted") {
					await reader.cancel().catch(() => {});
					return frames;
				}
			} catch {
				// Ignore non-JSON comments/keepalives.
			}
		}
	}
	return frames;
}

describe("real SIGKILL crash recovery", () => {
	const tempDirs: string[] = [];
	const servers: SpawnedServer[] = [];
	const providers: StubProvider[] = [];

	afterEach(async () => {
		for (const srv of servers.splice(0)) {
			await srv.stop();
		}
		for (const p of providers.splice(0)) {
			await p.close();
		}
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	}, 30_000);

	it("recovers an in-flight turn as interrupted after server SIGKILL and completes a follow-up turn cleanly", async () => {
		const home = mkdtempSync(join(tmpdir(), "inno-sigkill-home-"));
		const workspace = mkdtempSync(join(tmpdir(), "inno-sigkill-ws-"));
		tempDirs.push(home, workspace);

		const provider = await startStubProvider();
		providers.push(provider);
		writeTestConfig(home, provider.port);

		const firstServer = await spawnInnoServer({
			home,
			workspace,
			env: { INNOAGENT_BASE_EXECUTION_MODE: "in-process" },
		});
		servers.push(firstServer);

		const createRes = await fetch(`${firstServer.baseUrl}/api/sessions`, { method: "POST" });
		expect(createRes.status).toBe(201);
		const { id: sessionId } = (await createRes.json()) as { id: string };

		// Start a streaming turn that hangs inside the stub provider.
		const streamAbort = new AbortController();
		const streamPromise = fetch(`${firstServer.baseUrl}/api/chat/stream`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			signal: streamAbort.signal,
			body: JSON.stringify({
				sessionId,
				clientRequestId: "sigkill-turn-1",
				prompt: "Mid-turn server crash fixture",
			}),
		});

		const streamRes = await streamPromise;
		expect(streamRes.status).toBe(200);
		await expect.poll(() => provider.getRequests(), { timeout: 20_000 }).toBeGreaterThanOrEqual(1);

		const liveStatus = (await (await fetch(`${firstServer.baseUrl}/api/chat/status/${encodeURIComponent(sessionId)}`)).json()) as {
			found: boolean;
			stream?: { turnId: string; status: string };
		};
		expect(liveStatus.found).toBe(true);
		const crashedTurnId = liveStatus.stream!.turnId;

		// Hard-kill the server process with SIGKILL while the turn is actively streaming.
		const killExit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
			firstServer.child.once("exit", (code, signal) => resolveExit({ code, signal }));
		});
		firstServer.child.kill("SIGKILL");
		const exitInfo = await killExit;
		expect(exitInfo.signal).toBe("SIGKILL");
		streamAbort.abort();

		// Restart a fresh server against the exact same dataDir/state.db.
		provider.setMode("complete");
		const restarted = await spawnInnoServer({
			home,
			workspace,
			env: { INNOAGENT_BASE_EXECUTION_MODE: "in-process" },
		});
		servers.push(restarted);

		const statusAfterRestart = (await (await fetch(`${restarted.baseUrl}/api/chat/status/${encodeURIComponent(sessionId)}`)).json()) as {
			found: boolean;
			lastInterruptedTurn?: { turnId: string; status: string; promptPreview: string };
		};
		expect(statusAfterRestart.found).toBe(false);
		expect(statusAfterRestart.lastInterruptedTurn).toMatchObject({
			turnId: crashedTurnId,
			status: "interrupted",
			promptPreview: "Mid-turn server crash fixture",
		});

		const diag = (await (await fetch(`${restarted.baseUrl}/api/diagnostics`)).json()) as {
			turnLedger: { interruptedOnBootCount: number; countsByStatus: Record<string, number> };
			metrics: { counters: Record<string, number> };
		};
		expect(diag.turnLedger.interruptedOnBootCount).toBe(1);
		expect(diag.turnLedger.countsByStatus.interrupted).toBe(1);
		expect(diag.metrics.counters.inno_turns_interrupted_on_boot_total).toBe(1);

		const promText = await (await fetch(`${restarted.baseUrl}/api/diagnostics?format=prometheus`)).text();
		expect(promText).toContain("inno_turns_interrupted_on_boot_total 1");

		// A subsequent turn on the same session must succeed without stale locks.
		const followUp = await fetch(`${restarted.baseUrl}/api/chat/stream`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				sessionId,
				clientRequestId: "sigkill-turn-2",
				prompt: "Follow-up turn after restart",
			}),
		});
		expect(followUp.status).toBe(200);
		const frames = await readSseUntilTerminal(followUp);
		const terminal = frames.at(-1);
		expect(terminal?.type).toBe("done");
	}, 120_000);

	it("converges SSE to error on worker-pool worker SIGKILL and self-heals on the next turn", async () => {
		if (process.platform === "win32") return;

		const home = mkdtempSync(join(tmpdir(), "inno-wp-sigkill-home-"));
		const workspace = mkdtempSync(join(tmpdir(), "inno-wp-sigkill-ws-"));
		tempDirs.push(home, workspace);

		const provider = await startStubProvider();
		providers.push(provider);
		writeTestConfig(home, provider.port);

		const server = await spawnInnoServer({
			home,
			workspace,
			env: {
				INNOAGENT_BASE_EXECUTION_MODE: "worker-pool",
				INNOAGENT_BASE_WARM_WORKERS: "0",
			},
		});
		servers.push(server);

		const createRes = await fetch(`${server.baseUrl}/api/sessions`, { method: "POST" });
		expect(createRes.status).toBe(201);
		const { id: sessionId } = (await createRes.json()) as { id: string };

		// Start a turn in worker-pool mode that hangs inside the stub provider.
		const firstStreamRes = await fetch(`${server.baseUrl}/api/chat/stream`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				sessionId,
				clientRequestId: "wp-sigkill-turn-1",
				prompt: "Hang inside worker process",
			}),
		});
		expect(firstStreamRes.status).toBe(200);

		await expect.poll(() => provider.getRequests(), { timeout: 25_000 }).toBeGreaterThanOrEqual(1);

		// Find the spawned worker subprocess owned by the Master server and SIGKILL it.
		const serverPid = server.child.pid!;
		let workerPids: number[] = [];
		await expect.poll(() => {
			workerPids = findDirectChildPids(serverPid);
			return workerPids.length;
		}, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);

		const sseFramesPromise = readSseUntilTerminal(firstStreamRes);
		for (const pid of workerPids) {
			try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
		}

		// The Master must converge the SSE stream to a terminal error event (not hang).
		const frames = await sseFramesPromise;
		const terminal = frames.at(-1);
		expect(terminal?.type).toBe("error");

		await expect.poll(async () => {
			const diag = (await (await fetch(`${server.baseUrl}/api/diagnostics`)).json()) as {
				workerPool?: { unexpectedExits: number; busy: number };
			};
			return diag.workerPool;
		}, { timeout: 10_000 }).toMatchObject({
			busy: 0,
			unexpectedExits: expect.any(Number),
		});
		const diagAfterKill = (await (await fetch(`${server.baseUrl}/api/diagnostics`)).json()) as {
			workerPool?: { unexpectedExits: number; busy: number };
		};
		expect(diagAfterKill.workerPool!.unexpectedExits).toBeGreaterThanOrEqual(1);

		// Next turn on the same session must transparently spawn a healthy worker and complete.
		provider.setMode("complete");
		const secondStreamRes = await fetch(`${server.baseUrl}/api/chat/stream`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				sessionId,
				clientRequestId: "wp-sigkill-turn-2",
				prompt: "Recover with fresh worker",
			}),
		});
		expect(secondStreamRes.status).toBe(200);
		const recoveredFrames = await readSseUntilTerminal(secondStreamRes);
		const recoveredTerminal = recoveredFrames.at(-1);
		expect(recoveredTerminal?.type).toBe("done");
	}, 120_000);
});
