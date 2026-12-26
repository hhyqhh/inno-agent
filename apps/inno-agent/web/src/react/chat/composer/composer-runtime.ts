import type { MutableRefObject } from "react";
import type { SlashCommandItem } from "../../../api/commands.js";
import { EventEmitter } from "../../../stores/event-emitter.js";
import type { AttachmentRef } from "../../../types/chat.js";
import {
	workspacePendingUpload,
	type PendingPasteBlock,
	type PendingUpload,
	type PreparedInlineImage,
} from "../composer-utils.js";
import type { SmartInputEngine } from "../smart-input/engine.js";

export const WELCOME_COMPOSER_SCOPE = "welcome";

export function composerScopeKey(isWelcome: boolean, sessionId: string | null): string {
	return isWelcome || !sessionId ? WELCOME_COMPOSER_SCOPE : `session:${sessionId}`;
}

export function pendingUploadsFromRefs(refs: AttachmentRef[]): PendingUpload[] {
	const seen = new Set<string>();
	return refs.flatMap((file) => {
		if (!file.path || seen.has(file.path)) return [];
		seen.add(file.path);
		return [workspacePendingUpload(file.path)];
	});
}

export interface ComposerRuntime {
	scopeKey: string;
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

const runtimes = new Map<string, ComposerRuntime>();
let cachedSlashCommands: SlashCommandItem[] | null = null;

export function hasComposerDraft(runtime: ComposerRuntime): boolean {
	if (runtime.draftRef.current.trim().length > 0) return true;
	if (runtime.pasteBlocks.some((block) => block.text.trim().length > 0)) return true;
	if (runtime.uploads.length > 0) return true;
	if (runtime.inlineImages.length > 0) return true;
	const slotCount = runtime.engine ? runtime.engine.slots.length : runtime.stashedSlotsRef.current.length;
	return slotCount > 0;
}

class ComposerDraftStoreImpl extends EventEmitter<{ change: void }> {
	draftScopes: ReadonlySet<string> = new Set();

	hasDraft(scopeKey: string): boolean {
		return this.draftScopes.has(scopeKey);
	}

	sync(runtime: ComposerRuntime): void {
		const nextHasDraft = hasComposerDraft(runtime);
		if (nextHasDraft === this.draftScopes.has(runtime.scopeKey)) return;
		const next = new Set(this.draftScopes);
		if (nextHasDraft) next.add(runtime.scopeKey);
		else next.delete(runtime.scopeKey);
		this.draftScopes = next;
		this.emit("change", undefined);
	}

	remove(scopeKey: string): void {
		if (!this.draftScopes.has(scopeKey)) return;
		const next = new Set(this.draftScopes);
		next.delete(scopeKey);
		this.draftScopes = next;
		this.emit("change", undefined);
	}

	clear(): void {
		if (this.draftScopes.size === 0) return;
		this.draftScopes = new Set();
		this.emit("change", undefined);
	}
}

/**
 * Lightweight subscription source for sidebar draft badges; only emits when a
 * scope crosses the empty <-> non-empty draft boundary.
 */
export const composerDraftStore = new ComposerDraftStoreImpl();

/**
 * Creates a ref-backed composer state bag scoped to a single session or the
 * shared welcome home screen so drafts, staged uploads, SmartInput slots, edit
 * targets, and in-flight sends remain isolated across navigation.
 */
export function createComposerRuntime(scopeKey = WELCOME_COMPOSER_SCOPE): ComposerRuntime {
	return {
		scopeKey,
		draftRef: { current: "" },
		editTargetRef: { current: null },
		pasteBlockIdRef: { current: 0 },
		stashedSlotsRef: { current: [] },
		uploads: [],
		inlineImages: [],
		pasteBlocks: [],
		isUploading: false,
		slashCommands: cachedSlashCommands,
		draftResetEpoch: 0,
		engine: null,
		listeners: new Set(),
	};
}

export function getComposerRuntime(scopeKey: string): ComposerRuntime {
	let runtime = runtimes.get(scopeKey);
	if (!runtime) {
		runtime = createComposerRuntime(scopeKey);
		runtimes.set(scopeKey, runtime);
	} else if (runtime.slashCommands === null && cachedSlashCommands !== null) {
		runtime.slashCommands = cachedSlashCommands;
	}
	return runtime;
}

export function cacheSlashCommands(items: SlashCommandItem[]): void {
	cachedSlashCommands = items;
	for (const runtime of runtimes.values()) {
		if (runtime.slashCommands === null) runtime.slashCommands = items;
	}
}

export function syncComposerDraftState(runtime: ComposerRuntime): void {
	// Only publish scopes registered in the shared map so standalone test
	// runtimes do not pollute sidebar state.
	if (runtimes.get(runtime.scopeKey) === runtime) {
		composerDraftStore.sync(runtime);
	}
}

export function deleteComposerRuntime(scopeKey: string): void {
	runtimes.delete(scopeKey);
	composerDraftStore.remove(scopeKey);
}

export function clearAllComposerRuntimes(): void {
	runtimes.clear();
	composerDraftStore.clear();
}

export function notifyRuntime(runtime: ComposerRuntime): void {
	syncComposerDraftState(runtime);
	for (const listener of runtime.listeners) listener();
}
