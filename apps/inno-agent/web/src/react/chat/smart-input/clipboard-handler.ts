import type { SmartInputRule } from "../../../types/settings.js";
import {
	buildClipboardPayload,
	clipboardFilesFor,
	encodeClipboardPayloadHtml,
	extractClipboardPayloadRaw,
	parseClipboardPayload,
	rememberLastClipboardPayload,
	SMART_BUBBLE_CLIPBOARD_TYPE,
	type SmartBubbleClipboardPayload,
} from "./clipboard.js";
import { tokenRangesIn } from "./token-dom.js";
import type { Slot } from "./types.js";

export interface ClipboardHandlerHost {
	textarea: HTMLTextAreaElement;
	getSlots: () => Slot[];
	setSlots: (slots: Slot[]) => void;
	nextSlotId: () => number;
	nextFileId: () => number;
	getActiveRules: () => SmartInputRule[];
	getAllowAgentCommands: () => boolean;
	getAllowMcpKeywords?: () => boolean;
	buildToken: (slot: Slot) => { token: string; re: RegExp };
	returnFilesToAttachments: (slot: Slot) => void;
	deleteTokenSelection: (selectionStart: number, selectionEnd: number, touched: Array<[number, number, number]>) => void;
	sync: () => void;
}

/**
 * Owns copy / cut / paste interaction for smart-input bubbles, ensuring
 * bubbles survive OS clipboards via custom MIME + standard HTML + in-page
 * fallback and never leak raw `{PUA}` markers.
 */
export class SmartClipboardHandler {
	private readonly host: ClipboardHandlerHost;

	constructor(host: ClipboardHandlerHost) {
		this.host = host;
	}

	handleCopy = (event: ClipboardEvent): void => {
		const selectionStart = this.host.textarea.selectionStart ?? 0;
		const selectionEnd = this.host.textarea.selectionEnd ?? selectionStart;
		if (selectionStart === selectionEnd || !event.clipboardData) return;
		const payload = this.buildPayload(selectionStart, selectionEnd);
		if (!payload) return;
		this.writePayload(event, payload);
	};

	handleCut = (event: ClipboardEvent): void => {
		const selectionStart = this.host.textarea.selectionStart ?? 0;
		const selectionEnd = this.host.textarea.selectionEnd ?? selectionStart;
		if (selectionStart === selectionEnd || !event.clipboardData) return;
		const payload = this.buildPayload(selectionStart, selectionEnd);
		if (!payload) return;
		// Intercept cut just like copy so native cut never writes raw `{PUA}`
		// tokens into the system clipboard, then atomically delete the selection.
		this.writePayload(event, payload);
		const touched = tokenRangesIn(this.host.textarea.value)
			.filter(([start, end]) => selectionStart < end && selectionEnd > start);
		this.host.deleteTokenSelection(selectionStart, selectionEnd, touched);
	};

	handlePaste = (event: ClipboardEvent): void => {
		const raw = extractClipboardPayloadRaw(event.clipboardData);
		if (!raw) return;
		const payload = parseClipboardPayload(raw, (rule, word) => this.resolveRule(rule, word), {
			allowAgentBubbles: this.host.getAllowAgentCommands(),
			allowMcpBubbles: this.host.getAllowMcpKeywords?.() !== false,
		});
		if (!payload || payload.bubbles.length === 0) return;
		event.preventDefault();
		// Restore the full copied text along with every bubble and its bound
		// files so selecting all and copying/pasting preserves the entire draft.
		this.insertPayload(payload);
	};

	private buildPayload(selectionStart: number, selectionEnd: number): SmartBubbleClipboardPayload | null {
		const value = this.host.textarea.value;
		return buildClipboardPayload(value, selectionStart, selectionEnd, tokenRangesIn(value), this.host.getSlots());
	}

