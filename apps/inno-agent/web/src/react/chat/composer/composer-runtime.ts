import type { MutableRefObject } from "react";
import { create } from "zustand";
import type { SlashCommandItem } from "../../../api/commands.js";
import type { AttachmentRef } from "../../../types/chat.js";
import {
	workspacePendingUpload,
	type PendingPasteBlock,
	type PendingUpload,
	type PreparedInlineImage,
} from "../composer-utils.js";
import type { SmartInputEngine } from "../smart-input/engine.js";
import { pruneLruMap, touchLruMap } from "../../../utils/bounded-cache.js";
import { onSessionDeleted } from "../../../utils/session-lifecycle.js";

export const WELCOME_COMPOSER_SCOPE = "welcome";
export const MAX_INACTIVE_COMPOSER_RUNTIMES = 24;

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
	engineRef: MutableRefObject<SmartInputEngine | null>;
	listeners: Set<() => void>;
}

const runtimes = new Map<string, ComposerRuntime>();
let cachedSlashCommands: SlashCommandItem[] | null = null;
let activeScopeKey: string | null = null;

function isPinnedRuntime(scopeKey: string, runtime: ComposerRuntime): boolean {
	return scopeKey === WELCOME_COMPOSER_SCOPE
		|| scopeKey === activeScopeKey
		|| runtime.listeners.size > 0
		|| runtime.isUploading;
}

function pruneComposerRuntimes(): void {
	const evicted = pruneLruMap(
		runtimes,
		MAX_INACTIVE_COMPOSER_RUNTIMES + (activeScopeKey && activeScopeKey !== WELCOME_COMPOSER_SCOPE && runtimes.has(activeScopeKey) ? 1 : 0) + (runtimes.has(WELCOME_COMPOSER_SCOPE) ? 1 : 0),
		(key, runtime) => !isPinnedRuntime(key, runtime),
	);
	for (const key of evicted) {
		useComposerDraftStore.getState().remove(key);
	}
}

export function hasComposerDraft(runtime: ComposerRuntime): boolean {
	if (runtime.draftRef.current.trim().length > 0) return true;
	if (runtime.pasteBlocks.some((block) => block.text.trim().length > 0)) return true;
	if (runtime.uploads.length > 0) return true;
	if (runtime.inlineImages.length > 0) return true;
	const slotCount = runtime.engineRef.current ? runtime.engineRef.current.slots.length : runtime.stashedSlotsRef.current.length;
	return slotCount > 0;
}

export interface ComposerDraftState {
	draftScopes: ReadonlySet<string>;
	hasDraft: (scopeKey: string) => boolean;
	sync: (runtime: ComposerRuntime) => void;
	remove: (scopeKey: string) => void;
	clear: () => void;
}

/**
 * Lightweight subscription source for sidebar draft badges; only emits when a
 * scope crosses the empty <-> non-empty draft boundary.
 */
export const useComposerDraftStore = create<ComposerDraftState>((set, get) => ({
	draftScopes: new Set<string>(),

	hasDraft: (scopeKey) => get().draftScopes.has(scopeKey),

	sync: (runtime) => {
		const prev = get().draftScopes;
		const nextHasDraft = hasComposerDraft(runtime);
		if (nextHasDraft === prev.has(runtime.scopeKey)) return;
		const next = new Set(prev);
		if (nextHasDraft) next.add(runtime.scopeKey);
		else next.delete(runtime.scopeKey);
		set({ draftScopes: next });
	},

	remove: (scopeKey) => {
		const prev = get().draftScopes;
		if (!prev.has(scopeKey)) return;
		const next = new Set(prev);
		next.delete(scopeKey);
		set({ draftScopes: next });
	},

	clear: () => {
		if (get().draftScopes.size === 0) return;
		set({ draftScopes: new Set<string>() });
	},
}));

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
		engineRef: { current: null },
		listeners: new Set(),
	};
}

export function getComposerRuntime(scopeKey: string): ComposerRuntime {
	let runtime = touchLruMap(runtimes, scopeKey);
	if (!runtime) {
		runtime = createComposerRuntime(scopeKey);
		runtimes.set(scopeKey, runtime);
		pruneComposerRuntimes();
	} else if (runtime.slashCommands === null && cachedSlashCommands !== null) {
		runtime.slashCommands = cachedSlashCommands;
	}
	return runtime;
}

export function evictComposerRuntimeIfIdle(scopeKey: string): boolean {
	const runtime = runtimes.get(scopeKey);
	if (!runtime || isPinnedRuntime(scopeKey, runtime) || hasComposerDraft(runtime)) return false;
	runtimes.delete(scopeKey);
	useComposerDraftStore.getState().remove(scopeKey);
	return true;
}

export function activateComposerScope(scopeKey: string): void {
	const previous = activeScopeKey;
	activeScopeKey = scopeKey;
	touchLruMap(runtimes, scopeKey);
	if (previous && previous !== scopeKey) evictComposerRuntimeIfIdle(previous);
	pruneComposerRuntimes();
}

export function releaseComposerScope(scopeKey: string): void {
	if (activeScopeKey === scopeKey) activeScopeKey = null;
	evictComposerRuntimeIfIdle(scopeKey);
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
		useComposerDraftStore.getState().sync(runtime);
	}
}

export function deleteComposerRuntime(scopeKey: string): void {
	runtimes.delete(scopeKey);
	useComposerDraftStore.getState().remove(scopeKey);
}

export function clearAllComposerRuntimes(): void {
	activeScopeKey = null;
	runtimes.clear();
	useComposerDraftStore.getState().clear();
}

export function notifyRuntime(runtime: ComposerRuntime): void {
	syncComposerDraftState(runtime);
	for (const listener of runtime.listeners) listener();
}

onSessionDeleted((sessionId) => {
	deleteComposerRuntime(composerScopeKey(false, sessionId));
});
