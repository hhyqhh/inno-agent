import type { Dirent } from "node:fs";
import { readdir, rename, rm, stat, unlink } from "node:fs/promises";
import { isMap, parseDocument, stringify } from "yaml";
import { honoJson, parseHonoValidatedBody, type HttpApp } from "../hono-helpers.js";
import { logger } from "../../logger.js";
import { parseSkillFrontmatter } from "../../shared/skill-frontmatter.js";
import {
	ContainedFileEscapeError,
	openContainedFileAsync,
	resolveContainedPathAsync,
	writeContainedFileAsync,
} from "../../utils/path-safety.js";
import {
	readWorkspaceTree,
	serializeFileSave,
	WORKSPACE_PRIVATE_SKILLS_DIR,
	workspaceRelativePath,
} from "../../workspace/workspace-fs.js";
import { TEMP_WORKSPACE_ID } from "../../workspace/workspace-registry.js";
import {
	WorkspacePrivateSkillContentSchema,
	WorkspacePrivateSkillCreateSchema,
	WorkspacePrivateSkillUpdateSchema,
} from "../route-schemas.js";

export const PRIVATE_SKILL_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const PRIVATE_SKILL_ICONS = [
	"spark",
	"layers",
	"orbit",
	"block",
	"bloom",
	"bolt",
	"gem",
	"ripple",
] as const;

export type PrivateSkillIconId = (typeof PRIVATE_SKILL_ICONS)[number];

const PRIVATE_SKILL_ICON_SET = new Set<string>(PRIVATE_SKILL_ICONS);
const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---(?:\n|$)/;
const MAX_SKILL_MD_BYTES = 512 * 1024;

export interface WorkspacePrivateSkill {
	key: string;
	displayName: string;
	description: string;
	icon?: PrivateSkillIconId;
	format: "dir" | "file";
	path: string;
	updatedAt: string;
}

export interface WorkspacePrivateSkillsRouteContext {
	scheduleSkillsReload: () => void;
	workspaceIdFromBody: (body: Record<string, unknown>) => string;
	safeWorkspacePath: (workspaceId: string | null | undefined, userPath: string) => Promise<string | null>;
	resolveWorkspaceRoot: (id: string) => Promise<string | null>;
	pathExistsAsync: (filePath: string) => Promise<boolean>;
}

function isSafeLegacySkillKey(raw: string): boolean {
	if (!raw || raw.startsWith(".") || raw.includes("/") || raw.includes("\\") || raw.includes("\0")) return false;
	if (raw === ".." || raw.length > 128) return false;
	return true;
}

function decodeSkillKey(raw: string | undefined): string | null {
	try {
		return decodeURIComponent(raw ?? "").trim();
	} catch {
		return null;
	}
}

function normalizeIcon(value: unknown): PrivateSkillIconId | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return PRIVATE_SKILL_ICON_SET.has(trimmed) ? (trimmed as PrivateSkillIconId) : undefined;
}

function asCleanText(value: unknown): string {
	if (typeof value === "string") return value.replace(/\s+/g, " ").trim();
	if (typeof value === "boolean") return String(value);
	return "";
}

function buildSkillDto(
	root: string,
	key: string,
	filePath: string,
	format: "dir" | "file",
	content: string,
	mtimeIso: string,
): WorkspacePrivateSkill {
	const fm = parseSkillFrontmatter(content);
	const displayName = asCleanText(fm.displayName)
		|| asCleanText(fm.title)
		|| asCleanText(fm.name)
		|| key;
	const description = asCleanText(fm.description);
	const icon = normalizeIcon(fm.icon);
	return {
		key,
		displayName,
		description,
		...(icon ? { icon } : {}),
		format,
		path: workspaceRelativePath(root, filePath),
		updatedAt: mtimeIso,
	};
}

interface SkillFrontmatterPatch {
	name?: string;
	displayName?: string;
	description?: string;
	icon?: PrivateSkillIconId | null;
}

/**
 * Update SKILL.md YAML frontmatter fields while preserving comments, unknown
 * fields (such as `category` or `version`), and the markdown body.
 */
