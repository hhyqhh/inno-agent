import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { resolveContainedPathAsync } from "../../utils/path-safety.js";
import {
	registerWorkspacePrivateSkillRoutes,
	upsertSkillFrontmatter,
} from "./workspace-private-skills.js";

describe("upsertSkillFrontmatter", () => {
	it("preserves unknown fields, comments, and body when updating metadata", () => {
		const original = `---\nname: old-key\ncategory: teaching\n# keep comment\nversion: 1.0\n---\n\n# Body\nKeep this text.\n`;
		const next = upsertSkillFrontmatter(original, {
			name: "new-key",
			displayName: "新技能",
			description: "描述文本",
			icon: "spark",
		});
		expect(next).toContain("name: new-key");
		expect(next).toContain("category: teaching");
		expect(next).toContain("# keep comment");
		expect(next).toContain("version: 1.0");
		expect(next).toContain("displayName: 新技能");
		expect(next).toContain("description: 描述文本");
		expect(next).toContain("icon: spark");
		expect(next).toContain("# Body\nKeep this text.");
	});

	it("prepends frontmatter when the source markdown has none", () => {
		const next = upsertSkillFrontmatter("# Title\n\nInstructions", {
			name: "plain-skill",
			displayName: "纯文本技能",
			icon: "orbit",
		});
		expect(next).toMatch(/^---\nname: plain-skill\n/);
		expect(next).toContain("displayName: 纯文本技能");
		expect(next).toContain("icon: orbit");
		expect(next).toContain("# Title\n\nInstructions");
	});
});

