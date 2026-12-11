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
});
