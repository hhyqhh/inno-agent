/**
 * Two-layer subprocess environment sanitizer (modeled on MiniMax-AI/minimax-code's
 * `packages/agent-core/src/bash-subprocess-env.ts`).
 *
 * Layer A — Inno/PI runtime boundary strip (ALWAYS on, no escape hatch):
 *   Removes parent runtime identity, local API auth tokens, profile/config/data
 *   directory overrides, and Electron Node-mode flags so a child command or PTY
 *   cannot impersonate the parent runtime, read `INNO_API_TOKEN`, or bind a
 *   nested CLI/worker to the parent's runtime state.
 *
 * Layer B — Provider & integration secret scrub (mode-gated):
 *   - `off`:    Layer A only.
 *   - `scrub`:  (default for agent `bash` tool) strips parent-only LLM provider
 *               and messaging channel credentials while keeping interactive dev
 *               CLI tokens (e.g. GH_TOKEN / GITHUB_TOKEN / NPM_TOKEN) usable.
 *   - `strict`: (used for interactive user PTY shells) strips any env var whose
 *               name matches common credential patterns, except protected OS vars
 *               and explicit allowlist entries.
 */

type SubprocessEnvSanitizeMode = "off" | "scrub" | "strict";

export interface SubprocessEnvPolicy {
	mode: SubprocessEnvSanitizeMode;
	/** Env var names exempt from `strict` pattern scrub. Never bypasses Layer A. */
	allowlist?: readonly string[];
}

export interface SanitizedSubprocessEnv {
	env: NodeJS.ProcessEnv;
	removed: string[];
}

/** Layer A: runtime boundary keys stripped unconditionally from every child env. */
const RUNTIME_BOUNDARY_ENV_KEYS: readonly string[] = [
	"INNO_API_TOKEN",
	"INNO_BRIDGE_TOKEN",
	"INNO_DESKTOP_GRANT_SECRET",
	"INNO_HOME",
	"INNO_CONFIG_DIR",
	"INNO_CONFIG_FILE",
	"INNO_DATA_DIR",
	"INNO_SKILLS_DIR",
	"INNO_WORKSPACE_DIR",
	"INNO_PORT",
	"INNO_HOST",
	"INNO_ALLOW_UNAUTHENTICATED_NON_LOOPBACK",
	"INNO_DESKTOP",
	"INNO_EAGER_BOOT",
	"INNO_MAX_WORKERS",
	"INNO_WARM_WORKERS",
	"INNO_BUNDLED_TOOLS_DIR",
	"INNO_LIBREOFFICE_PATH",
	"INNO_CONTENT_HUB_TOKEN",
	"INNO_OCR_API_KEY",
	"ELECTRON_RUN_AS_NODE",
	"PI_CODING_AGENT_DIR",
	"PI_CODING_AGENT_SESSION_DIR",
	"PI_LITERATURE_REVIEW_HOME",
	"PI_LITERATURE_REVIEW_PDF_FOLDERS",
	"PI_LITERATURE_REVIEW_MAILTO",
	"PI_LITERATURE_REVIEW_LLM_API",
	"PI_LITERATURE_REVIEW_LLM_URL",
	"PI_LITERATURE_REVIEW_EMBED_API",
	"PI_LITERATURE_REVIEW_EMBED_URL",
	"PI_LITERATURE_REVIEW_EMBED_MODEL",
];

/** Layer B (`scrub`): parent-only LLM provider & integration secrets. */
const SCRUB_SECRET_KEYS: readonly string[] = [
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_AUTH_TOKEN",
	"OPENAI_API_KEY",
	"OPENAI_ADMIN_KEY",
	"AZURE_OPENAI_API_KEY",
	"GEMINI_API_KEY",
	"GOOGLE_API_KEY",
	"GOOGLE_GENERATIVE_AI_API_KEY",
	"DEEPSEEK_API_KEY",
	"OPENROUTER_API_KEY",
	"MISTRAL_API_KEY",
	"XAI_API_KEY",
	"GROQ_API_KEY",
	"TOGETHER_API_KEY",
	"COHERE_API_KEY",
	"DASHSCOPE_API_KEY",
	"ZHIPU_API_KEY",
	"MINIMAX_API_KEY",
	"MOONSHOT_API_KEY",
	"TAVILY_API_KEY",
	"PERPLEXITY_API_KEY",
	"EXA_API_KEY",
	"PI_LITERATURE_REVIEW_S2_API_KEY",
	"PI_LITERATURE_REVIEW_LLM_API_KEY",
	"FEISHU_APP_SECRET",
	"FEISHU_ENCRYPT_KEY",
	"FEISHU_VERIFICATION_TOKEN",
	"LARK_APP_SECRET",
	"WECHAT_BOT_TOKEN",
	"WECHAT_APP_SECRET",
];

