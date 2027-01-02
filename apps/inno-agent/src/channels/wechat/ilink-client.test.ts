import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ILinkClient } from "./ilink-client.js";

afterEach(() => { vi.unstubAllGlobals(); });

it("surfaces application errors from both send and poll", async () => {
	const home = await mkdtemp(join(tmpdir(), "ilink-review-"));
	try {
		const client = new ILinkClient(join(home, "token.json"));
		vi.stubGlobal("fetch", vi.fn(async () => Response.json({ errcode: 42, errmsg: "fixture" })));
		await expect(client.sendText("target", "test")).rejects.toThrow("42");
		await expect(client.getUpdates()).rejects.toThrow("42");
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

it("keeps the persisted cursor until the delivered batch is acknowledged", async () => {
	const home = await mkdtemp(join(tmpdir(), "ilink-cursor-"));
	try {
		const path = join(home, "token.json");
		const buffers: string[] = [];
		vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
			buffers.push(JSON.parse(init.body).get_updates_buf);
			return Response.json({ msgs: [], get_updates_buf: "next" });
		}));
		const client = new ILinkClient(path);
		const batch = await client.getUpdates();
		await new ILinkClient(path).getUpdates();
		await client.acknowledgeUpdates(batch.cursor!);
		await new ILinkClient(path).getUpdates();
		expect(buffers).toEqual(["", "", "next"]);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});
