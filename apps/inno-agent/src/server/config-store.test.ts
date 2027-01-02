import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH, writePermissionPolicyConfigAsync } from "../agent/permission-system-config.js";
import { saveConfig, type InnoConfig } from "../config.js";
import { createFileConfigStore, createMemoryConfigStore } from "./config-store.js";

describe("ConfigStore", () => {
	let dir: string;
	let configPath: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-config-store-"));
		configPath = join(dir, "config.json");
		saveConfig(configPath, {
			defaultProvider: "default",
			defaultModel: "m1",
			providers: {},
			ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false },
		} as InnoConfig);
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("serializes concurrent async mutations without losing updates", async () => {
		const synced: InnoConfig[] = [];
		const store = createFileConfigStore(configPath, { onSync: (cfg) => synced.push(cfg) });
		await store.load();

		const p1 = store.mutate(async (current) => {
			await new Promise((resolve) => setTimeout(resolve, 25));
			return { ...current, ui: { ...current.ui!, theme: "dark" } };
		});
		const p2 = store.mutate((current) => ({
			...current,
			ui: { ...current.ui!, closeBehavior: "hide" },
		}));

		await Promise.all([p1, p2]);
		expect(store.get().ui?.theme).toBe("dark");
		expect(store.get().ui?.closeBehavior).toBe("hide");
		expect(synced).toHaveLength(2);
	});

	it("refreshes external changes asynchronously and keeps get() a snapshot read", async () => {
		const onSync = vi.fn();
		const store = createFileConfigStore(configPath, { onSync });
		expect((await store.load()).ui?.closeBehavior).toBe("ask");

		// Simulate an external editor replacing config.json
		const next = { ...store.get(), ui: { ...store.get().ui!, closeBehavior: "quit" as const, theme: "dark" } };
		writeFileSync(configPath, `${JSON.stringify(next, null, 2)}\n`, "utf-8");

		expect(store.get().ui?.closeBehavior).toBe("ask");
		await Promise.all([store.load(), store.load()]);
		expect(store.get().ui?.closeBehavior).toBe("quit");
		expect(onSync).toHaveBeenCalledOnce();
	});

	it("does not publish a config whose staged dependency failed", async () => {
		const onSync = vi.fn();
		const store = createFileConfigStore(configPath, { onSync });
		const initial = await store.load();
		await expect(store.mutate((c) => ({ ...c, defaultModel: "bad" }), async () => {
			throw new Error("policy not saved");
		})).rejects.toThrow("policy not saved");
		expect(store.get()).toBe(initial);
		expect((await createFileConfigStore(configPath).load()).defaultModel).toBe(initial.defaultModel);
		expect(onSync).not.toHaveBeenCalled();
	});

	it("checks the original disk values before an in-place mutation can commit", async () => {
		const beforeCommit = vi.fn(async (next: InnoConfig, previous: InnoConfig) => {
			expect(next.ui?.theme).toBe("dark");
			expect(previous.ui?.theme).toBe("light");
			throw new Error("could not revoke prior settings");
		});
		const store = createFileConfigStore(configPath, { beforeCommit });
		await store.load();
		const prior = readFileSync(configPath, "utf8");
		await expect(store.mutate((config) => {
			config.ui!.theme = "dark";
		})).rejects.toThrow("could not revoke prior settings");
		expect(beforeCommit).toHaveBeenCalledOnce();
		expect(store.get().ui?.theme).toBe("light");
		expect(readFileSync(configPath, "utf8")).toBe(prior);
	});

	it("restores the exact prior policy when the primary config cannot be committed", async () => {
		const store = createFileConfigStore(configPath);
		const initial = await store.load();
		const policyPath = join(dir, PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH);
		await writePermissionPolicyConfigAsync(dir, "auto");
		const custom = readFileSync(policyPath, "utf8") + "\n";
		writeFileSync(policyPath, custom);
		const before = readFileSync(configPath, "utf8");
		// Simulate a failure after policy staging, when serializing the primary config.
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		await expect(store.mutate(
			(current) => ({ ...current, plugins: { ...current.plugins, circular } }),
			() => writePermissionPolicyConfigAsync(dir, "default"),
		)).rejects.toThrow();
		expect(readFileSync(policyPath, "utf8")).toBe(custom);
		expect(readFileSync(configPath, "utf8")).toBe(before);
		expect(store.get()).toBe(initial);
	});

	it("keeps the mutation chain healthy after a rejected updater", async () => {
		const store = createMemoryConfigStore({
			providers: {},
			ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false },
		} as InnoConfig);

		await expect(
			store.mutate(() => {
				throw new Error("validation failed");
			}),
		).rejects.toThrow("validation failed");

		const updated = await store.mutate((current) => ({ ...current, ui: { ...current.ui!, theme: "dark" } }));
		expect(updated.ui?.theme).toBe("dark");
		expect(store.get().ui?.theme).toBe("dark");
	});
});
