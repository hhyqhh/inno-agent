import { describe, expect, it, vi } from "vitest";
import { createRemoteHostTools, createWorkerHostRpcClient } from "./worker-host-rpc.js";
import type { WorkerToMasterMessage } from "./worker-protocol.js";

describe("WorkerHostRpcClient cancellation & turn scoping", () => {
	it("rejects immediately on pre-aborted or mid-flight AbortSignal and forwards signal from remote host tools", async () => {
		const sent: WorkerToMasterMessage[] = [];
		const client = createWorkerHostRpcClient(
			(msg) => sent.push(msg),
			() => ({ sessionId: "s1", turnId: "t1" }),
		);

		const preAborted = new AbortController();
		preAborted.abort();
		await expect(client.call("mcp", "slow_tool", {}, { signal: preAborted.signal })).rejects.toThrow("aborted");
		expect(sent).toHaveLength(0);

		const tools = createRemoteHostTools(
			[{ name: "slow_tool", label: "Slow", description: "Slow tool", parameters: {} }],
			client,
			"mcp",
		);
		const ac = new AbortController();
		const runPromise = tools[0]!.execute("call-1", {}, ac.signal, undefined as never, undefined as never);
		expect(sent).toHaveLength(1);
		ac.abort();

		const result = await runPromise;
		expect((result.details as { error?: string }).error).toContain("aborted");
	});

	it("failTurn only rejects pending RPCs belonging to the matching turnId", async () => {
		let currentTurnId = "turn-a";
		const send = vi.fn();
		const client = createWorkerHostRpcClient(send, () => ({ sessionId: "s1", turnId: currentTurnId }));

		const pA = client.call("uno", "open", {});
		currentTurnId = "turn-b";
		const pB = client.call("uno", "open", {});
		const rpcIdB = (send.mock.calls[1]![0] as { rpcId: string }).rpcId;

		client.failTurn?.("turn-a", "cancelled");
		await expect(pA).rejects.toThrow("cancelled");

		client.handleResult({ type: "host_rpc:result", rpcId: rpcIdB, ok: true, data: { ok: true } });
		await expect(pB).resolves.toEqual({ ok: true });
	});
});
