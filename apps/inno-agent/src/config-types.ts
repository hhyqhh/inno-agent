import type { ModelThinkingLevel } from "@earendil-works/pi-ai";

type InnoProviderApi = "openai-completions" | "openai-responses" | "anthropic-messages" | string;
type InnoModelInput = "text" | "image";

export interface InnoModelConfig {
	id: string;
	name: string;
	reasoning: boolean;
	/** Optional manual effort preference; omit to preserve existing defaults. */
	thinkingLevel?: ModelThinkingLevel;
	/** Level conversation turns use; falls back to `thinkingLevel` when unset. */
	chatThinkingLevel?: ModelThinkingLevel;
	input: InnoModelInput[];
	contextWindow: number;
	maxTokens: number;
}

export interface InnoProviderConfig {
	baseUrl: string;
	apiKey: string;
	api?: InnoProviderApi;
	headers?: Record<string, string>;
	authHeader?: boolean;
	bypassProxy?: boolean;
	models: InnoModelConfig[];
}

export interface InnoSubagentsConfig {
	enabled: boolean;
}

export interface InnoMemoryConfig {
	/**
	 * When true (default), the L1 learner profile is active: the per-turn
	 * context pack (profile + recent events) is injected into the system prompt
	 * and the learner tools record/update the profile. When false, the profile
	 * is neither read into the prompt nor written by tools.
	 */
	l1Enabled: boolean;
	/**
	 * When true (default), L2 Wiki memory is active: the `l2_archive` /
	 * `l2_query` tools can write and read the knowledge base. When false, those
	 * tools become no-ops that report L2 is disabled.
	 */
	l2Enabled: boolean;
	/**
	 * When true (default), L3 cross-conversation recall is active: past sessions
	 * are searched via sqlite and relevant snippets are auto-injected / the
	 * `l3_recall` tool is exposed. When false, replies use only the current
	 * workspace contents and the current session context.
	 */
	l3Enabled: boolean;
}

/**
 * Smart Input (便捷输入). Global, enabled by default. When enabled, the web
 * composer recognizes literal keywords (e.g. "pdf", "word") in the typed text
 * and converts them into file-binding bubbles; files bound to a bubble are
 * sent to the agent as structured attachments instead of relying on the model
 * to guess which file a demonstrative ("这份") refers to.
 *
 * A rule matches by literal keyword only (no regex/segments). Each rule can
 * either map one keyword to a set of allowed file extensions, or accept all
 * file formats with an optional exclusion list. Users manage rules in
 * Settings → General (add / rename / edit extensions / toggle / delete); built-in
 * rules are always retained and can only be toggled off.
 */
export interface InnoSmartInputRule {
	id: string;
	/** Built-in rule ids are recognized during config migration. */
	isPreset: boolean;
	keyword: string;
	/** Allowed extensions when `allExtensions` is false. */
	extensions: string[];
	/** Accept every file format before applying `excludeExtensions`. */
	allExtensions: boolean;
	/** Extensions rejected after the allow-list/all-formats check. */
	excludeExtensions: string[];
	enabled: boolean;
}

export interface InnoSmartInputConfig {
	enabled: boolean;
	allowDrag: boolean;
	allowRightClick: boolean;
	/** Convert Agent slash commands and skill keywords into inline bubbles. */
	allowAgentCommands: boolean;
	/** Convert MCP / 连接器 keywords and menu picks into inline bubbles. */
	allowMcpKeywords: boolean;
	rules: InnoSmartInputRule[];
}

/**
 * Prompt Assist (输入辅助): next-input prediction (Claude Code style empty-box
 * ghost text) and one-click prompt optimization in the composer toolbar.
 * Both default ON; only an explicit `false` opts out.
 */
export interface InnoPromptAssistConfig {
	/** Predict the user's likely next message as empty-box ghost text. Default true. */
	predictEnabled: boolean;
	/** Explicit model for prediction; unset falls back to modelRouting.fastSide -> active chat model. */
	predictModel?: ModelRouteRef;
	/** Explicit thinking level for prediction; unset uses the target model's lowest supported level. */
	predictThinkingLevel?: ModelThinkingLevel;
	/** Show the prompt-optimization button in the composer toolbar. Default true. */
	optimizeEnabled: boolean;
	/** Explicit model for prompt optimization; unset falls back to the active chat model. */
	optimizeModel?: ModelRouteRef;
	/** Explicit thinking level for optimization; unset follows the target model's default chat level. */
	optimizeThinkingLevel?: ModelThinkingLevel;
}

