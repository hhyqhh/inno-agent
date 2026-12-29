import { create } from "zustand";
import { closeTerminalSession, createTerminalSession, terminalWsUrl } from "../api/terminal.js";
import type { ClientTerminalEvent, ServerTerminalEvent } from "../types/terminal.js";

export type TerminalPlacement = "drawer" | "docked";

export type TerminalStatus =
	| "idle"
	| "connecting"
	| "connected"
	| "running"
	| "disconnected"
	| "error";

export interface TerminalTabSnapshot {
	id: string;
	number: number;
	placement: TerminalPlacement;
	terminalId: string | null;
	innoSessionId: string | null;
	workspaceId: string | null;
	cwd: string | null;
	status: TerminalStatus;
	error: string;
	activeRunId: string | null;
	lastCommand: string | null;
}

export interface TerminalTabOutputEvent {
	tabId: string;
	data: string;
}

export interface TerminalTabClearEvent {
	tabId: string;
}

/** Keep up to 256 KB of raw PTY output per tab so switching tabs or docking/undocking never blanks the terminal. */
const MAX_TAB_BUFFER_CHARS = 256 * 1024;
const MAX_TABS = 8;
const EMPTY_TERMINAL_TABS: TerminalTabSnapshot[] = [];

interface TerminalTabRecord extends TerminalTabSnapshot {
	ws: WebSocket | null;
	pendingRuns: Array<{ command: string; sourceFile?: string; content?: string }>;
	connectGeneration: number;
	outputBuffer: string;
}

function isSameSnapshot(prev: TerminalTabSnapshot | undefined, tab: TerminalTabRecord): prev is TerminalTabSnapshot {
	return Boolean(
		prev
		&& prev.id === tab.id
		&& prev.number === tab.number
		&& prev.placement === tab.placement
		&& prev.terminalId === tab.terminalId
		&& prev.innoSessionId === tab.innoSessionId
		&& prev.workspaceId === tab.workspaceId
		&& prev.cwd === tab.cwd
		&& prev.status === tab.status
		&& prev.error === tab.error
		&& prev.activeRunId === tab.activeRunId
		&& prev.lastCommand === tab.lastCommand,
	);
}

function reuseTabArray(
	prev: TerminalTabSnapshot[],
	next: TerminalTabSnapshot[],
): TerminalTabSnapshot[] {
	if (next.length === 0) return EMPTY_TERMINAL_TABS;
	if (prev.length === next.length && prev.every((item, idx) => item === next[idx])) {
		return prev;
	}
	return next;
}

function toSnapshot(tab: TerminalTabRecord): TerminalTabSnapshot {
	return {
		id: tab.id,
		number: tab.number,
		placement: tab.placement,
		terminalId: tab.terminalId,
		innoSessionId: tab.innoSessionId,
		workspaceId: tab.workspaceId,
		cwd: tab.cwd,
		status: tab.status,
		error: tab.error,
		activeRunId: tab.activeRunId,
		lastCommand: tab.lastCommand,
	};
}

