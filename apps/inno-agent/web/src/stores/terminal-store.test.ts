import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
	create: vi.fn(async () => ({ id: "terminal-1", workspaceId: "workspace-1", cwd: "/workspace" })),
	close: vi.fn(async () => undefined),
}));

vi.mock("../api/terminal.js", () => ({
	createTerminalSession: apiMocks.create,
	closeTerminalSession: apiMocks.close,
	terminalWsUrl: (id: string) => `ws://example.test/${id}`,
}));

const sent: string[] = [];
let currentSocket: FakeWebSocket;
const sockets: FakeWebSocket[] = [];

class FakeWebSocket {
	static readonly OPEN = 1;
	readyState = FakeWebSocket.OPEN;
	onmessage: ((event: { data: string }) => void) | null = null;
	onopen: (() => void) | null = null;
	onclose: (() => void) | null = null;
	onerror: (() => void) | null = null;

	constructor(_url: string) {
		currentSocket = this;
		sockets.push(this);
	}

	send(value: string) { sent.push(value); }
	close() { this.readyState = 3; }
}

vi.stubGlobal("WebSocket", FakeWebSocket);

import { terminalStore } from "./terminal-store.js";

beforeEach(async () => {
	await terminalStore.disconnect();
	terminalStore.setOpen(false);
	sent.length = 0;
	sockets.length = 0;
	apiMocks.create.mockClear();
	apiMocks.close.mockClear();
});

afterEach(async () => {
	await terminalStore.disconnect();
});

describe("terminalStore code-block runs", () => {
	it("keeps a command queued while opening and connecting the Practice Lab", async () => {
		terminalStore.runCommand("python -c \"print(42)\"", "model_reply.py");
		expect(terminalStore.isOpen).toBe(true);

		await terminalStore.connect("session-1", "workspace-1");
		expect(sent).toEqual([]);

		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(sent.map((value) => JSON.parse(value))).toEqual([{
			type: "run",
			command: "python -c \"print(42)\"",
			sourceFile: "model_reply.py",
		}]);
	});

	it("sends immediately while a previous run is still executing", async () => {
		await terminalStore.connect("session-1", "workspace-1");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "run_started", runId: "r1", command: "first" }) });
		expect(terminalStore.status).toBe("running");
		sent.length = 0;

		terminalStore.runCommand("python -c \"print(2)\"");
		expect(sent.map((value) => JSON.parse(value))).toEqual([{
			type: "run",
			command: "python -c \"print(2)\"",
			sourceFile: undefined,
		}]);
	});

	it("flushes every queued command in order once the socket is ready", async () => {
		terminalStore.runCommand("python -c \"print(1)\"");
		terminalStore.runCommand("python -c \"print(2)\"");

		await terminalStore.connect("session-1", "workspace-1");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(sent.map((value) => JSON.parse(value).command)).toEqual([
			"python -c \"print(1)\"",
			"python -c \"print(2)\"",
		]);
	});

	it("drops the queue when the terminal session cannot be created", async () => {
		terminalStore.runCommand("python -c \"print(1)\"");
		apiMocks.create.mockRejectedValueOnce(new Error("boom"));
		await terminalStore.connect("session-1", "workspace-1");
		expect(terminalStore.status).toBe("error");

		// A later, unrelated connect must not resurrect the stale command.
		await terminalStore.connect("session-2", "workspace-2");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(sent).toEqual([]);
	});

	it("drops the queue when the socket errors before ready", async () => {
		terminalStore.runCommand("python -c \"print(1)\"");
		await terminalStore.connect("session-1", "workspace-1");
		currentSocket.onerror?.();
		expect(terminalStore.status).toBe("error");

		await terminalStore.connect("session-2", "workspace-2");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(sent).toEqual([]);
	});

	// Regression: React StrictMode mounts TerminalView twice, firing two
	// connect() calls that interleave. The superseded attempt must clean up
	// its server-side session and never touch shared state afterwards.
	it("survives a StrictMode-style double connect with the queue intact", async () => {
		terminalStore.runCommand("python -c \"print(1)\"");
		await Promise.all([
			terminalStore.connect("session-1", "workspace-1"),
			terminalStore.connect("session-1", "workspace-1"),
		]);

		// Exactly one live socket; the superseded session was closed server-side.
		expect(sockets.length).toBe(1);
		expect(apiMocks.close).toHaveBeenCalledTimes(1);
		expect(terminalStore.status).toBe("connecting");

		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(sent.map((value) => JSON.parse(value).command)).toEqual(["python -c \"print(1)\""]);
	});

	// Regression: a replaced socket's error event used to set status "error"
	// and wipe the queue while the replacement connection was live.
	it("ignores error/close/message events from a replaced socket", async () => {
		await terminalStore.connect("session-1", "workspace-1");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		const stale = currentSocket;

		await terminalStore.connect("session-2", "workspace-2");
		expect(currentSocket).not.toBe(stale);
		expect(terminalStore.status).toBe("connecting");

		stale.onerror?.();
		expect(terminalStore.status).toBe("connecting");
		expect(terminalStore.error).toBe("");

		stale.onclose?.();
		expect(terminalStore.status).toBe("connecting");

		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(terminalStore.status).toBe("connected");
	});

	it("revives a disconnected session on the next Run click", async () => {
		await terminalStore.connect("session-1", "workspace-1");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });

		// Socket dies (backend restart, network drop).
		const dead = currentSocket;
		dead.close();
		dead.onclose?.();
		expect(terminalStore.status).toBe("disconnected");

		terminalStore.runCommand("python -c \"print(9)\"");
		await vi.waitFor(() => expect(currentSocket).not.toBe(dead));
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(sent.map((value) => JSON.parse(value).command)).toEqual(["python -c \"print(9)\""]);
	});
});

