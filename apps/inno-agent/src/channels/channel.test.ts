import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ChannelRegistry, type ChatChannel } from "./channel.js";

function stubChannel(name: string): ChatChannel {
	return {
		name,
		verify: async () => true,
		parse: async () => null,
		reply: async () => {},
		push: async () => {},
	};
}

describe("ChannelRegistry", () => {
	it("registers and unregisters channels cleanly", () => {
		const registry = new ChannelRegistry();
		const feishu = stubChannel("feishu");
		const qq = stubChannel("qq");

		registry.register(feishu);
		registry.register(qq);
		expect(registry.get("feishu")).toBe(feishu);
		expect(registry.all().map((c) => c.name)).toEqual(["feishu", "qq"]);

		expect(registry.unregister("feishu")).toBe(true);
		expect(registry.unregister("feishu")).toBe(false);
		expect(registry.get("feishu")).toBeUndefined();
		expect(registry.all().map((c) => c.name)).toEqual(["qq"]);
	});

	it("persists verified chatIds in authorized-targets.json across restarts", async () => {
		const dir = mkdtempSync(join(tmpdir(), "inno-ch-allow-"));
		try {
			const defaultPath = join(dir, "default-targets.json");
			const first = new ChannelRegistry(defaultPath);
			first.setDefaultTarget({ channel: "feishu", chatId: "oc_owner_a" });
			first.setDefaultTarget({ channel: "feishu", chatId: "oc_group_b" });
			expect(first.isAuthorizedTarget("feishu", "oc_owner_a")).toBe(true);
			expect(first.isAuthorizedTarget("feishu", "oc_group_b")).toBe(true);
			expect(first.isAuthorizedTarget("feishu", "oc_stranger")).toBe(false);
			expect(first.isAuthorizedTarget("wechat", "oc_owner_a")).toBe(false);

			// Allow async scheduleJsonUpdate to flush before reloading.
			await new Promise((resolve) => setTimeout(resolve, 60));
			const reloaded = new ChannelRegistry(defaultPath);
			expect(reloaded.getDefaultTarget("feishu")).toEqual({ channel: "feishu", chatId: "oc_group_b" });
			expect(reloaded.isAuthorizedTarget("feishu", "oc_owner_a")).toBe(true);
			expect(reloaded.isAuthorizedTarget("feishu", "oc_group_b")).toBe(true);
			expect(reloaded.isAuthorizedTarget("feishu", "oc_stranger")).toBe(false);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
