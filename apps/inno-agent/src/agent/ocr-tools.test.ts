import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigHolder } from "./config-holder.js";
import { createOcrTools } from "./ocr-tools.js";

describe("ocr_image security", () => {
	let tempRoot: string;
	let workspaceDir: string;
	let outsideDir: string;
	let fetchSpy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		tempRoot = mkdtempSync(join(tmpdir(), "inno-ocr-security-"));
		workspaceDir = join(tempRoot, "workspace");
		outsideDir = join(tempRoot, "outside");
		fetchSpy = vi.fn();
		vi.stubGlobal("fetch", fetchSpy);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		rmSync(tempRoot, { recursive: true, force: true });
	});

	function createTool() {
		const holder = {
			current: {
				ocrApi: {
					token: "test-ocr-token",
					model: "PaddleOCR-VL-1.6",
					baseUrl: "https://paddleocr.aistudio-app.com/api/v2/ocr/jobs",
				},
			},
		} as unknown as ConfigHolder;
		return createOcrTools(holder, () => [workspaceDir])[0];
	}

	it("blocks loopback, link-local, and private metadata URLs (SSRF)", async () => {
		const tool = createTool();
		for (const url of [
			"http://127.0.0.1:3000/secret.png",
			"http://169.254.169.254/latest/meta-data",
			"https://localhost/internal.png",
			"http://[::1]/local.png",
			"http://[::ffff:127.0.0.1]/local.png",
			"http://[::ffff:a9fe:a9fe]/latest/meta-data",
			"http://[fd00::1]/ula.png",
			"http://10.0.0.5/private.png",
		]) {
			const res = await tool.execute("call-1", { filePath: url }, undefined, undefined, { cwd: workspaceDir } as never);
			expect((res.details as { error?: string }).error).toBe("submit_failed");
		}
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("blocks reading local files outside workspace and allowed dirs", async () => {
		const { mkdirSync } = await import("node:fs");
		mkdirSync(workspaceDir, { recursive: true });
		mkdirSync(outsideDir, { recursive: true });
		const outsideFile = join(outsideDir, "secret.png");
		writeFileSync(outsideFile, Buffer.from("png"));

		const tool = createTool();
		const res1 = await tool.execute("call-2", { filePath: outsideFile }, undefined, undefined, { cwd: workspaceDir } as never);
		expect((res1.details as { error?: string }).error).toBe("submit_failed");

		const res2 = await tool.execute("call-3", { filePath: "../outside/secret.png" }, undefined, undefined, { cwd: workspaceDir } as never);
		expect((res2.details as { error?: string }).error).toBe("submit_failed");
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});
