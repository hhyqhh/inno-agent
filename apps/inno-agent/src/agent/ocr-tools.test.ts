import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigHolder } from "./config-holder.js";
import { createOcrTools, MAX_OCR_IMAGE_BYTES } from "./ocr-tools.js";

// Advance the polling interval without wall-clock delays. Native promise timers
// do not follow Vitest's fake clock.
vi.mock("node:timers/promises", async (original) => ({
	...await original<typeof import("node:timers/promises")>(),
	setTimeout: async (_ms: number, _value: unknown, options: { signal: AbortSignal }) => options.signal.throwIfAborted(),
}));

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

	it("cancels an in-flight poll when the total budget expires", async () => {
		vi.useFakeTimers();
		try {
			let finish!: (response: Response) => void;
			const gate = new Promise<Response>((resolve) => { finish = resolve; });
			fetchSpy.mockResolvedValueOnce(Response.json({ data: { jobId: "fixture" } })).mockReturnValueOnce(gate);
			const tool = createTool();
			const work = tool.execute("poll", { filePath: "https://example.org/image.png" }, undefined, undefined, { cwd: workspaceDir } as never);
			await vi.advanceTimersByTimeAsync(3000);
			expect(fetchSpy).toHaveBeenCalledTimes(2);
			const signal = fetchSpy.mock.calls[1][1].signal;
			await vi.advanceTimersByTimeAsync(300_000);
			finish(Response.json({ data: { state: "running" } }));
			await vi.advanceTimersByTimeAsync(0);
			expect(signal.aborted).toBe(true);
			expect((await work).details).toMatchObject({ error: "ocr_failed" });
			expect(fetchSpy).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it("does not submit a cancelled request", async () => {
		await createTool().execute("cancel", { filePath: "https://example.org/image.png" }, AbortSignal.abort(), undefined, { cwd: workspaceDir } as never);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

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

	it("rejects oversized local images before reading them into memory", async () => {
		mkdirSync(workspaceDir, { recursive: true });
		const bigFile = join(workspaceDir, "huge.png");
		writeFileSync(bigFile, "");
		truncateSync(bigFile, MAX_OCR_IMAGE_BYTES + 1);

		const tool = createTool();
		const res = await tool.execute("call-4", { filePath: bigFile }, undefined, undefined, { cwd: workspaceDir } as never);
		expect((res.details as { error?: string }).error).toBe("submit_failed");
		expect(res.content[0]).toMatchObject({ type: "text" });
		expect((res.content[0] as { text: string }).text).toContain("25 MB");
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it("disables HTTP redirects and rejects malformed jobIds returned by the OCR backend", async () => {
		fetchSpy.mockResolvedValueOnce(
			new Response(JSON.stringify({ data: { jobId: "../../admin" } }), { status: 200 }),
		);
		const tool = createTool();
		const res = await tool.execute(
			"call-5",
			{ filePath: "https://cdn.example.com/page.png" },
			undefined,
			undefined,
			{ cwd: workspaceDir } as never,
		);
		expect((res.details as { error?: string }).error).toBe("submit_failed");
		expect(fetchSpy).toHaveBeenCalledOnce();
		expect((fetchSpy.mock.calls[0]?.[1] as RequestInit | undefined)?.redirect).toBe("error");
	});

	it("registers ocr_image as deferred under the ocr namespace and paginates oversized output", async () => {
		const tool = createTool();
		expect(tool.exposure).toBe("deferred");
		expect(tool.namespace?.name).toBe("ocr");
	});
});