/** Default keyword rules — common document nouns mapped to real extensions. */
export const DEFAULT_SMART_INPUT_RULES: InnoSmartInputRule[] = [
	{ id: "smart-rule-pdf", isPreset: true, keyword: "pdf", extensions: [".pdf"], allExtensions: false, excludeExtensions: [], enabled: true },
	{ id: "smart-rule-word", isPreset: true, keyword: "word", extensions: [".doc", ".docx"], allExtensions: false, excludeExtensions: [], enabled: true },
	{ id: "smart-rule-excel", isPreset: true, keyword: "excel", extensions: [".xls", ".xlsx"], allExtensions: false, excludeExtensions: [], enabled: true },
	{ id: "smart-rule-ppt", isPreset: true, keyword: "ppt", extensions: [".ppt", ".pptx"], allExtensions: false, excludeExtensions: [], enabled: true },
	{
		id: "smart-rule-image",
		isPreset: true,
		keyword: "图片",
		extensions: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tiff"],
		allExtensions: false,
		excludeExtensions: [],
		enabled: true,
	},
	{
		// Generic "文件" rule: accepts every format by default but ships
		// disabled — users opt in from the settings panel.
		id: "smart-rule-file",
		isPreset: true,
		keyword: "文件",
		extensions: [],
		allExtensions: true,
		excludeExtensions: [],
		enabled: false,
	},
];

/**
 * MCP (Model Context Protocol) support via the pi-mcp-adapter extension.
 * Master switch (default OFF, opt-in). Server definitions live in the standard
 * MCP config file `<configDir>/mcp-adapter.json` (managed through the web UI or
 * edited by hand); the adapter also merges the usual shared locations (`.mcp.json` in
 * the workspace, `~/.config/mcp/mcp.json`, …). Changing `enabled` takes effect
 * on the next process start because the extension set is fixed at boot.
 */
export interface InnoMcpConfig {
	enabled: boolean;
}

/**
 * Scheduler defaults. `timezone` is the fallback IANA timezone for scheduled
 * jobs that don't pin their own — previously hardcoded to Asia/Shanghai in
 * several spots; now configurable for users in other regions.
 */
export interface InnoSchedulerConfig {
	timezone: string;
}

/** What should happen when the desktop window's close button is clicked. */
export type InnoCloseBehavior = "ask" | "hide" | "quit";

/**
 * Permission policy template selected via the settings UI. "default" asks on
 * bash commands outside the read-only allowlist and computer-use side effects;
 * "auto" auto-approves all bash; "yolo" auto-approves every ask surface (both
 * in the generated policy rules and in the `inno-web` authorizer chain link).
 * All three keep the hard-deny floor (destructive commands, credential paths),
 * which the plugin enforces before any authorizer runs.
 */
export type PermissionPolicyMode = "default" | "auto" | "yolo";

export interface InnoHomeShortcutCard {
	key: string;
	size: "standard" | "wide";
}

export interface InnoRecentWorkspaceFile {
	workspaceId: string | null;
	path: string;
	name: string;
	openedAt: number;
}

export interface InnoSidebarState {
	collapsedGroups?: string[];
	collapsedSections?: { pinned: boolean; projects: boolean; recent: boolean };
}

type InnoNarrowWindowPanelMode = "expand" | "direct";
type InnoUiScale = "comfortable" | "compact";
type InnoReduceMotion = "system" | "on" | "off";
type InnoTaskProcessDisplay = "summary" | "expanded" | "collapsed";
type InnoInteractionBehavior = "queue" | "steer";
type InnoSendKeyBehavior = "enter" | "mod-enter";
export type MaxConcurrentSessions = 1 | 3 | 5 | "unlimited";
export const DEFAULT_MAX_CONCURRENT_SESSIONS: MaxConcurrentSessions = 3;

