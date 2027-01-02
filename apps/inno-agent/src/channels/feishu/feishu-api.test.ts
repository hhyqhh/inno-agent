import { mkdtemp, readdir, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FeishuAPI, MAX_FEISHU_FILE_BYTES } from "./feishu-api.js";
import { FeishuChannel } from "./feishu-channel.js";

describe("Feishu file size caps", () => {
	const dirs: string[] = [];

	afterEach(async () => {
		for (const dir of dirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("rejects sendFile above MAX_FEISHU_FILE_BYTES before calling upload APIs", async () => {
		const dir = await mkdtemp(join(tmpdir(), "inno-feishu-api-"));
		dirs.push(dir);
		const filePath = join(dir, "huge.bin");
		await writeFile(filePath, "");
		await truncate(filePath, MAX_FEISHU_FILE_BYTES + 1);

		const api = new FeishuAPI({ appId: "app", appSecret: "secret" });
		const fileCreate = vi.spyOn(api.client.im.v1.file, "create").mockResolvedValue({ file_key: "fk" } as never);
		const imageCreate = vi.spyOn(api.client.im.v1.image, "create").mockResolvedValue({ image_key: "ik" } as never);

		await expect(api.sendFile("chat-1", filePath, "huge.bin")).rejects.toThrow(/exceeds/i);
		expect(fileCreate).not.toHaveBeenCalled();
		expect(imageCreate).not.toHaveBeenCalled();
	});

	it("aborts oversized streamed file downloads and removes the partial file", async () => {
		const dir = await mkdtemp(join(tmpdir(), "inno-feishu-dl-"));
		dirs.push(dir);
		const channel = new FeishuChannel({ appId: "app", appSecret: "secret" }, dir);
		const chunk = Buffer.alloc(16 * 1024 * 1024);
		let calls = 0;
		const stream = new Readable({
			read() {
				if (calls++ < 3) this.push(chunk);
				else this.push(null);
			},
		});
		const api = (channel as unknown as { api: FeishuAPI }).api;
		vi.spyOn(api.client.im.v1.messageResource, "get").mockResolvedValue({
			getReadableStream: () => stream,
		} as never);

		const download = await (
			channel as unknown as {
				downloadResource: (m: string, k: string, t: "file", n: string) => Promise<unknown>;
			}
		).downloadResource("msg-1", "key-1", "file", "oversized.bin");
		expect(download).toBeNull();
		const remaining = await readdir(join(dir, "downloads"));
		expect(remaining).toEqual([]);
	});
});
