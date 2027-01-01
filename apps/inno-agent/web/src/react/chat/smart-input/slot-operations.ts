import type { SlashCommandItem } from "../../../api/commands.js";
import { agentRule, normalizeAgentCommand, sessionRule, tokenRegexFor, type KwRange } from "./rules.js";
import { sameRuleFormat } from "./kinds.js";
import type { Slot } from "./types.js";

interface SlotOperationSettings {
	enabled: boolean;
	allowAgentCommands: boolean;
}

export interface SlotOperationsOptions {
	textarea: HTMLTextAreaElement;
	getSlots: () => Slot[];
	setSlots: (slots: Slot[]) => void;
	nextSlotId: () => number;
	getSettings: () => SlotOperationSettings;
	buildToken: (slot: Slot) => { token: string; re: RegExp };
	returnFilesToAttachments: (slot: Slot) => void;
	restoreScrollTop: (scrollTop: number) => void;
	sync: () => void;
}

export class SlotOperationsController {
	private readonly ta: HTMLTextAreaElement;
	private readonly getSlots: () => Slot[];
	private readonly setSlots: (slots: Slot[]) => void;
	private readonly nextSlotId: () => number;
	private readonly getSettings: () => SlotOperationSettings;
	private readonly buildToken: SlotOperationsOptions["buildToken"];
	private readonly returnFilesToAttachments: (slot: Slot) => void;
	private readonly restoreScrollTop: (scrollTop: number) => void;
	private readonly sync: () => void;

	constructor(options: SlotOperationsOptions) {
		this.ta = options.textarea;
		this.getSlots = options.getSlots;
		this.setSlots = options.setSlots;
		this.nextSlotId = options.nextSlotId;
		this.getSettings = options.getSettings;
		this.buildToken = options.buildToken;
		this.returnFilesToAttachments = options.returnFilesToAttachments;
		this.restoreScrollTop = options.restoreScrollTop;
		this.sync = options.sync;
	}

	insertSessionAsBubble(
		session: { id: string; name: string },
		word: string,
		start = this.ta.selectionStart ?? this.ta.value.length,
		end = this.ta.selectionEnd ?? start,
	): Slot | null {
		if (!this.getSettings().enabled) return null;
		const trimmedWord = word.trim();
		if (!session.id || !session.name.trim() || !trimmedWord) return null;
		const value = this.ta.value;
		const boundedStart = Math.max(0, Math.min(value.length, start));
		const boundedEnd = Math.max(boundedStart, Math.min(value.length, end));
		const nextChar = value[boundedEnd];
		const suffixSpace = nextChar && /\s/.test(nextChar) ? "" : " ";
		const slot: Slot = {
			id: this.nextSlotId(),
			word: trimmedWord,
			rule: sessionRule(session.id, trimmedWord),
			files: [],
			bubbleType: "session",
			sessionRef: { id: session.id, name: session.name.trim() },
			_spawn: true,
			_agentSpacer: suffixSpace.length > 0,
		};
		this.getSlots().push(slot);
		const { token } = this.buildToken(slot);
		const inserted = token + suffixSpace;
		this.ta.value = value.slice(0, boundedStart) + inserted + value.slice(boundedEnd);
		const caret = boundedStart + inserted.length;
		this.ta.focus({ preventScroll: true });
		this.ta.setSelectionRange(caret, caret);
		this.sync();
		return slot;
	}

	private createAgentSlot(command: SlashCommandItem | string): Slot {
		const agentCommand = normalizeAgentCommand(command);
		return {
			id: this.nextSlotId(),
			word: `/${agentCommand}`,
			rule: agentRule(agentCommand),
			files: [],
			bubbleType: "agent",
			agentCommand,
			_spawn: true,
		};
	}

	convertAgentKeywordToBubble(kw: KwRange, command: SlashCommandItem | string): Slot | null {
		if (kw.kind !== "agent" || !this.getSettings().allowAgentCommands) return null;
		const previousScrollTop = this.ta.scrollTop;
		if (this.ta.value.slice(kw.start, kw.end) !== kw.word) return null;
		const slot = this.createAgentSlot(command);
		slot._agentSpacer = false;
		this.getSlots().push(slot);
		const { token } = this.buildToken(slot);
		this.ta.value = this.ta.value.slice(0, kw.start) + token + this.ta.value.slice(kw.end);
		this.ta.setSelectionRange(kw.start + token.length, kw.start + token.length);
		this.ta.focus({ preventScroll: true });
		this.sync();
		this.restoreScrollTop(previousScrollTop);
		return slot;
	}

	insertAgentCommandAsBubble(command: SlashCommandItem | string, start = 0, end = this.ta.value.length): Slot | null {
		if (!this.getSettings().enabled || !this.getSettings().allowAgentCommands) return null;
		const value = this.ta.value;
		const boundedStart = Math.max(0, Math.min(value.length, start));
		const boundedEnd = Math.max(boundedStart, Math.min(value.length, end));
		const suffixSpace = boundedEnd === value.length && !value.endsWith(" ") ? " " : "";
		const slot = this.createAgentSlot(command);
		slot._agentSpacer = suffixSpace.length > 0;
		this.getSlots().push(slot);
		const { token } = this.buildToken(slot);
		const inserted = token + suffixSpace;
		this.ta.value = value.slice(0, boundedStart) + inserted + value.slice(boundedEnd);
		const caret = boundedStart + inserted.length;
		this.ta.focus({ preventScroll: true });
		this.ta.setSelectionRange(caret, caret);
		this.sync();
		return slot;
	}

