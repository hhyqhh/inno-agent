import type { AttachmentBinding, AttachmentRef, CommandReference, McpReference, SessionReference } from "../../../types/chat.js";
import type { SmartInputRule } from "../../../types/settings.js";
import { getOversizedFiles } from "../../../utils/upload-limits.js";
import { findAgentCommandRanges, findRecordedCommandRanges } from "../../../utils/user-message-segments.js";
import { kindFromName, nameMatchesRule } from "./kinds.js";
import {
	agentRule,
	buildOutgoing as buildOutgoingPure,
	mcpRule,
	normalizeAgentCommand,
	sessionRule,
	tokenRegexFor,
	type KwRange,
	type OutgoingSlot,
} from "./rules.js";
import type { EngineAttachmentItem, Slot } from "./types.js";

export interface SlotBindingsHost {
	textarea: HTMLTextAreaElement;
	hitLayer: HTMLElement;
	getSlots: () => Slot[];
	setSlots: (slots: Slot[]) => void;
	nextSlotId: () => number;
	nextFileId: () => number;
	getRules: () => SmartInputRule[];
	ruleForAttachment: (name: string) => SmartInputRule | undefined;
	takeAttachment: (path: string) => EngineAttachmentItem | undefined;
	returnAttachment: (item: EngineAttachmentItem) => void;
	buildToken: (slot: Slot) => { token: string; re: RegExp };
	restoreAllTokens: () => void;
	onUploadLimitExceeded?: (count: number) => void;
	onPanelRefresh: () => void;
	sync: () => void;
}

/**
 * Owns file bindings on smart-input slots: binding/unbinding workspace & local
 * files, edit-mode binding restoration, upload lifecycle states, and outgoing
 * payload finalization.
 */
export class SlotBindingsController {
	private readonly host: SlotBindingsHost;

	constructor(host: SlotBindingsHost) {
		this.host = host;
	}

	returnFilesToAttachments(slot: Slot): void {
		for (const file of slot.files) {
			this.host.returnAttachment(
				file.source === "workspace"
					? { name: file.name, path: file.path, source: "workspace" }
					: { name: file.name, path: file.path, source: "local", file: file.file },
			);
		}
	}

	unbindAll(slot: Slot): void {
		this.returnFilesToAttachments(slot);
		slot.files = [];
		this.host.sync();
	}

	bindFileToSlot(slot: Slot, item: EngineAttachmentItem): void {
		if (slot.files.some((file) => file.path === item.path && file.name === item.name)) {
			return;
		}
		if (!nameMatchesRule(item.name, slot.rule)) {
			this.markDropBad(slot);
			return;
		}
		const staged = this.host.takeAttachment(item.path) ?? item;
		slot.files.push({
			uid: this.host.nextFileId(),
			name: staged.name,
			path: staged.path,
			source: staged.source === "workspace" ? "workspace" : "upload",
			state: staged.source === "workspace" ? "workspace" : "local",
			pct: staged.source === "workspace" ? 100 : 0,
			file: staged.file,
		});
		this.host.sync();
	}

	bindWorkspaceFile(slot: Slot, path: string): void {
		const name = path.split("/").pop() ?? path;
		this.bindFileToSlot(slot, { name, path, source: "workspace" });
	}

	bindLocalFiles(slot: Slot, files: File[]): void {
		const oversized = getOversizedFiles(files);
		if (oversized.length > 0) this.host.onUploadLimitExceeded?.(oversized.length);
		this.bindAttachmentFiles(
			slot,
			files.filter((file) => !oversized.includes(file)).map((file) => this.localAttachmentItem(file)),
		);
	}

	bindAttachmentFiles(slot: Slot, items: EngineAttachmentItem[]): { accepted: number; rejected: number } {
		let accepted = 0;
		let rejected = 0;
		for (const item of items) {
			if (!nameMatchesRule(item.name, slot.rule)) {
				this.markDropBad(slot);
				this.host.returnAttachment(item);
				rejected++;
				continue;
			}
			this.bindFileToSlot(slot, item);
			accepted++;
		}
		return { accepted, rejected };
	}

	removeBinding(slot: Slot, uid: number): void {
		const file = slot.files.find((entry) => entry.uid === uid);
		slot.files = slot.files.filter((entry) => entry.uid !== uid);
		if (file) {
			this.host.returnAttachment(
				file.source === "workspace"
					? { name: file.name, path: file.path, source: "workspace" }
					: { name: file.name, path: file.path, source: "local", file: file.file },
			);
		}
		this.host.sync();
	}

