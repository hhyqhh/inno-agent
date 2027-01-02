import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServerProcessManager, SERVER_READY_POLL_MS, selectServerPort } from "./server-process.js";

function createFakeChildProcess(opts?: { withStdin?: boolean }) {
	const stdin = opts?.withStdin
		? Object.assign(new EventEmitter(), {
				destroyed: false,
				writable: true,
				end: vi.fn(function (this: any) {
					this.writable = false;
				}),
			})
		: undefined;
	const proc = Object.assign(new EventEmitter(), {
		pid: 4242,
		stdin,
		stdout: new EventEmitter(),
		stderr: new EventEmitter(),
		exitCode: null as number | null,
		killed: false,
		kill: vi.fn(function (this: any, _signal?: string) {
			this.killed = true;
			return true;
		}),
	});
	return proc;
}

afterEach(() => {
	vi.useRealTimers();
});

describe("electron/server-process", () => {
	it("falls back to an ephemeral port when the default port is busy", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const probe = vi.fn(async (port: number) => {
			if (port === 3000) {
				const err: NodeJS.ErrnoException = new Error("busy");
				err.code = "EADDRINUSE";
				throw err;
			}
			return 45123;
		});
		expect(await selectServerPort(3000, probe)).toBe(45123);
		expect(probe).toHaveBeenNthCalledWith(1, 3000);
		expect(probe).toHaveBeenNthCalledWith(2, 0);
		warn.mockRestore();
	});

	it("marks ready once /health responds ok and stops polling", async () => {
		vi.useFakeTimers();
		const child = createFakeChildProcess();
		const fetchImpl = vi.fn()
			.mockRejectedValueOnce(new Error("ECONNREFUSED"))
			.mockResolvedValueOnce({ ok: true });
		const onReady = vi.fn();

		const spawnImpl = vi.fn(() => child) as any;
		const manager = createServerProcessManager({
			app: { isPackaged: false, exit: vi.fn() },
			dialog: { showErrorBox: vi.fn() },
			serverScript: "/app/dist/server.js",
			innoHome: "/tmp/.inno-agent",
			configDir: "/tmp/.inno-agent/config",
			configPath: "/tmp/.inno-agent/config/config.json",
			isQuitting: () => false,
			spawnImpl,
			fetchImpl: fetchImpl as any,
			selectPortImpl: async () => 3123,
			envTarget: {},
		});

		await manager.start(onReady);
		expect(spawnImpl).toHaveBeenCalledWith(
			expect.any(String),
			["/app/dist/server.js", "--server", "--host", "127.0.0.1", "--port", "3123"],
			expect.objectContaining({
				env: expect.objectContaining({
					INNO_DESKTOP: "1",
					INNO_PARENT_PID: String(process.pid),
					INNO_STDIN_SHUTDOWN: "1",
				}),
				stdio: ["pipe", "pipe", "pipe"],
			}),
		);
		expect(manager.getPort()).toBe(3123);
		expect(manager.isReady()).toBe(false);

		await vi.advanceTimersByTimeAsync(SERVER_READY_POLL_MS);
		expect(onReady).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(SERVER_READY_POLL_MS);
		expect(onReady).toHaveBeenCalledOnce();
		expect(manager.isReady()).toBe(true);

		// Further timer ticks must not keep polling /health.
		await vi.advanceTimersByTimeAsync(2000);
		expect(fetchImpl).toHaveBeenCalledTimes(2);
		expect(fetchImpl.mock.calls[0]?.[0]).toBe("http://127.0.0.1:3123/health");
	});

	it("guards /health polling against overlapping requests and escalates startup timeout to SIGKILL", async () => {
		vi.useFakeTimers();
		const child = createFakeChildProcess();
		let resolvePendingHealth: (() => void) | null = null;
		const fetchImpl = vi.fn(() => new Promise((resolve) => {
			resolvePendingHealth = () => resolve({ ok: false });
		}));
		const showErrorBox = vi.fn();

		const manager = createServerProcessManager({
			app: { isPackaged: false, quit: vi.fn(), exit: vi.fn() },
			dialog: { showErrorBox },
			serverScript: "/app/dist/server.js",
			innoHome: "/tmp/.inno-agent",
			configDir: "/tmp/.inno-agent/config",
			configPath: "/tmp/.inno-agent/config/config.json",
			isQuitting: () => false,
			spawnImpl: vi.fn(() => child) as any,
			fetchImpl: fetchImpl as any,
			selectPortImpl: async () => 3123,
			pollIntervalMs: 500,
			readyTimeoutMs: 1_500,
			forceKillTimeoutMs: 1_000,
			envTarget: {},
		});

		await manager.start(vi.fn());
		// Trigger 1st poll; keep promise pending so 2nd tick skips issuing a duplicate request.
		await vi.advanceTimersByTimeAsync(500);
		await vi.advanceTimersByTimeAsync(500);
		expect(fetchImpl).toHaveBeenCalledTimes(1);

		resolvePendingHealth?.();
		// 3rd tick reaches readyTimeoutMs (1500ms) -> SIGTERM + error box, then SIGKILL after forceKillTimeoutMs.
		await vi.advanceTimersByTimeAsync(500);
		expect(showErrorBox).toHaveBeenCalledOnce();
		expect(child.kill).toHaveBeenCalledExactlyOnceWith();

		await vi.advanceTimersByTimeAsync(1000);
		expect(child.kill).toHaveBeenNthCalledWith(2, "SIGKILL");
	});

	it("waits for graceful backend exit on will-quit and clears startup poll timer", async () => {
		vi.useFakeTimers();
		const child = createFakeChildProcess();
		const appQuit = vi.fn();
		const appExit = vi.fn();
		const showErrorBox = vi.fn();
		const fetchImpl = vi.fn().mockRejectedValue(new Error("starting"));
		let quitting = false;

		const manager = createServerProcessManager({
			app: { isPackaged: false, quit: appQuit, exit: appExit },
			dialog: { showErrorBox },
			serverScript: "/app/dist/server.js",
			innoHome: "/tmp/.inno-agent",
			configDir: "/tmp/.inno-agent/config",
			configPath: "/tmp/.inno-agent/config/config.json",
			isQuitting: () => quitting,
			spawnImpl: vi.fn(() => child) as any,
			fetchImpl: fetchImpl as any,
			selectPortImpl: async () => 3000,
			envTarget: {},
		});

		await manager.start(vi.fn());
		quitting = true;
		const event = { preventDefault: vi.fn() };
		expect(manager.handleWillQuit(event)).toBe(true);
		expect(event.preventDefault).toHaveBeenCalledOnce();
		expect(child.kill).toHaveBeenCalledExactlyOnceWith();

		// A second quit must still be held while the first shutdown is draining.
		const duplicate = { preventDefault: vi.fn() };
		expect(manager.handleWillQuit(duplicate)).toBe(true);
		expect(duplicate.preventDefault).toHaveBeenCalledOnce();
		expect(child.kill).toHaveBeenCalledTimes(1);

		// Quitting during startup must stop /health polling immediately.
		await vi.advanceTimersByTimeAsync(1000);
		expect(fetchImpl).not.toHaveBeenCalled();

		// Backend exits cleanly before the 4.5s SIGKILL deadline and calls app.quit().
		child.exitCode = 0;
		child.emit("exit", 0, null);
		expect(appQuit).toHaveBeenCalledOnce();
		expect(appExit).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(5000);
		expect(child.kill).toHaveBeenCalledTimes(1);
		expect(showErrorBox).not.toHaveBeenCalled();
	});

	it("falls back to SIGKILL if backend hangs past the graceful quit window", async () => {
		vi.useFakeTimers();
		const child = createFakeChildProcess();
		const appQuit = vi.fn();
		const appExit = vi.fn();
		let quitting = false;

		const manager = createServerProcessManager({
			app: { isPackaged: false, quit: appQuit, exit: appExit },
			dialog: { showErrorBox: vi.fn() },
			serverScript: "/app/dist/server.js",
			innoHome: "/tmp/.inno-agent",
			configDir: "/tmp/.inno-agent/config",
			configPath: "/tmp/.inno-agent/config/config.json",
			isQuitting: () => quitting,
			spawnImpl: vi.fn(() => child) as any,
			fetchImpl: vi.fn().mockResolvedValue({ ok: true }) as any,
			selectPortImpl: async () => 3000,
			envTarget: {},
		});

		await manager.start(vi.fn());
		quitting = true;
		const event = { preventDefault: vi.fn() };
		manager.handleWillQuit(event);

		await vi.advanceTimersByTimeAsync(4500);
		expect(child.kill).toHaveBeenNthCalledWith(1);
		expect(child.kill).toHaveBeenNthCalledWith(2, "SIGKILL");
		expect(appQuit).toHaveBeenCalledOnce();
		expect(appExit).not.toHaveBeenCalled();
	});

	it("invokes onFailureBeforeDialog and shows error dialog when child exits unexpectedly", async () => {
		vi.useFakeTimers();
		const child = createFakeChildProcess();
		const showErrorBox = vi.fn();
		const onFailureBeforeDialog = vi.fn();

		const manager = createServerProcessManager({
			app: { isPackaged: false, exit: vi.fn() },
			dialog: { showErrorBox },
			serverScript: "/app/dist/server.js",
			innoHome: "/tmp/.inno-agent",
			configDir: "/tmp/.inno-agent/config",
			configPath: "/tmp/.inno-agent/config/config.json",
			isQuitting: () => false,
			onFailureBeforeDialog,
			spawnImpl: vi.fn(() => child) as any,
			fetchImpl: vi.fn().mockRejectedValue(new Error("down")) as any,
			selectPortImpl: async () => 3000,
			envTarget: {},
		});

		await manager.start(vi.fn());
		child.stderr.emit("data", Buffer.from("boom"));
		child.exitCode = 1;
		child.emit("exit", 1, null);

		expect(onFailureBeforeDialog).toHaveBeenCalledOnce();
		expect(showErrorBox).toHaveBeenCalledOnce();
		expect(showErrorBox.mock.calls[0][1]).toContain("boom");
	});

	it("generates a per-launch INNO_API_TOKEN without mutating envTarget and resets ready on exit", async () => {
		vi.useFakeTimers();
		const child = createFakeChildProcess();
		const envTarget: Record<string, string | undefined> = { PATH: "/usr/bin" };
		const spawnImpl = vi.fn(() => child) as any;

		const manager = createServerProcessManager({
			app: { isPackaged: false, exit: vi.fn() },
			dialog: { showErrorBox: vi.fn() },
			serverScript: "/app/dist/server.js",
			innoHome: "/tmp/.inno-agent",
			configDir: "/tmp/.inno-agent/config",
			configPath: "/tmp/.inno-agent/config/config.json",
			isQuitting: () => false,
			spawnImpl,
			fetchImpl: vi.fn().mockResolvedValue({ ok: true }) as any,
			selectPortImpl: async () => 3456,
			envTarget,
		});

		const token = manager.getApiToken();
		expect(token).toMatch(/^[a-f0-9]{64}$/);

		await manager.start(vi.fn());
		await vi.advanceTimersByTimeAsync(SERVER_READY_POLL_MS);
		expect(manager.isReady()).toBe(true);

		// Child receives INNO_API_TOKEN & INNO_PORT without mutating caller envTarget.
		const spawnOpts = spawnImpl.mock.calls[0]?.[2];
		expect(spawnOpts?.env?.INNO_API_TOKEN).toBe(token);
		expect(spawnOpts?.env?.INNO_PORT).toBe("3456");
		expect(envTarget.INNO_API_TOKEN).toBeUndefined();
		expect(envTarget.INNO_PORT).toBeUndefined();

		// Exiting resets readiness and process handle.
		child.exitCode = 1;
		child.emit("exit", 1, null);
		expect(manager.isReady()).toBe(false);
		expect(manager.getProcess()).toBeNull();
	});

	it("sends stdin shutdown on Windows will-quit without abrupt proc.kill(), escalating to synchronous taskkill if hung", async () => {
		vi.useFakeTimers();
		const child = createFakeChildProcess({ withStdin: true });
		const spawnImpl = vi.fn(() => child) as any;
		const spawnSyncImpl = vi.fn(() => ({ status: 0, error: undefined })) as any;
		const appQuit = vi.fn();
		let quitting = false;

		const manager = createServerProcessManager({
			app: { isPackaged: false, quit: appQuit, exit: vi.fn() },
			dialog: { showErrorBox: vi.fn() },
			serverScript: "/app/dist/server.js",
			innoHome: "/tmp/.inno-agent",
			configDir: "/tmp/.inno-agent/config",
			configPath: "/tmp/.inno-agent/config/config.json",
			isQuitting: () => quitting,
			spawnImpl,
			spawnSyncImpl,
			fetchImpl: vi.fn().mockResolvedValue({ ok: true }) as any,
			selectPortImpl: async () => 3000,
			envTarget: {},
			platform: "win32",
		});

		await manager.start(vi.fn());
		quitting = true;
		expect(manager.handleWillQuit({ preventDefault: vi.fn() })).toBe(true);
		expect(child.stdin?.end).toHaveBeenCalledExactlyOnceWith("shutdown\n");
		expect(child.kill).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(4500);
		expect(spawnSyncImpl).toHaveBeenCalledWith(
			"taskkill",
			["/T", "/F", "/PID", "4242"],
			expect.objectContaining({ timeout: 2000, windowsHide: true }),
		);
		expect(appQuit).toHaveBeenCalledOnce();
	});

	it("releases a later will-quit after the backend has drained", async () => {
		vi.useFakeTimers();
		const child = createFakeChildProcess();
		const manager = createServerProcessManager({
			app: { isPackaged: false, quit: vi.fn(), exit: vi.fn() },
			dialog: { showErrorBox: vi.fn() },
			serverScript: "/app/dist/server.js",
			innoHome: "/tmp/.inno-agent",
			configDir: "/tmp/.inno-agent/config",
			configPath: "/tmp/.inno-agent/config/config.json",
			isQuitting: () => false,
			spawnImpl: vi.fn(() => child) as any,
			fetchImpl: vi.fn().mockResolvedValue({ ok: true }) as any,
			selectPortImpl: async () => 3000,
			envTarget: {},
		});

		await manager.start(vi.fn());
		expect(manager.handleWillQuit({ preventDefault: vi.fn() })).toBe(true);
		child.exitCode = 0;
		child.emit("exit", 0, null);

		const event = { preventDefault: vi.fn() };
		expect(manager.handleWillQuit(event)).toBe(false);
		expect(event.preventDefault).not.toHaveBeenCalled();
	});

	it("rejects port-squatted /health responses with mismatched bootNonce and recovers from post-ready crashes with a circuit breaker", async () => {
		vi.useFakeTimers();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const children: ReturnType<typeof createFakeChildProcess>[] = [];
		let capturedNonce = "";
		const spawnImpl = vi.fn((_cmd: string, _args: string[], opts: { env: Record<string, string> }) => {
			capturedNonce = opts.env.INNO_DESKTOP_BOOT_NONCE;
			const proc = createFakeChildProcess();
			children.push(proc);
			return proc;
		}) as any;

		let acceptNonce = false;
		const fetchImpl = vi.fn(async () => ({
			ok: true,
			json: async () => ({ status: "ok", bootNonce: acceptNonce ? capturedNonce : "wrong-nonce" }),
		})) as any;
		const onReady = vi.fn();
		const showErrorBox = vi.fn();

		const manager = createServerProcessManager({
			app: { isPackaged: false, quit: vi.fn(), exit: vi.fn() },
			dialog: { showErrorBox },
			serverScript: "/app/dist/server.js",
			innoHome: "/tmp/.inno-agent",
			configDir: "/tmp/.inno-agent/config",
			configPath: "/tmp/.inno-agent/config/config.json",
			isQuitting: () => false,
			spawnImpl,
			fetchImpl,
			selectPortImpl: async () => 3123,
			pollIntervalMs: 50,
			maxAutoRestarts: 1,
			restartBackoffBaseMs: 200,
			envTarget: {},
		});

		await manager.start(onReady);
		// Wrong nonce must NOT mark ready (prevents attaching to a port-squatter).
		await vi.advanceTimersByTimeAsync(100);
		expect(onReady).not.toHaveBeenCalled();
		expect(manager.isReady()).toBe(false);

		acceptNonce = true;
		await vi.advanceTimersByTimeAsync(50);
		expect(onReady).toHaveBeenCalledTimes(1);
		expect(manager.isReady()).toBe(true);

		// First post-ready crash triggers auto-restart within circuit breaker (maxAutoRestarts=1).
		children[0]!.exitCode = 1;
		children[0]!.emit("exit", 1, null);
		expect(showErrorBox).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(250);
		expect(spawnImpl).toHaveBeenCalledTimes(2);
		expect(onReady).toHaveBeenCalledTimes(2);

		// Second crash within window trips circuit breaker and shows error dialog.
		children[1]!.exitCode = 1;
		children[1]!.emit("exit", 1, null);
		expect(showErrorBox).toHaveBeenCalledOnce();
		warn.mockRestore();
	});
});
