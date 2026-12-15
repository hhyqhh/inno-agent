import type { MutableRefObject } from "react";
import type { SlashCommandItem } from "../../../api/commands.js";
import type { AttachmentRef } from "../../../types/chat.js";
import {
	workspacePendingUpload,
	type PendingPasteBlock,
	type PendingUpload,
	type PreparedInlineImage,
} from "../composer-utils.js";
import type { SmartInputEngine } from "../smart-input/engine.js";

export function pendingUploadsFromRefs(refs: AttachmentRef[]): PendingUpload[] {
	const seen = new Set<string>();
	return refs.flatMap((file) => {
		if (!file.path || seen.has(file.path)) return [];
		seen.add(file.path);
		return [workspacePendingUpload(file.path)];
	});
}

export interface ComposerRuntime {
	draftRef: MutableRefObject<string>;
	editTargetRef: MutableRefObject<{ sessionId: string; entryId: string } | null>;
	pasteBlockIdRef: MutableRefObject<number>;
	stashedSlotsRef: MutableRefObject<SmartInputEngine["slots"]>;
	uploads: PendingUpload[];
	inlineImages: PreparedInlineImage[];
	pasteBlocks: PendingPasteBlock[];
	isUploading: boolean;
	slashCommands: SlashCommandItem[] | null;
	draftResetEpoch: number;
	engine: SmartInputEngine | null;
	listeners: Set<() => void>;
}

/**
 * Creates a ref-backed composer state bag owned by ChatCenter so drafts,
 * staged uploads, SmartInput slots, and in-flight welcome→session sends survive
 * the welcome/conversation layout swap without lifting high-frequency state
 * into ChatCenter.
 */
export function createComposerRuntime(): ComposerRuntime {
	return {
		draftRef: { current: "" },
		editTargetRef: { current: null },
		pasteBlockIdRef: { current: 0 },
		stashedSlotsRef: { current: [] },
		uploads: [],
		inlineImages: [],
		pasteBlocks: [],
		isUploading: false,
		slashCommands: null,
		draftResetEpoch: 0,
		engine: null,
		listeners: new Set(),
	};
}

export function notifyRuntime(runtime: ComposerRuntime): void {
	for (const listener of runtime.listeners) listener();
}