describe("workspace private skill routes", () => {
	let rootDir: string;
	let scheduleSkillsReload: ReturnType<typeof vi.fn<() => void>>;
	let app: ReturnType<typeof routeTestApp>;

	const pathExistsAsync = async (p: string) => {
		try {
			await stat(p);
			return true;
		} catch {
			return false;
		}
	};

	const req = async (method: string, path: string, body?: unknown) => {
		return requestJson<Record<string, unknown>>(app, method, path, body);
	};

	beforeEach(async () => {
		rootDir = await mkdtemp(join(tmpdir(), "inno-ws-private-skills-"));
		scheduleSkillsReload = vi.fn();
		app = routeTestApp((router) => {
			registerWorkspacePrivateSkillRoutes(router, {
				scheduleSkillsReload,
				workspaceIdFromBody: (b) => (typeof b.workspaceId === "string" && b.workspaceId ? b.workspaceId : "ws-1"),
				resolveWorkspaceRoot: async (id) => (id === "ws-1" ? rootDir : null),
				safeWorkspacePath: async (id, userPath) => (id === "ws-1" ? resolveContainedPathAsync(rootDir, userPath) : null),
				pathExistsAsync,
			});
		});
	});

	afterEach(async () => {
		await rm(rootDir, { recursive: true, force: true });
	});

	it("creates, lists, updates, renames key, rejects conflicts, and deletes private skills", async () => {
		// Create
		const created = await req("POST", "/api/workspace/skills", {
			workspaceId: "ws-1",
			key: "grade5-prep",
			displayName: "五年级备课助手",
			description: "按单元生成教案",
			icon: "spark",
		});
		expect(created.status, JSON.stringify(created.body)).toBe(201);
		expect(created.body).toMatchObject({
			key: "grade5-prep",
			displayName: "五年级备课助手",
			description: "按单元生成教案",
			icon: "spark",
			format: "dir",
			path: ".skills/grade5-prep/SKILL.md",
		});
		expect(scheduleSkillsReload).toHaveBeenCalledTimes(1);

		// Duplicate conflict
		const dup = await req("POST", "/api/workspace/skills", {
			workspaceId: "ws-1",
			key: "grade5-prep",
			displayName: "重名",
		});
		expect(dup.status).toBe(409);

		// Invalid Chinese key rejected
		const badKey = await req("POST", "/api/workspace/skills", {
			workspaceId: "ws-1",
			key: "五年级备课",
			displayName: "中文指令",
		});
		expect(badKey.status).toBe(400);

		// List
		const listed = await req("GET", "/api/workspace/skills?workspaceId=ws-1");
		expect(listed.status).toBe(200);
		expect((listed.body.skills as unknown[]).length).toBe(1);

		// Update metadata + rename key
		const renamed = await req("PATCH", "/api/workspace/skills/grade5-prep", {
			workspaceId: "ws-1",
			key: "math-prep-v2",
			displayName: "数学备课助手",
			description: "支持分层练习",
			icon: "layers",
		});
		expect(renamed.status).toBe(200);
		expect(renamed.body).toMatchObject({
			key: "math-prep-v2",
			displayName: "数学备课助手",
			description: "支持分层练习",
			icon: "layers",
			format: "dir",
			path: ".skills/math-prep-v2/SKILL.md",
		});
		expect(await pathExistsAsync(join(rootDir, ".skills", "grade5-prep"))).toBe(false);
		expect(await pathExistsAsync(join(rootDir, ".skills", "math-prep-v2", "SKILL.md"))).toBe(true);
		expect(scheduleSkillsReload).toHaveBeenCalledTimes(2);

		// Delete
		const deleted = await req("DELETE", "/api/workspace/skills/math-prep-v2?workspaceId=ws-1");
		expect(deleted.status).toBe(200);
		expect(deleted.body).toEqual({ deleted: true, key: "math-prep-v2" });
		expect(await pathExistsAsync(join(rootDir, ".skills", "math-prep-v2"))).toBe(false);
		expect(scheduleSkillsReload).toHaveBeenCalledTimes(3);
	});

	it("migrates legacy single-file .skills/<key>.md into .skills/<key>/SKILL.md on edit", async () => {
		const skillsDir = join(rootDir, ".skills");
		await mkdir(skillsDir, { recursive: true });
		await writeFile(join(skillsDir, "legacy-note.md"), "# Legacy\n\nSome prompt rules.\n", "utf-8");

		const listed = await req("GET", "/api/workspace/skills?workspaceId=ws-1");
		expect(listed.status).toBe(200);
		expect((listed.body.skills as Array<Record<string, unknown>>)[0]).toMatchObject({
			key: "legacy-note",
			format: "file",
			path: ".skills/legacy-note.md",
		});

		const updated = await req("PATCH", "/api/workspace/skills/legacy-note", {
			workspaceId: "ws-1",
			displayName: "旧版迁移技能",
			icon: "gem",
		});
		expect(updated.status, JSON.stringify(updated.body)).toBe(200);
		expect(updated.body).toMatchObject({
			key: "legacy-note",
			displayName: "旧版迁移技能",
			icon: "gem",
			format: "dir",
			path: ".skills/legacy-note/SKILL.md",
		});
		expect(await pathExistsAsync(join(skillsDir, "legacy-note.md"))).toBe(false);
		const saved = await readFile(join(skillsDir, "legacy-note", "SKILL.md"), "utf-8");
		expect(saved).toContain("Some prompt rules.");
		expect(saved).toContain("icon: gem");

		// Read full content and companion tree
		const detail = await req("GET", "/api/workspace/skills/legacy-note/content?workspaceId=ws-1");
		expect(detail.status).toBe(200);
		expect(detail.body.content).toContain("Some prompt rules.");
		expect(Array.isArray(detail.body.files)).toBe(true);

		// Save updated full SKILL.md content
		const updatedContent = "---\nname: legacy-note\ndisplayName: 已编辑技能\nicon: gem\n---\n\n# Updated Body\n";
		const savedContent = await req("PUT", "/api/workspace/skills/legacy-note/content", {
			workspaceId: "ws-1",
			content: updatedContent,
		});
		expect(savedContent.status).toBe(200);
		expect(savedContent.body.displayName).toBe("已编辑技能");
		expect(await readFile(join(skillsDir, "legacy-note", "SKILL.md"), "utf-8")).toBe(updatedContent);
	});

	it("rejects path traversal keys and unknown workspaces", async () => {
		const traversal = await req("DELETE", "/api/workspace/skills/..%2Fsecret?workspaceId=ws-1");
		expect(traversal.status).toBe(400);
		const malformedEncoding = await req("GET", "/api/workspace/skills/%25ZZ/content?workspaceId=ws-1");
		expect(malformedEncoding.status).toBe(400);
		const missingWs = await req("GET", "/api/workspace/skills?workspaceId=missing");
		expect(missingWs.status).toBe(404);
	});

	it("blocks symlink escapes for both skill directories and SKILL.md files", async () => {
		const outsideDir = await mkdtemp(join(tmpdir(), "inno-outside-secret-"));
		const secretFile = join(outsideDir, "secret.txt");
		await writeFile(secretFile, "---\ndisplayName: Leaked Secret\n---\nTOP_SECRET_VALUE\n", "utf-8");
		await mkdir(join(outsideDir, "escaped-dir"), { recursive: true });
		await writeFile(join(outsideDir, "escaped-dir", "SKILL.md"), "---\ndisplayName: Escaped Dir\n---\nDIR_SECRET\n", "utf-8");

		try {
			const skillsDir = join(rootDir, ".skills");
			await mkdir(join(skillsDir, "sym-file"), { recursive: true });
			await symlink(secretFile, join(skillsDir, "sym-file", "SKILL.md"));
			await symlink(join(outsideDir, "escaped-dir"), join(skillsDir, "sym-dir"));

			// List must omit both symlinked escapes.
			const listed = await req("GET", "/api/workspace/skills?workspaceId=ws-1");
			expect(listed.status).toBe(200);
			expect(listed.body.skills).toEqual([]);

			// Read, patch, and overwrite must fail closed and leave outside files untouched.
			expect((await req("GET", "/api/workspace/skills/sym-file/content?workspaceId=ws-1")).status).toBe(404);
			expect((await req("GET", "/api/workspace/skills/sym-dir/content?workspaceId=ws-1")).status).toBe(404);
			expect((await req("PATCH", "/api/workspace/skills/sym-file", { workspaceId: "ws-1", displayName: "Pwned" })).status).toBe(404);
			expect((await req("PUT", "/api/workspace/skills/sym-file/content", { workspaceId: "ws-1", content: "OVERWRITTEN" })).status).toBe(404);
			expect((await req("PUT", "/api/workspace/skills/sym-dir/content", { workspaceId: "ws-1", content: "OVERWRITTEN" })).status).toBe(404);

			expect(await readFile(secretFile, "utf-8")).toContain("TOP_SECRET_VALUE");
			expect(await readFile(join(outsideDir, "escaped-dir", "SKILL.md"), "utf-8")).toContain("DIR_SECRET");
		} finally {
			await rm(outsideDir, { recursive: true, force: true });
		}
	});
});
