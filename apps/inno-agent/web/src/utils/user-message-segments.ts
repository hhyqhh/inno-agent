import type { AttachmentBinding, ChatAttachments, McpReference, SessionReference } from "../types/chat.js";
import { skillMessageFromContent } from "./skill-message-collapse.js";

/**
 * Unified inline-bubble parser for sent user messages.
 *
 * Combines all smart-input bubble kinds into a single ordered segment stream
 * so they never shadow each other:
 *   1. File bindings (`attachments.bindings`)
 *   2. Referenced conversations (`attachments.sessionRefs`)
 *   3. Targeted MCP servers (`attachments.mcpRefs`)
 *   4. Agent / skill commands (`/skill:<name>` anywhere in the prompt, plus
 *      leading `/command` tokens such as `/recall`, `/remember`, `/wiki`)
 *
 * Pure and store-free so `MessageBubble`, `AgentTraceTimeline`, smart-input
 * edit restoration, and `apps/showcase` replay can all share it.
 */

type UserMessageSegment =
	| { kind: "text"; text: string }
	| { kind: "binding"; binding: AttachmentBinding }
	| { kind: "sessionRef"; sessionRef: SessionReference }
	| { kind: "mcpRef"; mcpRef: McpReference }
	| { kind: "agent"; command: string; raw: string };

export interface UserMessageParseResult {
	/** Normalized visible text (PI `<skill>` envelopes folded back to `/skill:<name>`). */
	normalizedText: string;
	segments: UserMessageSegment[];
	unplacedBindings: AttachmentBinding[];
	unplacedSessionRefs: SessionReference[];
	unplacedMcpRefs: McpReference[];
	hasInlineBubbles: boolean;
}

export interface AgentCommandRange {
	start: number;
	end: number;
	command: string;
	raw: string;
}

const KNOWN_INLINE_COMMANDS = new Set(["recall", "remember", "wiki", "skill-create", "compact-now"]);
const LEADING_COMMAND_RE = /^\/([^\s]+)(?=\s|$)/;
const INLINE_COMMAND_RE = /\/(skill:[^\s/\\<>"]+|recall|remember|wiki|skill-create|compact-now)(?=\s|$)/g;

function nthIndexOf(text: string, needle: string, occurrence: number): number {
	if (!needle) return -1;
	const target = Math.max(0, Math.floor(occurrence));
	let index = -1;
	for (let count = 0; count <= target; count++) {
		index = text.indexOf(needle, index + 1);
		if (index === -1) return -1;
	}
	return index;
}

/**
 * Collapse a persisted PI `<skill …>…</skill>` envelope back to the compact
 * `/skill:<name>[ args]` form so all downstream wordIndex lookups align with
 * the composer's original `visibleText`.
 */
export function normalizeUserMessageContent(content: string): string {
	const trimmed = content.trim();
	const collapsed = skillMessageFromContent(trimmed);
	if (!collapsed) return trimmed;
	return collapsed.args ? `/skill:${collapsed.skillName} ${collapsed.args}` : `/skill:${collapsed.skillName}`;
}

/**
 * Find all Agent command token ranges in `text`:
 * - Any leading `/<command>` token at offset 0 (preserving legacy slash-command support)
 * - Any `/skill:<name>` or known Inno slash command sitting at start or after whitespace
 */
export function findAgentCommandRanges(text: string): AgentCommandRange[] {
	if (!text) return [];
	const ranges: AgentCommandRange[] = [];

	const leading = LEADING_COMMAND_RE.exec(text);
	if (leading) {
		const raw = leading[0];
		const command = leading[1].replace(/^\/+/, "");
		if (command && (command.startsWith("skill:") || KNOWN_INLINE_COMMANDS.has(command) || !command.includes("/"))) {
			ranges.push({ start: 0, end: raw.length, command, raw });
		}
	}

	INLINE_COMMAND_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = INLINE_COMMAND_RE.exec(text))) {
		const start = match.index;
		const end = start + match[0].length;
		if (start > 0 && !/\s/.test(text[start - 1]!)) continue;
		if (ranges.some((existing) => start < existing.end && existing.start < end)) continue;
		ranges.push({ start, end, command: match[1]!, raw: match[0] });
	}

	ranges.sort((a, b) => a.start - b.start || a.end - b.end);
	return ranges;
}