export function upsertSkillFrontmatter(content: string, patch: SkillFrontmatterPatch): string {
	const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	const match = normalized.match(FRONTMATTER_RE);
	const body = match ? normalized.slice(match[0].length) : normalized;

	if (match) {
		try {
			const doc = parseDocument(match[1], { uniqueKeys: false });
			if (doc.errors.length === 0 && isMap(doc.contents)) {
				if (patch.name !== undefined) doc.set("name", patch.name);
				if (patch.displayName !== undefined) doc.set("displayName", patch.displayName);
				if (patch.description !== undefined) doc.set("description", patch.description);
				if (patch.icon === null) doc.delete("icon");
				else if (patch.icon !== undefined) doc.set("icon", patch.icon);
				const serialized = String(doc).trimEnd();
				return `---\n${serialized}\n---\n${body}`;
			}
		} catch {
			// Fall through to rebuilding a valid YAML header below.
		}
	}

	const header: Record<string, string> = {};
	if (patch.name !== undefined) header.name = patch.name;
	if (patch.displayName !== undefined) header.displayName = patch.displayName;
	if (patch.description !== undefined) header.description = patch.description;
	if (patch.icon) header.icon = patch.icon;
	const serialized = stringify(header).trimEnd();
	return body.length > 0 ? `---\n${serialized}\n---\n\n${body.replace(/^\n+/, "")}` : `---\n${serialized}\n---\n`;
}

async function readBoundedContainedText(
	root: string,
	relPath: string,
): Promise<{ content: string; size: number; mtime: Date } | null> {
	let opened: Awaited<ReturnType<typeof openContainedFileAsync>>;
	try {
		opened = await openContainedFileAsync(root, relPath, "read");
	} catch (err) {
		if (err instanceof ContainedFileEscapeError || (err as NodeJS.ErrnoException).code === "ENOENT") {
			return null;
		}
		throw err;
	}
	try {
		const info = await opened.handle.stat();
		if (!info.isFile()) return null;
		const content = info.size > MAX_SKILL_MD_BYTES
			? ""
			: await opened.handle.readFile({ encoding: "utf-8" });
		return { content, size: info.size, mtime: info.mtime };
	} finally {
		await opened.handle.close();
	}
}

async function locatePrivateSkill(
	wsId: string,
	key: string,
	safeWorkspacePath: WorkspacePrivateSkillsRouteContext["safeWorkspacePath"],
): Promise<{ format: "dir" | "file"; targetPath: string; filePath: string; relFilePath: string } | null> {
	const relDir = `${WORKSPACE_PRIVATE_SKILLS_DIR}/${key}`;
	const relSkillMd = `${relDir}/SKILL.md`;
	// Validate both the skill directory and SKILL.md itself so a symlinked SKILL.md
	// pointing outside the workspace root fails closed instead of reading/writing host files.
	const [dirPath, skillMd] = await Promise.all([
		safeWorkspacePath(wsId, relDir),
		safeWorkspacePath(wsId, relSkillMd),
	]);
	if (dirPath && skillMd) {
		try {
			const dirStat = await stat(dirPath);
			if (dirStat.isDirectory()) {
				const mdStat = await stat(skillMd);
				if (mdStat.isFile()) {
					return { format: "dir", targetPath: dirPath, filePath: skillMd, relFilePath: relSkillMd };
				}
			}
		} catch {
			// Try single-file form below.
		}
	}
	const relSingle = `${WORKSPACE_PRIVATE_SKILLS_DIR}/${key}.md`;
	const singleFile = await safeWorkspacePath(wsId, relSingle);
	if (singleFile) {
		try {
			const fileStat = await stat(singleFile);
			if (fileStat.isFile()) {
				return { format: "file", targetPath: singleFile, filePath: singleFile, relFilePath: relSingle };
			}
		} catch {
			return null;
		}
	}
	return null;
}

