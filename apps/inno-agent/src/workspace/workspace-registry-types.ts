import { randomUUID } from "node:crypto";

export type WorkspaceSkillScope = "all" | "selected";

export const WORKSPACE_ICONS = [
	"spark",
	"orbit",
	"book",
	"leaf",
	"bloom",
	"bolt",
	"wave",
	"cube",
	"classic-calc",
	"classic-spark",
	"classic-plan",
	"classic-lab",
	"classic-read",
	"classic-note",
	"classic-folder",
] as const;

export type WorkspaceIconId = (typeof WORKSPACE_ICONS)[number];

export interface WorkspaceConfiguration {
	icon?: WorkspaceIconId;
	purpose?: string;
	skillNames?: string[];
	/**
	 * Controls whether global skills are inherited in full ("all") or strictly
	 * filtered to `skillNames` ("selected"). When omitted, legacy workspaces
	 * infer "selected" if `skillNames` is non-empty or the workspace has private
	 * `.skills/`, and "all" otherwise.
	 */
	skillScope?: WorkspaceSkillScope;
	linkedWorkspaceIds?: string[];
}

export interface WorkspaceMeta extends WorkspaceConfiguration {
	id: string;
	name: string;
	relPath: string; // relative to workspaceDir; "" for default or external-bound workspaces
	/** Optional user-authorized absolute local directory bound directly as the workspace root. */
	externalPath?: string;
	createdAt: string;
	updatedAt: string;
	isTemp: boolean;
}

export interface RegistryFile {
	workspaces: WorkspaceMeta[];
	/** One-time flag: legacy unbound sessions have been bound to the default workspace. */
	migratedUnboundToDefault?: boolean;
}

export type SessionWorkspaceMap = Record<string, string>;

export interface WorkspaceWithSessions extends WorkspaceMeta {
	sessionIds: string[];
}

export interface LinkedWorkspaceContext {
	id: string;
	name: string;
	purpose?: string;
	absDir: string;
}

export interface SessionWorkspaceContext {
	workspace: WorkspaceMeta;
	linkedWorkspaces: LinkedWorkspaceContext[];
	/** Session IDs belonging to the active workspace or its linked workspaces (excluding the queried session). */
	relatedSessionIds: string[];
}

export const DEFAULT_WORKSPACE_ID = "default";
export const TEMP_WORKSPACE_ID = "tmp";
export const DEFAULT_WORKSPACE_REL_PATH = ".pub";
export const TEMP_WORKSPACE_REL_PATH = ".tmp";

/** Human-readable names for channel-backed workspaces. */
export const CHANNEL_WORKSPACE_NAMES: Record<string, string> = {
	feishu: "飞书",
	wechat: "微信",
	qq: "QQ",
	cli: "CLI",
};

export function slugify(value: string): string {
	return value
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 32);
}

export function shortHash(): string {
	return randomUUID().replace(/-/g, "").slice(0, 8);
}
