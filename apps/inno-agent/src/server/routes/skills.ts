import type { Dirent, Stats } from "node:fs";
import { access, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { basename, extname, join, relative } from "node:path";
import { Readable } from "node:stream";
import { logger } from "../../logger.js";
import type { SkillLibraryItem } from "../../content-source/types.js";
import {
	ContainedFileEscapeError,
	isWithin,
	openContainedFileAsync,
	readContainedFileAsync,
	resolveContainedPathAsync,
	writeContainedFileAsync,
} from "../../utils/path-safety.js";
import {
	canonicalTreeRoot,
	contentTypeForWorkspaceFile,
	rawFileHeaders,
	slugifySkillName,
	workspaceFileKind,
	WORKSPACE_TREE_MAX_DEPTH,
	type WorkspaceTreeNode,
} from "../../utils/file-helpers.js";
import {
	requestBodyStream,
	honoJson,
	isBinaryUpload,
	parseHonoValidatedBody,
	rejectEarlyUpload,
	type HttpApp,
} from "../hono-helpers.js";
import { JsonObjectSchema } from "../route-schemas.js";
import {
	isValidBase64,
	MAX_SKILL_MARKDOWN_BYTES,
	MAX_SKILL_ZIP_BODY_BYTES,
	skillUploadMaxBytes,
	streamBodyToTempFile,
} from "../http-helpers.js";
import type { SkillDisplayCopies, SkillDisplayInput } from "../skill-display-copy.js";

/**
 * Skill-management dependencies owned by server.ts. These helpers close over
 * server module state (skillsDir, configDir, the content source), so they are
 * injected rather than imported. A later split step may move them into a
 * shared skill-store module; until then this ctx keeps the route domain
 * behavior-identical.
 */
export interface SkillsRouteContext {
	skillsDir: string;
	scheduleSkillsReload: () => void;
	listProjectSkills: () => unknown[] | Promise<unknown[]>;
	setSkillEnabled: (name: string, enabled: boolean) => void | Promise<void>;
	installSkillZip: (fileName: string, data: Buffer) => Promise<{ name: string; filePath: string }> | { name: string; filePath: string };
	installSkillMarkdown: (fileName: string, data: Buffer) => Promise<{ name: string; filePath: string }> | { name: string; filePath: string };
	listSkillLibrary: (forceRefresh?: boolean) => Promise<SkillLibraryItem[]>;
	getSkillLibraryContent: (name: string) => Promise<string>;
	importSkillFromLibrary: (name: string) => Promise<{ name: string; filePath: string }>;
	polishSkills: (items: SkillDisplayInput[]) => Promise<SkillDisplayCopies>;
}

/**
 * /api/skills* and /api/skill-library* route domain. Returns true when the
 * request was handled. Extracted verbatim from server.ts during the P2 route
 * split — behavior unchanged.
 */
async function pathExistsAsync(filePath: string): Promise<boolean> {
	try {
		await access(filePath);
		return true;
	} catch {
		return false;
	}
}

async function statOrNullAsync(filePath: string): Promise<Stats | null> {
	try {
		return await stat(filePath);
	} catch {
		return null;
	}
}

export function registerSkillsRoutes(app: HttpApp, ctx: SkillsRouteContext) {
	const { skillsDir } = ctx;

	app.get("/api/skills", async (c) => {
		// Do not call reloadResources() here — it is queued behind the agent
		// loop, so it stalls while an LLM turn is streaming. Listing from
		// disk is enough for displaying the panel.
		return honoJson(c, 200, await ctx.listProjectSkills());
	});

	app.post("/api/skills/display-copy", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema, { maxBytes: 256 * 1024 });
		if (!Array.isArray(body.skills) || body.skills.length === 0 || body.skills.length > 20) {
			return honoJson(c, 400, { error: "skills must contain between 1 and 20 items" });
		}
		const items: SkillDisplayInput[] = [];
		for (const value of body.skills) {
			if (!value || typeof value !== "object") {
				return honoJson(c, 400, { error: "Malformed skill display-copy item" });
			}
			const item = value as Record<string, unknown>;
			const name = typeof item.name === "string" ? item.name.trim() : "";
			const description = typeof item.description === "string" ? item.description : "";
			if (!name || name.length > 200) {
				return honoJson(c, 400, { error: "Each skill needs a valid name" });
			}
			items.push({ name, description });
		}
		return honoJson(c, 200, { copies: await ctx.polishSkills(items) });
	});

	app.post("/api/skills/upload", async (c) => {
		let fileName: string;
		let data: Buffer;
		if (isBinaryUpload(c)) {
			fileName = (c.req.query("fileName") ?? "").trim();
			if (!fileName) return rejectEarlyUpload(c, 400, { error: "Missing fileName" });
			const streamed = await streamBodyToTempFile(requestBodyStream(c), {
				maxBytes: skillUploadMaxBytes(fileName),
				prefix: "inno-skill-",
			});
			try {
				if (streamed.size === 0) return honoJson(c, 400, { error: "Empty skill upload" });
				data = await readFile(streamed.tempPath);
			} finally {
				await streamed.cleanup();
			}
		} else {
			const body = await parseHonoValidatedBody(c, JsonObjectSchema, { maxBytes: MAX_SKILL_ZIP_BODY_BYTES });
			fileName = typeof body.fileName === "string" ? body.fileName : "";
			const dataBase64 = typeof body.dataBase64 === "string" ? body.dataBase64 : "";
			if (!fileName || !dataBase64) return honoJson(c, 400, { error: "Missing fileName or dataBase64" });
			if (!isValidBase64(dataBase64)) return honoJson(c, 400, { error: "Invalid base64 content" });
			data = Buffer.from(dataBase64, "base64");
			const maxSkillBytes = skillUploadMaxBytes(fileName);
			if (data.length > maxSkillBytes) {
				return honoJson(c, 413, { error: `Skill package too large (limit ${maxSkillBytes} bytes)` });
			}
		}
		const ext = extname(fileName).toLowerCase();
		let skill: { name: string; filePath: string };
		try {
			skill = ext === ".zip"
				? await ctx.installSkillZip(fileName, data)
				: await ctx.installSkillMarkdown(fileName, data);
		} catch (err) {
			logger.error({ err }, "failed to install skill package");
			return honoJson(c, 400, { error: err instanceof Error ? err.message : "Failed to install skill package" });
		}
		await ctx.setSkillEnabled(skill.name, true);
		const installed = (await ctx.listProjectSkills()).find((entry) => (entry as { name: string }).name === skill.name);
		ctx.scheduleSkillsReload();
		return honoJson(c, 201, installed ?? { name: skill.name });
	});

	app.post("/api/skills/reload", async (c) => {
		ctx.scheduleSkillsReload();
		return honoJson(c, 200, { reloaded: true, skills: await ctx.listProjectSkills() });
	});

	// --- Remote skill library (GitHub) ---
	app.get("/api/skill-library", async (c) => {
		const forceRefresh = c.req.query("refresh") === "1";
		try {
			return honoJson(c, 200, await ctx.listSkillLibrary(forceRefresh));
		} catch (err) {
			logger.warn({ err }, "failed to list skill library");
			return honoJson(c, 502, { error: err instanceof Error ? err.message : "Failed to load skill library" });
		}
	});

	app.post("/api/skill-library/import", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const skillName = typeof body.name === "string" ? body.name.trim() : "";
		if (!skillName) return honoJson(c, 400, { error: "Missing skill name" });
		try {
			const installed = await ctx.importSkillFromLibrary(skillName);
			await ctx.setSkillEnabled(installed.name, true);
			const entry = (await ctx.listProjectSkills()).find((s) => (s as { name: string }).name === installed.name);
			ctx.scheduleSkillsReload();
			return honoJson(c, 201, entry ?? { name: installed.name });
		} catch (err) {
			logger.warn({ err }, "failed to import skill from library");
			return honoJson(c, 502, { error: err instanceof Error ? err.message : "Failed to import skill" });
		}
	});

	app.get("/api/skill-library/:name/content", async (c) => {
		const skillName = c.req.param("name").trim();
		if (!skillName) return honoJson(c, 400, { error: "Missing skill name" });
		try {
			const content = await ctx.getSkillLibraryContent(skillName);
			return honoJson(c, 200, { name: skillName, content });
		} catch (err) {
			logger.warn({ err, skillName }, "failed to load remote skill content");
			return honoJson(c, 502, { error: err instanceof Error ? err.message : "Failed to load remote skill content" });
		}
	});

	app.patch("/api/skills/:name", async (c) => {
		const name = slugifySkillName(c.req.param("name"));
		const skillFile = await resolveContainedPathAsync(skillsDir, join(name, "SKILL.md"));
		if (!skillFile || !(await pathExistsAsync(skillFile))) return honoJson(c, 404, { error: "Skill not found" });
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		if (typeof body.enabled === "boolean") await ctx.setSkillEnabled(name, body.enabled);
		ctx.scheduleSkillsReload();
		return honoJson(c, 200, (await ctx.listProjectSkills()).find((entry) => (entry as { name: string }).name === name));
	});

	app.delete("/api/skills/:name", async (c) => {
		const name = slugifySkillName(c.req.param("name"));
		const skillDir = join(skillsDir, name);
		if (!(await pathExistsAsync(skillDir))) return honoJson(c, 404, { error: "Skill not found" });
		await rm(skillDir, { recursive: true, force: true });
		await ctx.setSkillEnabled(name, true);
		ctx.scheduleSkillsReload();
		return honoJson(c, 204, null);
	});

	app.get("/api/skills/:name/content", async (c) => {
		const name = slugifySkillName(c.req.param("name"));
		const relPath = join(name, "SKILL.md");
		let opened: Awaited<ReturnType<typeof openContainedFileAsync>>;
		try {
			opened = await openContainedFileAsync(skillsDir, relPath, "read");
		} catch (err) {
			if (err instanceof ContainedFileEscapeError || (err as NodeJS.ErrnoException).code === "ENOENT") {
				return honoJson(c, 404, { error: "Skill not found" });
			}
			throw err;
		}
		try {
			const info = await opened.handle.stat();
			if (!info.isFile()) return honoJson(c, 404, { error: "Skill not found" });
			if (info.size > MAX_SKILL_MARKDOWN_BYTES) {
				return honoJson(c, 413, { error: "Skill file too large" });
			}
			return honoJson(c, 200, { name, content: await opened.handle.readFile({ encoding: "utf-8" }) });
		} finally {
			await opened.handle.close();
		}
	});

	app.put("/api/skills/:name/content", async (c) => {
		const name = slugifySkillName(c.req.param("name"));
		const relPath = join(name, "SKILL.md");
		const filePath = await resolveContainedPathAsync(skillsDir, relPath);
		const prevStat = filePath ? await statOrNullAsync(filePath) : null;
		if (!filePath || !prevStat || !prevStat.isFile()) return honoJson(c, 404, { error: "Skill not found" });
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const content = typeof body.content === "string" ? body.content : "";
		if (Buffer.byteLength(content, "utf-8") > MAX_SKILL_MARKDOWN_BYTES) {
			return honoJson(c, 413, { error: "Skill file too large" });
		}
		try {
			await writeContainedFileAsync(skillsDir, relPath, content, { encoding: "utf-8" });
		} catch (err) {
			if (err instanceof ContainedFileEscapeError) return honoJson(c, 404, { error: "Skill not found" });
			throw err;
		}
		ctx.scheduleSkillsReload();
		return honoJson(c, 200, { name, saved: true });
	});

	app.get("/api/skills/:name/tree", async (c) => {
		const name = slugifySkillName(c.req.param("name"));
		const skillDir = await resolveContainedPathAsync(skillsDir, name);
		const rootStat = skillDir ? await statOrNullAsync(skillDir) : null;
		if (!skillDir || !rootStat || !rootStat.isDirectory()) return honoJson(c, 404, { error: "Skill not found" });
		const resolvedSkillDir = skillDir;
		const skillRootReal = canonicalTreeRoot(resolvedSkillDir);
		async function readSkillTree(dir: string, depth = 0, seen: ReadonlySet<string> = new Set()): Promise<WorkspaceTreeNode[]> {
			if (depth > WORKSPACE_TREE_MAX_DEPTH) return [];
			let entries: Dirent<string>[];
			try {
				entries = await readdir(dir, { withFileTypes: true });
			} catch {
				return [];
			}
			const visible = entries
				.filter((e) => !e.name.startsWith(".") && e.name !== "__MACOSX" && e.name !== "node_modules")
				.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name, "zh-CN"))
				.slice(0, 200);
			const nodes = await Promise.all(visible.map(async (entry): Promise<WorkspaceTreeNode | null> => {
				const fullPath = join(dir, entry.name);
				let real: string;
				try {
					real = await realpath(fullPath);
				} catch {
					return null;
				}
				if (!isWithin(skillRootReal, real)) return null;
				const st = await statOrNullAsync(real);
				if (!st) return null;
				const isDir = st.isDirectory();
				const node: WorkspaceTreeNode = {
					name: entry.name,
					path: relative(resolvedSkillDir, fullPath),
					type: isDir ? "directory" : "file",
					size: st.size,
					updatedAt: st.mtime.toISOString(),
				};
				if (isDir) {
					node.children = !seen.has(real)
						? await readSkillTree(fullPath, depth + 1, new Set([...seen, real]))
						: [];
				}
				return node;
			}));
			return nodes.filter((node): node is WorkspaceTreeNode => node !== null);
		}
		return honoJson(c, 200, {
			name,
			path: "",
			type: "directory",
			size: rootStat.size,
			updatedAt: rootStat.mtime.toISOString(),
			children: await readSkillTree(skillDir),
		});
	});

	app.get("/api/skills/:name/file", async (c) => {
		const name = slugifySkillName(c.req.param("name"));
		const skillDir = await resolveContainedPathAsync(skillsDir, name);
		if (!skillDir || !(await pathExistsAsync(skillDir))) return honoJson(c, 404, { error: "Skill not found" });
		const relPath = c.req.query("path") ?? "";
		const safeRel = relPath.replace(/^\/+/, "");
		const relUnderSkills = join(name, safeRel);
		const fullPath = await resolveContainedPathAsync(skillsDir, relUnderSkills);
		const st = fullPath ? await statOrNullAsync(fullPath) : null;
		if (!fullPath || !isWithin(skillDir, fullPath) || !st || !st.isFile()) return honoJson(c, 404, { error: "File not found" });
		const kind = workspaceFileKind(fullPath);
		const forceText = c.req.query("forceText") === "1";
		if (!forceText && (kind === "binary" || kind === "pdf" || kind === "image")) {
			return honoJson(c, 200, {
				path: relative(skillDir, fullPath),
				name: basename(fullPath),
				kind,
				mimeType: contentTypeForWorkspaceFile(fullPath),
				size: st.size,
				updatedAt: st.mtime.toISOString(),
				url: `/api/skills/${encodeURIComponent(name)}/raw?path=${encodeURIComponent(relative(skillDir, fullPath))}`,
			});
		}
		if (st.size > 1024 * 1024) return honoJson(c, 413, { error: "File too large" });
		try {
			return honoJson(c, 200, {
				path: relative(skillDir, fullPath),
				name: basename(fullPath),
				kind: forceText ? "text" : kind,
				mimeType: forceText ? "text/plain; charset=utf-8" : contentTypeForWorkspaceFile(fullPath),
				size: st.size,
				updatedAt: st.mtime.toISOString(),
				content: await readContainedFileAsync(skillsDir, relUnderSkills, { encoding: "utf-8" }),
			});
		} catch (err) {
			if (err instanceof ContainedFileEscapeError) return honoJson(c, 404, { error: "File not found" });
			throw err;
		}
	});

	app.put("/api/skills/:name/file", async (c) => {
		const name = slugifySkillName(c.req.param("name"));
		const skillDir = await resolveContainedPathAsync(skillsDir, name);
		if (!skillDir || !(await pathExistsAsync(skillDir))) return honoJson(c, 404, { error: "Skill not found" });
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const relPath = typeof body.path === "string" ? body.path.trim() : "";
		const content = typeof body.content === "string" ? body.content : "";
		if (!relPath) return honoJson(c, 400, { error: "Missing path" });
		if (Buffer.byteLength(content, "utf-8") > MAX_SKILL_MARKDOWN_BYTES) {
			return honoJson(c, 413, { error: "Skill file too large" });
		}
		const safeRel = relPath.replace(/^\/+/, "");
		const relUnderSkills = join(name, safeRel);
		const fullPath = await resolveContainedPathAsync(skillsDir, relUnderSkills);
		const prevStat = fullPath ? await statOrNullAsync(fullPath) : null;
		if (!fullPath || !isWithin(skillDir, fullPath) || !prevStat || !prevStat.isFile()) return honoJson(c, 404, { error: "File not found" });
		try {
			const saved = await writeContainedFileAsync(skillsDir, relUnderSkills, content, { encoding: "utf-8" });
			if (basename(fullPath) === "SKILL.md") ctx.scheduleSkillsReload();
			return honoJson(c, 200, { path: relPath, saved: true, size: saved.size, updatedAt: saved.mtime.toISOString() });
		} catch (err) {
			if (err instanceof ContainedFileEscapeError) return honoJson(c, 404, { error: "File not found" });
			throw err;
		}
	});

	app.get("/api/skills/:name/raw", async (c) => {
		const name = slugifySkillName(c.req.param("name"));
		const skillDir = await resolveContainedPathAsync(skillsDir, name);
		if (!skillDir || !(await pathExistsAsync(skillDir))) return honoJson(c, 404, { error: "Skill not found" });
		const relPath = c.req.query("path") ?? "";
		const safeRel = relPath.replace(/^\/+/, "");
		const relUnderSkills = join(name, safeRel);
		const fullPath = await resolveContainedPathAsync(skillsDir, relUnderSkills);
		if (!fullPath || !isWithin(skillDir, fullPath)) return honoJson(c, 404, { error: "File not found" });
		try {
			const opened = await openContainedFileAsync(skillsDir, relUnderSkills, "read");
			try {
				const st = await opened.handle.stat();
				if (!st.isFile()) {
					await opened.handle.close();
					return honoJson(c, 404, { error: "File not found" });
				}
				const ct = contentTypeForWorkspaceFile(fullPath);
				const rawHeaders = rawFileHeaders(fullPath, ct, st.size, { cacheControl: "no-cache" });
				const headers = Object.fromEntries(Object.entries(rawHeaders).map(([key, value]) => [key, String(value)]));
				const stream = Readable.toWeb(opened.handle.createReadStream()) as ReadableStream;
				return new Response(stream, { status: 200, headers });
			} catch (streamErr) {
				await opened.handle.close().catch(() => {});
				throw streamErr;
			}
		} catch (err) {
			if (err instanceof ContainedFileEscapeError || (err as NodeJS.ErrnoException).code === "ENOENT") {
				return honoJson(c, 404, { error: "File not found" });
			}
			throw err;
		}
	});
}
