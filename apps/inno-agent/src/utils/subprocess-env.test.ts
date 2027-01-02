import { describe, expect, it } from "vitest";
import { createBashEnvSpawnHook, sanitizeSubprocessEnv } from "./subprocess-env.js";

describe("sanitizeSubprocessEnv", () => {
	it("always strips Layer A Inno/PI runtime boundary variables even in off mode", () => {
		const { env, removed } = sanitizeSubprocessEnv(
			{
				PATH: "/usr/bin",
				INNO_API_TOKEN: "secret-token",
				INNO_DESKTOP_GRANT_SECRET: "desktop-grant-secret",
				INNO_HOME: "/tmp/inno",
				INNO_CONFIG_DIR: "/tmp/inno/config",
				INNO_PORT: "3000",
				ELECTRON_RUN_AS_NODE: "1",
				PI_CODING_AGENT_DIR: "/tmp/inno/config",
				PI_LITERATURE_REVIEW_HOME: "/tmp/inno/data/literature-review",
				PI_LITERATURE_REVIEW_PDF_FOLDERS: "/tmp/inno/workspace",
				PI_LITERATURE_REVIEW_MAILTO: "research@example.com",
				PI_LITERATURE_REVIEW_LLM_API: "openai",
				PI_LITERATURE_REVIEW_LLM_URL: "https://embed.example.com",
				PI_LITERATURE_REVIEW_EMBED_API: "openai",
				PI_LITERATURE_REVIEW_EMBED_URL: "https://embed.example.com",
				PI_LITERATURE_REVIEW_EMBED_MODEL: "embed-v1",
				OPENAI_API_KEY: "sk-test",
			},
			{ mode: "off" },
		);
		expect(env.PATH).toBe("/usr/bin");
		expect(env.INNO_API_TOKEN).toBeUndefined();
		expect(env.INNO_DESKTOP_GRANT_SECRET).toBeUndefined();
		expect(env.INNO_HOME).toBeUndefined();
		expect(env.INNO_CONFIG_DIR).toBeUndefined();
		expect(env.INNO_PORT).toBeUndefined();
		expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
		expect(env.PI_CODING_AGENT_DIR).toBeUndefined();
		expect(env.PI_LITERATURE_REVIEW_HOME).toBeUndefined();
		expect(env.PI_LITERATURE_REVIEW_PDF_FOLDERS).toBeUndefined();
		expect(env.PI_LITERATURE_REVIEW_MAILTO).toBeUndefined();
		expect(env.PI_LITERATURE_REVIEW_LLM_API).toBeUndefined();
		expect(env.PI_LITERATURE_REVIEW_LLM_URL).toBeUndefined();
		expect(env.PI_LITERATURE_REVIEW_EMBED_API).toBeUndefined();
		expect(env.PI_LITERATURE_REVIEW_EMBED_URL).toBeUndefined();
		expect(env.PI_LITERATURE_REVIEW_EMBED_MODEL).toBeUndefined();
		expect(env.OPENAI_API_KEY).toBe("sk-test");
		expect(removed).toContain("INNO_API_TOKEN");
	});

	it("strips XDG_CONFIG_HOME and APPDATA only when redirected to Inno configDir", () => {
		const redirected = sanitizeSubprocessEnv(
			{
				PATH: "/usr/bin",
				PI_CODING_AGENT_DIR: "/tmp/inno/config",
				XDG_CONFIG_HOME: "/tmp/inno/config",
				APPDATA: "/tmp/inno/config",
			},
			{ mode: "scrub" },
		);
		expect(redirected.env.XDG_CONFIG_HOME).toBeUndefined();
		expect(redirected.env.APPDATA).toBeUndefined();

		const normal = sanitizeSubprocessEnv(
			{
				PATH: "/usr/bin",
				PI_CODING_AGENT_DIR: "/tmp/inno/config",
				XDG_CONFIG_HOME: "/Users/alice/.config",
				APPDATA: "C:\\Users\\alice\\AppData\\Roaming",
			},
			{ mode: "scrub" },
		);
		expect(normal.env.XDG_CONFIG_HOME).toBe("/Users/alice/.config");
		expect(normal.env.APPDATA).toBe("C:\\Users\\alice\\AppData\\Roaming");
	});

	it("scrubs parent provider/channel secrets while preserving user dev tokens in scrub mode", () => {
		const { env } = sanitizeSubprocessEnv(
			{
				PATH: "/usr/bin",
				ANTHROPIC_API_KEY: "sk-ant",
				OPENAI_API_KEY: "sk-open",
				FEISHU_APP_SECRET: "fs-sec",
				TAVILY_API_KEY: "tvly-1",
				PI_LITERATURE_REVIEW_S2_API_KEY: "s2-secret",
				PI_LITERATURE_REVIEW_LLM_API_KEY: "lit-embed-secret",
				GITHUB_TOKEN: "ghp_user",
				NPM_TOKEN: "npm_user",
			},
			{ mode: "scrub" },
		);
		expect(env.ANTHROPIC_API_KEY).toBeUndefined();
		expect(env.OPENAI_API_KEY).toBeUndefined();
		expect(env.FEISHU_APP_SECRET).toBeUndefined();
		expect(env.TAVILY_API_KEY).toBeUndefined();
		expect(env.PI_LITERATURE_REVIEW_S2_API_KEY).toBeUndefined();
		expect(env.PI_LITERATURE_REVIEW_LLM_API_KEY).toBeUndefined();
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
				INNO_API_TOKEN: "never-allowed",
			},
			{ mode: "strict", allowlist: ["ALLOWED_TOKEN", "INNO_API_TOKEN"] },
		);
		expect(env.PATH).toBe("/usr/bin");
		expect(env.GITHUB_TOKEN).toBeUndefined();
		expect(env.CUSTOM_SERVICE_SECRET).toBeUndefined();
		expect(env.ALLOWED_TOKEN).toBe("keep-me");
		// Layer A cannot be bypassed by allowlist.
		expect(env.INNO_API_TOKEN).toBeUndefined();
	});

	it("wraps PI bash spawnHook cleanly without mutating the caller object", () => {
		const hook = createBashEnvSpawnHook({ mode: "scrub" });
		const input = {
			command: "echo hi",
			cwd: "/workspace",
			env: { PATH: "/usr/bin", INNO_API_TOKEN: "tok", OPENAI_API_KEY: "sk" },
		};
		const output = hook(input);
		expect(output.env.INNO_API_TOKEN).toBeUndefined();
		expect(output.env.OPENAI_API_KEY).toBeUndefined();
		expect(output.env.PATH).toBe("/usr/bin");
		expect(input.env.INNO_API_TOKEN).toBe("tok");
	});
});