const BOUNDARY_KEYS_UPPER = new Set(RUNTIME_BOUNDARY_ENV_KEYS.map((k) => k.toUpperCase()));
const SCRUB_KEYS_UPPER = new Set(
	SCRUB_SECRET_KEYS.flatMap((k) => [k.toUpperCase(), `INPUT_${k.toUpperCase()}`]),
);

const STRICT_SECRET_RE = /(?:API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|CREDENTIAL)/i;

const PROTECTED_SYSTEM_VARS = new Set([
	"PATH",
	"HOME",
	"USER",
	"LOGNAME",
	"SHELL",
	"TERM",
	"LANG",
	"LC_ALL",
	"LC_CTYPE",
	"TMPDIR",
	"TMP",
	"TEMP",
	"USERPROFILE",
	"SYSTEMROOT",
	"COMSPEC",
	"PATHEXT",
	"WINDIR",
	"COLORTERM",
	"NO_COLOR",
	"FORCE_COLOR",
]);

export function sanitizeSubprocessEnv(
	base: NodeJS.ProcessEnv,
	policy: SubprocessEnvPolicy = { mode: "scrub" },
): SanitizedSubprocessEnv {
	const out: NodeJS.ProcessEnv = { ...base };
	const removed: string[] = [];
	const allowUpper = new Set((policy.allowlist ?? []).map((name) => name.toUpperCase()));
	// Capture Inno's config directory before Layer A strips PI_CODING_AGENT_DIR /
	// INNO_CONFIG_DIR so we also strip XDG_CONFIG_HOME / APPDATA when an
	// integration (e.g. pi-literature-review) redirected them to configDir.
	const innoConfigDirs = new Set(
		[base.PI_CODING_AGENT_DIR, base.INNO_CONFIG_DIR]
			.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
			.map((v) => v.trim()),
	);

	for (const key of Object.keys(out)) {
		const upper = key.toUpperCase();
		// Layer A: unconditionally strip Inno/PI runtime boundary variables.
		if (BOUNDARY_KEYS_UPPER.has(upper)) {
			delete out[key];
			removed.push(key);
			continue;
		}
		if (
			(upper === "XDG_CONFIG_HOME" || upper === "APPDATA")
			&& typeof out[key] === "string"
			&& innoConfigDirs.has(out[key]!.trim())
		) {
			delete out[key];
			removed.push(key);
			continue;
		}
		if (policy.mode === "off") continue;
		if (policy.mode === "scrub") {
			if (SCRUB_KEYS_UPPER.has(upper)) {
				delete out[key];
				removed.push(key);
			}
			continue;
		}
		// Layer B (`strict`): pattern-based scrub with protected system vars & allowlist.
		if (PROTECTED_SYSTEM_VARS.has(upper) || allowUpper.has(upper)) continue;
		if (STRICT_SECRET_RE.test(key)) {
			delete out[key];
			removed.push(key);
		}
	}

	removed.sort();
	return { env: out, removed };
}

export interface BashSpawnContextLike {
	command: string;
	cwd: string;
	env: NodeJS.ProcessEnv;
}

/**
 * Factory for PI SDK `createBashTool(cwd, { spawnHook })` that applies
 * two-layer env sanitization before every agent bash child process spawn.
 */
export function createBashEnvSpawnHook(
	policy: SubprocessEnvPolicy = { mode: "scrub" },
	onSanitized?: (removed: string[]) => void,
): <T extends BashSpawnContextLike>(ctx: T) => T {
	return (ctx) => {
		const { env, removed } = sanitizeSubprocessEnv(ctx.env, policy);
		if (removed.length > 0) onSanitized?.(removed);
		return { ...ctx, env };
	};
}
