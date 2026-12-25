import { describe, expect, it, vi } from "vitest";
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
});
