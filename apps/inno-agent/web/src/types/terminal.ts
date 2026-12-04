import type { RunRecord as StoredRunRecord } from "../../../src/shared/terminal-types.js";

export type { ClientTerminalEvent, ServerTerminalEvent } from "../../../src/shared/terminal-types.js";

export interface RunRecord extends StoredRunRecord {
	outputTail?: string;
}

export interface TerminalSessionInfo {
	id: string;
	sessionId: string;
	workspaceId: string;
	cwd: string;
	status: "ready";
}
