import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { InnoConfig } from "../config.js";
import { resolveRuntimePaths } from "../runtime.js";
import { PiSessionRuntime } from "./pi-session-runtime.js";

describe("PiSessionRuntime standalone mode (worker-pool Master without initSession)", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("supports skills, slash commands, session creation, switch no-op, and provider refresh without AgentSession", async () => {
		const root = await mkdtemp(join(tmpdir(), "inno-standalone-rt-"));
		tempDirs.push(root);
		const paths = resolveRuntimePaths({
			home: root,
			configDir: join(root, "config"),
			dataDir: join(root, "data"),
			skillsDir: join(root, "skills"),
			workspaceDir: join(root, "workspace"),
		});
		await mkdir(join(paths.skillsDir, "active-skill"), { recursive: true });
		await mkdir(join(paths.skillsDir, "disabled-skill"), { recursive: true });
		await writeFile(
			join(paths.skillsDir, "active-skill", "SKILL.md"),
			"---\nname: active-skill\ndescription: Active study helper\n---\nBody\n",
			"utf-8",
		);
		await writeFile(
			join(paths.skillsDir, "disabled-skill", "SKILL.md"),
			"---\nname: disabled-skill\ndescription: Ignored helper\n---\nBody\n",
			"utf-8",
		);
		await writeFile(join(paths.skillsDir, ".ignore"), "disabled-skill/\n", "utf-8");

		const config: InnoConfig = {
			defaultProvider: "demo",
			defaultModel: "demo-1",
			providers: {
				demo: {
					baseUrl: "https://example.invalid/v1",
					apiKey: "test-key",
					models: [{
						id: "demo-1",
						name: "Demo 1",
						reasoning: false,
						input: ["text"],
						contextWindow: 128_000,
						maxTokens: 4_096,
					}],
				},
			},
		};

		const runtime = new PiSessionRuntime();
		await runtime.initStandalone(config, paths);

		// Master never initialized an AgentSession.
		expect(runtime.getSessionIfInitialized()).toBeNull();
		expect(runtime.getCurrentSessionId()).toBe("");

		// Skills are discovered via loadSkillsFromDir and honor `.ignore`.
		const loadedSkills = runtime.getLoadedSkills();
		expect(loadedSkills.skills.map((s) => s.name)).toEqual(["active-skill"]);

		// Slash commands include Inno's web-safe commands plus `skill:<name>`.
		const commands = runtime.listSlashCommands();
		expect(commands.some((c) => c.name === "recall" && c.webSafe === true)).toBe(true);
		expect(commands.some((c) => c.name === "compact-now" && c.webSafe === true)).toBe(true);
		expect(commands.some((c) => c.name === "skill:active-skill" && c.source === "skill")).toBe(true);
		expect(commands.some((c) => c.name === "skill:disabled-skill")).toBe(false);

		// Creating and switching sessions works without a singleton AgentSession.
		const sessionId = await runtime.createNewSession();
		expect(sessionId.endsWith(".jsonl")).toBe(true);
		const sessionPath = join(paths.sessionDir, sessionId);
		expect(existsSync(sessionPath)).toBe(true);
		await expect(runtime.switchSessionFile(sessionPath)).resolves.toBeUndefined();

		// Provider refresh and skill reload work in standalone mode.
		await runtime.refreshConfiguredProviders({
			...config,
			providers: {
				...config.providers,
				second: {
					baseUrl: "https://second.invalid/v1",
					apiKey: "k2",
					models: [{
						id: "second-1",
						name: "Second 1",
						reasoning: false,
						input: ["text"],
						contextWindow: 128_000,
						maxTokens: 4_096,
					}],
				},
			},
		});
		expect(runtime.getAvailableModels().some((m) => m.provider === "second" && m.id === "second-1")).toBe(true);

		// Removing `.ignore` and calling reloadResources() updates standalone skills.
		await writeFile(join(paths.skillsDir, ".ignore"), "", "utf-8");
		await runtime.reloadResources();
		expect(runtime.getLoadedSkills().skills.map((s) => s.name).sort()).toEqual([
			"active-skill",
			"disabled-skill",
		]);
	});
});
