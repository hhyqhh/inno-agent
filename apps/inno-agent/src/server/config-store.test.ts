import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
		store.load();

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

	it("reloads externally modified config.json on get() and notifies onSync", () => {
		const onSync = vi.fn();
		const store = createFileConfigStore(configPath, { onSync });
		expect(store.load().ui?.closeBehavior).toBe("ask");

		// Simulate external process (e.g. Electron close-behavior fallback) rewriting config.json
		const next = { ...store.get(), ui: { ...store.get().ui!, closeBehavior: "quit" as const, theme: "dark" } };
		writeFileSync(configPath, `${JSON.stringify(next, null, 2)}\n`, "utf-8");

		expect(store.get().ui?.closeBehavior).toBe("quit");
		expect(onSync).toHaveBeenCalledOnce();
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
