import { describe, expect, it, vi } from "vitest";
import { FeishuAPI, type StreamingCardState } from "./feishu-api.js";
import { createStreamingCardSession } from "./streaming-card.js";

describe("Feishu streaming settlement", () => {
	it("waits for the previous card and sends the terminal snapshot exactly once", async () => {
		const api = new FeishuAPI({ appId: "test", appSecret: "test" });
		let release!: () => void;
		const pending = new Promise<void>((resolve) => { release = resolve; });
		const patches: StreamingCardState[] = [];
		vi.spyOn(api, "buildStreamingCard").mockImplementation((state) => structuredClone(state));
		vi.spyOn(api, "patchCard").mockImplementation(async (_, card) => {
			const snapshot = card as StreamingCardState;
			patches.push(snapshot);
			if (!snapshot.isComplete) await pending;
		});
		const session = createStreamingCardSession(api, "m1");
		session.toolStart("read", "t");
		session.toolEnd("t");
		session.appendAnswer("answer");
		const finish = session.finalize();
		expect(patches).toHaveLength(1);
		release();
		await Promise.all([finish, session.finalize()]);
		expect(patches.map((c) => c.isComplete)).toEqual([false, true]);
		expect(patches[1].answerText).toBe("answer");
		expect(patches[1].toolCalls[0].status).toBe("done");
	});

	it("rejects a failed SDK business response", async () => {
		const api = new FeishuAPI({ appId: "test", appSecret: "test" });
		vi.spyOn(api.client.im.v1.message, "patch").mockResolvedValue({ code: 230001, msg: "bad card" });
		await expect(api.patchCard("m2", {})).rejects.toThrow(/230001/);
	});
});