export interface InnoUiConfig {
	theme: string;
	closeBehavior: InnoCloseBehavior;
	/** Allow $...$ inline math. Disabled by default so currency stays plain text. */
	mathSingleDollar: boolean;
	/** Desktop narrow-window panel policy: auto-expand window ("expand", default) or open directly ("direct"). */
	narrowWindowPanelMode?: InnoNarrowWindowPanelMode;
	/** Desktop main-window bounds restore toggle: remember size, position, and maximized state (default true). */
	rememberWindowBounds?: boolean;
	/** UI typography scale: lifted comfortable scale ("comfortable", default) or compact existing scale ("compact"). */
	uiScale?: InnoUiScale;
	/** Motion preference: follow OS ("system", default), force reduced motion ("on"), or prefer full motion ("off"). */
	reduceMotion?: InnoReduceMotion;
	/** Task process timeline display: auto-collapse after completion ("summary", default), keep expanded ("expanded"), or stay collapsed until clicked ("collapsed"). */
	taskProcessDisplay?: InnoTaskProcessDisplay;
	/** Mid-turn composer submission behavior: queue follow-up ("queue", default) or inject steering ("steer"). */
	interactionBehavior?: InnoInteractionBehavior;
	/** Composer send shortcut: Enter sends ("enter", default) or Cmd/Ctrl+Enter sends ("mod-enter"). */
	sendKeyBehavior?: InnoSendKeyBehavior;
	/** Developer toggle: skip automatic and manual remote update checks. */
	skipUpdateCheck?: boolean;
	homeShortcuts?: InnoHomeShortcutCard[];
	/** Per-workspace pinned home quick-skill names (max 4; key is workspaceId or "__temp__"). Missing key uses recommendations; empty array hides pills. */
	homeQuickSkills?: Record<string, string[]>;
	recentFiles?: InnoRecentWorkspaceFile[];
	sidebarState?: InnoSidebarState;
	/** Ordered `"providerId:modelId"` keys for cross-provider model ordering in settings and pickers. */
	modelOrder?: string[];
	/** Ordered provider IDs for the providers list in model settings. */
	providerOrder?: string[];
}

/**
 * Content Hub. The single source for remotely-fetched, ready-to-use content:
 * the global skill library and the Simple Mode preset workspaces. Both used to
 * be either hardcoded (skill library → a fixed GitHub repo) or bundled with the
 * app (presets → `<codeDir>/presets/`). Centralizing them here lets a single
 * config block point the whole hub at a different source — including a private
 * self-hosted bundle service — without touching code.
 *
 * Two transport types:
 *   - "github": a public/private GitHub repo. `owner`/`repo`/`ref` locate it;
 *     `skillsPath`/`presetsPath` are the top-level directories within it.
 *     `token` raises the API rate limit / unlocks private repos.
 *   - "bundle": a self-hosted service exposing `GET {baseUrl}/index.json` and
 *     `GET {baseUrl}/{presets|skills}/{id}.tar.gz`. `token` (if set) is sent as
 *     a Bearer credential. Avoids GitHub rate limits for private deployments.
 */
export interface InnoContentHubConfig {
	type: "github" | "bundle";
	/** GitHub repo owner (type: "github"). */
	owner: string;
	/** GitHub repo name (type: "github"). */
	repo: string;
	/** GitHub branch / tag / sha (type: "github"). */
	ref: string;
	/** Top-level directory holding the skill library. */
	skillsPath: string;
	/** Top-level directory holding the preset workspaces. */
	presetsPath: string;
	/** Base URL of the self-hosted bundle service (type: "bundle"). */
	baseUrl: string;
	/** Auth token: GitHub PAT (type "github") or Bearer credential (type "bundle"). */
	token: string;
}

/** Built-in defaults — the public hub the app shipped with. */
export const DEFAULT_CONTENT_HUB: InnoContentHubConfig = {
	type: "github",
	owner: "Chloris-Blaxk",
	repo: "inno-agent-hub",
	ref: "main",
	skillsPath: "skill-library",
	presetsPath: "workspace-templates",
	baseUrl: "",
	token: "",
};

export interface PersonalChannelConfig {
	enabled: boolean;
	personalOnly?: boolean;
	allowedUserIds?: string[];
}

export interface PersonalBridgeChannelConfig extends PersonalChannelConfig {
	mode: "bridge";
	sidecarBaseUrl: string;
}

export interface PersonalILinkChannelConfig extends PersonalChannelConfig {
	mode?: "ilink";
}

/** Remote model settings for the optional pi-literature-review integration. */
export interface InnoLiteratureReviewConfig {
	/** Configured provider/model used for paper Q&A and synthesis. Empty means the active Pi model. */
	chatProvider?: string;
	chatModel?: string;
	/** OpenAI-compatible embeddings endpoint. No Ollama fallback is configured by Inno. */
	embedding?: {
		baseUrl?: string;
		apiKey?: string;
		model?: string;
	};
	/** Optional Semantic Scholar key; without it that search source is skipped. */
	semanticScholarApiKey?: string;
	/** Contact email used by Unpaywall/OpenAlex polite pools for open-access lookup. */
	mailto?: string;
}