export function hasAnyAttachments(attachments?: ChatAttachments | null): boolean {
	if (!attachments) return false;
	return attachments.bindings.length > 0
		|| attachments.loose.length > 0
		|| (attachments.sessionRefs?.length ?? 0) > 0
		|| (attachments.mcpRefs?.length ?? 0) > 0;
}

/**
 * Parse a user message into an ordered list of text and inline bubble segments.
 * Explicit metadata placements (`bindings`, `sessionRefs`) win on overlap over
 * regex-detected command tokens.
 */
export function parseUserMessageSegments(
	content: string,
	attachments?: ChatAttachments | null,
): UserMessageParseResult {
	const normalizedText = normalizeUserMessageContent(content);
	type Placement =
		| { start: number; end: number; priority: 0; kind: "binding"; binding: AttachmentBinding }
		| { start: number; end: number; priority: 0; kind: "sessionRef"; sessionRef: SessionReference }
		| { start: number; end: number; priority: 0; kind: "mcpRef"; mcpRef: McpReference }
		| { start: number; end: number; priority: 1; kind: "agent"; command: string; raw: string };

	const placements: Placement[] = [];
	const unplacedBindings: AttachmentBinding[] = [];
	const unplacedSessionRefs: SessionReference[] = [];
	const unplacedMcpRefs: McpReference[] = [];

	for (const binding of attachments?.bindings ?? []) {
		const start = nthIndexOf(normalizedText, binding.word, binding.wordIndex);
		if (start === -1) {
			unplacedBindings.push(binding);
			continue;
		}
		placements.push({ start, end: start + binding.word.length, priority: 0, kind: "binding", binding });
	}

	for (const sessionRef of attachments?.sessionRefs ?? []) {
		const start = nthIndexOf(normalizedText, sessionRef.word, sessionRef.wordIndex);
		if (start === -1) {
			unplacedSessionRefs.push(sessionRef);
			continue;
		}
		placements.push({ start, end: start + sessionRef.word.length, priority: 0, kind: "sessionRef", sessionRef });
	}

	for (const mcpRef of attachments?.mcpRefs ?? []) {
		const start = nthIndexOf(normalizedText, mcpRef.word, mcpRef.wordIndex);
		if (start === -1) {
			unplacedMcpRefs.push(mcpRef);
			continue;
		}
		placements.push({ start, end: start + mcpRef.word.length, priority: 0, kind: "mcpRef", mcpRef });
	}

	for (const cmd of findAgentCommandRanges(normalizedText)) {
		placements.push({ start: cmd.start, end: cmd.end, priority: 1, kind: "agent", command: cmd.command, raw: cmd.raw });
	}

	placements.sort((a, b) => a.start - b.start || a.priority - b.priority || a.end - b.end);

	const accepted: Placement[] = [];
	let cursor = 0;
	for (const placement of placements) {
		if (placement.start < cursor) {
			if (placement.kind === "binding") unplacedBindings.push(placement.binding);
			else if (placement.kind === "sessionRef") unplacedSessionRefs.push(placement.sessionRef);
			else if (placement.kind === "mcpRef") unplacedMcpRefs.push(placement.mcpRef);
			continue;
		}
		accepted.push(placement);
		cursor = placement.end;
	}

	const segments: UserMessageSegment[] = [];
	cursor = 0;
	for (const placement of accepted) {
		if (placement.start > cursor) {
			segments.push({ kind: "text", text: normalizedText.slice(cursor, placement.start) });
		}
		if (placement.kind === "binding") {
			segments.push({ kind: "binding", binding: placement.binding });
		} else if (placement.kind === "sessionRef") {
			segments.push({ kind: "sessionRef", sessionRef: placement.sessionRef });
		} else if (placement.kind === "mcpRef") {
			segments.push({ kind: "mcpRef", mcpRef: placement.mcpRef });
		} else {
			segments.push({ kind: "agent", command: placement.command, raw: placement.raw });
		}
		cursor = placement.end;
	}
	if (cursor < normalizedText.length || segments.length === 0) {
		segments.push({ kind: "text", text: normalizedText.slice(cursor) });
	}

	const hasInlineBubbles = accepted.length > 0 || unplacedBindings.length > 0 || unplacedSessionRefs.length > 0 || unplacedMcpRefs.length > 0;
	return { normalizedText, segments, unplacedBindings, unplacedSessionRefs, unplacedMcpRefs, hasInlineBubbles };
}
