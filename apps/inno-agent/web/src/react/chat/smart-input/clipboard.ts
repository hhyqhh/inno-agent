import type { SmartInputRule } from "../../../types/settings.js";
import type { Slot } from "./types.js";
import { agentRule, mcpRule, normalizeAgentCommand, sessionRule } from "./rules.js";

export const SMART_BUBBLE_CLIPBOARD_TYPE = "application/x-inno-agent-smart-bubble";
const SMART_BUBBLE_CLIPBOARD_VERSION = 1;

interface SmartBubbleClipboardFile {
	name: string;
	path: string;
	/** Workspace files can be rebound by path; local files need the in-memory cache when available. */
	source: "workspace" | "local";
	cacheKey?: string;
}

interface SmartBubbleClipboardBubble {
	start: number;
	end: number;
	word: string;
	rule: SmartInputRule;
	files: SmartBubbleClipboardFile[];
	/** Agent command / session / MCP bubbles carry metadata instead of file bindings. */
	bubbleType?: "file" | "agent" | "session" | "mcp";
	agentCommand?: string;
	sessionRef?: { id: string; name: string };
	mcpRef?: { name: string };
}

export interface SmartBubbleClipboardPayload {
	version: number;
	text: string;
	clipboardId: string;
	bubbles: SmartBubbleClipboardBubble[];
}

/**
 * Local files cannot ride along in a JSON clipboard payload, so copies stash
 * them in this bounded per-clipboardId cache. Pasting within the same page
 * lifetime can therefore restore the staged File objects; pasting elsewhere
 * falls back to the plain-text names.
 */
let smartBubbleClipboardSequence = 0;
const smartBubbleClipboardFiles = new Map<string, Map<string, File>>();
let lastCopiedSmartClipboard: { fallbackText: string; raw: string } | null = null;

export function rememberLastClipboardPayload(fallbackText: string, raw: string): void {
	lastCopiedSmartClipboard = { fallbackText, raw };
}

/**
 * Extract the smart-bubble JSON payload from a paste event.
 * Custom MIME types (`application/x-*`) are stripped by some OS clipboards
 * (notably macOS / Electron), so we also carry the payload inside standard
 * `text/html` and fall back to the in-page last-copied record when `text/plain`
 * matches verbatim.
 */
export function extractClipboardPayloadRaw(clipboardData: DataTransfer | null | undefined): string | null {
	if (!clipboardData) return null;
	const direct = clipboardData.getData(SMART_BUBBLE_CLIPBOARD_TYPE);
	if (direct) return direct;

	const html = clipboardData.getData("text/html");
	if (html) {
		const match = html.match(/data-inno-smart-bubble="([^"]+)"/);
		if (match?.[1]) {
			return match[1]
				.replace(/&quot;/g, '"')
				.replace(/&lt;/g, "<")
				.replace(/&gt;/g, ">")
				.replace(/&amp;/g, "&");
		}
	}

	const plain = clipboardData.getData("text/plain");
	if (plain && lastCopiedSmartClipboard && plain === lastCopiedSmartClipboard.fallbackText) {
		return lastCopiedSmartClipboard.raw;
	}
	return null;
}

export function encodeClipboardPayloadHtml(fallbackText: string, raw: string): string {
	const escapeAttr = (value: string) => value
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
	return `<span data-inno-smart-bubble="${escapeAttr(raw)}">${escapeAttr(fallbackText)}</span>`;
}

function nextClipboardId(): string {
	return `smart-bubble-${Date.now()}-${smartBubbleClipboardSequence++}`;
}

function rememberClipboardFiles(clipboardId: string, files: Map<string, File>): void {
	if (files.size === 0) return;
	smartBubbleClipboardFiles.set(clipboardId, files);
	while (smartBubbleClipboardFiles.size > 16) {
		const oldest = smartBubbleClipboardFiles.keys().next().value;
		if (typeof oldest !== "string") break;
		smartBubbleClipboardFiles.delete(oldest);
	}
}

export function clipboardFilesFor(clipboardId: string): Map<string, File> | undefined {
	return smartBubbleClipboardFiles.get(clipboardId);
}

