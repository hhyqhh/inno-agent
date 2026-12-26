import { EventEmitter } from "./event-emitter.js";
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

interface TerminalStoreEvents {
	change: void;
	/** Legacy output event forwarded for the primary/active tab. */
	output: string;
	/** Tab-scoped output chunk forwarded to the mounted TerminalView for that tab. */
	"tab-output": { tabId: string; data: string };
	/** Tab-scoped clear event so mounted TerminalView resets its xterm screen. */
	"tab-clear": { tabId: string };
}

/** Keep up to 256 KB of raw PTY output per tab so switching tabs or docking/undocking never blanks the terminal. */
const MAX_TAB_BUFFER_CHARS = 256 * 1024;
const MAX_TABS = 8;

interface TerminalTabRecord extends TerminalTabSnapshot {
	ws: WebSocket | null;
	pendingRuns: Array<{ command: string; sourceFile?: string; content?: string }>;
	connectGeneration: number;
	outputBuffer: string;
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

class TerminalStoreImpl extends EventEmitter<TerminalStoreEvents> {
	drawerOpen = false;
	activeDrawerTabId: string | null = null;
	activeDockedTabId: string | null = null;

	private tabRecords: TerminalTabRecord[] = [];
	private nextTabNumber = 1;
	private idCounter = 1;

	// ─── Multi-tab getters ───

	get tabs(): TerminalTabSnapshot[] {
		return this.tabRecords.map(toSnapshot);
	}

	get drawerTabs(): TerminalTabSnapshot[] {
		return this.tabRecords.filter((tab) => tab.placement === "drawer").map(toSnapshot);
	}

	get dockedTabs(): TerminalTabSnapshot[] {
		return this.tabRecords.filter((tab) => tab.placement === "docked").map(toSnapshot);
	}

	get activeDrawerTab(): TerminalTabSnapshot | null {
		const tab = this.resolveTabByPlacement("drawer");
		return tab ? toSnapshot(tab) : null;
	}

	get activeDockedTab(): TerminalTabSnapshot | null {
		const tab = this.resolveTabByPlacement("docked");
		return tab ? toSnapshot(tab) : null;
	}

	getTab(tabId: string | null | undefined): TerminalTabSnapshot | null {
		if (!tabId) return null;
		const tab = this.findRecord(tabId);
		return tab ? toSnapshot(tab) : null;
	}

	getBuffer(tabId: string): string {
		return this.findRecord(tabId)?.outputBuffer ?? "";
	}

	// ─── Legacy single-terminal compatibility getters ───

	get isOpen(): boolean {
		return this.drawerOpen;
	}

	private get primaryTab(): TerminalTabRecord | null {
		return this.resolveTabByPlacement("drawer")
			?? this.resolveTabByPlacement("docked")
			?? this.tabRecords[0]
			?? null;
	}

	get terminalId(): string | null { return this.primaryTab?.terminalId ?? null; }
	get innoSessionId(): string | null { return this.primaryTab?.innoSessionId ?? null; }
	get workspaceId(): string | null { return this.primaryTab?.workspaceId ?? null; }
	get cwd(): string | null { return this.primaryTab?.cwd ?? null; }
	get status(): TerminalStatus { return this.primaryTab?.status ?? "idle"; }
	get error(): string { return this.primaryTab?.error ?? ""; }
	get activeRunId(): string | null { return this.primaryTab?.activeRunId ?? null; }
	get lastCommand(): string | null { return this.primaryTab?.lastCommand ?? null; }

	// ─── Tab lifecycle & placement (per-tab dock / undock) ───

	private findRecord(tabId: string): TerminalTabRecord | undefined {
		return this.tabRecords.find((tab) => tab.id === tabId);
	}

	private resolveTabByPlacement(placement: TerminalPlacement): TerminalTabRecord | null {
		const preferredId = placement === "drawer" ? this.activeDrawerTabId : this.activeDockedTabId;
		if (preferredId) {
			const hit = this.tabRecords.find((tab) => tab.id === preferredId && tab.placement === placement);
			if (hit) return hit;
		}
		return this.tabRecords.find((tab) => tab.placement === placement) ?? null;
	}