	insertAttachmentAsBubble(item: EngineAttachmentItem): void {
		const rule = this.host.ruleForAttachment(item.name);
		if (!rule) return;
		const slot: Slot = { id: this.host.nextSlotId(), word: rule.keyword, rule, files: [], _spawn: true };
		const slots = this.host.getSlots();
		slots.push(slot);
		slot.files.push({
			uid: this.host.nextFileId(),
			name: item.name,
			path: item.path,
			source: item.source === "workspace" ? "workspace" : "upload",
			state: item.source === "workspace" ? "workspace" : "local",
			pct: item.source === "workspace" ? 100 : 0,
			file: item.file,
		});
		const ta = this.host.textarea;
		const caret = ta.selectionStart ?? ta.value.length;
		const { token } = this.host.buildToken(slot);
		ta.value = ta.value.slice(0, caret) + token + ta.value.slice(caret);
		ta.focus({ preventScroll: true });
		ta.setSelectionRange(caret + token.length, caret + token.length);
		this.host.sync();
	}

	insertMcpAsBubble(
		serverName: string,
		word: string,
		start?: number,
		end?: number,
		enabled = true,
	): Slot | null {
		if (!enabled) return null;
		const name = serverName.trim();
		const trimmedWord = word.trim();
		if (!name || !trimmedWord) return null;
		const ta = this.host.textarea;
		const value = ta.value;
		const boundedStart = Math.max(0, Math.min(value.length, start ?? ta.selectionStart ?? value.length));
		const boundedEnd = Math.max(boundedStart, Math.min(value.length, end ?? ta.selectionEnd ?? boundedStart));
		const nextChar = value[boundedEnd];
		const suffixSpace = nextChar && /\s/.test(nextChar) ? "" : " ";
		const slot: Slot = {
			id: this.host.nextSlotId(),
			word: trimmedWord,
			rule: mcpRule(name, trimmedWord),
			files: [],
			bubbleType: "mcp",
			mcpRef: { name },
			_spawn: true,
			_agentSpacer: suffixSpace.length > 0,
		};
		const slots = this.host.getSlots();
		slots.push(slot);
		const { token } = this.host.buildToken(slot);
		const inserted = token + suffixSpace;
		ta.value = value.slice(0, boundedStart) + inserted + value.slice(boundedEnd);
		const caret = boundedStart + inserted.length;
		ta.focus({ preventScroll: true });
		ta.setSelectionRange(caret, caret);
		this.host.sync();
		return slot;
	}

	convertMcpKeywordToBubble(kw: KwRange, serverName: string, word: string, enabled = true): Slot | null {
		if (!enabled || kw.kind !== "mcp") return null;
		const ta = this.host.textarea;
		if (ta.value.slice(kw.start, kw.end) !== kw.word) return null;
		return this.insertMcpAsBubble(serverName, word, kw.start, kw.end, enabled);
	}

	replaceMcpBubbleServer(slotOrId: Slot | number, serverName: string, word: string, enabled = true): Slot | null {
		if (!enabled) return null;
		const name = serverName.trim();
		const trimmedWord = word.trim();
		if (!name || !trimmedWord) return null;
		const slot = typeof slotOrId === "number"
			? this.host.getSlots().find((entry) => entry.id === slotOrId)
			: slotOrId;
		if (!slot || slot.bubbleType !== "mcp") return null;
		const ta = this.host.textarea;
		const match = tokenRegexFor(slot.id).exec(ta.value);
		if (!match) return null;
		const start = match.index;
		const oldEnd = start + match[0].length;
		const value = ta.value;
		const selectionStart = ta.selectionStart ?? oldEnd;
		const selectionEnd = ta.selectionEnd ?? selectionStart;
		slot.mcpRef = { name };
		slot.word = trimmedWord;
		slot.rule = mcpRule(name, trimmedWord);
		const { token } = this.host.buildToken(slot);
		ta.value = value.slice(0, start) + token + value.slice(oldEnd);
		const mapPosition = (position: number): number => {
			if (position <= start) return position;
			if (position >= oldEnd) return position - (oldEnd - start) + token.length;
			return start + token.length;
		};
		ta.focus({ preventScroll: true });
		ta.setSelectionRange(mapPosition(selectionStart), mapPosition(selectionEnd));
		this.host.sync();
		return slot;
	}

