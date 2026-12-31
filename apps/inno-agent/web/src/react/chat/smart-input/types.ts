import type { SmartInputRule } from "../../../types/settings.js";
import type { OutgoingFile } from "./rules.js";

interface BoundFile {
	uid: number;
	name: string;
	/** Upload target / workspace path. */
	path: string;
	source: "workspace" | "upload";
	state: OutgoingFile["state"];
	pct: number;
	/** Present for staged OS files. */
	file?: File;
}

export interface Slot {
	id: number;
	word: string;
	rule: SmartInputRule;
	files: BoundFile[];
	/** File bubbles are the legacy/default kind; Agent bubbles carry commands; Session bubbles reference conversations; MCP bubbles target an MCP server. */
	bubbleType?: "file" | "agent" | "session" | "mcp";
	/** Command without the leading slash, e.g. `recall` or `skill:lesson-plan`. */
	agentCommand?: string;
	/** Referenced conversation metadata when `bubbleType === "session"`. */
	sessionRef?: { id: string; name: string };
	/** Referenced MCP server metadata when `bubbleType === "mcp"`. */
	mcpRef?: { name: string };
	/** Last badge count — only re-pop when the number changes. */
	_bc?: number;
	/** Spawned this sync — play the materialize animation once. */
	_spawn?: boolean;
	/** Measured token width from buildToken — avoids a DOM probe per render. */
	_w?: number;
	/** Label text used to size the current textarea token (detects locale changes on remount). */
	_chipText?: string;
	/** `insertAgentCommandAsBubble` added a command-argument separator space. */
	_agentSpacer?: boolean;
}

export interface EngineAttachmentItem {
	name: string;
	path: string;
	source: "workspace" | "local";
	file?: File;
}