export interface TerminalStoreState {
	drawerOpen: boolean;
	activeDrawerTabId: string | null;
	activeDockedTabId: string | null;
	tabs: TerminalTabSnapshot[];
	drawerTabs: TerminalTabSnapshot[];
	dockedTabs: TerminalTabSnapshot[];
	activeDrawerTab: TerminalTabSnapshot | null;
	activeDockedTab: TerminalTabSnapshot | null;
	primaryTab: TerminalTabSnapshot | null;
	getTab: (tabId: string | null | undefined) => TerminalTabSnapshot | null;
	getBuffer: (tabId: string) => string;
	onTabOutput: (listener: (event: TerminalTabOutputEvent) => void) => () => void;
	onTabClear: (listener: (event: TerminalTabClearEvent) => void) => () => void;
	onOutput: (listener: (data: string) => void) => () => void;
	createTab: (placement?: TerminalPlacement) => string | null;
	selectTab: (tabId: string) => void;
	openInDrawer: () => string;
	openInWorkspace: () => string;
	dockTab: (tabId: string) => boolean;
	undockTab: (tabId: string) => boolean;
	closeTab: (tabId: string) => Promise<void>;
	setOpen: (open: boolean) => void;
	clearTab: (tabId?: string) => void;
	handleAppResume: () => void;
	connect: (innoSessionId: string, workspaceId?: string, cols?: number, rows?: number) => Promise<void>;
	connectTab: (tabId: string, innoSessionId: string, workspaceId?: string, cols?: number, rows?: number) => Promise<void>;
	restartTab: (tabId: string, innoSessionId: string, workspaceId?: string) => Promise<void>;
	send: (event: ClientTerminalEvent, tabId?: string) => void;
	input: (data: string, tabId?: string) => void;
	resize: (cols: number, rows: number, tabId?: string) => void;
	runCommand: (command: string, sourceFile?: string, content?: string, placement?: TerminalPlacement) => string | null;
	disconnect: () => Promise<void>;
}