	restoreBindings(
		bindings: AttachmentBinding[],
		options?: {
			sessionRefs?: SessionReference[];
			mcpRefs?: McpReference[];
			commandRefs?: CommandReference[];
			allowedCommands?: ReadonlySet<string>;
			restoreAgentCommands?: boolean;
		},
	): AttachmentRef[] {
		const sessionRefs = options?.sessionRefs ?? [];
		const mcpRefs = options?.mcpRefs ?? [];
		const commandRefs = options?.commandRefs ?? [];
		const restoreAgentCommands = options?.restoreAgentCommands === true;
		if (bindings.length === 0 && sessionRefs.length === 0 && mcpRefs.length === 0 && commandRefs.length === 0 && !restoreAgentCommands) return [];
		const currentSlots = this.host.getSlots();
		if (currentSlots.length > 0) {
			this.host.restoreAllTokens();
			for (const slot of currentSlots) this.returnFilesToAttachments(slot);
			this.host.setSlots([]);
		}

		const ta = this.host.textarea;
		const value = ta.value;
		const findOccurrence = (needle: string, occurrence: number): number => {
			if (!needle) return -1;
			const target = Math.max(0, Math.floor(occurrence));
			let from = 0;
			for (let index = 0; index <= target; index++) {
				const found = value.indexOf(needle, from);
				if (found === -1) return -1;
				if (index === target) return found;
				from = found + needle.length;
			}
			return -1;
		};

		type Placement =
			| { start: number; end: number; priority: 0; kind: "binding"; binding: AttachmentBinding }
			| { start: number; end: number; priority: 0; kind: "session"; sessionRef: SessionReference }
			| { start: number; end: number; priority: 0; kind: "mcp"; mcpRef: McpReference }
			| { start: number; end: number; priority: 1 | 2; kind: "agent"; command: string };

		const placements: Placement[] = [];
		const unplaced: AttachmentRef[] = [];
		for (const binding of bindings) {
			const start = findOccurrence(binding.word, binding.wordIndex);
			if (start === -1 || binding.files.length === 0) {
				unplaced.push(...binding.files);
				continue;
			}
			placements.push({ start, end: start + binding.word.length, priority: 0, kind: "binding", binding });
		}
		for (const sessionRef of sessionRefs) {
			const start = findOccurrence(sessionRef.word, sessionRef.wordIndex);
			if (start === -1) continue;
			placements.push({ start, end: start + sessionRef.word.length, priority: 0, kind: "session", sessionRef });
		}
		for (const mcpRef of mcpRefs) {
			const start = findOccurrence(mcpRef.word, mcpRef.wordIndex);
			if (start === -1) continue;
			placements.push({ start, end: start + mcpRef.word.length, priority: 0, kind: "mcp", mcpRef });
		}
		if (restoreAgentCommands) {
			for (const recorded of findRecordedCommandRanges(value, commandRefs)) {
				placements.push({ start: recorded.start, end: recorded.end, priority: 1, kind: "agent", command: recorded.command });
			}
			for (const range of findAgentCommandRanges(value, { allowedCommands: options?.allowedCommands })) {
				placements.push({ start: range.start, end: range.end, priority: 2, kind: "agent", command: range.command });
			}
		}
		if (placements.length === 0) return unplaced;
		placements.sort((a, b) => a.start - b.start || a.priority - b.priority || a.end - b.end);

		const rules = this.host.getRules();
		const ruleFor = (word: string): SmartInputRule => rules.find((rule) => rule.keyword === word) ?? ({
			id: `restored-${word}`,
			isPreset: false,
			keyword: word,
			extensions: [],
			allExtensions: true,
			excludeExtensions: [],
			enabled: true,
		} satisfies SmartInputRule);
		const fileName = (path: string): string => path.split("/").pop() ?? path;

		const nextSlots = this.host.getSlots();
		let nextValue = "";
		let cursor = 0;
		for (const placement of placements) {
			if (placement.start < cursor) {
				if (placement.kind === "binding") unplaced.push(...placement.binding.files);
				continue;
			}
			nextValue += value.slice(cursor, placement.start);
			let slot: Slot;
			if (placement.kind === "binding") {
				slot = {
					id: this.host.nextSlotId(),
					word: placement.binding.word,
					rule: ruleFor(placement.binding.word),
					files: [],
				};
				for (const file of placement.binding.files) {
					slot.files.push({
						uid: this.host.nextFileId(),
						name: fileName(file.path),
						path: file.path,
						source: "workspace",
						state: "workspace",
						pct: 100,
					});
				}
			} else if (placement.kind === "session") {
				slot = {
					id: this.host.nextSlotId(),
					word: placement.sessionRef.word,
					rule: sessionRule(placement.sessionRef.sessionId, placement.sessionRef.word),
					files: [],
					bubbleType: "session",
					sessionRef: { id: placement.sessionRef.sessionId, name: placement.sessionRef.name },
				};
			} else if (placement.kind === "mcp") {
				slot = {
					id: this.host.nextSlotId(),
					word: placement.mcpRef.word,
					rule: mcpRule(placement.mcpRef.serverName, placement.mcpRef.word),
					files: [],
					bubbleType: "mcp",
					mcpRef: { name: placement.mcpRef.serverName },
				};
			} else {
				const agentCommand = normalizeAgentCommand(placement.command);
				slot = {
					id: this.host.nextSlotId(),
					word: `/${agentCommand}`,
					rule: agentRule(agentCommand),
					files: [],
					bubbleType: "agent",
					agentCommand,
				};
			}
			nextSlots.push(slot);
			nextValue += this.host.buildToken(slot).token;
			cursor = placement.end;
		}
		nextValue += value.slice(cursor);
		this.host.setSlots(nextSlots);
		ta.value = nextValue;
		ta.focus({ preventScroll: true });
		ta.setSelectionRange(nextValue.length, nextValue.length);
		this.host.sync();
		return unplaced;
	}