async function listPrivateSkills(
	root: string,
	skillsRoot: string,
): Promise<WorkspacePrivateSkill[]> {
	let entries: Dirent<string>[];
	try {
		entries = await readdir(skillsRoot, { withFileTypes: true });
	} catch {
		return [];
	}
	const seen = new Set<string>();
	const items = await Promise.all(entries.map(async (entry): Promise<WorkspacePrivateSkill | null> => {
		if (entry.name.startsWith(".")) return null;
		if (entry.isDirectory() || entry.isSymbolicLink()) {
			const key = entry.name;
			const relPath = `${WORKSPACE_PRIVATE_SKILLS_DIR}/${key}/SKILL.md`;
			try {
				const skillMd = await resolveContainedPathAsync(root, relPath);
				if (!skillMd) return null;
				const loaded = await readBoundedContainedText(root, relPath);
				if (!loaded) return null;
				return buildSkillDto(root, key, skillMd, "dir", loaded.content, loaded.mtime.toISOString());
			} catch {
				return null;
			}
		}
		if (entry.isFile() && entry.name.toLowerCase().endsWith(".md") && entry.name.toLowerCase() !== "readme.md") {
			const key = entry.name.slice(0, -3);
			if (!key) return null;
			const relPath = `${WORKSPACE_PRIVATE_SKILLS_DIR}/${entry.name}`;
			try {
				const filePath = await resolveContainedPathAsync(root, relPath);
				if (!filePath) return null;
				const loaded = await readBoundedContainedText(root, relPath);
				if (!loaded) return null;
				return buildSkillDto(root, key, filePath, "file", loaded.content, loaded.mtime.toISOString());
			} catch {
				return null;
			}
		}
		return null;
	}));
	// Prefer directory entries when both `<key>/SKILL.md` and `<key>.md` exist.
	const ordered = items
		.filter((item): item is WorkspacePrivateSkill => item !== null)
		.sort((a, b) => Number(a.format === "file") - Number(b.format === "file"));
	const deduped: WorkspacePrivateSkill[] = [];
	for (const item of ordered) {
		if (seen.has(item.key)) continue;
		seen.add(item.key);
		deduped.push(item);
	}
	return deduped.sort((a, b) => a.displayName.localeCompare(b.displayName, "zh-CN") || a.key.localeCompare(b.key));
}