	replaceAgentBubbleCommand(slotOrId: Slot | number, command: SlashCommandItem | string): Slot | null {
		if (!this.getSettings().enabled || !this.getSettings().allowAgentCommands) return null;
		const slot = typeof slotOrId === "number"
			? this.getSlots().find((entry) => entry.id === slotOrId)
			: slotOrId;
		if (!slot || slot.bubbleType !== "agent") return null;
		const agentCommand = normalizeAgentCommand(command);
		if (!agentCommand) return null;
		const match = tokenRegexFor(slot.id).exec(this.ta.value);
		if (!match) return null;
		const start = match.index;
		const oldEnd = start + match[0].length;
		const value = this.ta.value;
		const selectionStart = this.ta.selectionStart ?? oldEnd;
		const selectionEnd = this.ta.selectionEnd ?? selectionStart;
		slot.agentCommand = agentCommand;
		slot.word = `/${agentCommand}`;
		slot.rule = agentRule(agentCommand);
		const { token } = this.buildToken(slot);
		this.ta.value = value.slice(0, start) + token + value.slice(oldEnd);
		const mapPosition = (position: number): number => {
			if (position <= start) return position;
			if (position >= oldEnd) return position - (oldEnd - start) + token.length;
			return start + token.length;
		};
		this.ta.focus({ preventScroll: true });
		this.ta.setSelectionRange(mapPosition(selectionStart), mapPosition(selectionEnd));
		this.sync();
		return slot;
	}

	toBubble(kw: KwRange): Slot | null {
		if (!this.getSettings().enabled || kw.kind === "agent") return null;
		const previousScrollTop = this.ta.scrollTop;
		const slot: Slot = { id: this.nextSlotId(), word: kw.word, rule: kw.rule, files: [], _spawn: true };
		this.getSlots().push(slot);
		const { token } = this.buildToken(slot);
		this.ta.value = this.ta.value.slice(0, kw.start) + token + this.ta.value.slice(kw.end);
		this.ta.setSelectionRange(kw.start + token.length, kw.start + token.length);
		this.ta.focus({ preventScroll: true });
		this.sync();
		this.restoreScrollTop(previousScrollTop);
		return slot;
	}

	removeSlot(slot: Slot): void {
		const { re } = this.buildToken(slot);
		const value = this.ta.value;
		const match = re.exec(value);
		if (match) {
			const start = match.index;
			const end = start + match[0].length;
			const isDisposable = slot.bubbleType === "agent" || slot.bubbleType === "session" || slot.bubbleType === "mcp";
			const replacement = isDisposable ? "" : slot.word;
			const removalEnd = isDisposable && slot._agentSpacer && value[end] === " " ? end + 1 : end;
			const nextValue = value.slice(0, start) + replacement + value.slice(removalEnd);
			const mapPosition = (position: number): number => {
				if (position <= start) return position;
				if (position >= removalEnd) return position - (removalEnd - start) + replacement.length;
				return start + replacement.length;
			};
			const selectionStart = this.ta.selectionStart ?? removalEnd;
			const selectionEnd = this.ta.selectionEnd ?? selectionStart;
			this.ta.value = nextValue;
			this.ta.focus({ preventScroll: true });
			this.ta.setSelectionRange(mapPosition(selectionStart), mapPosition(selectionEnd));
		}
		this.returnFilesToAttachments(slot);
		this.setSlots(this.getSlots().filter((entry) => entry.id !== slot.id));
		this.sync();
	}

	canMergeSlots(source: Slot, target: Slot): boolean {
		return source.id !== target.id
			&& (source.bubbleType ?? "file") === "file"
			&& (target.bubbleType ?? "file") === "file"
			&& sameRuleFormat(source.rule, target.rule);
	}

	mergeSlots(source: Slot, target: Slot): boolean {
		if (!this.canMergeSlots(source, target)) return false;
		const sourceMatch = tokenRegexFor(source.id).exec(this.ta.value);
		const targetMatch = tokenRegexFor(target.id).exec(this.ta.value);
		if (!sourceMatch || !targetMatch) return false;

		const existing = new Set(target.files.map((file) => `${file.name}\u0000${file.path}`));
		for (const file of source.files) {
			const key = `${file.name}\u0000${file.path}`;
			if (!existing.has(key)) {
				target.files.push(file);
				existing.add(key);
			}
		}
		source.files = [];

		const start = sourceMatch.index;
		const end = start + sourceMatch[0].length;
		const value = this.ta.value;
		const selectionStart = this.ta.selectionStart ?? end;
		const selectionEnd = this.ta.selectionEnd ?? selectionStart;
		const mapPosition = (position: number): number => {
			if (position <= start) return position;
			if (position >= end) return position - (end - start);
			return start;
		};
		this.ta.value = value.slice(0, start) + value.slice(end);
		this.setSlots(this.getSlots().filter((slot) => slot.id !== source.id));
		this.ta.focus({ preventScroll: true });
		this.ta.setSelectionRange(
			Math.max(0, Math.min(this.ta.value.length, mapPosition(selectionStart))),
			Math.max(0, Math.min(this.ta.value.length, mapPosition(selectionEnd))),
		);
		this.sync();
		return true;
	}
}