	buildOutgoing() {
		const map = new Map<number, OutgoingSlot>();
		for (const slot of this.host.getSlots()) {
			map.set(slot.id, {
				word: slot.word,
				bubbleType: slot.bubbleType,
				agentCommand: slot.agentCommand,
				sessionRef: slot.sessionRef,
				mcpRef: slot.mcpRef,
				files: slot.files.map((file) => ({
					uid: file.uid,
					name: file.name,
					path: file.path,
					state: file.state,
					file: file.file,
				})),
			});
		}
		return buildOutgoingPure(this.host.textarea.value, map);
	}

	setUploadProgress(uid: number, pct: number): void {
		for (const slot of this.host.getSlots()) {
			const file = slot.files.find((entry) => entry.uid === uid);
			if (file) {
				file.state = "uploading";
				file.pct = pct;
				this.host.onPanelRefresh();
				return;
			}
		}
	}

	completeUpload(uid: number, uploadedPath: string): void {
		for (const slot of this.host.getSlots()) {
			const file = slot.files.find((entry) => entry.uid === uid);
			if (file) {
				file.state = "workspace";
				file.pct = 100;
				file.path = uploadedPath;
				this.host.sync();
				return;
			}
		}
	}

	failUpload(uid: number): void {
		for (const slot of this.host.getSlots()) {
			const file = slot.files.find((entry) => entry.uid === uid);
			if (file) {
				file.state = "failed";
				file.pct = 0;
				this.host.onPanelRefresh();
				return;
			}
		}
	}

	retryUpload(uid: number): void {
		for (const slot of this.host.getSlots()) {
			const file = slot.files.find((entry) => entry.uid === uid);
			if (file && file.state === "failed" && file.file) {
				file.state = "local";
				file.pct = 0;
				this.host.sync();
				return;
			}
		}
	}

	postSendCleanup(): void {
		for (const slot of this.host.getSlots()) {
			for (const file of slot.files) {
				if (file.state === "workspace") continue;
				this.host.returnAttachment(
					file.source === "workspace"
						? { name: file.name, path: file.path, source: "workspace" }
						: { name: file.name, path: file.path, source: "local", file: file.file },
				);
			}
		}
		this.host.setSlots([]);
		this.host.sync();
	}

	finalizeBindings(
		ready: Array<{ word: string; wordIndex: number; files: Array<{ uid: number; name: string; path: string }> }>,
		uploaded: Array<{ word: string; wordIndex: number; uid: number; path: string }>,
	): AttachmentBinding[] {
		const byKey = new Map<string, AttachmentBinding>();
		const keyOf = (word: string, wordIndex: number) => `${word}#${wordIndex}`;
		for (const binding of ready) {
			byKey.set(keyOf(binding.word, binding.wordIndex), {
				word: binding.word,
				wordIndex: binding.wordIndex,
				files: binding.files.map((file) => ({ path: file.path, kind: kindFromName(file.path), source: "workspace" as const })),
			});
		}
		for (const upload of uploaded) {
			const key = keyOf(upload.word, upload.wordIndex);
			const existing = byKey.get(key);
			const ref = { path: upload.path, kind: kindFromName(upload.path), source: "upload" as const };
			if (existing) existing.files.push(ref);
			else byKey.set(key, { word: upload.word, wordIndex: upload.wordIndex, files: [ref] });
		}
		return Array.from(byKey.values());
	}

	private localAttachmentItem(file: File): EngineAttachmentItem {
		return {
			name: file.name,
			path: file.name.replace(/[\\/?%*:|"<>]/g, "_").trim() || `upload-${Date.now()}`,
			source: "local",
			file,
		};
	}

	private markDropBad(slot: Slot): void {
		const chip = this.host.hitLayer.querySelector<HTMLElement>(`.inno-smart-chip[data-slot-id="${slot.id}"]`);
		if (!chip) return;
		chip.classList.add("is-drop-bad");
		window.setTimeout(() => chip.classList.remove("is-drop-bad"), 600);
	}
}