/**
 * Build the copy payload for a selection: the plain-text projection (bubbles
 * replaced by their words) plus per-bubble file descriptors. Pure with respect
 * to the engine — callers pass the current value, selection and token ranges.
 */
export function buildClipboardPayload(
	value: string,
	selectionStart: number,
	selectionEnd: number,
	tokenRanges: Array<[number, number, number]>,
	slots: Slot[],
): SmartBubbleClipboardPayload | null {
	const selectedStart = Math.max(0, Math.min(value.length, Math.min(selectionStart, selectionEnd)));
	const selectedEnd = Math.max(0, Math.min(value.length, Math.max(selectionStart, selectionEnd)));
	// Treat bubble tokens atomically: any selection that overlaps a token
	// (including partial NBSP padding) copies the whole bubble cleanly.
	const ranges = tokenRanges
		.filter(([start, end]) => end > selectedStart && start < selectedEnd)
		.sort(([a], [b]) => a - b);
	if (ranges.length === 0) return null;

	const effectiveStart = Math.min(selectedStart, ranges[0]![0]);
	const effectiveEnd = Math.max(selectedEnd, ranges[ranges.length - 1]![1]);
	const clipboardId = nextClipboardId();
	const cachedFiles = new Map<string, File>();
	const slotById = new Map(slots.map((slot) => [slot.id, slot]));
	const bubbles: SmartBubbleClipboardBubble[] = [];
	let text = "";
	let cursor = effectiveStart;
	let cacheIndex = 0;
	for (const [start, end, slotId] of ranges) {
		const slot = slotById.get(slotId);
		if (!slot) continue;
		text += value.slice(cursor, start);
		const isAgent = slot.bubbleType === "agent";
		const isSession = slot.bubbleType === "session";
		const isMcp = slot.bubbleType === "mcp";
		const command = isAgent ? normalizeAgentCommand(slot.agentCommand ?? slot.word) : null;
		if (isAgent && (!command || /\s/.test(command))) continue;
		if (isSession && (!slot.sessionRef?.id || !slot.sessionRef?.name)) continue;
		if (isMcp && !slot.mcpRef?.name) continue;
		const bubbleStart = text.length;
		text += slot.word;
		const files = (isAgent || isSession || isMcp) ? [] : slot.files.map((file) => {
			const isWorkspace = file.state === "workspace";
			const cacheKey = !isWorkspace && file.file ? String(cacheIndex++) : undefined;
			if (cacheKey && file.file) cachedFiles.set(cacheKey, file.file);
			return {
				name: file.name,
				path: file.path,
				source: isWorkspace ? "workspace" as const : "local" as const,
				...(cacheKey ? { cacheKey } : {}),
			};
		});
		bubbles.push({
			start: bubbleStart,
			end: text.length,
			word: slot.word,
			rule: slot.rule,
			files,
			...(isAgent ? { bubbleType: "agent" as const, agentCommand: command! } : {}),
			...(isSession ? { bubbleType: "session" as const, sessionRef: { id: slot.sessionRef!.id, name: slot.sessionRef!.name } } : {}),
			...(isMcp ? { bubbleType: "mcp" as const, mcpRef: { name: slot.mcpRef!.name } } : {}),
		});
		cursor = end;
	}
	text += value.slice(cursor, effectiveEnd);
	if (bubbles.length === 0) return null;

	rememberClipboardFiles(clipboardId, cachedFiles);
	return { version: SMART_BUBBLE_CLIPBOARD_VERSION, text, clipboardId, bubbles };
}

/**
 * Validate an untrusted clipboard payload. `resolveRule` maps the carried rule
 * (or the bubble word) onto a live rule so stale settings cannot resurrect a
 * disabled preset.
 */
