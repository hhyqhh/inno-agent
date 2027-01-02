// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	MAX_INACTIVE_COMPOSER_RUNTIMES,
	WELCOME_COMPOSER_SCOPE,
	activateComposerScope,
	cacheSlashCommands,
	clearAllComposerRuntimes,
	useComposerDraftStore,
	composerScopeKey,
	createComposerRuntime,
	deleteComposerRuntime,
	getComposerRuntime,
	hasComposerDraft,
	notifyRuntime,
	releaseComposerScope,
	syncComposerDraftState,
} from "./composer-runtime.js";
import { notifySessionDeleted } from "../../../utils/session-lifecycle.js";

afterEach(() => {
	clearAllComposerRuntimes();
});

describe("composer-runtime isolation", () => {
	it("maps welcome and session scopes to distinct keys", () => {
		expect(composerScopeKey(true, "s1")).toBe(WELCOME_COMPOSER_SCOPE);
		expect(composerScopeKey(false, null)).toBe(WELCOME_COMPOSER_SCOPE);
		expect(composerScopeKey(false, "s1")).toBe("session:s1");
		expect(composerScopeKey(false, "s2")).toBe("session:s2");
	});

	it("isolates drafts, uploads, images, paste blocks, edit targets, and slots per scope", () => {
		const welcome = getComposerRuntime(composerScopeKey(true, null));
		const sessionA = getComposerRuntime(composerScopeKey(false, "a"));
		const sessionB = getComposerRuntime(composerScopeKey(false, "b"));

		welcome.draftRef.current = "home draft";
		welcome.uploads = [{ id: 1, fileName: "a.txt", path: "a.txt", source: "workspace", status: "ready", pct: 100 }];
		sessionA.draftRef.current = "session A draft";
		sessionA.editTargetRef.current = { sessionId: "a", entryId: "e1" };
		sessionA.pasteBlocks = [{ id: 1, text: "pasted text" }];
		sessionA.inlineImages = [{ name: "img.png", data: "YWJj", mimeType: "image/png", previewUrl: "data:image/png;base64,YWJj" }];
		sessionA.isUploading = true;

		expect(welcome.draftRef.current).toBe("home draft");
		expect(sessionA.draftRef.current).toBe("session A draft");
		expect(sessionB.draftRef.current).toBe("");
		expect(sessionB.uploads).toEqual([]);
		expect(sessionB.inlineImages).toEqual([]);
		expect(sessionB.pasteBlocks).toEqual([]);
		expect(sessionB.editTargetRef.current).toBeNull();
		expect(sessionB.isUploading).toBe(false);
		expect(welcome.editTargetRef.current).toBeNull();
		expect(welcome.isUploading).toBe(false);
	});

	it("detects drafts across text, paste blocks, uploads, images, and SmartInput slots", () => {
		const runtime = getComposerRuntime("session:draft-check");
		expect(hasComposerDraft(runtime)).toBe(false);

		runtime.draftRef.current = "   \n\t  ";
		expect(hasComposerDraft(runtime)).toBe(false);

		runtime.draftRef.current = "hello";
		expect(hasComposerDraft(runtime)).toBe(true);
		runtime.draftRef.current = "";

		runtime.pasteBlocks = [{ id: 1, text: "   " }];
		expect(hasComposerDraft(runtime)).toBe(false);
		runtime.pasteBlocks = [{ id: 1, text: "block" }];
		expect(hasComposerDraft(runtime)).toBe(true);
		runtime.pasteBlocks = [];

		runtime.uploads = [{ id: 1, fileName: "f.pdf", path: "f.pdf", source: "workspace", status: "failed", pct: 0 }];
		expect(hasComposerDraft(runtime)).toBe(true);
		runtime.uploads = [];

		runtime.inlineImages = [{ name: "p.png", data: "AA==", mimeType: "image/png", previewUrl: "data:image/png;base64,AA==" }];
		expect(hasComposerDraft(runtime)).toBe(true);
		runtime.inlineImages = [];

		runtime.stashedSlotsRef.current = [{ id: 1 } as never];
		expect(hasComposerDraft(runtime)).toBe(true);
		runtime.stashedSlotsRef.current = [];

		runtime.engineRef.current = { slots: [{ id: 2 }] } as never;
		expect(hasComposerDraft(runtime)).toBe(true);
		runtime.engineRef.current = { slots: [] } as never;
		expect(hasComposerDraft(runtime)).toBe(false);
	});

	it("emits useComposerDraftStore changes only on empty <-> non-empty transitions", () => {
		const listener = vi.fn();
		const unsubscribe = useComposerDraftStore.subscribe(listener);
		const runtime = getComposerRuntime("session:s1");

		syncComposerDraftState(runtime);
		expect(listener).not.toHaveBeenCalled();

		runtime.draftRef.current = "a";
		syncComposerDraftState(runtime);
		expect(listener).toHaveBeenCalledTimes(1);
		expect(useComposerDraftStore.getState().hasDraft("session:s1")).toBe(true);

		runtime.draftRef.current = "ab";
		syncComposerDraftState(runtime);
		runtime.draftRef.current = "abc";
		notifyRuntime(runtime);
		expect(listener).toHaveBeenCalledTimes(1);

		runtime.draftRef.current = "   ";
		syncComposerDraftState(runtime);
		expect(listener).toHaveBeenCalledTimes(2);
		expect(useComposerDraftStore.getState().hasDraft("session:s1")).toBe(false);

		unsubscribe();
	});

	it("removes runtime and draft badge on delete and ignores unregistered standalone runtimes", () => {
		const listener = vi.fn();
		const unsubscribe = useComposerDraftStore.subscribe(listener);

		const standalone = createComposerRuntime("session:standalone");
		standalone.draftRef.current = "should not leak";
		syncComposerDraftState(standalone);
		expect(useComposerDraftStore.getState().hasDraft("session:standalone")).toBe(false);
		expect(listener).not.toHaveBeenCalled();

		const registered = getComposerRuntime("session:del");
		registered.draftRef.current = "unsent";
		syncComposerDraftState(registered);
		expect(useComposerDraftStore.getState().hasDraft("session:del")).toBe(true);

		deleteComposerRuntime("session:del");
		expect(useComposerDraftStore.getState().hasDraft("session:del")).toBe(false);
		expect(getComposerRuntime("session:del").draftRef.current).toBe("");
		expect(listener).toHaveBeenCalledTimes(2);

		unsubscribe();
	});

	it("shares cached slash commands across existing and newly created runtimes", () => {
		const existing = getComposerRuntime("session:existing");
		const items = [{ name: "help", description: "Help", source: "skill" as const }];
		cacheSlashCommands(items);
		expect(existing.slashCommands).toEqual(items);
		expect(getComposerRuntime("session:future").slashCommands).toEqual(items);
	});

	it("evicts idle runtimes on release, LRU-caps inactive drafts, pins active/welcome/uploading, and cleans up on session delete", () => {
		const welcome = getComposerRuntime(WELCOME_COMPOSER_SCOPE);
		welcome.draftRef.current = "home";
		syncComposerDraftState(welcome);

		activateComposerScope("session:empty");
		const empty = getComposerRuntime("session:empty");
		empty.editTargetRef.current = { sessionId: "empty", entryId: "e1" };
		releaseComposerScope("session:empty");
		expect(getComposerRuntime("session:empty").editTargetRef.current).toBeNull();

		const uploading = getComposerRuntime("session:uploading");
		uploading.isUploading = true;
		uploading.draftRef.current = "uploading";
		syncComposerDraftState(uploading);

		activateComposerScope("session:active");
		const active = getComposerRuntime("session:active");
		active.draftRef.current = "active";
		syncComposerDraftState(active);

		// Create MAX_INACTIVE_COMPOSER_RUNTIMES + 2 inactive non-empty runtimes.
		for (let i = 0; i < MAX_INACTIVE_COMPOSER_RUNTIMES + 2; i++) {
			const rt = getComposerRuntime(`session:s-${i}`);
			rt.draftRef.current = `draft-${i}`;
			syncComposerDraftState(rt);
		}
		expect(useComposerDraftStore.getState().hasDraft(WELCOME_COMPOSER_SCOPE)).toBe(true);
		expect(useComposerDraftStore.getState().hasDraft("session:active")).toBe(true);
		expect(useComposerDraftStore.getState().hasDraft("session:uploading")).toBe(true);
		// Oldest inactive draft (s-0, s-1, s-2 since uploading occupies 1 slot) should be evicted.
		expect(useComposerDraftStore.getState().hasDraft("session:s-0")).toBe(false);
		expect(useComposerDraftStore.getState().hasDraft("session:s-1")).toBe(false);
		expect(useComposerDraftStore.getState().hasDraft("session:s-2")).toBe(false);
		expect(useComposerDraftStore.getState().hasDraft(`session:s-${MAX_INACTIVE_COMPOSER_RUNTIMES + 1}`)).toBe(true);

		notifySessionDeleted(`s-${MAX_INACTIVE_COMPOSER_RUNTIMES + 1}`);
		expect(useComposerDraftStore.getState().hasDraft(`session:s-${MAX_INACTIVE_COMPOSER_RUNTIMES + 1}`)).toBe(false);
	});
});
