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

import { useTerminalStore } from "./terminal-store.js";

const statusOf = () => useTerminalStore.getState().primaryTab?.status ?? "idle";
const errorOf = () => useTerminalStore.getState().primaryTab?.error ?? "";

beforeEach(async () => {
	await useTerminalStore.getState().disconnect();
	useTerminalStore.getState().setOpen(false);
	sent.length = 0;
	sockets.length = 0;
	apiMocks.create.mockClear();
	apiMocks.close.mockClear();
});

afterEach(async () => {
	await useTerminalStore.getState().disconnect();
});

describe("useTerminalStore code-block runs", () => {
	it("keeps a command queued while opening and connecting the Practice Lab", async () => {
		useTerminalStore.getState().runCommand("python -c \"print(42)\"", "model_reply.py");
		expect(useTerminalStore.getState().drawerOpen).toBe(true);

		await useTerminalStore.getState().connect("session-1", "workspace-1");
		expect(sent).toEqual([]);

		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(sent.map((value) => JSON.parse(value))).toEqual([{
			type: "run",
			command: "python -c \"print(42)\"",
			sourceFile: "model_reply.py",
		}]);
	});

	it("sends immediately while a previous run is still executing", async () => {
		await useTerminalStore.getState().connect("session-1", "workspace-1");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "run_started", runId: "r1", command: "first" }) });
		expect(statusOf()).toBe("running");
		sent.length = 0;

		useTerminalStore.getState().runCommand("python -c \"print(2)\"");
		expect(sent.map((value) => JSON.parse(value))).toEqual([{
			type: "run",
			command: "python -c \"print(2)\"",
			sourceFile: undefined,
		}]);
	});

	it("flushes every queued command in order once the socket is ready", async () => {
		useTerminalStore.getState().runCommand("python -c \"print(1)\"");
		useTerminalStore.getState().runCommand("python -c \"print(2)\"");

		await useTerminalStore.getState().connect("session-1", "workspace-1");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(sent.map((value) => JSON.parse(value).command)).toEqual([
			"python -c \"print(1)\"",
			"python -c \"print(2)\"",
		]);
	});

	it("drops the queue when the terminal session cannot be created", async () => {
		useTerminalStore.getState().runCommand("python -c \"print(1)\"");
		apiMocks.create.mockRejectedValueOnce(new Error("boom"));
		await useTerminalStore.getState().connect("session-1", "workspace-1");
		expect(statusOf()).toBe("error");

		// A later, unrelated connect must not resurrect the stale command.
		await useTerminalStore.getState().connect("session-2", "workspace-2");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(sent).toEqual([]);
	});

	it("drops the queue when the socket errors before ready", async () => {
		useTerminalStore.getState().runCommand("python -c \"print(1)\"");
		await useTerminalStore.getState().connect("session-1", "workspace-1");
		currentSocket.onerror?.();
		expect(statusOf()).toBe("error");

		await useTerminalStore.getState().connect("session-2", "workspace-2");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(sent).toEqual([]);
	});

	// Regression: React StrictMode mounts TerminalView twice, firing two
	// connect() calls that interleave. Generation is reserved BEFORE teardown,
	// so the superseded first attempt exits before creating a duplicate PTY.
	it("survives a StrictMode-style double connect with the queue intact", async () => {
		useTerminalStore.getState().runCommand("python -c \"print(1)\"");
		await Promise.all([
			useTerminalStore.getState().connect("session-1", "workspace-1"),
			useTerminalStore.getState().connect("session-1", "workspace-1"),
		]);

		// Exactly one live socket and one server session (no wasted duplicate PTY).
		expect(sockets.length).toBe(1);
		expect(apiMocks.create).toHaveBeenCalledTimes(1);
		expect(apiMocks.close).not.toHaveBeenCalled();
		expect(statusOf()).toBe("connecting");

		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(sent.map((value) => JSON.parse(value).command)).toEqual(["python -c \"print(1)\""]);
	});

	it("closes an orphaned PTY when superseded mid-createTerminalSession", async () => {
		let resolveFirst!: (val: { id: string; workspaceId: string; cwd: string }) => void;
		apiMocks.create
			.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
			.mockResolvedValueOnce({ id: "terminal-2", workspaceId: "workspace-2", cwd: "/workspace-2" });

		const first = useTerminalStore.getState().connect("session-1", "workspace-1");
		await vi.waitFor(() => expect(apiMocks.create).toHaveBeenCalledTimes(1));

		const second = useTerminalStore.getState().connect("session-2", "workspace-2");
		await second;
		resolveFirst({ id: "terminal-1", workspaceId: "workspace-1", cwd: "/workspace-1" });
		await first;

		expect(apiMocks.close).toHaveBeenCalledWith("terminal-1");
		expect(sockets.length).toBe(1);
		expect(useTerminalStore.getState().primaryTab?.innoSessionId).toBe("session-2");
	});

	it("does not let a slow teardown superseding connectTab clobber a newer session", async () => {
		apiMocks.create.mockResolvedValueOnce({ id: "term-old", workspaceId: "workspace-0", cwd: "/old" });
		await useTerminalStore.getState().connect("session-0", "workspace-0");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/old" }) });

		let resolveClose!: () => void;
		apiMocks.close.mockImplementationOnce(() => new Promise<undefined>((resolve) => { resolveClose = () => resolve(undefined); }));
		apiMocks.create.mockResolvedValueOnce({ id: "term-new", workspaceId: "workspace-2", cwd: "/new" });

		const staleConnect = useTerminalStore.getState().connect("session-1", "workspace-1");
		await vi.waitFor(() => expect(apiMocks.close).toHaveBeenCalledWith("term-old"));

		// A newer connect arrives while staleConnect is still awaiting closeTerminalSession("term-old").
		const winnerConnect = useTerminalStore.getState().connect("session-2", "workspace-2");
		await winnerConnect;
		resolveClose();
		await staleConnect;

		expect(useTerminalStore.getState().primaryTab?.innoSessionId).toBe("session-2");
		expect(apiMocks.create).toHaveBeenCalledTimes(2);
	});

	// Regression: a replaced socket's error event used to set status "error"
	// and wipe the queue while the replacement connection was live.
	it("ignores error/close/message events from a replaced socket", async () => {
		await useTerminalStore.getState().connect("session-1", "workspace-1");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		const stale = currentSocket;

		await useTerminalStore.getState().connect("session-2", "workspace-2");
		expect(currentSocket).not.toBe(stale);
		expect(statusOf()).toBe("connecting");

		stale.onerror?.();
		expect(statusOf()).toBe("connecting");
		expect(errorOf()).toBe("");

		stale.onclose?.();
		expect(statusOf()).toBe("connecting");

		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(statusOf()).toBe("connected");
	});

	it("revives a disconnected session on the next Run click", async () => {
		await useTerminalStore.getState().connect("session-1", "workspace-1");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });

		// Socket dies (backend restart, network drop).
		const dead = currentSocket;
		dead.close();
		dead.onclose?.();
		expect(statusOf()).toBe("disconnected");

		useTerminalStore.getState().runCommand("python -c \"print(9)\"");
		await vi.waitFor(() => expect(currentSocket).not.toBe(dead));
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(sent.map((value) => JSON.parse(value).command)).toEqual(["python -c \"print(9)\""]);
	});
});