	private ensureTab(placement: TerminalPlacement): TerminalTabRecord {
		const existing = this.resolveTabByPlacement(placement);
		if (existing) {
			if (placement === "drawer") this.activeDrawerTabId = existing.id;
			else this.activeDockedTabId = existing.id;
			return existing;
		}
		return this.createRecord(placement);
	}

	private renumberTabs(): void {
		// Compact surviving terminal tabs to 1..N so closing earlier tabs never
		// leaves gaps or stale high numbers behind.
		for (let i = 0; i < this.tabRecords.length; i += 1) {
			this.tabRecords[i].number = i + 1;
		}
		this.nextTabNumber = this.tabRecords.length + 1;
	}

	private createRecord(placement: TerminalPlacement): TerminalTabRecord {
		const record: TerminalTabRecord = {
			id: `term-${this.idCounter++}`,
			number: this.tabRecords.length + 1,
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
		this.tabRecords.push(record);
		this.nextTabNumber = this.tabRecords.length + 1;
		if (placement === "drawer") {
			this.activeDrawerTabId = record.id;
			this.drawerOpen = true;
		} else {
			this.activeDockedTabId = record.id;
		}
		return record;
	}

	createTab(placement: TerminalPlacement = "drawer"): string | null {
		if (this.tabRecords.length >= MAX_TABS) return null;
		const record = this.createRecord(placement);
		this.emit("change", undefined);
		return record.id;
	}

	selectTab(tabId: string): void {
		const record = this.findRecord(tabId);
		if (!record) return;
		if (record.placement === "drawer") {
			if (this.activeDrawerTabId === tabId && this.drawerOpen) return;
			this.activeDrawerTabId = tabId;
			this.drawerOpen = true;
		} else {
			if (this.activeDockedTabId === tabId) return;
			this.activeDockedTabId = tabId;
		}
		this.emit("change", undefined);
	}

	/** Open the bottom drawer, creating a drawer terminal tab if none exists. */
	openInDrawer(): string {
		const record = this.ensureTab("drawer");
		this.drawerOpen = true;
		this.activeDrawerTabId = record.id;
		this.emit("change", undefined);
		return record.id;
	}

	/** Ensure at least one docked terminal tab exists in the workspace and return its id. */
	openInWorkspace(): string {
		const record = this.ensureTab("docked");
		this.activeDockedTabId = record.id;
		this.emit("change", undefined);
		return record.id;
	}

	/** Move a single terminal tab from the bottom drawer into the right workspace tab bar. */
	dockTab(tabId: string): boolean {
		const record = this.findRecord(tabId);
		if (!record) return false;
		if (record.placement === "docked") {
			this.activeDockedTabId = record.id;
			this.emit("change", undefined);
			return true;
		}
		record.placement = "docked";
		this.activeDockedTabId = record.id;
		const remainingDrawer = this.tabRecords.filter((tab) => tab.placement === "drawer");
		if (remainingDrawer.length === 0) {
			this.activeDrawerTabId = null;
			this.drawerOpen = false;
		} else if (this.activeDrawerTabId === tabId) {
			this.activeDrawerTabId = remainingDrawer[remainingDrawer.length - 1].id;
		}
		this.emit("change", undefined);
		return true;
	}

	/** Move a single terminal tab from the right workspace back into the bottom drawer. */
	undockTab(tabId: string): boolean {
		const record = this.findRecord(tabId);
		if (!record) return false;
		if (record.placement === "drawer") {
			this.activeDrawerTabId = record.id;
			this.drawerOpen = true;
			this.emit("change", undefined);
			return true;
		}
		record.placement = "drawer";
		this.activeDrawerTabId = record.id;
		this.drawerOpen = true;
		const remainingDocked = this.tabRecords.filter((tab) => tab.placement === "docked");
		if (remainingDocked.length === 0) {
			this.activeDockedTabId = null;
		} else if (this.activeDockedTabId === tabId) {
			this.activeDockedTabId = remainingDocked[remainingDocked.length - 1].id;
		}
		this.emit("change", undefined);
		return true;
	}

	async closeTab(tabId: string): Promise<void> {
		const index = this.tabRecords.findIndex((tab) => tab.id === tabId);
		if (index < 0) return;
		const [record] = this.tabRecords.splice(index, 1);
		if (record.placement === "drawer") {
			const remaining = this.tabRecords.filter((tab) => tab.placement === "drawer");
			if (remaining.length === 0) {
				this.activeDrawerTabId = null;
				this.drawerOpen = false;
			} else if (this.activeDrawerTabId === tabId) {
				this.activeDrawerTabId = remaining[Math.min(index, remaining.length - 1)].id;
			}
		} else {
			const remaining = this.tabRecords.filter((tab) => tab.placement === "docked");
			if (remaining.length === 0) {
				this.activeDockedTabId = null;
			} else if (this.activeDockedTabId === tabId) {
				this.activeDockedTabId = remaining[Math.min(index, remaining.length - 1)].id;
			}
		}
		this.renumberTabs();
		this.emit("change", undefined);
		await this.teardownRecord(record, { preserveQueue: false, emitChange: false });
	}

	setOpen(open: boolean): void {
		if (open) {
			this.ensureTab("drawer");
			if (this.drawerOpen) {
				this.emit("change", undefined);
				return;
			}
			this.drawerOpen = true;
			this.emit("change", undefined);
			return;
		}
		if (!this.drawerOpen) return;
		this.drawerOpen = false;
		this.emit("change", undefined);
	}

	clearTab(tabId?: string): void {
		const record = tabId ? this.findRecord(tabId) : this.primaryTab;
		if (!record) return;
		record.outputBuffer = "";
		this.emit("tab-clear", { tabId: record.id });
		// Send Ctrl+L so the shell redraws a clean prompt on the cleared screen.
		if (record.ws?.readyState === WebSocket.OPEN) {
			this.sendToRecord(record, { type: "input", data: "\x0c" });
		}
	}

	/**
	 * Reconnect when a backgrounded page returns to the foreground. Mobile
	 * browsers kill WebSockets while suspended and the close event may never
	 * fire, so a socket that is not provably open is treated as dead and
	 * re-established for the same session (queued runs ride along).
	 */
	handleAppResume(): void {
		for (const record of this.tabRecords) {
			const isVisible = record.placement === "docked" || this.drawerOpen;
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
			void this.connectTab(record.id, record.innoSessionId, record.workspaceId ?? undefined);
		}
	}

	// ─── Connection & IO ───

	async connect(innoSessionId: string, workspaceId?: string, cols = 100, rows = 24): Promise<void> {
		const record = this.primaryTab ?? this.createRecord("drawer");
		await this.connectTab(record.id, innoSessionId, workspaceId, cols, rows);
	}

	async connectTab(
		tabId: string,
		innoSessionId: string,
		workspaceId?: string,
		cols = 100,
		rows = 24,
	): Promise<void> {
		const record = this.findRecord(tabId);
		if (!record) return;
		// If already connected to same session, no-op.
		if (record.innoSessionId === innoSessionId && (record.status === "connected" || record.status === "running") && record.ws) return;
		// A handshake for this same session is already in flight (StrictMode
		// mounts the terminal view twice) — a second attempt would tear it down.
		if (record.innoSessionId === innoSessionId && record.status === "connecting") return;
		// A code-block Run action opens the terminal first; the view then creates
		// its terminal connection. The queue is preserved across this teardown so
		// queued commands are delivered with the server's `ready` event.
		await this.teardownRecord(record, { preserveQueue: true, emitChange: false });
		const generation = ++record.connectGeneration;

		record.innoSessionId = innoSessionId;
		record.status = "connecting";
		record.error = "";
		this.emit("change", undefined);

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
			this.emit("change", undefined);
			return;
		}
		if (generation !== record.connectGeneration || !this.findRecord(record.id)) {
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
				this.emit("change", undefined);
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
					this.emit("change", undefined);
					if (record.pendingRuns.length > 0) {
						const queued = record.pendingRuns;
						record.pendingRuns = [];
						for (const pending of queued) {
							this.sendToRecord(record, {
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
					this.emit("tab-output", { tabId: record.id, data: event.data });
					if (record === this.primaryTab) {
						this.emit("output", event.data);
					}
					break;
				case "run_started":
					record.activeRunId = event.runId;
					record.lastCommand = event.command;
					record.status = "running";
					this.emit("change", undefined);
					break;
				case "exit":
					record.activeRunId = null;
					record.status = "connected";
					this.emit("change", undefined);
					break;
				case "error":
					record.error = event.message;
					this.emit("change", undefined);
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
			this.emit("change", undefined);
		};
		ws.onerror = () => {
			clearTimeout(watchdog);
			if (record.ws !== ws) return;
			record.pendingRuns = [];
			record.status = "error";
			record.error = "WebSocket error";
			this.emit("change", undefined);
		};
	}

	async restartTab(tabId: string, innoSessionId: string, workspaceId?: string): Promise<void> {
		const record = this.findRecord(tabId);
		if (!record) return;
		record.outputBuffer = "";
		this.emit("tab-clear", { tabId: record.id });
		await this.teardownRecord(record, { preserveQueue: false, emitChange: true });
		await this.connectTab(tabId, innoSessionId, workspaceId);
	}

	private sendToRecord(record: TerminalTabRecord, event: ClientTerminalEvent): void {
		if (!record.ws || record.ws.readyState !== WebSocket.OPEN) return;
		record.ws.send(JSON.stringify(event));
	}

	send(event: ClientTerminalEvent, tabId?: string): void {
		const record = tabId ? this.findRecord(tabId) : this.primaryTab;
		if (!record) return;
		this.sendToRecord(record, event);
	}

	input(data: string, tabId?: string): void {
		this.send({ type: "input", data }, tabId);
	}

	resize(cols: number, rows: number, tabId?: string): void {
		this.send({ type: "resize", cols, rows }, tabId);
	}

	runCommand(
		command: string,
		sourceFile?: string,
		content?: string,
		placement: TerminalPlacement = "drawer",
	): string | null {
		if (!command.trim()) return null;
		const record = this.ensureTab(placement);
		record.lastCommand = command;
		if (placement === "drawer") {
			this.drawerOpen = true;
			this.activeDrawerTabId = record.id;
		} else {
			this.activeDockedTabId = record.id;
		}
		this.emit("change", undefined);
		// Any established session can take the command immediately — including
		// while a previous run is still executing (status "running"); the server
		// serializes runs. A missing or still-handshaking socket needs the queue.
		if (record.ws?.readyState === WebSocket.OPEN && (record.status === "connected" || record.status === "running")) {
			this.sendToRecord(record, { type: "run", command, sourceFile, content });
		} else {
			record.pendingRuns.push({ command, sourceFile, content });
			// Revive a disconnected/errored tab on demand so a Run click is never a no-op.
			if (record.innoSessionId && (record.status === "disconnected" || record.status === "error")) {
				void this.connectTab(record.id, record.innoSessionId, record.workspaceId ?? undefined);
			}
		}
		return record.id;
	}

	/** Disconnect and remove all terminal tabs (e.g. when switching conversations). */
	async disconnect(): Promise<void> {
		const existing = this.tabRecords.splice(0, this.tabRecords.length);
		this.activeDrawerTabId = null;
		this.activeDockedTabId = null;
		this.nextTabNumber = 1;
		this.emit("change", undefined);
		await Promise.all(existing.map((record) => this.teardownRecord(record, { preserveQueue: false, emitChange: false })));
	}

	private async teardownRecord(
		record: TerminalTabRecord,
		{ preserveQueue, emitChange }: { preserveQueue: boolean; emitChange: boolean },
	): Promise<void> {
		// Invalidate any in-flight connectTab() still waiting on an await.
		record.connectGeneration += 1;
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
		if (emitChange) this.emit("change", undefined);
		if (ws) {
			try { ws.close(); } catch { /* ignore */ }
		}
		if (id) {
			try { await closeTerminalSession(id); } catch { /* server may be gone */ }
		}
	}
}

export const terminalStore = new TerminalStoreImpl();
