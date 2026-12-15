import { describe, expect, it } from "vitest";
import { createBashEnvSpawnHook, sanitizeSubprocessEnv } from "./subprocess-env.js";

describe("sanitizeSubprocessEnv", () => {
	it("always strips Layer A Inno/PI runtime boundary variables even in off mode", () => {
		const { env, removed } = sanitizeSubprocessEnv(
			{
				PATH: "/usr/bin",
				INNOAGENT_BASE_API_TOKEN: "secret-token",
				INNOAGENT_BASE_HOME: "/tmp/inno",
				INNOAGENT_BASE_CONFIG_DIR: "/tmp/inno/config",
				INNOAGENT_BASE_PORT: "3000",
				ELECTRON_RUN_AS_NODE: "1",
				PI_CODING_AGENT_DIR: "/tmp/inno/config",
				OPENAI_API_KEY: "sk-test",
			},
			{ mode: "off" },
		);
		expect(env.PATH).toBe("/usr/bin");
		expect(env.INNOAGENT_BASE_API_TOKEN).toBeUndefined();
		expect(env.INNOAGENT_BASE_HOME).toBeUndefined();
		expect(env.INNOAGENT_BASE_CONFIG_DIR).toBeUndefined();
		expect(env.INNOAGENT_BASE_PORT).toBeUndefined();
		expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
		expect(env.PI_CODING_AGENT_DIR).toBeUndefined();
		expect(env.OPENAI_API_KEY).toBe("sk-test");
		expect(removed).toContain("INNOAGENT_BASE_API_TOKEN");
	});

	it("scrubs parent provider/channel secrets while preserving user dev tokens in scrub mode", () => {
		const { env } = sanitizeSubprocessEnv(
			{
				PATH: "/usr/bin",
				ANTHROPIC_API_KEY: "sk-ant",
				OPENAI_API_KEY: "sk-open",
				FEISHU_APP_SECRET: "fs-sec",
				TAVILY_API_KEY: "tvly-1",
				GITHUB_TOKEN: "ghp_user",
				NPM_TOKEN: "npm_user",
			},
			{ mode: "scrub" },
		);
		expect(env.ANTHROPIC_API_KEY).toBeUndefined();
		expect(env.OPENAI_API_KEY).toBeUndefined();
		expect(env.FEISHU_APP_SECRET).toBeUndefined();
		expect(env.TAVILY_API_KEY).toBeUndefined();
		expect(env.GITHUB_TOKEN).toBe("ghp_user");
		expect(env.NPM_TOKEN).toBe("npm_user");
	});

	it("strips all credential-like variables in strict mode except protected/allowlisted vars", () => {
		const { env } = sanitizeSubprocessEnv(
			{
				PATH: "/usr/bin",
				GITHUB_TOKEN: "ghp_user",
				CUSTOM_SERVICE_SECRET: "s3cr3t",
				ALLOWED_TOKEN: "keep-me",
				INNOAGENT_BASE_API_TOKEN: "never-allowed",
			},
			{ mode: "strict", allowlist: ["ALLOWED_TOKEN", "INNOAGENT_BASE_API_TOKEN"] },
		);
		expect(env.PATH).toBe("/usr/bin");
		expect(env.GITHUB_TOKEN).toBeUndefined();
		expect(env.CUSTOM_SERVICE_SECRET).toBeUndefined();
		expect(env.ALLOWED_TOKEN).toBe("keep-me");
		// Layer A cannot be bypassed by allowlist.
		expect(env.INNOAGENT_BASE_API_TOKEN).toBeUndefined();
	});

	it("wraps PI bash spawnHook cleanly without mutating the caller object", () => {
		const hook = createBashEnvSpawnHook({ mode: "scrub" });
		const input = {
			command: "echo hi",
			cwd: "/workspace",
			env: { PATH: "/usr/bin", INNOAGENT_BASE_API_TOKEN: "tok", OPENAI_API_KEY: "sk" },
		};
		const output = hook(input);
		expect(output.env.INNOAGENT_BASE_API_TOKEN).toBeUndefined();
		expect(output.env.OPENAI_API_KEY).toBeUndefined();
		expect(output.env.PATH).toBe("/usr/bin");
		expect(input.env.INNOAGENT_BASE_API_TOKEN).toBe("tok");
	});
});
