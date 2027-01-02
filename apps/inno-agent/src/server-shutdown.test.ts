import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { getAgentExecutor } from "./agent/executor.js";
import { getL3Memory, closeL3Memory } from "./memory/l3/l3-memory.js";
import { resolveRuntimePaths } from "./runtime.js";
import { createServerApp } from "./server-app.js";

it("keeps the Master index registered until the last Worker callback has settled", async () => {
	const root = await mkdtemp(join(tmpdir(), "inno-drain-"));
	const paths = resolveRuntimePaths({ home: root, dataDir: join(root, "data") });
	const app = createServerApp({ paths, port: 0, host: "127.0.0.1" });
	const before = getL3Memory(paths.l3DataDir, paths.sessionDir);
	const close = vi.spyOn(before, "closeAsync");
	let seenDuringDrain: typeof before | undefined;
	const shutdown = vi.spyOn(getAgentExecutor(), "shutdown").mockImplementation(async () => {
		// A worker can send turn:done after it receives the shutdown request.
		await Promise.resolve();
		seenDuringDrain = getL3Memory(paths.l3DataDir, paths.sessionDir);
	});
	try {
		await app.close();
		expect(seenDuringDrain).toBe(before);
		expect(close).toHaveBeenCalledOnce();
		expect(getL3Memory(paths.l3DataDir, paths.sessionDir)).not.toBe(before);
	} finally {
		shutdown.mockRestore();
		closeL3Memory(paths.l3DataDir);
		await rm(root, { recursive: true, force: true });
	}
});