export function parseClipboardPayload(
	raw: string,
	resolveRule: (raw: unknown, word: string) => SmartInputRule | null,
	options: { allowAgentBubbles?: boolean; allowMcpBubbles?: boolean } = {},
): SmartBubbleClipboardPayload | null {
	try {
		const parsed = JSON.parse(raw) as Partial<SmartBubbleClipboardPayload>;
		if (parsed.version !== SMART_BUBBLE_CLIPBOARD_VERSION || typeof parsed.text !== "string" || !Array.isArray(parsed.bubbles)) return null;
		const text = parsed.text;
		const rawBubbles = parsed.bubbles;
		const bubbles = rawBubbles
			.map((rawBubble): SmartBubbleClipboardBubble | null => {
				if (!rawBubble || typeof rawBubble !== "object") return null;
				const bubble = rawBubble as Partial<SmartBubbleClipboardBubble>;
				const start = bubble.start;
				const end = bubble.end;
				if (typeof start !== "number" || typeof end !== "number" || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) return null;
				const word = bubble.word;
				if (typeof word !== "string" || !word || text.slice(start, end) !== word) return null;
				const bubbleType = bubble.bubbleType === "agent"
					? "agent"
					: bubble.bubbleType === "session"
						? "session"
						: bubble.bubbleType === "mcp"
							? "mcp"
							: "file";
				const command = bubbleType === "agent"
					? normalizeAgentCommand(typeof bubble.agentCommand === "string" ? bubble.agentCommand : word)
					: null;
				if (bubbleType === "agent" && (!options.allowAgentBubbles || !command || /\s/.test(command) || word !== `/${command}`)) return null;
				const sessionRef = bubbleType === "session"
					&& bubble.sessionRef
					&& typeof bubble.sessionRef.id === "string"
					&& typeof bubble.sessionRef.name === "string"
					&& bubble.sessionRef.id
					&& bubble.sessionRef.name
					? { id: bubble.sessionRef.id, name: bubble.sessionRef.name }
					: null;
				if (bubbleType === "session" && !sessionRef) return null;
				const mcpRef = bubbleType === "mcp"
					&& bubble.mcpRef
					&& typeof bubble.mcpRef.name === "string"
					&& bubble.mcpRef.name.trim()
					? { name: bubble.mcpRef.name.trim() }
					: null;
				if (bubbleType === "mcp" && (options.allowMcpBubbles === false || !mcpRef)) return null;
				const rule = bubbleType === "agent"
					? agentRule(command!)
					: bubbleType === "session"
						? sessionRule(sessionRef!.id, word)
						: bubbleType === "mcp"
							? mcpRule(mcpRef!.name, word)
							: resolveRule(bubble.rule, word);
				if (!rule) return null;
				const files = (bubbleType === "agent" || bubbleType === "session" || bubbleType === "mcp") ? [] : Array.isArray(bubble.files)
					? bubble.files.flatMap((rawFile) => {
						if (!rawFile || typeof rawFile !== "object") return [];
						const file = rawFile as Partial<SmartBubbleClipboardFile>;
						if (typeof file.name !== "string" || typeof file.path !== "string") return [];
						return [{
							name: file.name,
							path: file.path,
							source: file.source === "workspace" ? "workspace" as const : "local" as const,
							...(typeof file.cacheKey === "string" ? { cacheKey: file.cacheKey } : {}),
						}];
					})
					: [];
				return {
					start,
					end,
					word,
					rule,
					files,
					...(bubbleType === "agent" ? { bubbleType: "agent" as const, agentCommand: command! } : {}),
					...(bubbleType === "session" ? { bubbleType: "session" as const, sessionRef: sessionRef! } : {}),
					...(bubbleType === "mcp" ? { bubbleType: "mcp" as const, mcpRef: mcpRef! } : {}),
				};
			})
			.filter((bubble): bubble is SmartBubbleClipboardBubble => bubble !== null)
			.filter((bubble) => bubble.end <= text.length)
			.sort((a, b) => a.start - b.start);
		if (bubbles.some((bubble, index) => index > 0 && bubble.start < bubbles[index - 1]!.end)) return null;
		return {
			version: parsed.version,
			text,
			clipboardId: typeof parsed.clipboardId === "string" ? parsed.clipboardId : "",
			bubbles,
		};
	} catch {
		return null;
	}
}
