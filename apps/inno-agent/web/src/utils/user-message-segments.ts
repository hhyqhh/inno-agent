import type { AttachmentBinding, ChatAttachments, CommandReference, McpReference, SessionReference } from "../types/chat.js";
import { skillMessageFromContent } from "./skill-message-collapse.js";

/**
 * Unified inline-bubble parser for sent user messages.
 *
 * Combines all smart-input bubble kinds into a single ordered segment stream
 * so they never shadow each other:
 *   1. File bindings (`attachments.bindings`)
 *   2. Referenced conversations (`attachments.sessionRefs`)
 *   3. Targeted MCP servers (`attachments.mcpRefs`)
 *   4. Recorded slash commands (`attachments.commandRefs`, captured at send time)
 *   5. Fallback built-in/skill slash commands (`/skill:<name>` or known Inno
 *      commands such as `/recall`, `/remember`, `/wiki`, `/skill-create`,
 *      `/compact-now`) for legacy or non-web messages without recorded metadata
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

export interface FindAgentCommandOptions {
	/** Optional set of registered command names (without leading `/`) allowed at offset 0. */
	allowedCommands?: ReadonlySet<string>;
}

const KNOWN_INLINE_COMMANDS = new Set(["recall", "remember", "wiki", "skill-create", "compact-now"]);
const SKILL_COMMAND_RE = /^skill:[^\s/\\<>"]+$/;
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
 * Count non-overlapping occurrences of `needle` before `offset` in `text`,
 * matching the `wordIndex` semantics produced by `buildOutgoing()`.
 */
export function countCommandOccurrencesBefore(text: string, needle: string, offset: number): number {
	if (!needle || offset <= 0) return 0;
	let count = 0;
	let index = text.indexOf(needle);
	while (index !== -1 && index < offset) {
		count++;
		index = text.indexOf(needle, index + needle.length);
	}
	return count;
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

function isRecognizedLeadingCommand(command: string, allowedCommands?: ReadonlySet<string>): boolean {
	if (!command || command.startsWith("/")) return false;
	if (SKILL_COMMAND_RE.test(command)) return true;
	if (KNOWN_INLINE_COMMANDS.has(command)) return true;
	if (allowedCommands?.has(command)) return true;
	return false;
}

/**
 * Find all Agent command token ranges in `text`:
 * - A leading `/<command>` at offset 0 ONLY when it is `/skill:<slug>`, a known
 *   built-in Inno command, or explicitly listed in `options.allowedCommands`
 *   (plain slash text like `/2026`, `/的的的的`, and paths like `/tmp/test`
 *   remain ordinary text).
 * - Any `/skill:<name>` or known Inno slash command sitting at start or after whitespace.
 */
export function findAgentCommandRanges(text: string, options?: FindAgentCommandOptions): AgentCommandRange[] {
	if (!text) return [];
	const ranges: AgentCommandRange[] = [];

	const leading = LEADING_COMMAND_RE.exec(text);
	if (leading) {
		const raw = leading[0];
		const command = leading[1]!;
		if (isRecognizedLeadingCommand(command, options?.allowedCommands)) {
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

/**
 * Locate recorded send-time `CommandReference` entries within `text`.
 * Used first for historical messages so command rendering and edit restoration
 * do not depend on whether a custom command is still registered later.
 */
export function findRecordedCommandRanges(
	text: string,
	commandRefs?: readonly CommandReference[] | null,
): AgentCommandRange[] {
	if (!text || !commandRefs?.length) return [];
	const ranges: AgentCommandRange[] = [];
	for (const ref of commandRefs) {
		const command = ref.command.trim().replace(/^\/+/, "");
		if (!command || !ref.word) continue;
		const start = nthIndexOf(text, ref.word, ref.wordIndex);
		if (start === -1) continue;
		ranges.push({ start, end: start + ref.word.length, command, raw: ref.word });
	}
	ranges.sort((a, b) => a.start - b.start || a.end - b.end);
	return ranges;
}

export function hasAnyAttachments(attachments?: ChatAttachments | null): boolean {
	if (!attachments) return false;
	return attachments.bindings.length > 0
		|| attachments.loose.length > 0
		|| (attachments.sessionRefs?.length ?? 0) > 0
		|| (attachments.mcpRefs?.length ?? 0) > 0
		|| (attachments.commandRefs?.length ?? 0) > 0;
}

/**
 * Parse a user message into an ordered list of text and inline bubble segments.
 * Explicit metadata placements (`bindings`, `sessionRefs`, `mcpRefs`, recorded
 * `commandRefs`) win on overlap over fallback regex-detected command tokens.
 */
export function parseUserMessageSegments(
	content: string,
	attachments?: ChatAttachments | null,
	options?: FindAgentCommandOptions,
): UserMessageParseResult {
	const normalizedText = normalizeUserMessageContent(content);
	type Placement =
		| { start: number; end: number; priority: 0; kind: "binding"; binding: AttachmentBinding }
		| { start: number; end: number; priority: 0; kind: "sessionRef"; sessionRef: SessionReference }
		| { start: number; end: number; priority: 0; kind: "mcpRef"; mcpRef: McpReference }
		| { start: number; end: number; priority: 1 | 2; kind: "agent"; command: string; raw: string };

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

	for (const recorded of findRecordedCommandRanges(normalizedText, attachments?.commandRefs)) {
		placements.push({ start: recorded.start, end: recorded.end, priority: 1, kind: "agent", command: recorded.command, raw: recorded.raw });
	}

	for (const cmd of findAgentCommandRanges(normalizedText, options)) {
		placements.push({ start: cmd.start, end: cmd.end, priority: 2, kind: "agent", command: cmd.command, raw: cmd.raw });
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