describe("terminalStore app resume", () => {
	// Mobile browsers kill sockets while suspended without firing close; the
	// store still believes it is connected. Resume must reconnect the drawer.
	it("reconnects a silently killed socket when the drawer is open", async () => {
		terminalStore.setOpen(true);
		await terminalStore.connect("session-1", "workspace-1");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		const dead = currentSocket;
		dead.close(); // no onclose event — the page was suspended
		expect(terminalStore.status).toBe("connected");

		terminalStore.handleAppResume();
		await vi.waitFor(() => expect(currentSocket).not.toBe(dead));
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(terminalStore.status).toBe("connected");
	});

	it("leaves a healthy open socket alone on resume", async () => {
		terminalStore.setOpen(true);
		await terminalStore.connect("session-1", "workspace-1");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		const live = currentSocket;

		terminalStore.handleAppResume();
		expect(currentSocket).toBe(live);
		expect(terminalStore.status).toBe("connected");
	});

	it("does nothing on resume while the drawer is closed", async () => {
		await terminalStore.connect("session-1", "workspace-1");
		currentSocket.close();
		const socketCount = sockets.length;

		terminalStore.handleAppResume();
		expect(sockets.length).toBe(socketCount);
	});
});

describe("terminalStore multi-tab & per-tab docking", () => {
	it("docks and undocks individual tabs independently while preserving other drawer tabs", async () => {
		const tab1 = terminalStore.createTab("drawer")!;
		const tab2 = terminalStore.createTab("drawer")!;
		expect(terminalStore.drawerTabs.map((t) => t.id)).toEqual([tab1, tab2]);
		expect(terminalStore.drawerOpen).toBe(true);

		// Dock only tab2 into the workspace; tab1 stays in the bottom drawer.
		expect(terminalStore.dockTab(tab2)).toBe(true);
		expect(terminalStore.dockedTabs.map((t) => t.id)).toEqual([tab2]);
		expect(terminalStore.drawerTabs.map((t) => t.id)).toEqual([tab1]);
		expect(terminalStore.drawerOpen).toBe(true);
		expect(terminalStore.activeDrawerTab?.id).toBe(tab1);
		expect(terminalStore.activeDockedTab?.id).toBe(tab2);

		// Dock tab1 too — drawer collapses automatically when empty.
		expect(terminalStore.dockTab(tab1)).toBe(true);
		expect(terminalStore.drawerTabs).toEqual([]);
		expect(terminalStore.drawerOpen).toBe(false);
		expect(terminalStore.dockedTabs.map((t) => t.id)).toEqual([tab1, tab2]);

		// Undock tab2 back to the drawer; tab1 stays docked.
		expect(terminalStore.undockTab(tab2)).toBe(true);
		expect(terminalStore.drawerOpen).toBe(true);
		expect(terminalStore.activeDrawerTab?.id).toBe(tab2);
		expect(terminalStore.dockedTabs.map((t) => t.id)).toEqual([tab1]);
		expect(terminalStore.activeDockedTab?.id).toBe(tab1);
	});

	it("retains output buffer per tab across dock/undock and clears cleanly", async () => {
		const tab1 = terminalStore.createTab("drawer")!;
		const tab2 = terminalStore.createTab("docked")!;
		await terminalStore.connectTab(tab1, "session-1", "workspace-1");
		const ws1 = currentSocket;
		await terminalStore.connectTab(tab2, "session-1", "workspace-1");
		const ws2 = currentSocket;

		ws1.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		ws2.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		ws1.onmessage?.({ data: JSON.stringify({ type: "output", data: "hello from tab 1\r\n" }) });
		ws2.onmessage?.({ data: JSON.stringify({ type: "output", data: "hello from tab 2\r\n" }) });

		terminalStore.dockTab(tab1);
		expect(terminalStore.getBuffer(tab1)).toBe("hello from tab 1\r\n");
		expect(terminalStore.getBuffer(tab2)).toBe("hello from tab 2\r\n");

		terminalStore.clearTab(tab1);
		expect(terminalStore.getBuffer(tab1)).toBe("");
		expect(terminalStore.getBuffer(tab2)).toBe("hello from tab 2\r\n");
	});

	it("compacts surviving terminal tab numbers sequentially after closing earlier tabs", async () => {
		const tab1 = terminalStore.createTab("docked")!;
		const tab2 = terminalStore.createTab("docked")!;
		const tab3 = terminalStore.createTab("drawer")!;
		expect(terminalStore.tabs.map((tab) => ({ id: tab.id, number: tab.number }))).toEqual([
			{ id: tab1, number: 1 },
			{ id: tab2, number: 2 },
			{ id: tab3, number: 3 },
		]);

		await terminalStore.closeTab(tab1);
		expect(terminalStore.tabs.map((tab) => ({ id: tab.id, number: tab.number }))).toEqual([
			{ id: tab2, number: 1 },
			{ id: tab3, number: 2 },
		]);

		const tab4 = terminalStore.createTab("docked")!;
		expect(terminalStore.tabs.map((tab) => ({ id: tab.id, number: tab.number }))).toEqual([
			{ id: tab2, number: 1 },
			{ id: tab3, number: 2 },
			{ id: tab4, number: 3 },
		]);
	});
});
