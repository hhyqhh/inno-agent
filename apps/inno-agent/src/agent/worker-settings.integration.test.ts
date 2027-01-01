import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { normalizeConfig } from "../config.js";
import { resolveRuntimePaths } from "../runtime.js";
import type { MasterToWorkerMessage, WorkerToMasterMessage } from "./worker-protocol.js";

it("boots a real Worker without preparing shared plugin files or opening Master databases", async () => {
	const home = mkdtempSync(join(tmpdir(), "inno-worker-settings-"));
	const paths = resolveRuntimePaths({
		home, configDir: join(home, "config"), dataDir: join(home, "data"),
		workspaceDir: join(home, "workspace"), skillsDir: join(home, "skills"),
	});
	const settings = join(paths.configDir, "settings.json");
	mkdirSync(paths.configDir, { recursive: true });
	const initial = JSON.stringify({ theme: "dark" });
	writeFileSync(settings, initial);
	const config = normalizeConfig({
		providers: {},
		plugins: { todo: { enabled: false } },
		subagents: { enabled: true },
	});
	const child = fork(join(import.meta.dirname, "worker-entry.ts"), [], {
		execArgv: ["--import", "tsx"],
		stdio: ["ignore", "ignore", "ignore", "ipc"],
		env: {
			PATH: process.env.PATH,
			SystemRoot: process.env.SystemRoot,
			HOME: home,
			USERPROFILE: home,
			INNO_DATA_DIR: paths.dataDir,
			INNO_CONFIG_DIR: paths.configDir,
			PI_CODING_AGENT_DIR: paths.configDir,
			PI_CODING_AGENT_SESSION_DIR: paths.sessionDir,
		},
	});
	const exit = once(child, "exit");
	try {
		const ready = new Promise<void>((resolve, reject) => {
			child.on("message", (msg: WorkerToMasterMessage) => {
				if (msg.type === "worker:ready") resolve();
				if (msg.type === "worker:fatal") reject(new Error(msg.message));
			});
			child.once("exit", () => reject(new Error("Worker exited before ready")));
			child.once("error", reject);
		});
		child.send({ type: "worker:init", workerId: "settings", paths, config, disableLocalMcp: true } satisfies MasterToWorkerMessage);
		await ready;
		child.send({ type: "worker:shutdown", reason: "test" } satisfies MasterToWorkerMessage);
		expect((await exit)[0]).toBe(0);
		expect(readFileSync(settings, "utf8")).toBe(initial);
		for (const path of ["models.json", "web-search.json", "extensions/pi-permission-system/config.json"]) {
			expect(existsSync(join(paths.configDir, path)), path).toBe(false);
		}
		expect(existsSync(join(paths.dataDir, "state.db"))).toBe(false);
		expect(existsSync(paths.l3DataDir)).toBe(false);
	} finally {
		if (child.exitCode === null && child.signalCode === null) {
			child.kill("SIGKILL");
			await exit;
		}
		rmSync(home, { recursive: true, force: true });
	}
}, 30_000);