export function createTerminalStore() {
	let drawerOpen = false;
	let activeDrawerTabId: string | null = null;
	let activeDockedTabId: string | null = null;
	const tabRecords: TerminalTabRecord[] = [];
	let idCounter = 1;

	// High-frequency PTY output/clear streams bypass Zustand reactive state so
	// terminal stdout never triggers React re-renders.
	const tabOutputListeners = new Set<(event: TerminalTabOutputEvent) => void>();
	const tabClearListeners = new Set<(event: TerminalTabClearEvent) => void>();
	const outputListeners = new Set<(data: string) => void>();

	const findRecord = (tabId: string): TerminalTabRecord | undefined =>
		tabRecords.find((tab) => tab.id === tabId);

	const resolveTabByPlacement = (placement: TerminalPlacement): TerminalTabRecord | null => {
		const preferredId = placement === "drawer" ? activeDrawerTabId : activeDockedTabId;
		if (preferredId) {
			const hit = tabRecords.find((tab) => tab.id === preferredId && tab.placement === placement);
			if (hit) return hit;
		}
		return tabRecords.find((tab) => tab.placement === placement) ?? null;
	};

	const getPrimaryRecord = (): TerminalTabRecord | null =>
		resolveTabByPlacement("drawer")
		?? resolveTabByPlacement("docked")
		?? tabRecords[0]
		?? null;

	const renumberTabs = (): void => {
		// Compact surviving terminal tabs to 1..N so closing earlier tabs never
		// leaves gaps or stale high numbers behind.
		for (let i = 0; i < tabRecords.length; i += 1) {
			tabRecords[i].number = i + 1;
		}
	};

	const createRecord = (placement: TerminalPlacement): TerminalTabRecord => {
		const record: TerminalTabRecord = {
			id: `term-${idCounter++}`,
			number: tabRecords.length + 1,
			placement,
			terminalId: null,
			innoSessionId: null,
			workspaceId: null,
			cwd: null,
			status: "idle",
			error: "",
			activeRunId: null,
			lastCommand: null,
			ws: null,
			pendingRuns: [],
			connectGeneration: 0,
			outputBuffer: "",
		};
		tabRecords.push(record);
		if (placement === "drawer") {
			activeDrawerTabId = record.id;
			drawerOpen = true;
		} else {
			activeDockedTabId = record.id;
		}
		return record;
	};

	const ensureTab = (placement: TerminalPlacement): TerminalTabRecord => {
		const existing = resolveTabByPlacement(placement);
		if (existing) {
			if (placement === "drawer") activeDrawerTabId = existing.id;
			else activeDockedTabId = existing.id;
			return existing;
		}
		return createRecord(placement);
	};

	const sendToRecord = (record: TerminalTabRecord, event: ClientTerminalEvent): void => {
		if (!record.ws || record.ws.readyState !== WebSocket.OPEN) return;
		record.ws.send(JSON.stringify(event));
	};

	return create<TerminalStoreState>()((set, get) => {
		let snapshotCache = new Map<string, TerminalTabSnapshot>();

		const publish = () => {
			const prev = get();
			const nextCache = new Map<string, TerminalTabSnapshot>();
			const rawTabs = tabRecords.map((tab) => {
				const cached = snapshotCache.get(tab.id);
				const snap = isSameSnapshot(cached, tab) ? cached : toSnapshot(tab);
				nextCache.set(tab.id, snap);
				return snap;
			});
			snapshotCache = nextCache;
			const nextTabs = reuseTabArray(prev.tabs, rawTabs);
			const nextDrawerTabs = reuseTabArray(prev.drawerTabs, rawTabs.filter((tab) => tab.placement === "drawer"));
			const nextDockedTabs = reuseTabArray(prev.dockedTabs, rawTabs.filter((tab) => tab.placement === "docked"));
			const nextActiveDrawerTab =
				(activeDrawerTabId ? nextDrawerTabs.find((tab) => tab.id === activeDrawerTabId) : undefined)
				?? nextDrawerTabs[0]
				?? null;
			const nextActiveDockedTab =
				(activeDockedTabId ? nextDockedTabs.find((tab) => tab.id === activeDockedTabId) : undefined)
				?? nextDockedTabs[0]
				?? null;
			const nextPrimaryTab = nextActiveDrawerTab ?? nextActiveDockedTab ?? nextTabs[0] ?? null;
			if (
				prev.drawerOpen === drawerOpen
				&& prev.activeDrawerTabId === activeDrawerTabId
				&& prev.activeDockedTabId === activeDockedTabId
				&& prev.tabs === nextTabs
				&& prev.drawerTabs === nextDrawerTabs
				&& prev.dockedTabs === nextDockedTabs
				&& prev.activeDrawerTab === nextActiveDrawerTab
				&& prev.activeDockedTab === nextActiveDockedTab
				&& prev.primaryTab === nextPrimaryTab
			) {
				return;
			}
			set({
				drawerOpen,
				activeDrawerTabId,
				activeDockedTabId,
				tabs: nextTabs,
				drawerTabs: nextDrawerTabs,
				dockedTabs: nextDockedTabs,
				activeDrawerTab: nextActiveDrawerTab,
				activeDockedTab: nextActiveDockedTab,
				primaryTab: nextPrimaryTab,
			});
		};

		const teardownRecord = async (
			record: TerminalTabRecord,
			{ preserveQueue, emitChange, preserveGeneration = false }: {
				preserveQueue: boolean;
				emitChange: boolean;
				preserveGeneration?: boolean;
			},
		): Promise<void> => {
			// Invalidate any in-flight connectTab() still waiting on an await unless
			// the caller already reserved the next generation before teardown.
			if (!preserveGeneration) record.connectGeneration += 1;
			const id = record.terminalId;
			const ws = record.ws;
			record.ws = null;
			record.terminalId = null;
			record.innoSessionId = null;
			record.workspaceId = null;
			record.cwd = null;
			record.activeRunId = null;
			if (!preserveQueue) record.pendingRuns = [];
			record.status = "idle";
			if (emitChange) publish();
			if (ws) {
				try { ws.close(); } catch { /* ignore */ }
			}
			if (id) {
				try { await closeTerminalSession(id); } catch { /* server may be gone */ }
			}
		};

		const connectTab = async (
			tabId: string,
			innoSessionId: string,
			workspaceId?: string,
			cols = 100,
			rows = 24,
		): Promise<void> => {
			const record = findRecord(tabId);
			if (!record) return;
			// If already connected to same session, no-op.
			if (record.innoSessionId === innoSessionId && (record.status === "connected" || record.status === "running") && record.ws) return;
			// A handshake for this same session is already in flight (StrictMode
			// mounts the terminal view twice) — a second attempt would tear it down.
			if (record.innoSessionId === innoSessionId && record.status === "connecting") return;
			// Reserve generation before awaiting teardownRecord so a newer connectTab
			// during slow session close supersedes this attempt deterministically.
			const generation = ++record.connectGeneration;
			// A code-block Run action opens the terminal first; the view then creates
			// its terminal connection. The queue is preserved across this teardown so
			// queued commands are delivered with the server's `ready` event.
			await teardownRecord(record, { preserveQueue: true, emitChange: false, preserveGeneration: true });
			if (generation !== record.connectGeneration || !findRecord(record.id)) return;

			record.innoSessionId = innoSessionId;
			record.status = "connecting";
			record.error = "";
			publish();

			let info;
			try {
				info = await createTerminalSession({
					sessionId: innoSessionId,
					workspaceId,
					clientTabId: record.id,
					cols,
					rows,
				});
			} catch (err) {
				if (generation !== record.connectGeneration) return;
				record.pendingRuns = [];
				record.status = "error";
				record.error = err instanceof Error ? err.message : "Failed to create terminal";
				publish();
				return;
			}
			if (generation !== record.connectGeneration || !findRecord(record.id)) {
				// Superseded while the session was being created — don't leak it.
				try { await closeTerminalSession(info.id); } catch { /* server may be gone */ }
				return;
			}
			record.terminalId = info.id;
			record.workspaceId = info.workspaceId;
			record.cwd = info.cwd;

			const ws = new WebSocket(terminalWsUrl(record.terminalId));
			record.ws = ws;
			// Watchdog: if the server's `ready` event doesn't arrive within 5s,
			// flip to error so the UI stops showing 'connecting…' forever.
			const watchdog = setTimeout(() => {
				if (record.ws !== ws) return;
				if (record.status === "connecting") {
					record.pendingRuns = [];
					record.status = "error";
					record.error = "WebSocket connect timed out (check vite proxy `ws: true`?)";
					publish();
					try { ws.close(); } catch { /* ignore */ }
				}
			}, 5000);
			ws.onmessage = (ev) => {
				// Ignore sockets from connections that were already replaced.
				if (record.ws !== ws) return;
				let event: ServerTerminalEvent;
				try {
					event = JSON.parse(ev.data) as ServerTerminalEvent;
				} catch {
					return;
				}
				switch (event.type) {
					case "ready":
						clearTimeout(watchdog);
						record.status = "connected";
						publish();
						if (record.pendingRuns.length > 0) {
							const queued = record.pendingRuns;
							record.pendingRuns = [];
							for (const pending of queued) {
								sendToRecord(record, {
									type: "run",
									command: pending.command,
									sourceFile: pending.sourceFile,
									content: pending.content,
								});
							}
						}
						break;
					case "output":
						record.outputBuffer += event.data;
						if (record.outputBuffer.length > MAX_TAB_BUFFER_CHARS) {
							record.outputBuffer = record.outputBuffer.slice(-MAX_TAB_BUFFER_CHARS);
						}
						for (const listener of tabOutputListeners) {
							listener({ tabId: record.id, data: event.data });
						}
						if (record === getPrimaryRecord()) {
							for (const listener of outputListeners) {
								listener(event.data);
							}
						}
						break;
					case "run_started":
						record.activeRunId = event.runId;
						record.lastCommand = event.command;
						record.status = "running";
						publish();
						break;
					case "exit":
						record.activeRunId = null;
						record.status = "connected";
						publish();
						break;
					case "error":
						record.error = event.message;
						publish();
						break;
				}
			};
			ws.onopen = () => {
				// status flips to 'connected' on the server's 'ready' event
			};
			ws.onclose = () => {
				clearTimeout(watchdog);
				if (record.ws !== ws) return;
				record.ws = null;
				if (record.status !== "error") record.status = "disconnected";
				record.pendingRuns = [];
				publish();
			};
			ws.onerror = () => {
				clearTimeout(watchdog);
				if (record.ws !== ws) return;
				record.pendingRuns = [];
				record.status = "error";
				record.error = "WebSocket error";
				publish();
			};
		};

		return {
			drawerOpen: false,
			activeDrawerTabId: null,
			activeDockedTabId: null,
			tabs: [],
			drawerTabs: [],
			dockedTabs: [],
			activeDrawerTab: null,
			activeDockedTab: null,
			primaryTab: null,

			getTab: (tabId) => {
				if (!tabId) return null;
				const tab = findRecord(tabId);
				return tab ? toSnapshot(tab) : null;
			},

			getBuffer: (tabId) => findRecord(tabId)?.outputBuffer ?? "",

			onTabOutput: (listener) => {
				tabOutputListeners.add(listener);
				return () => {
					tabOutputListeners.delete(listener);
				};
			},

			onTabClear: (listener) => {
				tabClearListeners.add(listener);
				return () => {
					tabClearListeners.delete(listener);
				};
			},

			onOutput: (listener) => {
				outputListeners.add(listener);
				return () => {
					outputListeners.delete(listener);
				};
			},

			createTab: (placement = "drawer") => {
				if (tabRecords.length >= MAX_TABS) return null;
				const record = createRecord(placement);
				publish();
				return record.id;
			},

			selectTab: (tabId) => {
				const record = findRecord(tabId);
				if (!record) return;
				if (record.placement === "drawer") {
					if (activeDrawerTabId === tabId && drawerOpen) return;
					activeDrawerTabId = tabId;
					drawerOpen = true;
				} else {
					if (activeDockedTabId === tabId) return;
					activeDockedTabId = tabId;
				}
				publish();
			},

			openInDrawer: () => {
				const record = ensureTab("drawer");
				drawerOpen = true;
				activeDrawerTabId = record.id;
				publish();
				return record.id;
			},

			openInWorkspace: () => {
				const record = ensureTab("docked");
				activeDockedTabId = record.id;
				publish();
				return record.id;
			},

			dockTab: (tabId) => {
				const record = findRecord(tabId);
				if (!record) return false;
				if (record.placement === "docked") {
					activeDockedTabId = record.id;
					publish();
					return true;
				}
				record.placement = "docked";
				activeDockedTabId = record.id;
				const remainingDrawer = tabRecords.filter((tab) => tab.placement === "drawer");
				if (remainingDrawer.length === 0) {
					activeDrawerTabId = null;
					drawerOpen = false;
				} else if (activeDrawerTabId === tabId) {
					activeDrawerTabId = remainingDrawer[remainingDrawer.length - 1].id;
				}
				publish();
				return true;
			},

			undockTab: (tabId) => {
				const record = findRecord(tabId);
				if (!record) return false;
				if (record.placement === "drawer") {
					activeDrawerTabId = record.id;
					drawerOpen = true;
					publish();
					return true;
				}
				record.placement = "drawer";
				activeDrawerTabId = record.id;
				drawerOpen = true;
				const remainingDocked = tabRecords.filter((tab) => tab.placement === "docked");
				if (remainingDocked.length === 0) {
					activeDockedTabId = null;
				} else if (activeDockedTabId === tabId) {
					activeDockedTabId = remainingDocked[remainingDocked.length - 1].id;
				}
				publish();
				return true;
			},

			closeTab: async (tabId) => {
				const index = tabRecords.findIndex((tab) => tab.id === tabId);
				if (index < 0) return;
				const [record] = tabRecords.splice(index, 1);
				if (record.placement === "drawer") {
					const remaining = tabRecords.filter((tab) => tab.placement === "drawer");
					if (remaining.length === 0) {
						activeDrawerTabId = null;
						drawerOpen = false;
					} else if (activeDrawerTabId === tabId) {
						activeDrawerTabId = remaining[Math.min(index, remaining.length - 1)].id;
					}
				} else {
					const remaining = tabRecords.filter((tab) => tab.placement === "docked");
					if (remaining.length === 0) {
						activeDockedTabId = null;
					} else if (activeDockedTabId === tabId) {
						activeDockedTabId = remaining[Math.min(index, remaining.length - 1)].id;
					}
				}
				renumberTabs();
				publish();
				await teardownRecord(record, { preserveQueue: false, emitChange: false });
			},

			setOpen: (open) => {
				if (open) {
					ensureTab("drawer");
					drawerOpen = true;
					publish();
					return;
				}
				if (!drawerOpen) return;
				drawerOpen = false;
				set({ drawerOpen: false });
			},

			clearTab: (tabId) => {
				const record = tabId ? findRecord(tabId) : getPrimaryRecord();
				if (!record) return;
				record.outputBuffer = "";
				for (const listener of tabClearListeners) {
					listener({ tabId: record.id });
				}
				// Send Ctrl+L so the shell redraws a clean prompt on the cleared screen.
				if (record.ws?.readyState === WebSocket.OPEN) {
					sendToRecord(record, { type: "input", data: "\x0c" });
				}
			},

			handleAppResume: () => {
				for (const record of tabRecords) {
					const isVisible = record.placement === "docked" || drawerOpen;
					if (!isVisible || !record.innoSessionId) continue;
					if (record.status === "connecting") continue;
					if (record.ws && record.ws.readyState === WebSocket.OPEN) continue;
					if (record.ws) {
						// Stale socket (killed while suspended without a close event): drop it
						// first so connectTab() does not short-circuit on the live guard.
						try { record.ws.close(); } catch { /* ignore */ }
						record.ws = null;
						if (record.status === "connected" || record.status === "running") record.status = "disconnected";
					}
					void connectTab(record.id, record.innoSessionId, record.workspaceId ?? undefined);
				}
			},

			connect: async (innoSessionId, workspaceId, cols = 100, rows = 24) => {
				const record = getPrimaryRecord() ?? createRecord("drawer");
				await connectTab(record.id, innoSessionId, workspaceId, cols, rows);
			},

			connectTab,

			restartTab: async (tabId, innoSessionId, workspaceId) => {
				const record = findRecord(tabId);
				if (!record) return;
				record.outputBuffer = "";
				for (const listener of tabClearListeners) {
					listener({ tabId: record.id });
				}
				await teardownRecord(record, { preserveQueue: false, emitChange: true });
				await connectTab(tabId, innoSessionId, workspaceId);
			},

			send: (event, tabId) => {
				const record = tabId ? findRecord(tabId) : getPrimaryRecord();
				if (!record) return;
				sendToRecord(record, event);
			},

			input: (data, tabId) => {
				get().send({ type: "input", data }, tabId);
			},

			resize: (cols, rows, tabId) => {
				get().send({ type: "resize", cols, rows }, tabId);
			},

			runCommand: (command, sourceFile, content, placement = "drawer") => {
				if (!command.trim()) return null;
				const record = ensureTab(placement);
				record.lastCommand = command;
				if (placement === "drawer") {
					drawerOpen = true;
					activeDrawerTabId = record.id;
				} else {
					activeDockedTabId = record.id;
				}
				publish();
				// Any established session can take the command immediately — including
				// while a previous run is still executing (status "running"); the server
				// serializes runs. A missing or still-handshaking socket needs the queue.
				if (record.ws?.readyState === WebSocket.OPEN && (record.status === "connected" || record.status === "running")) {
					sendToRecord(record, { type: "run", command, sourceFile, content });
				} else {
					record.pendingRuns.push({ command, sourceFile, content });
					// Revive a disconnected/errored tab on demand so a Run click is never a no-op.
					if (record.innoSessionId && (record.status === "disconnected" || record.status === "error")) {
						void connectTab(record.id, record.innoSessionId, record.workspaceId ?? undefined);
					}
				}
				return record.id;
			},

			disconnect: async () => {
				const existing = tabRecords.splice(0, tabRecords.length);
				activeDrawerTabId = null;
				activeDockedTabId = null;
				publish();
				await Promise.all(existing.map((record) => teardownRecord(record, { preserveQueue: false, emitChange: false })));
			},
		};
	});
}

export const useTerminalStore = createTerminalStore();
