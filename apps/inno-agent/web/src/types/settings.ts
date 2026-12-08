export type InnoThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface InnoModelInfo {
	id: string;
	name: string;
	provider: string;
	reasoning: boolean;
	thinkingLevel?: InnoThinkingLevel;
	input: Array<"text" | "image">;
	contextWindow: number;
	maxTokens: number;
	baseUrl?: string;
}

export interface InnoProviderModel {
	id: string;
	name: string;
	reasoning: boolean;
	thinkingLevel?: InnoThinkingLevel;
	input: Array<"text" | "image">;
	contextWindow: number;
	maxTokens: number;
}

export interface InnoProviderSettings {
	baseUrl: string;
	apiKey: string; // masked
	api?: string;
	headers?: Record<string, string>;
	authHeader?: boolean;
	bypassProxy?: boolean;
	models: InnoProviderModel[];
}

export interface UpsertProviderRequest {
	providerId: string;
	baseUrl: string;
	apiKey: string;
	api: string;
	headers?: Record<string, string>;
	authHeader?: boolean;
	bypassProxy?: boolean;
	models: InnoProviderModel[];
	makeDefault?: boolean;
	preserveApiKey?: boolean;
}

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

export interface ChannelsSettingsPayload {
	feishu?: {
		appId: string;
		appSecret?: string;
	};
	channels?: {
		feishu?: PersonalChannelConfig & { domain?: "feishu" | "lark" };
		qq?: PersonalBridgeChannelConfig;
		wechat?: PersonalILinkChannelConfig | PersonalBridgeChannelConfig;
	};
	bridge?: {
		token: string;
	};
}

export type WindowCloseBehavior = "ask" | "hide" | "quit";

export type SmartCompactPreset = "150k" | "300k" | "500k";

export interface SmartCompactSettings {
	enabled: boolean;
	preset: SmartCompactPreset | "custom";
	runtimeSupported: boolean;
	settingsError: boolean;
}

export interface SmartCompactSettingsPatch {
	enabled?: boolean;
	preset?: SmartCompactPreset;
}

export interface LiteratureReviewSettings {
	enabled: boolean;
	runtimeSupported: boolean;
	chatProvider: string;
	chatModel: string;
	embedding: {
		baseUrl: string;
		model: string;
		apiKey: string; // masked
		configured: boolean;
	};
	semanticScholarApiKey: string; // masked
	mailto: string;
}

export interface LiteratureReviewSettingsPatch {
	enabled?: boolean;
	chatProvider?: string;
	chatModel?: string;
	embedding?: {
		baseUrl?: string;
		model?: string;
		apiKey?: string;
	};
	semanticScholarApiKey?: string;
	mailto?: string;
}

export interface LiteratureReviewProbeResult {
	chat: { ok: boolean; message: string };
	embedding: { ok: boolean; message: string; dimensions?: number };
}

export interface InnoSettings {
	defaultProvider: string;
	defaultModel: string;
	configuredModels?: InnoModelInfo[];
	availableModels?: InnoModelInfo[];
	providers: Record<string, InnoProviderSettings>;
	server?: { port: number };
	feishu?: { appId: string; appSecret: string }; // appSecret masked
	channels?: {
		feishu?: PersonalChannelConfig & { domain?: "feishu" | "lark" };
		qq?: PersonalBridgeChannelConfig;
		wechat?: PersonalILinkChannelConfig | PersonalBridgeChannelConfig;
		wecom?: { enabled: boolean };
	};
	bridge?: { token: string }; // masked
	github?: { token: string }; // masked
	ocrApi?: {
		token: string; // masked
		model?: string;
		baseUrl?: string;
	};
	tavily?: {
		apiKey: string; // masked
	};
	contentHub?: {
		type: "github" | "bundle";
		owner: string;
		repo: string;
		ref: string;
		skillsPath: string;
		presetsPath: string;
		baseUrl: string;
		token: string; // masked
	};
	memory?: { l1Enabled: boolean; l2Enabled: boolean; l3Enabled: boolean };
	plugins?: {
		todo?: { enabled?: boolean };
		webAccess?: { enabled?: boolean };
		permissionSystem?: { enabled?: boolean; mode?: PermissionPolicyMode };
		computerUse?: { enabled?: boolean };
		codemode?: { enabled?: boolean };
		smartCompact?: { enabled?: boolean };
		literatureReview?: { enabled?: boolean };
	};
	/** Effective computer-use state from the backend (resolves the
	 *  INNO_DESKTOP default; `explicit` is the user's override, null = unset). */
	computerUse?: { enabled: boolean; explicit: boolean | null; isDesktop: boolean };
	/** Effective codemode state from the backend; restart-required like
	 *  computer use (extension registers at session init). */
	codemode?: { enabled: boolean };
	/** Effective Smart Compact state. Presets map to roughly 153K/297K/504K
	 * tokens on large windows; smaller windows use the same percentages. */
	smartCompact?: SmartCompactSettings;
	literatureReview?: LiteratureReviewSettings;
	smartInput?: SmartInputSettings;
	mcp?: { enabled: boolean };
	ui?: { theme: string; closeBehavior: WindowCloseBehavior; mathSingleDollar: boolean };
}

/* ---------- Web research (pi-web-access: web_research / source_check / fetch_content) ---------- */

/** Permission policy template: default asks on unlisted bash, auto approves
 * bash, yolo approves everything. Hard-deny floor applies in all three. */
export type PermissionPolicyMode = "default" | "auto" | "yolo";

export type WebAccessProviderKind = "key" | "url" | "none";

export interface WebAccessProvider {
	id: string;
	kind: WebAccessProviderKind;
	configured: boolean;
	maskedValue: string; // "****abcd", empty when unconfigured or kind === "none"
	keyOptional?: boolean; // works without a credential; the key only raises limits
}

/** Served by GET /api/settings/web-access (backed by <configDir>/web-search.json). */
export interface WebAccessSettings {
	defaultProvider: string;
	providers: WebAccessProvider[];
}

export interface WebAccessSettingsPayload {
	provider?: string;
	/** Per-provider credential/URL updates; "****…" keeps existing, "" clears. */
	values?: Record<string, string>;
}

/** One literal keyword → allowed file formats with optional exclusions. */
export interface SmartInputRule {
	id: string;
	/** Built-in rules keep stable ids and win keyword resolution over generic user rules. */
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

export interface SmartInputSettings {
	enabled: boolean;
	allowDrag: boolean;
	allowRightClick: boolean;
	allowAgentCommands: boolean;
	rules: SmartInputRule[];
}