	private writePayload(event: ClipboardEvent, payload: SmartBubbleClipboardPayload): void {
		const fileNames = Array.from(new Set(payload.bubbles.flatMap((bubble) => bubble.files.map((file) => file.name))));
		const fallbackText = fileNames.length > 0 ? `${payload.text}\n${fileNames.join("\n")}` : payload.text;
		const serialized = JSON.stringify(payload);
		rememberLastClipboardPayload(fallbackText, serialized);
		event.clipboardData!.setData("text/plain", fallbackText);
		event.clipboardData!.setData("text/html", encodeClipboardPayloadHtml(fallbackText, serialized));
		event.clipboardData!.setData(SMART_BUBBLE_CLIPBOARD_TYPE, serialized);
		event.preventDefault();
	}

	private resolveRule(raw: unknown, word: string): SmartInputRule {
		const value = raw && typeof raw === "object" ? raw as Partial<SmartInputRule> : {};
		const rules = this.host.getActiveRules();
		const current = rules.find((rule) => rule.id === value.id)
			?? rules.find((rule) => rule.keyword === word);
		if (current) return current;
		return {
			id: typeof value.id === "string" && value.id ? value.id : `clipboard-${word}`,
			isPreset: value.isPreset === true,
			keyword: word,
			extensions: Array.isArray(value.extensions) ? value.extensions.filter((item): item is string => typeof item === "string") : [],
			allExtensions: value.allExtensions === true,
			excludeExtensions: Array.isArray(value.excludeExtensions) ? value.excludeExtensions.filter((item): item is string => typeof item === "string") : [],
			enabled: true,
		};
	}

	private insertPayload(payload: SmartBubbleClipboardPayload): void {
		const ta = this.host.textarea;
		const value = ta.value;
		let selectionStart = ta.selectionStart ?? value.length;
		let selectionEnd = ta.selectionEnd ?? selectionStart;
		let slots = this.host.getSlots();
		const touched = tokenRangesIn(value).filter(([start, end]) => selectionStart < end && selectionEnd > start);
		if (touched.length > 0) {
			selectionStart = Math.min(selectionStart, ...touched.map(([start]) => start));
			selectionEnd = Math.max(selectionEnd, ...touched.map(([, end]) => end));
			const removedIds = new Set(touched.map(([, , id]) => id));
			for (const slot of slots) {
				if (removedIds.has(slot.id)) this.host.returnFilesToAttachments(slot);
			}
			slots = slots.filter((slot) => !removedIds.has(slot.id));
		}

		const cachedFiles = clipboardFilesFor(payload.clipboardId);
		let inserted = "";
		let cursor = 0;
		for (const bubble of payload.bubbles) {
			inserted += payload.text.slice(cursor, bubble.start);
			const slot: Slot = {
				id: this.host.nextSlotId(),
				word: bubble.word,
				rule: bubble.rule,
				files: [],
				_spawn: true,
				...(bubble.bubbleType === "agent"
					? { bubbleType: "agent" as const, agentCommand: bubble.agentCommand }
					: {}),
				...(bubble.bubbleType === "session" && bubble.sessionRef
					? { bubbleType: "session" as const, sessionRef: bubble.sessionRef }
					: {}),
				...(bubble.bubbleType === "mcp" && bubble.mcpRef
					? { bubbleType: "mcp" as const, mcpRef: bubble.mcpRef }
					: {}),
			};
			for (const file of bubble.files) {
				const isWorkspace = file.source === "workspace";
				const localFile = !isWorkspace && file.cacheKey ? cachedFiles?.get(file.cacheKey) : undefined;
				slot.files.push({
					uid: this.host.nextFileId(),
					name: file.name,
					path: file.path,
					source: isWorkspace ? "workspace" : "upload",
					state: isWorkspace ? "workspace" : localFile ? "local" : "failed",
					pct: isWorkspace ? 100 : 0,
					file: localFile,
				});
			}
			slots.push(slot);
			inserted += this.host.buildToken(slot).token;
			cursor = bubble.end;
		}
		inserted += payload.text.slice(cursor);
		this.host.setSlots(slots);
		ta.value = value.slice(0, selectionStart) + inserted + value.slice(selectionEnd);
		const caret = selectionStart + inserted.length;
		ta.focus({ preventScroll: true });
		ta.setSelectionRange(caret, caret);
		this.host.sync();
	}
}
