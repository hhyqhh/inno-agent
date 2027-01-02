import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MAX_SKILL_MARKDOWN_BYTES, MAX_SKILL_ZIP_BYTES } from "../http-helpers.js";
import { requestJson, routeTestApp } from "../http-test-helpers.js";
import { registerSkillsRoutes, type SkillsRouteContext } from "./skills.js";

describe("POST /api/skills/upload", () => {
	const makeCtx = (overrides: Partial<SkillsRouteContext> = {}): SkillsRouteContext => ({
		skillsDir: "/tmp/unused",
		scheduleSkillsReload: vi.fn(),
		listProjectSkills: vi.fn(async () => []),
		listSkillLibrary: vi.fn(async () => []),
		importSkillFromLibrary: vi.fn(),
		installSkillZip: vi.fn(async () => ({ name: "ok", filePath: "/tmp/ok" })),
		installSkillMarkdown: vi.fn(async () => ({ name: "ok", filePath: "/tmp/ok" })),
		setSkillEnabled: vi.fn(async () => {}),
		polishSkills: vi.fn(async () => []),
		...overrides,
	} as unknown as SkillsRouteContext);

	it("rejects invalid base64 content with 400", async () => {
		const ctx = makeCtx();
		const app = routeTestApp((router) => registerSkillsRoutes(router, ctx));
		const res = await requestJson(app, "POST", "/api/skills/upload", {
			fileName: "bad.zip",
			dataBase64: "!!!@@@",
		});
		expect(res).toEqual({ status: 400, body: { error: "Invalid base64 content" } });
		expect(ctx.installSkillZip).not.toHaveBeenCalled();
	});

	it("returns 400 instead of 500 when skill package installation fails", async () => {
		const ctx = makeCtx({
			installSkillZip: vi.fn(async () => {
				throw new Error("Corrupt zip archive");
			}),
		});
		const app = routeTestApp((router) => registerSkillsRoutes(router, ctx));
		const res = await requestJson(app, "POST", "/api/skills/upload", {
			fileName: "bad.zip",
			dataBase64: Buffer.from("not-a-zip").toString("base64"),
		});
		expect(res).toEqual({ status: 400, body: { error: "Corrupt zip archive" } });
	});

	it("rejects oversized markdown skill uploads (base64 and binary) with 413", async () => {
		const ctx = makeCtx();
		const app = routeTestApp((router) => registerSkillsRoutes(router, ctx));
		const oversized = Buffer.alloc(MAX_SKILL_MARKDOWN_BYTES + 1, "a");

		const jsonRes = await requestJson(app, "POST", "/api/skills/upload", {
			fileName: "huge.md",
			dataBase64: oversized.toString("base64"),
		});
		expect(jsonRes.status).toBe(413);

		const binRes = await app.request("/api/skills/upload?fileName=huge.md", {
			method: "POST",
			headers: { "content-type": "application/octet-stream", "content-length": String(oversized.byteLength) },
			body: oversized,
		});
		expect(binRes.status).toBe(413);
		expect(ctx.installSkillMarkdown).not.toHaveBeenCalled();
	});

	it("rejects oversized skill zip uploads over 32 MiB via content-length with 413", async () => {
		const ctx = makeCtx();
		const app = routeTestApp((router) => registerSkillsRoutes(router, ctx));
		const res = await app.request("/api/skills/upload?fileName=huge.zip", {
			method: "POST",
			headers: { "content-type": "application/octet-stream", "content-length": String(MAX_SKILL_ZIP_BYTES + 1) },
			body: Buffer.from("tiny"),
		});
		expect(res.status).toBe(413);
		expect(ctx.installSkillZip).not.toHaveBeenCalled();
	});

	it("blocks symlink escapes and enforces size caps on /api/skills/:name/content", async () => {
		const skillsDir = await mkdtemp(join(tmpdir(), "inno-skills-root-"));
		const outsideDir = await mkdtemp(join(tmpdir(), "inno-skills-outside-"));
		const secretFile = join(outsideDir, "secret.md");
		await writeFile(secretFile, "OUTSIDE_SECRET", "utf-8");
		try {
			await mkdir(join(skillsDir, "ok-skill"), { recursive: true });
			await writeFile(join(skillsDir, "ok-skill", "SKILL.md"), "# OK\n", "utf-8");
			await mkdir(join(skillsDir, "sym-skill"), { recursive: true });
			await symlink(secretFile, join(skillsDir, "sym-skill", "SKILL.md"));
			await mkdir(join(skillsDir, "huge-skill"), { recursive: true });
			await writeFile(join(skillsDir, "huge-skill", "SKILL.md"), "a".repeat(MAX_SKILL_MARKDOWN_BYTES + 1), "utf-8");

			const ctx = makeCtx({ skillsDir });
			const app = routeTestApp((router) => registerSkillsRoutes(router, ctx));

			const okGet = await requestJson(app, "GET", "/api/skills/ok-skill/content");
			expect(okGet).toEqual({ status: 200, body: { name: "ok-skill", content: "# OK\n" } });

			const okPut = await requestJson(app, "PUT", "/api/skills/ok-skill/content", { content: "# Updated\n" });
			expect(okPut.status).toBe(200);
			expect(await readFile(join(skillsDir, "ok-skill", "SKILL.md"), "utf-8")).toBe("# Updated\n");

			expect((await requestJson(app, "GET", "/api/skills/sym-skill/content")).status).toBe(404);
			expect((await requestJson(app, "PUT", "/api/skills/sym-skill/content", { content: "PWNED" })).status).toBe(404);
			expect(await readFile(secretFile, "utf-8")).toBe("OUTSIDE_SECRET");

			expect((await requestJson(app, "GET", "/api/skills/huge-skill/content")).status).toBe(413);
			expect((await requestJson(app, "PUT", "/api/skills/ok-skill/content", { content: "b".repeat(MAX_SKILL_MARKDOWN_BYTES + 1) })).status).toBe(413);
		} finally {
			await rm(skillsDir, { recursive: true, force: true });
			await rm(outsideDir, { recursive: true, force: true });
		}
	});

	it.skipIf(process.platform === "win32")("blocks symlinked skill root directories on /tree, /file, and /raw", async () => {
		const skillsDir = await mkdtemp(join(tmpdir(), "inno-skills-root-sym-"));
		const outsideDir = await mkdtemp(join(tmpdir(), "inno-skills-outside-dir-"));
		const secretFile = join(outsideDir, "secret.txt");
		await writeFile(secretFile, "HOST_SECRET", "utf-8");
		try {
			await symlink(outsideDir, join(skillsDir, "escaped-skill"));
			await mkdir(join(skillsDir, "normal-skill"), { recursive: true });
			await writeFile(join(skillsDir, "normal-skill", "README.md"), "hello", "utf-8");

			const ctx = makeCtx({ skillsDir });
			const app = routeTestApp((router) => registerSkillsRoutes(router, ctx));

			expect((await requestJson(app, "GET", "/api/skills/escaped-skill/tree")).status).toBe(404);
			expect((await requestJson(app, "GET", "/api/skills/escaped-skill/file?path=secret.txt")).status).toBe(404);
			expect((await requestJson(app, "PUT", "/api/skills/escaped-skill/file", { path: "secret.txt", content: "PWNED" })).status).toBe(404);
			expect((await app.request("/api/skills/escaped-skill/raw?path=secret.txt")).status).toBe(404);
			expect(await readFile(secretFile, "utf-8")).toBe("HOST_SECRET");

			// Normal skill files and raw streaming still work, and oversized PUT /file returns 413.
			const rawRes = await app.request("/api/skills/normal-skill/raw?path=README.md");
			expect(rawRes.status).toBe(200);
			expect(await rawRes.text()).toBe("hello");
			expect((await requestJson(app, "PUT", "/api/skills/normal-skill/file", {
				path: "README.md",
				content: "x".repeat(MAX_SKILL_MARKDOWN_BYTES + 1),
			})).status).toBe(413);
		} finally {
			await rm(skillsDir, { recursive: true, force: true });
			await rm(outsideDir, { recursive: true, force: true });
		}
	});
});