describe("useTerminalStore app resume", () => {
	// Mobile browsers kill sockets while suspended without firing close; the
	// store still believes it is connected. Resume must reconnect the drawer.
	it("reconnects a silently killed socket when the drawer is open", async () => {
		useTerminalStore.getState().setOpen(true);
		await useTerminalStore.getState().connect("session-1", "workspace-1");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		const dead = currentSocket;
		dead.close(); // no onclose event — the page was suspended
		expect(statusOf()).toBe("connected");

		useTerminalStore.getState().handleAppResume();
		await vi.waitFor(() => expect(currentSocket).not.toBe(dead));
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		expect(statusOf()).toBe("connected");
	});

	it("leaves a healthy open socket alone on resume", async () => {
		useTerminalStore.getState().setOpen(true);
		await useTerminalStore.getState().connect("session-1", "workspace-1");
		currentSocket.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		const live = currentSocket;

		useTerminalStore.getState().handleAppResume();
		expect(currentSocket).toBe(live);
		expect(statusOf()).toBe("connected");
	});

	it("does nothing on resume while the drawer is closed", async () => {
		await useTerminalStore.getState().connect("session-1", "workspace-1");
		currentSocket.close();
		const socketCount = sockets.length;

		useTerminalStore.getState().handleAppResume();
		expect(sockets.length).toBe(socketCount);
	});
});

