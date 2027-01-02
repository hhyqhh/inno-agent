import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteProvider, normalizeConfig, saveConfig } from "../config.js";
import { resolveRuntimePaths, type RuntimePaths } from "../runtime.js";
import { createFileConfigStore } from "../server/config-store.js";
import * as files from "../storage/file-store.js";
import { revokeManagedProvidersAsync, syncManagedAgentSettingsAsync } from "./managed-agent-settings.js";

describe("Master provider publication", () => {
	let paths: RuntimePaths;
	let modelsPath: string;
	const config = normalizeConfig({
		providers: {
			stub: {
				baseUrl: "http://127.0.0.1:1", apiKey: "old-secret", api: "openai-completions",
				models: [{ id: "demo", name: "Demo", input: ["text"], reasoning: false, contextWindow: 4096, maxTokens: 256 }],
			},
		},
		subagents: { enabled: true },
		plugins: { smartCompact: { enabled: false }, webAccess: { enabled: false } },
	});

	beforeEach(() => {
		const dir = mkdtempSync(join(tmpdir(), "inno-managed-models-"));
		paths = resolveRuntimePaths({ home: dir, configDir: dir, config: join(dir, "config.json") });
		modelsPath = join(dir, "models.json");
		saveConfig(paths.configPath, config);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		rmSync(paths.configDir, { recursive: true, force: true });
	});

	function createStore() {
		return createFileConfigStore(paths.configPath, {
			beforeCommit: (next, previous) => revokeManagedProvidersAsync(next, paths, previous),
			beforePublish: (next, previous) => syncManagedAgentSettingsAsync(next, paths, previous),
		});
	}

	it("rejects a failed revocation before the primary commit, then retries without a revision change", async () => {
		const store = createStore();
		const first = await store.load();
		const before = readFileSync(paths.configPath, "utf8");
		const prev = readFileSync(modelsPath, "utf8");
		const write = vi.spyOn(files, "writeTextAsync").mockRejectedValueOnce(new Error("synthetic error old-secret"));
		await expect(store.mutate((current) => deleteProvider(current, "stub"))).rejects.toThrow(/^Failed to revoke managed subagent providers$/);
		expect(write).toHaveBeenCalledOnce();
		expect(readFileSync(paths.configPath, "utf8")).toBe(before);
		expect(readFileSync(modelsPath, "utf8")).toBe(prev);
		expect(await store.load()).toBe(first);
		await store.mutate((current) => deleteProvider(current, "stub"));
		expect(readFileSync(modelsPath, "utf8")).not.toContain("old-secret");
		expect(readFileSync(paths.configPath, "utf8")).not.toContain("old-secret");
	});

	it("removes old credentials on rotation and disable, preserving manual providers on re-enable", async () => {
		writeFileSync(modelsPath, JSON.stringify({ providers: { custom: { apiKey: "manual" } } }));
		const store = createStore();
		await store.load();
		await store.mutate((current) => { current.providers.stub.apiKey = "new-secret"; });
		expect(readFileSync(modelsPath, "utf8")).not.toContain("old-secret");
		expect(readFileSync(modelsPath, "utf8")).toContain("new-secret");
		await store.mutate((current) => ({ ...current, subagents: { enabled: false } }));
		expect(JSON.parse(readFileSync(modelsPath, "utf8")).providers).toEqual({ custom: { apiKey: "manual" } });
		await store.mutate((current) => ({ ...current, subagents: { enabled: true } }));
		expect(JSON.parse(readFileSync(modelsPath, "utf8")).providers).toMatchObject({
			stub: { apiKey: "new-secret" }, custom: { apiKey: "manual" },
		});
	});

	it("fails closed only for subagents on external refresh and supports explicit recovery", async () => {
		const store = createStore();
		await store.load();
		const next = deleteProvider(structuredClone(config), "stub");
		saveConfig(paths.configPath, next);
		const onDisk = readFileSync(paths.configPath, "utf8");
		const stale = readFileSync(modelsPath, "utf8");
		writeFileSync(modelsPath, "{invalid");
		const loaded = await store.load();
		expect(loaded.providers).toEqual({});
		expect(loaded.subagents?.enabled).toBe(false);
		expect(await store.load()).toBe(loaded);
		expect(readFileSync(paths.configPath, "utf8")).toBe(onDisk);
		expect(readFileSync(modelsPath, "utf8")).toBe("{invalid");
		writeFileSync(modelsPath, stale);
		const recovered = await store.mutate((current) => ({ ...current, subagents: { enabled: true } }));
		expect(recovered.subagents?.enabled).toBe(true);
		expect(readFileSync(modelsPath, "utf8")).not.toContain("old-secret");
	});

	it("leaves unreadable models untouched when subagents are off and unrelated settings change", async () => {
		saveConfig(paths.configPath, { ...config, subagents: { enabled: false } });
		writeFileSync(modelsPath, "{not-json");
		const store = createStore();
		expect((await store.load()).subagents?.enabled).toBe(false);
		const updated = await store.mutate((current) => ({ ...current, maxConcurrentSessions: 5 }));
		expect(updated.maxConcurrentSessions).toBe(5);
		expect(readFileSync(modelsPath, "utf8")).toBe("{not-json");
	});

	it("does not route subagents through a colliding user-owned provider", async () => {
		const manual = { baseUrl: "http://127.0.0.1:2", apiKey: "manual" };
		writeFileSync(modelsPath, JSON.stringify({ providers: { stub: manual } }));
		const loaded = await createStore().load();
		expect(loaded.subagents?.enabled).toBe(false);
		expect(JSON.parse(readFileSync(modelsPath, "utf8")).providers.stub).toEqual(manual);
		expect(JSON.parse(readFileSync(paths.configPath, "utf8")).subagents.enabled).toBe(true);
	});
});