export function registerWorkspacePrivateSkillRoutes(
	app: HttpApp,
	ctx: WorkspacePrivateSkillsRouteContext,
) {
	const {
		scheduleSkillsReload,
		workspaceIdFromBody,
		safeWorkspacePath,
		resolveWorkspaceRoot,
		pathExistsAsync,
	} = ctx;

	app.get("/api/workspace/skills", async (c) => {
		const wsId = c.req.query("workspaceId")?.trim() || TEMP_WORKSPACE_ID;
		const root = await resolveWorkspaceRoot(wsId);
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });
		const skillsRoot = await safeWorkspacePath(wsId, WORKSPACE_PRIVATE_SKILLS_DIR);
		if (!skillsRoot) return honoJson(c, 400, { error: "Invalid skills directory" });
		const skills = await listPrivateSkills(root, skillsRoot);
		return honoJson(c, 200, { skills });
	});

	app.post("/api/workspace/skills", async (c) => {
		const body = await parseHonoValidatedBody(c, WorkspacePrivateSkillCreateSchema);
		const wsId = workspaceIdFromBody(body);
		const root = await resolveWorkspaceRoot(wsId);
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });

		const key = (body.key ?? "").trim().replace(/^\/+/, "");
		const displayName = (body.displayName ?? "").trim();
		const description = (body.description ?? "").trim();
		const icon = normalizeIcon(body.icon);
		if (!displayName) return honoJson(c, 400, { error: "Skill displayName is required" });
		if (!PRIVATE_SKILL_KEY_RE.test(key)) {
			return honoJson(c, 400, { error: "Skill key must start with a letter or digit and use only letters, digits, hyphens, or underscores" });
		}
		if (body.icon !== undefined && !icon) {
			return honoJson(c, 400, { error: "Invalid icon id" });
		}

		const skillsRoot = await safeWorkspacePath(wsId, WORKSPACE_PRIVATE_SKILLS_DIR);
		const targetDir = await safeWorkspacePath(wsId, `${WORKSPACE_PRIVATE_SKILLS_DIR}/${key}`);
		const conflictingFile = await safeWorkspacePath(wsId, `${WORKSPACE_PRIVATE_SKILLS_DIR}/${key}.md`);
		if (!skillsRoot || !targetDir || !conflictingFile) {
			return honoJson(c, 400, { error: "Invalid skills directory" });
		}
		if ((await pathExistsAsync(targetDir)) || (await pathExistsAsync(conflictingFile))) {
			return honoJson(c, 409, { error: "A private skill with this key already exists" });
		}

		const starterBody = `# ${displayName}\n\n${description || "仅在当前工作区可用的私有技能。"}\n`;
		const content = upsertSkillFrontmatter(starterBody, {
			name: key,
			displayName,
			description: description || "仅在当前工作区可用。",
			...(icon ? { icon } : {}),
		});
		const skillMdRel = `${WORKSPACE_PRIVATE_SKILLS_DIR}/${key}/SKILL.md`;
		const skillMd = await safeWorkspacePath(wsId, skillMdRel);
		if (!skillMd) {
			return honoJson(c, 400, { error: "Invalid skills directory" });
		}
		try {
			let saved!: { resolvedPath: string; size: number; mtime: Date };
			await serializeFileSave(skillMd, async () => {
				saved = await writeContainedFileAsync(root, skillMdRel, content, { createParents: true, encoding: "utf-8" });
			});
			scheduleSkillsReload();
			return honoJson(c, 201, buildSkillDto(root, key, saved.resolvedPath, "dir", content, saved.mtime.toISOString()));
		} catch (err) {
			if (err instanceof ContainedFileEscapeError) {
				return honoJson(c, 400, { error: "Invalid skills directory" });
			}
			logger.error({ err, key }, "failed to create workspace private skill");
			return honoJson(c, 500, { error: err instanceof Error ? err.message : "Failed to create private skill" });
		}
	});

	app.patch("/api/workspace/skills/:key", async (c) => {
		const rawOldKey = decodeSkillKey(c.req.param("key"));
		if (!rawOldKey || !isSafeLegacySkillKey(rawOldKey)) {
			return honoJson(c, 400, { error: "Invalid skill key" });
		}
		const body = await parseHonoValidatedBody(c, WorkspacePrivateSkillUpdateSchema);
		const wsId = workspaceIdFromBody(body);
		const root = await resolveWorkspaceRoot(wsId);
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });

		const located = await locatePrivateSkill(wsId, rawOldKey, safeWorkspacePath);
		if (!located) return honoJson(c, 404, { error: "Private skill not found" });

		const nextKey = body.key !== undefined ? body.key.trim().replace(/^\/+/, "") : rawOldKey;
		if (nextKey !== rawOldKey && !PRIVATE_SKILL_KEY_RE.test(nextKey)) {
			return honoJson(c, 400, { error: "Skill key must start with a letter or digit and use only letters, digits, hyphens, or underscores" });
		}
		if (body.displayName !== undefined && !body.displayName.trim()) {
			return honoJson(c, 400, { error: "Skill displayName cannot be empty" });
		}
		let iconPatch: PrivateSkillIconId | null | undefined;
		if (body.icon === null || body.icon === "") {
			iconPatch = null;
		} else if (body.icon !== undefined) {
			const parsed = normalizeIcon(body.icon);
			if (!parsed) return honoJson(c, 400, { error: "Invalid icon id" });
			iconPatch = parsed;
		}

		const targetDir = await safeWorkspacePath(wsId, `${WORKSPACE_PRIVATE_SKILLS_DIR}/${nextKey}`);
		const targetConflictFile = await safeWorkspacePath(wsId, `${WORKSPACE_PRIVATE_SKILLS_DIR}/${nextKey}.md`);
		const finalSkillMdRel = `${WORKSPACE_PRIVATE_SKILLS_DIR}/${nextKey}/SKILL.md`;
		const finalSkillMd = await safeWorkspacePath(wsId, finalSkillMdRel);
		if (!targetDir || !targetConflictFile || !finalSkillMd) {
			return honoJson(c, 400, { error: "Invalid target skill path" });
		}

		if (nextKey !== rawOldKey) {
			if ((await pathExistsAsync(targetDir)) || (await pathExistsAsync(targetConflictFile))) {
				return honoJson(c, 409, { error: "A private skill with this key already exists" });
			}
		} else if (located.format === "file" && (await pathExistsAsync(targetDir))) {
			return honoJson(c, 409, { error: "Target skill directory already exists" });
		}

		const patch: SkillFrontmatterPatch = {
			...(nextKey !== rawOldKey ? { name: nextKey } : {}),
			...(body.displayName !== undefined ? { displayName: body.displayName.trim() } : {}),
			...(body.description !== undefined ? { description: body.description.trim() } : {}),
			...(iconPatch !== undefined ? { icon: iconPatch } : {}),
		};

		try {
			const loaded = await readBoundedContainedText(root, located.relFilePath);
			if (!loaded) return honoJson(c, 404, { error: "Private skill not found" });
			if (loaded.size > MAX_SKILL_MD_BYTES) {
				return honoJson(c, 413, { error: "SKILL.md content exceeds size limit" });
			}
			const updatedContent = upsertSkillFrontmatter(loaded.content, {
				...patch,
				// Ensure migrated single-file skills carry their key in frontmatter.
				...(located.format === "file" && patch.name === undefined ? { name: nextKey } : {}),
			});

			let saved!: { resolvedPath: string; size: number; mtime: Date };
			if (located.format === "file") {
				// Always normalize legacy single-file skills into `.skills/<key>/SKILL.md`.
				await serializeFileSave(finalSkillMd, async () => {
					saved = await writeContainedFileAsync(root, finalSkillMdRel, updatedContent, { createParents: true, encoding: "utf-8" });
				});
				await unlink(located.targetPath);
			} else {
				if (nextKey !== rawOldKey) {
					await rename(located.targetPath, targetDir);
				}
				await serializeFileSave(finalSkillMd, async () => {
					saved = await writeContainedFileAsync(root, finalSkillMdRel, updatedContent, { encoding: "utf-8" });
				});
			}

			scheduleSkillsReload();
			return honoJson(c, 200, buildSkillDto(root, nextKey, saved.resolvedPath, "dir", updatedContent, saved.mtime.toISOString()));
		} catch (err) {
			if (err instanceof ContainedFileEscapeError) {
				return honoJson(c, 400, { error: "Invalid target skill path" });
			}
			logger.error({ err, oldKey: rawOldKey, nextKey }, "failed to update workspace private skill");
			return honoJson(c, 500, { error: err instanceof Error ? err.message : "Failed to update private skill" });
		}
	});

	app.get("/api/workspace/skills/:key/content", async (c) => {
		const rawKey = decodeSkillKey(c.req.param("key"));
		if (!rawKey || !isSafeLegacySkillKey(rawKey)) {
			return honoJson(c, 400, { error: "Invalid skill key" });
		}
		const wsId = c.req.query("workspaceId")?.trim() || TEMP_WORKSPACE_ID;
		const root = await resolveWorkspaceRoot(wsId);
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });

		const located = await locatePrivateSkill(wsId, rawKey, safeWorkspacePath);
		if (!located) return honoJson(c, 404, { error: "Private skill not found" });

		try {
			const loaded = await readBoundedContainedText(root, located.relFilePath);
			if (!loaded) return honoJson(c, 404, { error: "Private skill not found" });
			const files = located.format === "dir"
				? await readWorkspaceTree(located.targetPath, located.targetPath)
				: [{
					name: `${rawKey}.md`,
					path: `${rawKey}.md`,
					type: "file" as const,
					size: loaded.size,
					updatedAt: loaded.mtime.toISOString(),
				}];
			return honoJson(c, 200, {
				...buildSkillDto(root, rawKey, located.filePath, located.format, loaded.content, loaded.mtime.toISOString()),
				content: loaded.content,
				files,
			});
		} catch (err) {
			logger.error({ err, key: rawKey }, "failed to read workspace private skill content");
			return honoJson(c, 500, { error: err instanceof Error ? err.message : "Failed to read private skill" });
		}
	});

	app.put("/api/workspace/skills/:key/content", async (c) => {
		const rawKey = decodeSkillKey(c.req.param("key"));
		if (!rawKey || !isSafeLegacySkillKey(rawKey)) {
			return honoJson(c, 400, { error: "Invalid skill key" });
		}
		const body = await parseHonoValidatedBody(c, WorkspacePrivateSkillContentSchema);
		const wsId = workspaceIdFromBody(body);
		const root = await resolveWorkspaceRoot(wsId);
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });

		const located = await locatePrivateSkill(wsId, rawKey, safeWorkspacePath);
		if (!located) return honoJson(c, 404, { error: "Private skill not found" });

		const content = typeof body.content === "string" ? body.content : "";
		if (Buffer.byteLength(content, "utf-8") > MAX_SKILL_MD_BYTES) {
			return honoJson(c, 413, { error: "SKILL.md content exceeds size limit" });
		}

		try {
			const targetDir = await safeWorkspacePath(wsId, `${WORKSPACE_PRIVATE_SKILLS_DIR}/${rawKey}`);
			const finalSkillMdRel = `${WORKSPACE_PRIVATE_SKILLS_DIR}/${rawKey}/SKILL.md`;
			const finalSkillMd = await safeWorkspacePath(wsId, finalSkillMdRel);
			if (!targetDir || !finalSkillMd) return honoJson(c, 400, { error: "Invalid target skill path" });
			if (located.format === "file" && (await pathExistsAsync(targetDir))) {
				return honoJson(c, 409, { error: "Target skill directory already exists" });
			}
			let saved!: { resolvedPath: string; size: number; mtime: Date };
			await serializeFileSave(finalSkillMd, async () => {
				saved = await writeContainedFileAsync(root, finalSkillMdRel, content, {
					createParents: located.format === "file",
					encoding: "utf-8",
				});
			});
			if (located.format === "file") {
				await unlink(located.targetPath);
			}
			scheduleSkillsReload();
			return honoJson(c, 200, {
				...buildSkillDto(root, rawKey, saved.resolvedPath, "dir", content, saved.mtime.toISOString()),
				content,
			});
		} catch (err) {
			if (err instanceof ContainedFileEscapeError) {
				return honoJson(c, 400, { error: "Invalid target skill path" });
			}
			logger.error({ err, key: rawKey }, "failed to save workspace private skill content");
			return honoJson(c, 500, { error: err instanceof Error ? err.message : "Failed to save private skill" });
		}
	});

	app.delete("/api/workspace/skills/:key", async (c) => {
		const rawKey = decodeSkillKey(c.req.param("key"));
		if (!rawKey || !isSafeLegacySkillKey(rawKey)) {
			return honoJson(c, 400, { error: "Invalid skill key" });
		}
		const wsId = c.req.query("workspaceId")?.trim() || TEMP_WORKSPACE_ID;
		const root = await resolveWorkspaceRoot(wsId);
		if (!root) return honoJson(c, 404, { error: "Workspace not found" });

		const located = await locatePrivateSkill(wsId, rawKey, safeWorkspacePath);
		if (!located) return honoJson(c, 404, { error: "Private skill not found" });

		try {
			await rm(located.targetPath, { recursive: located.format === "dir", force: true });
			scheduleSkillsReload();
			return honoJson(c, 200, { deleted: true, key: rawKey });
		} catch (err) {
			logger.error({ err, key: rawKey }, "failed to delete workspace private skill");
			return honoJson(c, 500, { error: err instanceof Error ? err.message : "Failed to delete private skill" });
		}
	});
}