describe("useTerminalStore multi-tab & per-tab docking", () => {
	it("docks and undocks individual tabs independently while preserving other drawer tabs", async () => {
		const tab1 = useTerminalStore.getState().createTab("drawer")!;
		const tab2 = useTerminalStore.getState().createTab("drawer")!;
		expect(useTerminalStore.getState().drawerTabs.map((t) => t.id)).toEqual([tab1, tab2]);
		expect(useTerminalStore.getState().drawerOpen).toBe(true);

		// Dock only tab2 into the workspace; tab1 stays in the bottom drawer.
		expect(useTerminalStore.getState().dockTab(tab2)).toBe(true);
		expect(useTerminalStore.getState().dockedTabs.map((t) => t.id)).toEqual([tab2]);
		expect(useTerminalStore.getState().drawerTabs.map((t) => t.id)).toEqual([tab1]);
		expect(useTerminalStore.getState().drawerOpen).toBe(true);
		expect(useTerminalStore.getState().activeDrawerTab?.id).toBe(tab1);
		expect(useTerminalStore.getState().activeDockedTab?.id).toBe(tab2);

		// Dock tab1 too — drawer collapses automatically when empty.
		expect(useTerminalStore.getState().dockTab(tab1)).toBe(true);
		expect(useTerminalStore.getState().drawerTabs).toEqual([]);
		expect(useTerminalStore.getState().drawerOpen).toBe(false);
		expect(useTerminalStore.getState().dockedTabs.map((t) => t.id)).toEqual([tab1, tab2]);

		// Undock tab2 back to the drawer; tab1 stays docked.
		expect(useTerminalStore.getState().undockTab(tab2)).toBe(true);
		expect(useTerminalStore.getState().drawerOpen).toBe(true);
		expect(useTerminalStore.getState().activeDrawerTab?.id).toBe(tab2);
		expect(useTerminalStore.getState().dockedTabs.map((t) => t.id)).toEqual([tab1]);
		expect(useTerminalStore.getState().activeDockedTab?.id).toBe(tab1);
	});

	it("retains output buffer per tab across dock/undock and clears cleanly without notifying Zustand subscribers", async () => {
		const tab1 = useTerminalStore.getState().createTab("drawer")!;
		const tab2 = useTerminalStore.getState().createTab("docked")!;
		await useTerminalStore.getState().connectTab(tab1, "session-1", "workspace-1");
		const ws1 = currentSocket;
		await useTerminalStore.getState().connectTab(tab2, "session-1", "workspace-1");
		const ws2 = currentSocket;

		ws1.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });
		ws2.onmessage?.({ data: JSON.stringify({ type: "ready", cwd: "/workspace" }) });

		const stateListener = vi.fn();
		const unsubState = useTerminalStore.subscribe(stateListener);
		const tabOutputs: Array<{ tabId: string; data: string }> = [];
		const unsubOut = useTerminalStore.getState().onTabOutput((ev) => tabOutputs.push(ev));

		ws1.onmessage?.({ data: JSON.stringify({ type: "output", data: "hello from tab 1\r\n" }) });
		ws2.onmessage?.({ data: JSON.stringify({ type: "output", data: "hello from tab 2\r\n" }) });
		expect(stateListener).not.toHaveBeenCalled();
		expect(tabOutputs).toEqual([
			{ tabId: tab1, data: "hello from tab 1\r\n" },
			{ tabId: tab2, data: "hello from tab 2\r\n" },
		]);
		unsubState();
		unsubOut();

		useTerminalStore.getState().dockTab(tab1);
		expect(useTerminalStore.getState().getBuffer(tab1)).toBe("hello from tab 1\r\n");
		expect(useTerminalStore.getState().getBuffer(tab2)).toBe("hello from tab 2\r\n");

		useTerminalStore.getState().clearTab(tab1);
		expect(useTerminalStore.getState().getBuffer(tab1)).toBe("");
		expect(useTerminalStore.getState().getBuffer(tab2)).toBe("hello from tab 2\r\n");
	});

	it("compacts surviving terminal tab numbers sequentially after closing earlier tabs", async () => {
		const tab1 = useTerminalStore.getState().createTab("docked")!;
		const tab2 = useTerminalStore.getState().createTab("docked")!;
		const tab3 = useTerminalStore.getState().createTab("drawer")!;
		expect(useTerminalStore.getState().tabs.map((tab) => ({ id: tab.id, number: tab.number }))).toEqual([
			{ id: tab1, number: 1 },
			{ id: tab2, number: 2 },
			{ id: tab3, number: 3 },
		]);

		await useTerminalStore.getState().closeTab(tab1);
		expect(useTerminalStore.getState().tabs.map((tab) => ({ id: tab.id, number: tab.number }))).toEqual([
			{ id: tab2, number: 1 },
			{ id: tab3, number: 2 },
		]);

		const tab4 = useTerminalStore.getState().createTab("docked")!;
		expect(useTerminalStore.getState().tabs.map((tab) => ({ id: tab.id, number: tab.number }))).toEqual([
			{ id: tab2, number: 1 },
			{ id: tab3, number: 2 },
			{ id: tab4, number: 3 },
		]);
	});

	it("preserves dockedTabs and drawerTabs array references across unrelated placement updates", () => {
		const initialDocked = useTerminalStore.getState().dockedTabs;
		useTerminalStore.getState().createTab("drawer");
		// Creating a drawer tab must not allocate a fresh empty dockedTabs array.
		expect(useTerminalStore.getState().dockedTabs).toBe(initialDocked);

		const drawerTabsAfterCreate = useTerminalStore.getState().drawerTabs;
		useTerminalStore.getState().createTab("docked");
		// Creating a docked tab must keep unchanged drawerTabs and snapshots identical.
		expect(useTerminalStore.getState().drawerTabs).toBe(drawerTabsAfterCreate);
	});
});
