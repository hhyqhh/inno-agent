import { describe, expect, it, vi } from "vitest";
import {
	createMasterHostRpcDispatcher,
	createRemoteHostTools,
	createRemoteL2IndexWriter,
	createRemoteWorkerHost,
	createWorkerHostRpcClient,
} from "./worker-host-rpc.js";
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

describe("Worker memory HostRpc", () => {
	it("forwards searches, preferred sessions and trace extraction without a local write service", async () => {
		const sent: WorkerToMasterMessage[] = [];
		const client = createWorkerHostRpcClient((msg) => sent.push(msg));
		const host = createRemoteWorkerHost(client);
		const results = [
			host.l3.recall("momentum", "active", { preferredSessionIds: new Set(["related"]) }),
			host.l3.searchLexical("term", 8),
			host.extractSessionTrace("abc.jsonl"),
		];
		expect(sent).toMatchObject([
			{ service: "l3", method: "recall", params: { query: "momentum", excludeSessionId: "active", preferredSessionIds: ["related"] } },
			{ service: "l3", method: "searchLexical", params: { query: "term", limit: 8 } },
			{ service: "skills", method: "extractSessionTrace", params: { sessionId: "abc.jsonl" } },
		]);
		for (const msg of sent) {
			if (msg.type !== "host_rpc:call") throw new Error("Expected HostRpc call");
			client.handleResult({ type: "host_rpc:result", rpcId: msg.rpcId, ok: true, data: msg.service === "l3" ? [] : null });
		}
		expect(await Promise.all(results)).toEqual([[], [], null]);
	});
});

describe("L2 HostRpc writer & dispatcher", () => {
	it("routes l2 HostRpc calls to onL2Call and fails clearly when unconfigured", async () => {
		const unconfigured = createMasterHostRpcDispatcher();
		await expect(unconfigured("l2", "reconcile")).rejects.toThrow("L2 HostRpc handler not configured");

		const onL2Call = vi.fn().mockResolvedValue({ ok: true });
		const configured = createMasterHostRpcDispatcher({ onL2Call });
		await expect(
			configured("l2", "indexPageByPath", { wikiPath: "wiki/sources/a.md" }, { sessionId: "s1" }),
		).resolves.toEqual({ ok: true });
		expect(onL2Call).toHaveBeenCalledWith("indexPageByPath", { wikiPath: "wiki/sources/a.md" }, { sessionId: "s1" });
	});

	it("proxies indexPageByPath and keeps reconcile non-throwing on RPC errors", async () => {
		const sent: WorkerToMasterMessage[] = [];
		const client = createWorkerHostRpcClient(
			(msg) => sent.push(msg),
			() => ({ sessionId: "s1", turnId: "t1" }),
		);
		const writer = createRemoteL2IndexWriter(client);

		const indexPromise = writer.indexPageByPath("wiki/sources/demo.md");
		expect(sent[0]).toMatchObject({
			type: "host_rpc:call",
			service: "l2",
			method: "indexPageByPath",
			params: { wikiPath: "wiki/sources/demo.md" },
		});
		client.handleResult({
			type: "host_rpc:result",
			rpcId: (sent[0] as { rpcId: string }).rpcId,
			ok: true,
			data: { ok: true },
		});
		await expect(indexPromise).resolves.toBeUndefined();

		const reconcileOk = writer.reconcile();
		client.handleResult({
			type: "host_rpc:result",
			rpcId: (sent[1] as { rpcId: string }).rpcId,
			ok: true,
			data: { ok: true },
		});
		await expect(reconcileOk).resolves.toBe(true);

		const reconcileErr = writer.reconcile();
		client.handleResult({
			type: "host_rpc:result",
			rpcId: (sent[2] as { rpcId: string }).rpcId,
			ok: false,
			error: "Master unavailable",
		});
		await expect(reconcileErr).resolves.toBe(false);
	});
});
