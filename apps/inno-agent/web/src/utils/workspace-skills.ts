import type { TFunction } from "i18next";
import type { WorkspaceConfiguration, WorkspaceMeta, WorkspaceSkillScope } from "../api/workspaces.js";

export interface SkillWorkspaceUsage {
	id: string;
	name: string;
	kind: "private" | "selected";
}

/**
 * Mirrors backend `resolveEffectiveSkillScope` in `agent/extensions/workspace-context.ts`:
 * - Explicit `skillScope` always wins.
 * - Legacy workspaces without `skillScope`:
 *   - non-empty `skillNames` -> "selected"
 *   - private `.skills/` present -> "selected"
 *   - otherwise -> "all"
 */
export function resolveEffectiveWorkspaceSkillScope(
	workspace: Pick<WorkspaceMeta, "skillScope" | "skillNames" | "privateSkillNames"> | null | undefined,
): WorkspaceSkillScope {
	if (workspace?.skillScope === "all" || workspace?.skillScope === "selected") {
		return workspace.skillScope;
	}
	if ((workspace?.skillNames?.length ?? 0) > 0) return "selected";
	if ((workspace?.privateSkillNames?.length ?? 0) > 0) return "selected";
	return "all";
}

/**
 * Return the set of skill names visible in the active workspace's composer menus
 * (`/` slash commands, `$` skill mention, `+` menu), or `null` when all enabled
 * global skills are visible ("all" mode).
 */
export function getWorkspaceVisibleSkillNames(
	workspace: WorkspaceMeta | null | undefined,
	allWorkspaces: readonly WorkspaceMeta[],
): Set<string> | null {
	if (!workspace) return null;
	if (resolveEffectiveWorkspaceSkillScope(workspace) === "all") return null;

	const visible = new Set<string>(workspace.skillNames ?? []);
	for (const name of workspace.privateSkillNames ?? []) {
		visible.add(name);
	}
	if (workspace.linkedWorkspaceIds?.length) {
		const byId = new Map(allWorkspaces.map((item) => [item.id, item]));
		for (const linkedId of workspace.linkedWorkspaceIds) {
			const linked = byId.get(linkedId);
			if (!linked || linked.isTemp || linked.id.startsWith("channel-")) continue;
			for (const name of linked.privateSkillNames ?? []) {
				visible.add(name);
			}
		}
	}
	return visible;
}

/**
 * Return normal workspaces that explicitly use `skillName` — either installed
 * privately under `<workspace>/.skills/` or explicitly checked in `skillNames`.
 * Workspaces in "all" mode without an explicit check are excluded to keep badges
 * high-signal.
 */
export function getSkillWorkspaceUsages(
	skillName: string,
	workspaces: readonly WorkspaceMeta[],
): SkillWorkspaceUsage[] {
	const usages: SkillWorkspaceUsage[] = [];
	for (const ws of workspaces) {
		if (ws.isTemp || ws.id.startsWith("channel-")) continue;
		const isPrivate = Boolean(ws.privateSkillNames?.includes(skillName));
		const isSelected = Boolean(ws.skillNames?.includes(skillName));
		if (isPrivate) {
			usages.push({ id: ws.id, name: ws.name, kind: "private" });
		} else if (isSelected) {
			usages.push({ id: ws.id, name: ws.name, kind: "selected" });
		}
	}
	return usages;
}

/**
 * Compute the `PATCH /api/workspaces/:id` payload for toggling a global skill's
 * assignment to a workspace from the Skills panel. Assigning switches an "all"
 * workspace into explicit "selected" mode with the chosen skill; unassigning
 * keeps "selected" mode with the remaining skills.
 */
export function buildWorkspaceSkillToggleUpdate(
	workspace: Pick<WorkspaceMeta, "skillScope" | "skillNames">,
	skillName: string,
	assign: boolean,
): Pick<WorkspaceConfiguration, "skillScope" | "skillNames"> {
	const current = new Set(workspace.skillNames ?? []);
	if (assign) {
		current.add(skillName);
	} else {
		current.delete(skillName);
	}
	return {
		skillScope: "selected",
		skillNames: [...current],
	};
}

/** Format the "Used in A, B" / "Assign to workspaces" summary shown on skill detail surfaces. */
export function formatSkillWorkspaceUsageLabel(
	usages: readonly SkillWorkspaceUsage[],
	language: string,
	t: TFunction,
): string {
	if (usages.length === 0) return t("skills.assignWorkspaces", "分配到工作区");
	const sep = language.toLowerCase().startsWith("zh") ? "、" : ", ";
	if (usages.length <= 2) {
		const names = usages.map((u) => u.name).join(sep);
		return t("skills.usedInWorkspaceNames", { names, defaultValue: `已用于 ${names}` });
	}
	const names = usages.slice(0, 2).map((u) => u.name).join(sep);
	return t("skills.usedInWorkspaceNamesMore", {
		names,
		count: usages.length,
		defaultValue: `已用于 ${names} 等 ${usages.length} 个工作区`,
	});
}

/** Format the "Update" / "Update to vX.Y.Z" / "Updating…" button label for skill detail surfaces. */
export function formatSkillUpdateLabel(
	isUpdating: boolean | undefined,
	remoteVersion: string | undefined,
	t: TFunction,
): string {
	if (isUpdating) return t("skills.updating", "更新中…");
	if (remoteVersion) {
		const version = remoteVersion.startsWith("v") ? remoteVersion : `v${remoteVersion}`;
		return t("skills.updateToVersion", { version, defaultValue: `更新到 ${version}` });
	}
	return t("skills.updateSkill", "更新");
}
