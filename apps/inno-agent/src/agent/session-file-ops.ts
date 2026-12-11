/**
 * Stateless PI session file & message helpers.
 *
 * Shared by Master (creating empty sessions without touching a worker) and
 * Agent Workers (constructing notification/interrupted assistant messages and
 * structured branch-edit errors).
 */
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";

export type SessionEditErrorCode = "entry_not_found" | "not_user_message" | "not_active_branch";

export class SessionEditError extends Error {
	constructor(public readonly code: SessionEditErrorCode, message: string) {
		super(message);
		this.name = "SessionEditError";
	}
}

const ZERO_USAGE = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		total: 0,
	},
} as const;

export function buildAssistantNotificationMessage(text: string, model = "scheduler"): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "inno-background",
		provider: "inno",
		model,
		usage: { ...ZERO_USAGE, cost: { ...ZERO_USAGE.cost } },
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

export function buildInterruptedAssistantPlaceholder(): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text: "[已中断,未完成回复]" }],
		api: "inno-background",
		provider: "inno",
		model: "interrupted",
		usage: { ...ZERO_USAGE, cost: { ...ZERO_USAGE.cost } },
		stopReason: "aborted",
		timestamp: Date.now(),
	};
}

/**
 * Allocate an empty `.jsonl` session file on disk without touching any live
 * `AgentSessionRuntime` or entering a prompt queue.
 */
export async function createEmptySessionFileAt(opts: { cwd: string; sessionDir: string }): Promise<string> {
	const manager = SessionManager.create(opts.cwd, opts.sessionDir);
	const sessionFile = manager.getSessionFile();
	if (!sessionFile) throw new Error("Failed to allocate session file.");
	await mkdir(dirname(sessionFile), { recursive: true });
	try {
		await writeFile(sessionFile, "", { encoding: "utf-8", flag: "wx" });
	} catch (err) {
		if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
	}
	return basename(sessionFile);
}
