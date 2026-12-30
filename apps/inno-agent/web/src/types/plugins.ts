export type PluginCategory = "office" | "agent";
export type PluginActivation = "immediate" | "session-reload" | "restart";
export type PluginRuntimeKind = "local-engine" | "builtin-editor" | "agent-extension";

export type PluginId =
	| "office-engine"
	| "word-editor"
	| "xlsx-editor"
	| "pptx-editor"
	| "computer-use"
	| "codemode"
	| "generative-ui";

export type OfficeEngineSource = "env" | "configured" | "managed" | "bundled" | "staged" | "system" | "path";

export type LibreOfficeInstallStage =
	| "idle"
	| "downloading"
	| "extracting"
	| "configuring"
	| "verifying"
	| "done"
	| "cancelled"
	| "error";

export interface LibreOfficeInstallProgress {
	stage: LibreOfficeInstallStage;
	percent: number;
	receivedBytes: number;
	totalBytes: number | null;
	version: string;
	error?: string;
}

export interface OfficeEngineInspection {
	status: "available" | "incompatible" | "missing";
	source: OfficeEngineSource | null;
	path: string | null;
	configuredPath: string | null;
	version: string | null;
	pythonAvailable: boolean;
	platform: string;
	reason?: string;
}

export interface PluginSourceMeta {
	project: string;
	author: string;
	website: string;
	license: string;
	version?: string;
}

export interface GenerativeUiCapabilities {
	htmlView: boolean;
	externalMedia: boolean;
	forms: boolean;
}

export interface PluginDescriptor {
	id: PluginId;
	category: PluginCategory;
	runtimeKind: PluginRuntimeKind;
	enabled: boolean;
	restartRequired: boolean;
	activation: PluginActivation;
	tools: string[];
	surfaces: string[];
	source: PluginSourceMeta;
	config?: {
		officeEngine?: OfficeEngineInspection;
		officeInstallSupported?: boolean;
		officeInstallProgress?: LibreOfficeInstallProgress;
		computerUseExplicit?: boolean | null;
		isDesktop?: boolean;
		generativeUiCapabilities?: GenerativeUiCapabilities;
	};
}

export interface PluginsOverviewResponse {
	plugins: PluginDescriptor[];
	platform: string;
}

export interface UpdatePluginPayload {
	enabled?: boolean;
	path?: string | null;
	capabilities?: Partial<GenerativeUiCapabilities>;
}