export interface ModelRouteRef {
	provider: string;
	model: string;
}

/**
 * Asymmetric model routing (inspired by minimax-code): optionally direct
 * low-latency / background roles to cheaper Flash models while keeping the
 * primary reasoning model on `defaultProvider` / `defaultModel`.
 */
export interface InnoModelRoutingConfig {
	/** Model for stateless side completions: auto-titles, `/btw` default, learner drafts. */
	fastSide?: ModelRouteRef;
	/** Model for background context compaction summaries. */
	compaction?: ModelRouteRef;
	/** Model for L1/L2 memory extraction and wiki maintenance. */
	memory?: ModelRouteRef;
}

export interface InnoConfig {
	defaultProvider: string;
	defaultModel: string;
	providers: Record<string, InnoProviderConfig>;
	/** Optional role-based model routing; unset roles fall back to defaultProvider/defaultModel. */
	modelRouting?: InnoModelRoutingConfig;
	server?: {
		port: number;
		host?: string;
	};
	feishu?: {
		appId: string;
		appSecret: string;
	};
	channels?: {
		feishu?: PersonalChannelConfig;
		qq?: PersonalBridgeChannelConfig;
		wechat?: PersonalBridgeChannelConfig | PersonalILinkChannelConfig;
		wecom?: { enabled: boolean };
	};
	bridge?: {
		token: string;
	};
	github?: {
		/** Personal access token to raise GitHub API rate limits for the skill library. */
		token: string;
	};
	/** Remote source for the skill library + preset workspaces. */
	contentHub?: InnoContentHubConfig;
	subagents?: InnoSubagentsConfig;
	memory?: InnoMemoryConfig;
	smartInput?: InnoSmartInputConfig;
	promptAssist?: InnoPromptAssistConfig;
	mcp?: InnoMcpConfig;
	ui?: InnoUiConfig;
	/** Max concurrent chat sessions in worker-pool mode (1, 3, 5, or "unlimited"; default 3). */
	maxConcurrentSessions?: MaxConcurrentSessions;
	scheduler?: InnoSchedulerConfig;
	/**
	 * Optional OCR API config (Baidu PaddleOCR-VL). When the configured model
	 * cannot recognize images, the agent calls the `ocr_image` tool which uses
	 * these credentials to submit an async OCR job and poll for the markdown
	 * result. Unconfigured → the tool returns a "not configured" hint.
	 */
	ocrApi?: {
		token: string;
		model?: string;
		baseUrl?: string;
	};
	/**
	 * Optional Tavily config. The `web_search` tool uses this API key for
	 * internet search. Unconfigured → the tool returns a "not configured" hint.
	 */
	tavily?: {
		apiKey: string;
	};
	/** Literature search, open-access PDFs, and grounded paper Q&A. */
	literatureReview?: InnoLiteratureReviewConfig;
	/**
	 * Third-party PI extensions bundled with inno-agent. All default to
	 * enabled; set `enabled: false` to opt out without uninstalling.
	 */
	plugins?: {
		todo?: { enabled?: boolean };
		webAccess?: { enabled?: boolean };
		permissionSystem?: { enabled?: boolean; mode?: PermissionPolicyMode };
		computerUse?: { enabled?: boolean };
		codemode?: { enabled?: boolean; readOnly?: boolean };
		officeEngine?: { enabled?: boolean; path?: string };
		wordEditor?: { enabled?: boolean };
		xlsxEditor?: { enabled?: boolean };
		pptxEditor?: { enabled?: boolean };
		smartCompact?: { enabled?: boolean };
		literatureReview?: { enabled?: boolean };
		/**
		 * Generative UI (render_openui submissions and legacy OpenUI fences).
		 * Only active in explicitly opted-in Web sessions. Component groups under
		 * `capabilities` stay off individually until opted in.
		 */
		generativeUi?: {
			enabled?: boolean;
			capabilities?: {
				/** Sandboxed HTML/canvas iframe widget (`HtmlView`). Default off. */
				htmlView?: boolean;
				/** External media embeds (`Image`, `YouTube`). Default off. */
				externalMedia?: boolean;
				/** Interactive `Form` with `@ToAssistant` submission handling. Default off. */
				forms?: boolean;
			};
		};
	};
}

export interface LegacyInnoConfig extends Partial<InnoConfig> {
	openai?: InnoProviderConfig;
}
