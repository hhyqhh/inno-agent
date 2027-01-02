import { apiFetch } from "./client.js";
import { inlineHtmlAssets } from "./html-asset-inliner.js";
import { assertUploadSize } from "../utils/upload-limits.js";
import type { SkillDisplayCopies, SkillInfo, SkillLibraryItem } from "../types/skills.js";
import type { WorkspaceTreeNode, WorkspaceFileDetail } from "../types/workspace.js";

export async function listSkills(): Promise<SkillInfo[]> {
	return apiFetch<SkillInfo[]>("/api/skills");
}

export async function listSkillLibrary(forceRefresh = false): Promise<SkillLibraryItem[]> {
	return apiFetch<SkillLibraryItem[]>(`/api/skill-library${forceRefresh ? "?refresh=1" : ""}`);
}

export async function getSkillLibraryContent(name: string): Promise<{ name: string; content: string }> {
	return apiFetch<{ name: string; content: string }>(`/api/skill-library/${encodeURIComponent(name)}/content`);
}

export async function polishSkills(skills: Array<Pick<SkillInfo, "name" | "description">>): Promise<SkillDisplayCopies> {
	const result = await apiFetch<{ copies: SkillDisplayCopies }>("/api/skills/display-copy", {
		method: "POST",
		body: JSON.stringify({ skills }),
	});
	return result.copies;
}

export async function importSkillFromLibrary(name: string): Promise<SkillInfo> {
	return apiFetch<SkillInfo>("/api/skill-library/import", {
		method: "POST",
		body: JSON.stringify({ name }),
	});
}

export async function uploadSkill(file: File): Promise<SkillInfo> {
	assertUploadSize(file);
	const params = new URLSearchParams({ fileName: file.name });
	return apiFetch<SkillInfo>(`/api/skills/upload?${params.toString()}`, {
		method: "POST",
		headers: { "Content-Type": "application/octet-stream" },
		body: file,
	});
}

export async function updateSkill(name: string, enabled: boolean): Promise<SkillInfo> {
	return apiFetch<SkillInfo>(`/api/skills/${encodeURIComponent(name)}`, {
		method: "PATCH",
		body: JSON.stringify({ enabled }),
	});
}

export async function deleteSkill(name: string): Promise<void> {
	await apiFetch(`/api/skills/${encodeURIComponent(name)}`, { method: "DELETE" });
}

export async function reloadSkills(): Promise<{ reloaded: boolean; skills: SkillInfo[] }> {
	return apiFetch<{ reloaded: boolean; skills: SkillInfo[] }>("/api/skills/reload", { method: "POST" });
}

export async function getSkillContent(name: string): Promise<{ name: string; content: string }> {
	return apiFetch<{ name: string; content: string }>(`/api/skills/${encodeURIComponent(name)}/content`);
}

export async function getSkillTree(name: string): Promise<{ name: string; children: WorkspaceTreeNode[] }> {
	return apiFetch<{ name: string; children: WorkspaceTreeNode[] }>(`/api/skills/${encodeURIComponent(name)}/tree`);
}

export async function getSkillFile(name: string, path: string, forceText = false): Promise<WorkspaceFileDetail> {
	const params = new URLSearchParams({ path });
	if (forceText) params.set("forceText", "1");
	return apiFetch<WorkspaceFileDetail>(`/api/skills/${encodeURIComponent(name)}/file?${params.toString()}`);
}

export async function saveSkillFile(name: string, path: string, content: string): Promise<{ path: string; saved: boolean }> {
	return apiFetch<{ path: string; saved: boolean }>(`/api/skills/${encodeURIComponent(name)}/file`, {
		method: "PUT",
		body: JSON.stringify({ path, content }),
	});
}

export function skillRawUrl(name: string, path: string): string {
	return `/api/skills/${encodeURIComponent(name)}/raw?path=${encodeURIComponent(path)}`;
}

// ---- HTML resource inlining for srcdoc previews ----

export async function inlineSkillHtml(skillName: string, html: string, filePath: string): Promise<string> {
	return inlineHtmlAssets({
		html,
		filePath,
		loadText: async (resolvedPath) => {
			const file = await getSkillFile(skillName, resolvedPath);
			return file?.content ?? null;
		},
	});
}
