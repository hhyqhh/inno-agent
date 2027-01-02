// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import type { SmartInputRule } from "../../../types/settings.js";
import { SmartInputEngine, type EngineAttachmentItem, type Slot } from "./engine.js";
import { buildDragFilePanel, computeSmartPanelPlacement, computeSmartPanelPosition } from "./drag-utils.js";
import { SMART_BUBBLE_CLIPBOARD_TYPE } from "./clipboard.js";
import { slotChar, type KwRange } from "./rules.js";

function makeRule(keyword = "pdf"): SmartInputRule {
	return { id: `r-${keyword}`, isPreset: false, keyword, extensions: [".pdf"], allExtensions: false, excludeExtensions: [], enabled: true };
}

function makeEngine(
	value: string,
	slot?: Slot,
	onReturnAttachment: (item: EngineAttachmentItem) => void = () => undefined,
	allowDrag = true,
	rules: SmartInputRule[] = [makeRule()],
	onOpenStatusPanel: (slot: Slot, anchor: HTMLElement) => void = () => undefined,
	onOpenFillMenu: (slot: Slot, anchor: HTMLElement) => void = () => undefined,
	allowAgentCommands = false,
	onOpenAgentPicker: (keyword: KwRange, anchor: HTMLElement) => void = () => undefined,
	onAgentBubbleClick: (slot: Slot, anchor: HTMLElement) => void = () => undefined,
	onChange: () => void = () => undefined,
): { engine: SmartInputEngine; textarea: HTMLTextAreaElement; mirror: HTMLDivElement; hitLayer: HTMLDivElement } {
	const textarea = document.createElement("textarea");
	const mirror = document.createElement("div");
	const hitLayer = document.createElement("div");
	textarea.value = value;
	document.body.append(textarea, mirror, hitLayer);
	const engine = new SmartInputEngine({
		textarea,
		mirror,
		hitLayer,
		labels: () => ({
			kwHitTitle: "",
		}),
		data: {
			getSettings: () => ({ enabled: true, allowDrag, allowRightClick: false, allowAgentCommands }),
			getRules: () => rules,
			takeAttachment: () => undefined,
			returnAttachment: onReturnAttachment,
		},
		callbacks: {
			onChange,
			onSlotsSnapshot: () => undefined,
			onOpenStatusPanel,
			onOpenFillMenu,
			onOpenAgentPicker,
			onAgentBubbleClick,
			onBubbleContextMenu: () => undefined,
			onWorkspaceHighlight: () => undefined,
		},
	});
	if (slot) engine.adoptSlots([slot]);
	return { engine, textarea, mirror, hitLayer };
}

function slot(id = 1): Slot {
	return { id, word: "pdf", rule: makeRule(), files: [] };
}

function clipboardEvent(type: "copy" | "cut" | "paste", values: Map<string, string>): Event {
	const event = new Event(type, { bubbles: true, cancelable: true });
	Object.defineProperty(event, "clipboardData", {
		value: {
			getData: (format: string) => values.get(format) ?? "",
			setData: (format: string, value: string) => values.set(format, value),
		},
	});
	return event;
}

describe("SmartInputEngine token editing", () => {
	it("keeps plain occurrences in the binding index and drops unknown tokens before the next frame", () => {
		const currentSlot = slot();
		currentSlot.files = [{ uid: 1, name: "a.pdf", path: "a.pdf", source: "workspace", state: "workspace", pct: 100 }];
		const token = `{${slotChar(currentSlot.id)}}`;
		const { engine, textarea, mirror, hitLayer } = makeEngine(`pdf 和 ${token}`, currentSlot);
		try {
			engine.attach();
			textarea.value += `{${slotChar(2)}}`;
			textarea.dispatchEvent(new InputEvent("input", { inputType: "insertText" }));
			expect(engine.buildOutgoing()).toMatchObject({
				visibleText: "pdf 和 pdf",
				readyBindings: [{ word: "pdf", wordIndex: 1 }],
			});
		} finally {
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("does not repaint stale selection ranges over a new bubble", async () => {
		const { engine, textarea, mirror, hitLayer } = makeEngine("abc");
		try {
			engine.attach();
			textarea.focus();
			textarea.setSelectionRange(0, 2);
			document.dispatchEvent(new Event("selectionchange"));
			engine.insertSessionAsBubble({ id: "s", name: "test" }, "test", 0, 2);
			await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
			expect(mirror.querySelector(".inno-smart-slot-tok")).not.toBeNull();
		} finally {
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("does not notify React for a geometry-only resync", () => {
		const onChange = vi.fn();
		const { engine, textarea, mirror, hitLayer } = makeEngine("plain text", undefined, undefined, true, [makeRule()], undefined, undefined, false, undefined, undefined, onChange);
		try {
			engine.attach();
			onChange.mockClear();
			engine.syncNow();
			expect(onChange).not.toHaveBeenCalled();
			textarea.value = "plain text updated";
			engine.syncNow();
			expect(onChange).toHaveBeenCalledTimes(1);
		} finally {
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("refocuses after bubble insertion without scrolling the page", () => {
		const { engine, textarea, mirror, hitLayer } = makeEngine("", undefined, undefined, true, [makeRule()], undefined, undefined, true);
		const focus = vi.spyOn(textarea, "focus");
		try {
			engine.attach();
			engine.insertAgentCommandAsBubble("recall");
			expect(focus).toHaveBeenCalledWith({ preventScroll: true });
			expect(focus.mock.calls.every(([options]) => options?.preventScroll === true)).toBe(true);
		} finally {
			engine.detach();
			focus.mockRestore();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("repairs a token whose closing syntax was deleted", () => {
		const currentSlot = slot();
		const broken = `阅读{${slotChar(currentSlot.id)}`;
		const { engine, textarea } = makeEngine(broken, currentSlot);
		textarea.setSelectionRange(broken.length, broken.length);

		engine.attach();

		expect(textarea.value).toBe("阅读pdf");
		expect(engine.slots).toHaveLength(0);
	});

	it("removes orphan token punctuation when the private marker was deleted", () => {
		const currentSlot = slot();
		const broken = `阅读}\u00A0\u00A0`;
		const { engine, textarea } = makeEngine(broken, currentSlot);
		textarea.setSelectionRange(broken.length, broken.length);

		engine.attach();

		expect(textarea.value).toBe("阅读");
		expect(textarea.value).not.toMatch(/[{}\uE000-\uF8FF]/);
	});

	it("deletes the whole bubble when Backspace lands inside its padded token", () => {
		const currentSlot = slot();
		const token = `{${slotChar(currentSlot.id)}}\u00A0\u00A0`;
		const { engine, textarea } = makeEngine(`阅读${token}`, currentSlot);
		engine.attach();
		textarea.setSelectionRange(textarea.value.length, textarea.value.length);

		const event = new KeyboardEvent("keydown", { key: "Backspace", cancelable: true });
		textarea.dispatchEvent(event);

		expect(event.defaultPrevented).toBe(true);
		expect(textarea.value).toBe("阅读pdf");
		expect(engine.slots).toHaveLength(0);
	});

	it("deletes a selected bubble as one unit instead of leaving a marker fragment", () => {
		const currentSlot = slot();
		const token = `{${slotChar(currentSlot.id)}}\u00A0\u00A0`;
		const { engine, textarea } = makeEngine(`阅读${token}后`, currentSlot);
		engine.attach();
		const tokenStart = 2;
		textarea.setSelectionRange(tokenStart + 1, tokenStart + token.length - 1);

		const event = new InputEvent("beforeinput", {
			inputType: "deleteContentBackward",
			bubbles: true,
			cancelable: true,
		});
		textarea.dispatchEvent(event);

		expect(event.defaultPrevented).toBe(true);
		expect(textarea.value).toBe("阅读后");
		expect(engine.slots).toHaveLength(0);
	});

	it("returns bound files to the attachment row when smart input is disabled", () => {
		const currentSlot = slot();
		currentSlot.files = [{ uid: 1, name: "lesson.pdf", path: "lesson.pdf", source: "workspace", state: "workspace", pct: 100 }];
		const returned: EngineAttachmentItem[] = [];
		const token = `{${slotChar(currentSlot.id)}}\u00A0\u00A0`;
		const { engine, textarea } = makeEngine(`阅读${token}`, currentSlot, (item) => returned.push(item));

		engine.attach();
		engine.detach();

		expect(textarea.value).toBe("阅读pdf");
		expect(returned).toEqual([{ name: "lesson.pdf", path: "lesson.pdf", source: "workspace" }]);
		expect(engine.slots).toHaveLength(0);
	});

	it("flushes the mirror immediately for paste input", () => {
		const { engine, textarea, mirror } = makeEngine("");
		engine.attach();

		textarea.value = "快速粘贴的内容";
		textarea.dispatchEvent(new InputEvent("input", { inputType: "insertFromPaste", bubbles: true }));

		expect(mirror.textContent).toContain("快速粘贴的内容");
	});

	it("paints the native selection on visible text and bubbles", async () => {
		const currentSlot = slot();
		const token = `{${slotChar(currentSlot.id)}}\u00A0\u00A0`;
		const { engine, textarea, mirror, hitLayer } = makeEngine(`前面的文字${token}后面的文字`, currentSlot);
		engine.attach();
		const flushFrame = async () => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
		textarea.setSelectionRange(0, textarea.value.length);
		textarea.dispatchEvent(new Event("select", { bubbles: true }));
		await flushFrame();

		const selectedText = Array.from(mirror.querySelectorAll<HTMLElement>(".inno-smart-selection"))
			.map((element) => element.textContent ?? "")
			.join("");
		expect(selectedText).toBe("前面的文字后面的文字");
		expect(mirror.querySelector(".inno-smart-slot-tok")?.classList.contains("is-selected")).toBe(true);
		expect(hitLayer.querySelector(".inno-smart-chip")?.classList.contains("is-selected")).toBe(true);

		textarea.setSelectionRange(0, 1);
		textarea.dispatchEvent(new Event("select", { bubbles: true }));
		await flushFrame();
		expect(hitLayer.querySelector(".inno-smart-chip")?.classList.contains("is-selected")).toBe(false);
	});

	it("copies bound file names for other apps and restores text plus bound bubbles in-app", () => {
		const sourceSlot = slot();
		sourceSlot.files = [
			{ uid: 1, name: "lesson.pdf", path: "lesson.pdf", source: "workspace", state: "workspace", pct: 100 },
			{ uid: 2, name: "slides.pdf", path: "slides.pdf", source: "workspace", state: "workspace", pct: 100 },
		];
		const token = `{${slotChar(sourceSlot.id)}}\u00A0\u00A0`;
		const source = makeEngine(`前${token}后`, sourceSlot);
		source.engine.attach();
		source.textarea.setSelectionRange(0, source.textarea.value.length);
		const copied = new Map<string, string>();
		const copy = clipboardEvent("copy", copied);
		source.textarea.dispatchEvent(copy);

		expect(copy.defaultPrevented).toBe(true);
		expect(copied.get("text/plain")).toBe("前pdf后\nlesson.pdf\nslides.pdf");
		const payload = JSON.parse(copied.get("application/x-inno-agent-smart-bubble") ?? "null") as { bubbles?: Array<{ files?: Array<{ name: string }> }> };
		expect(payload.bubbles?.[0]?.files?.map((file) => file.name)).toEqual(["lesson.pdf", "slides.pdf"]);

		const returned: EngineAttachmentItem[] = [];
		const target = makeEngine("", undefined, (item) => returned.push(item));
		target.engine.attach();
		const paste = clipboardEvent("paste", copied);
		target.textarea.dispatchEvent(paste);

		expect(paste.defaultPrevented).toBe(true);
		expect(target.engine.buildOutgoing().visibleText).toBe("前pdf后");
		expect(target.engine.slots).toHaveLength(1);
		expect(target.engine.slots[0]?.word).toBe("pdf");
		expect(target.engine.slots[0]?.files.map((file) => file.name)).toEqual(["lesson.pdf", "slides.pdf"]);
		expect(returned).toHaveLength(0);
	});

	it("restores bubbles when OS clipboard strips custom MIME and when selection partially overlaps a token", () => {
		const sourceSlot = slot();
		sourceSlot.files = [
			{ uid: 1, name: "lesson.pdf", path: "lesson.pdf", source: "workspace", state: "workspace", pct: 100 },
		];
		const token = `{${slotChar(sourceSlot.id)}}\u00A0\u00A0`;
		const source = makeEngine(`前${token}后`, sourceSlot);
		source.engine.attach();
		// Select from inside the token's NBSP padding to the end — must still copy the whole bubble.
		source.textarea.setSelectionRange(2, source.textarea.value.length);
		const copied = new Map<string, string>();
		source.textarea.dispatchEvent(clipboardEvent("copy", copied));

		// Simulate macOS/Electron stripping the custom MIME type, leaving only text/html + text/plain.
		const htmlOnly = new Map<string, string>([
			["text/plain", copied.get("text/plain") ?? ""],
			["text/html", copied.get("text/html") ?? ""],
		]);
		const target = makeEngine("");
		target.engine.attach();
		const paste = clipboardEvent("paste", htmlOnly);
		target.textarea.dispatchEvent(paste);

		expect(paste.defaultPrevented).toBe(true);
		expect(target.engine.buildOutgoing().visibleText).toBe("pdf后");
		expect(target.engine.slots).toHaveLength(1);
		expect(target.engine.slots[0]?.files.map((file) => file.name)).toEqual(["lesson.pdf"]);
	});

	it("copies and pastes an Agent command bubble without restoring slash text", () => {
		const source = makeEngine("", undefined, undefined, true, [makeRule()], undefined, undefined, true);
		source.engine.attach();
		source.engine.insertAgentCommandAsBubble("recall");
		source.textarea.setSelectionRange(0, source.textarea.value.length - 1);
		const copied = new Map<string, string>();
		source.textarea.dispatchEvent(clipboardEvent("copy", copied));

		expect(copied.get("text/plain")).toBe("/recall");
		const payload = JSON.parse(copied.get("application/x-inno-agent-smart-bubble") ?? "null") as { bubbles?: Array<{ bubbleType?: string; agentCommand?: string }> };
		expect(payload.bubbles?.[0]).toMatchObject({ bubbleType: "agent", agentCommand: "recall" });

		const target = makeEngine("", undefined, undefined, true, [makeRule()], undefined, undefined, true);
		target.engine.attach();
		const paste = clipboardEvent("paste", copied);
		target.textarea.dispatchEvent(paste);

		expect(paste.defaultPrevented).toBe(true);
		expect(target.engine.slots[0]).toMatchObject({ bubbleType: "agent", agentCommand: "recall" });
		expect(target.engine.buildOutgoing().visibleText).toBe("/recall");
		target.engine.removeSlot(target.engine.slots[0]!);
		expect(target.textarea.value).toBe("");
	});

	it("leaves ordinary text clipboard operations native", () => {
		const { engine, textarea } = makeEngine("普通文字");
		engine.attach();
		textarea.setSelectionRange(0, textarea.value.length);
		const copied = new Map<string, string>();
		const copy = clipboardEvent("copy", copied);
		textarea.dispatchEvent(copy);

		expect(copy.defaultPrevented).toBe(false);
		expect(copied).toEqual(new Map());
	});

	it("preserves the textarea scroll position when an earlier keyword becomes a bubble", () => {
		const { engine, textarea, hitLayer } = makeEngine(`pdf ${"较长的文本 ".repeat(80)}`);
		let scrollTop = 48;
		Object.defineProperty(textarea, "scrollTop", {
			configurable: true,
			get: () => scrollTop,
			set: (value: number) => { scrollTop = value; },
		});
		Object.defineProperty(textarea, "focus", {
			configurable: true,
			value: () => { scrollTop = 600; },
		});
		engine.attach();

		const keywordHit = hitLayer.querySelector<HTMLElement>(".inno-smart-kw-hit");
		expect(keywordHit).not.toBeNull();
		keywordHit?.click();

		expect(scrollTop).toBe(48);
	});

	it("opens the workspace file picker after a keyword becomes a bubble", () => {
		let opened = 0;
		let openedWord = "";
		let openedAnchorIsChip = false;
		const { engine, hitLayer } = makeEngine(
			"pdf",
			undefined,
			undefined,
			true,
			[makeRule()],
			undefined,
			(slot, anchor) => {
				opened += 1;
				openedWord = slot.word;
				openedAnchorIsChip = anchor.classList.contains("inno-smart-chip");
			},
		);
		engine.attach();

		hitLayer.querySelector<HTMLElement>(".inno-smart-kw-hit")?.click();

		expect(engine.slots).toHaveLength(1);
		expect(opened).toBe(1);
		expect(openedWord).toBe("pdf");
		expect(openedAnchorIsChip).toBe(true);
	});

	it("rehydrates persisted file bindings at their recorded word occurrence", () => {
		const { engine, textarea, hitLayer } = makeEngine("请阅读 pdf 和 pdf");
		engine.attach();

		const unplaced = engine.restoreBindings([{
			word: "pdf",
			wordIndex: 1,
			files: [{ path: "slides.pdf", kind: "pdf", source: "upload" }],
		}]);

		expect(unplaced).toEqual([]);
		expect(engine.slots).toHaveLength(1);
		expect(engine.slots[0]?.files[0]).toMatchObject({
			name: "slides.pdf",
			path: "slides.pdf",
			state: "workspace",
		});
		expect(engine.buildOutgoing()).toMatchObject({
			visibleText: "请阅读 pdf 和 pdf",
			readyBindings: [{ word: "pdf", wordIndex: 1, files: [{ path: "slides.pdf" }] }],
		});
		expect(textarea.value).not.toBe("请阅读 pdf 和 pdf");
		expect(hitLayer.querySelector(".inno-smart-chip")).not.toBeNull();
	});

	it("opens the skill picker for 技能 and deletes the selected command as one bubble", () => {
		let keyword: KwRange | null = null;
		const { engine, textarea, hitLayer } = makeEngine(
			"技能",
			undefined,
			undefined,
			true,
			[makeRule()],
			undefined,
			undefined,
			true,
			(kw) => { keyword = kw; },
		);
		engine.attach();

		const hit = hitLayer.querySelector<HTMLElement>(".inno-smart-kw-hit.is-agent");
		expect(hit).not.toBeNull();
		hit?.click();
		expect(keyword).toMatchObject({ word: "技能", kind: "agent", start: 0, end: 2 });

		const selected = engine.convertAgentKeywordToBubble(keyword!, "skill:backwards-design-unit-planner");
		expect(selected).toMatchObject({ bubbleType: "agent", agentCommand: "skill:backwards-design-unit-planner", word: "/skill:backwards-design-unit-planner" });
		expect(engine.buildOutgoing().visibleText).toBe("/skill:backwards-design-unit-planner");

		engine.removeSlot(selected!);
		expect(textarea.value).toBe("");
		expect(engine.slots).toHaveLength(0);
	});

	it("inserts slash Agent commands as bubbles and removes the auto spacer with them", () => {
		const { engine, textarea } = makeEngine("", undefined, undefined, true, [makeRule()], undefined, undefined, true);
		engine.attach();

		const inserted = engine.insertAgentCommandAsBubble("recall");
		expect(inserted).toMatchObject({ bubbleType: "agent", agentCommand: "recall", word: "/recall" });
		expect(engine.buildOutgoing().visibleText).toBe("/recall ");

		const tokenEnd = textarea.value.length - 1;
		textarea.setSelectionRange(tokenEnd, tokenEnd);
		const event = new KeyboardEvent("keydown", { key: "Backspace", cancelable: true });
		textarea.dispatchEvent(event);

		expect(event.defaultPrevented).toBe(true);
		expect(textarea.value).toBe("");
		expect(engine.slots).toHaveLength(0);
	});

	it("shows a skill name without /skill and lets its bubble switch skills", () => {
		let clicked: Slot | null = null;
		const { engine, hitLayer } = makeEngine(
			"",
			undefined,
			undefined,
			true,
			[makeRule()],
			undefined,
			undefined,
			true,
			undefined,
			(slotValue) => { clicked = slotValue; },
		);
		engine.attach();

		const inserted = engine.insertAgentCommandAsBubble("skill:backwards-design-unit-planner");
		const chip = hitLayer.querySelector<HTMLElement>(".inno-smart-chip.is-agent");
		expect(inserted).not.toBeNull();
		expect(chip?.classList.contains("inno-smart-agent-surface")).toBe(true);
		expect(chip?.querySelector(".inno-smart-chip-word")?.textContent).toBe("backwards-design-unit-planner");
		expect(chip?.querySelector(".inno-smart-agent-mark")).not.toBeNull();

		chip?.click();
		expect((clicked as Slot | null)?.id).toBe(inserted?.id);

		const replaced = engine.replaceAgentBubbleCommand(inserted!, "skill:another-skill");
		expect(replaced?.agentCommand).toBe("skill:another-skill");
		expect(engine.buildOutgoing().visibleText).toBe("/skill:another-skill ");
		expect(hitLayer.querySelector(".inno-smart-chip-word")?.textContent).toBe("another-skill");
	});

	it("does not animate Agent bubbles during a file drag", () => {
		const agentSlot: Slot = {
			...slot(),
			word: "/skill:backwards-design-unit-planner",
			bubbleType: "agent",
			agentCommand: "skill:backwards-design-unit-planner",
		};
		const token = `{${slotChar(agentSlot.id)}}\u00A0\u00A0`;
		const { engine, hitLayer } = makeEngine(`前${token}后`, agentSlot, undefined, true, [makeRule()], undefined, undefined, true);
		engine.attach();
		engine.markDragStart({ name: "lesson.pdf", path: "lesson.pdf", source: "workspace" }, "page:lesson.pdf");

		const chip = hitLayer.querySelector<HTMLElement>(".inno-smart-chip.is-agent");
		expect(chip).not.toBeNull();
		expect(chip?.classList.contains("is-drag-match")).toBe(false);
	});

	it("keeps the bubble hit layer aligned while the textarea scrolls", () => {
		const { engine, textarea, mirror, hitLayer } = makeEngine("");
		engine.attach();
		Object.defineProperty(textarea, "scrollTop", { configurable: true, value: 36 });
		textarea.dispatchEvent(new Event("scroll"));

		expect(mirror.style.transform).toBe("translateY(-36px)");
		expect(hitLayer.style.transform).toBe("translateY(-36px)");
	});

	it("reserves the native scrollbar gutter for the mirror and hit layer", () => {
		const { engine, textarea, mirror, hitLayer } = makeEngine("");
		Object.defineProperty(textarea, "offsetWidth", { configurable: true, value: 640 });
		Object.defineProperty(textarea, "clientWidth", { configurable: true, value: 625 });
		engine.attach();

		expect(mirror.style.right).toBe("15px");
		expect(hitLayer.style.right).toBe("15px");

		Object.defineProperty(textarea, "clientWidth", { configurable: true, value: 640 });
		engine.syncLayout();

		expect(mirror.style.right).toBe("0px");
		expect(hitLayer.style.right).toBe("0px");
	});

	it("auto-scrolls the textarea when a bubble is dragged to the lower edge", () => {
		const currentSlot = slot();
		const token = `{${slotChar(currentSlot.id)}}\u00A0\u00A0`;
		const { engine, textarea, hitLayer } = makeEngine(`前${token}后`, currentSlot);
		let scrollTop = 0;
		Object.defineProperty(textarea, "scrollTop", {
			configurable: true,
			get: () => scrollTop,
			set: (value: number) => { scrollTop = value; },
		});
		Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 600 });
		Object.defineProperty(textarea, "clientHeight", { configurable: true, value: 100 });
		Object.defineProperty(textarea, "getBoundingClientRect", {
			configurable: true,
			value: () => ({ top: 0, bottom: 100, height: 100 }),
		});
		engine.attach();

		const chip = hitLayer.querySelector<HTMLElement>(".inno-smart-chip");
		expect(chip).not.toBeNull();
		if (!chip) return;
		const pointerEvent = (type: string, clientY: number) => {
			const event = new Event(type, { bubbles: true, cancelable: true });
			Object.defineProperties(event, {
				button: { configurable: true, value: 0 },
				clientX: { configurable: true, value: 10 },
				clientY: { configurable: true, value: clientY },
				pointerId: { configurable: true, value: 1 },
				pointerType: { configurable: true, value: "mouse" },
			});
			return event;
		};

		chip.dispatchEvent(pointerEvent("pointerdown", 10));
		window.dispatchEvent(pointerEvent("pointermove", 98));
		window.dispatchEvent(pointerEvent("pointerup", 98));

		expect(scrollTop).toBeGreaterThan(0);
	});

	it("binds all matching files from a mixed multi-file drop and returns mismatches", () => {
		const currentSlot = slot();
		const returned: EngineAttachmentItem[] = [];
		const token = `{${slotChar(currentSlot.id)}}\u00A0\u00A0`;
		const { engine, hitLayer } = makeEngine(token, currentSlot, (item) => returned.push(item));
		engine.attach();

		const accepted = new File(["pdf"], "lesson.pdf", { type: "application/pdf" });
		const acceptedSecond = new File(["pdf"], "slides.pdf", { type: "application/pdf" });
		const rejected = new File(["text"], "notes.txt", { type: "text/plain" });
		const event = new Event("drop", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "dataTransfer", { value: { files: [accepted, acceptedSecond, rejected] } });

		const chip = hitLayer.querySelector<HTMLElement>(".inno-smart-chip");
		chip?.dispatchEvent(event);

		expect(event.defaultPrevented).toBe(true);
		expect(currentSlot.files.map((file) => file.name)).toEqual(["lesson.pdf", "slides.pdf"]);
		expect(returned).toHaveLength(1);
		expect(returned[0]).toMatchObject({ name: "notes.txt", path: "notes.txt", source: "local" });
		expect(returned[0]?.file).toBe(rejected);
	});

	it("binds a workspace multi-selection from in-page drag metadata", () => {
		const currentSlot = slot();
		const returned: EngineAttachmentItem[] = [];
		const token = `{${slotChar(currentSlot.id)}}\u00A0\u00A0`;
		const { engine, hitLayer } = makeEngine(token, currentSlot, (item) => returned.push(item));
		engine.attach();
		engine.markDragStart([
			{ name: "one.pdf", path: "one.pdf", source: "workspace" },
			{ name: "two.pdf", path: "two.pdf", source: "workspace" },
			{ name: "notes.txt", path: "notes.txt", source: "workspace" },
		], "page:one.pdf|two.pdf|notes.txt");

		const event = new Event("drop", { bubbles: true, cancelable: true });
		Object.defineProperty(event, "dataTransfer", { value: { files: [] } });
		hitLayer.querySelector<HTMLElement>(".inno-smart-chip")?.dispatchEvent(event);

		expect(currentSlot.files.map((file) => file.name)).toEqual(["one.pdf", "two.pdf"]);
		expect(returned).toEqual([{ name: "notes.txt", path: "notes.txt", source: "workspace" }]);
	});

	it("prefers a matching preset over a user all-formats rule for right-click insertion", () => {
		const preset = {
			...makeRule("pdf"),
			id: "smart-rule-pdf",
			isPreset: true,
		};
		const allFormats = {
			...makeRule("附件"),
			id: "custom-all",
			extensions: [],
			allExtensions: true,
		};
		const { engine } = makeEngine("", undefined, undefined, true, [allFormats, preset]);
		engine.attach();

		engine.insertAttachmentAsBubble({ name: "lesson.pdf", path: "lesson.pdf", source: "workspace" });

		expect(engine.slots).toHaveLength(1);
		expect(engine.slots[0]?.word).toBe("pdf");
		expect(engine.slots[0]?.rule).toBe(preset);
	});

	it("reorders a bubble to a text-flow position even when file drag-to-fill is disabled", () => {
		const currentSlot = slot();
		const token = `{${slotChar(currentSlot.id)}}\u00A0`;
		const { engine, textarea, mirror, hitLayer } = makeEngine(`前${token}后`, currentSlot, undefined, false);
		engine.attach();

		const chip = hitLayer.querySelector<HTMLElement>(".inno-smart-chip");
		expect(chip).not.toBeNull();
		if (!chip) return;

		const makePointerEvent = (type: string, clientX: number, clientY: number) => {
			const event = new Event(type, { bubbles: true, cancelable: true });
			Object.defineProperties(event, {
				button: { configurable: true, value: 0 },
				clientX: { configurable: true, value: clientX },
				clientY: { configurable: true, value: clientY },
				pointerId: { configurable: true, value: 1 },
			});
			return event;
		};

		const doc = document as Document & {
			caretRangeFromPoint?: (x: number, y: number) => Range | null;
		};
		const originalCaretRangeFromPoint = doc.caretRangeFromPoint;
		Object.defineProperty(doc, "caretRangeFromPoint", {
			configurable: true,
			value: () => {
				const range = document.createRange();
				range.selectNodeContents(mirror);
				range.collapse(false);
				return range;
			},
		});

		try {
			chip.dispatchEvent(makePointerEvent("pointerdown", 10, 10));
			window.dispatchEvent(makePointerEvent("pointermove", 250, 100));
			window.dispatchEvent(makePointerEvent("pointerup", 250, 100));

			expect(textarea.value).toBe(`前后${token}`);
			expect(engine.slots).toHaveLength(1);
		} finally {
			if (originalCaretRangeFromPoint) {
				Object.defineProperty(doc, "caretRangeFromPoint", { configurable: true, value: originalCaretRangeFromPoint });
			} else {
				Reflect.deleteProperty(doc, "caretRangeFromPoint");
			}
		}
	});

	it("opens the bubble panel after a click without a drag", () => {
		const currentSlot = slot();
		currentSlot.files = [{ uid: 1, name: "lesson.pdf", path: "lesson.pdf", source: "workspace", state: "workspace", pct: 100 }];
		const token = `{${slotChar(currentSlot.id)}}\u00A0`;
		let opened = 0;
		const { engine, hitLayer } = makeEngine(`前${token}后`, currentSlot, undefined, true, [makeRule()], () => {
			opened += 1;
		});
		engine.attach();

		const chip = hitLayer.querySelector<HTMLElement>(".inno-smart-chip");
		expect(chip).not.toBeNull();
		if (!chip) return;
		const pointerDown = new Event("pointerdown", { bubbles: true, cancelable: true });
		Object.defineProperties(pointerDown, {
			button: { configurable: true, value: 0 },
			pointerId: { configurable: true, value: 1 },
			pointerType: { configurable: true, value: "mouse" },
			clientX: { configurable: true, value: 10 },
			clientY: { configurable: true, value: 10 },
		});
		chip.dispatchEvent(pointerDown);
		const pointerUp = new Event("pointerup", { bubbles: true, cancelable: true });
		Object.defineProperty(pointerUp, "pointerId", { configurable: true, value: 1 });
		window.dispatchEvent(pointerUp);
		chip.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

		expect(opened).toBe(1);
	});

	it("fuses same-format bubbles and moves unique files to the target", () => {
		const source = slot(1);
		source.files = [{ uid: 1, name: "source.pdf", path: "source.pdf", source: "workspace", state: "workspace", pct: 100 }];
		const target = slot(2);
		target.files = [{ uid: 2, name: "target.pdf", path: "target.pdf", source: "workspace", state: "workspace", pct: 100 }];
		const sourceToken = `{${slotChar(source.id)}}\u00A0`;
		const targetToken = `{${slotChar(target.id)}}\u00A0`;
		const { engine, textarea } = makeEngine(`先${sourceToken}后${targetToken}`, source);
		engine.adoptSlots([source, target]);
		engine.attach();

		expect(engine.mergeSlots(source, target)).toBe(true);
		expect(textarea.value).toBe(`先后${targetToken}`);
		expect(engine.slots).toEqual([target]);
		expect(target.files.map((file) => file.name)).toEqual(["target.pdf", "source.pdf"]);
	});

	it("does not fuse bubbles with different format contracts", () => {
		const source = slot(1);
		const target: Slot = { ...slot(2), rule: { ...makeRule("doc"), extensions: [".doc"] } };
		const sourceToken = `{${slotChar(source.id)}}\u00A0`;
		const targetToken = `{${slotChar(target.id)}}\u00A0`;
		const value = `先${sourceToken}后${targetToken}`;
		const { engine, textarea } = makeEngine(value, source);
		engine.adoptSlots([source, target]);
		engine.attach();

		expect(engine.mergeSlots(source, target)).toBe(false);
		expect(textarea.value).toBe(value);
		expect(engine.slots).toEqual([source, target]);
	});

	it("inserts, serializes, and removes a conversation reference smart bubble", () => {
		const { engine, textarea, hitLayer } = makeEngine("请结合 @ref 继续分析");
		engine.attach();

		const inserted = engine.insertSessionAsBubble(
			{ id: "sess-42", name: "架构评审记录" },
			"参考对话「架构评审记录」",
			4,
			8,
		);
		expect(inserted).toMatchObject({
			bubbleType: "session",
			word: "参考对话「架构评审记录」",
			sessionRef: { id: "sess-42", name: "架构评审记录" },
		});
		const chip = hitLayer.querySelector<HTMLElement>(".inno-smart-chip.is-session");
		expect(chip).not.toBeNull();
		expect(chip?.textContent).toContain("架构评审记录");
		const outgoing = engine.buildOutgoing();
		expect(outgoing.visibleText).toBe("请结合 参考对话「架构评审记录」 继续分析");
		expect(outgoing.sessionRefs).toEqual([{
			sessionId: "sess-42",
			name: "架构评审记录",
			word: "参考对话「架构评审记录」",
			wordIndex: 0,
		}]);

		engine.removeSlot(inserted!);
		expect(engine.slots).toHaveLength(0);
		expect(textarea.value).toBe("请结合  继续分析");
	});

	it("restores file bindings, session references, and mid-sentence agent commands together for edit", () => {
		const { engine } = makeEngine("/skill:ppt 请结合这份 pdf 和 参考对话「架构评审记录」 用 /skill:excel 输出");
		engine.attach();

		const unplaced = engine.restoreBindings(
			[{ word: "pdf", wordIndex: 0, files: [{ path: "doc.pdf", kind: "pdf", source: "workspace" }] }],
			{
				sessionRefs: [{
					sessionId: "sess-42",
					name: "架构评审记录",
					word: "参考对话「架构评审记录」",
					wordIndex: 0,
				}],
				restoreAgentCommands: true,
			},
		);

		expect(unplaced).toEqual([]);
		expect(engine.slots.map((s) => s.bubbleType ?? "file")).toEqual(["agent", "file", "session", "agent"]);
		const outgoing = engine.buildOutgoing();
		expect(outgoing.visibleText).toBe("/skill:ppt 请结合这份 pdf 和 参考对话「架构评审记录」 用 /skill:excel 输出");
		expect(outgoing.readyBindings).toHaveLength(1);
		expect(outgoing.sessionRefs).toEqual([{
			sessionId: "sess-42",
			name: "架构评审记录",
			word: "参考对话「架构评审记录」",
			wordIndex: 0,
		}]);
		expect(outgoing.commandRefs).toEqual([
			{ command: "skill:ppt", word: "/skill:ppt", wordIndex: 0 },
			{ command: "skill:excel", word: "/skill:excel", wordIndex: 0 },
		]);
	});

	it("keeps plain slash text and paths untouched on edit backfill while restoring /wiki and recorded commandRefs", () => {
		for (const sample of ["/2026", "/的的的的", "/tmp/test"]) {
			const { engine, textarea } = makeEngine(sample);
			engine.attach();
			engine.restoreBindings([], { restoreAgentCommands: true });
			expect(engine.slots, sample).toEqual([]);
			expect(textarea.value, sample).toBe(sample);
			expect(engine.buildOutgoing().commandRefs, sample).toEqual([]);
		}

		const wiki = makeEngine("/wiki 量子力学");
		wiki.engine.attach();
		wiki.engine.restoreBindings([], { restoreAgentCommands: true });
		expect(wiki.engine.slots).toHaveLength(1);
		expect(wiki.engine.slots[0]).toMatchObject({ bubbleType: "agent", agentCommand: "wiki", word: "/wiki" });
		expect(wiki.engine.buildOutgoing()).toMatchObject({
			visibleText: "/wiki 量子力学",
			commandRefs: [{ command: "wiki", word: "/wiki", wordIndex: 0 }],
		});

		const recorded = makeEngine("/review src/app.ts");
		recorded.engine.attach();
		recorded.engine.restoreBindings([], {
			commandRefs: [{ command: "review", word: "/review", wordIndex: 0 }],
			restoreAgentCommands: true,
		});
		expect(recorded.engine.slots).toHaveLength(1);
		expect(recorded.engine.slots[0]).toMatchObject({ bubbleType: "agent", agentCommand: "review", word: "/review" });
		expect(recorded.engine.buildOutgoing()).toMatchObject({
			visibleText: "/review src/app.ts",
			commandRefs: [{ command: "review", word: "/review", wordIndex: 0 }],
		});
	});

	it("inserts, switches, removes, and restores MCP bubbles alongside other bubble types", () => {
		const { engine, textarea, hitLayer } = makeEngine("请用 #git 查询并参考 连接器", undefined, undefined, true, []);
		engine.attach();

		const inserted = engine.insertMcpAsBubble("github", "使用 MCP「github」", 3, 7);
		expect(inserted).toMatchObject({
			bubbleType: "mcp",
			word: "使用 MCP「github」",
			mcpRef: { name: "github" },
		});
		expect(hitLayer.querySelector(".inno-smart-chip.is-mcp")?.textContent).toContain("github");

		engine.replaceMcpBubbleServer(inserted!.id, "weather", "使用 MCP「weather」");
		const outgoing = engine.buildOutgoing();
		expect(outgoing.visibleText).toBe("请用 使用 MCP「weather」 查询并参考 连接器");
		expect(outgoing.mcpRefs).toEqual([{
			serverName: "weather",
			word: "使用 MCP「weather」",
			wordIndex: 0,
		}]);

		const unplaced = engine.restoreBindings([], {
			mcpRefs: [{ serverName: "weather", word: "使用 MCP「weather」", wordIndex: 0 }],
		});
		expect(unplaced).toEqual([]);
		expect(engine.slots[0]?.bubbleType).toBe("mcp");

		engine.removeSlot(engine.slots[0]!);
		expect(engine.slots).toHaveLength(0);
		expect(textarea.value).not.toContain("使用 MCP");
	});

	it("detects mcp and 连接器 keywords (ignoring identifier substrings) and converts them into MCP bubbles", () => {
		const opened: KwRange[] = [];
		const textarea = document.createElement("textarea");
		const mirror = document.createElement("div");
		const hitLayer = document.createElement("div");
		textarea.value = "用 MCP 查天气，或通过连接器查询，不要匹配 my_mcp";
		document.body.append(textarea, mirror, hitLayer);
		const engine = new SmartInputEngine({
			textarea,
			mirror,
			hitLayer,
			labels: () => ({ kwHitTitle: "", mcpKwHitTitle: "pick mcp" }),
			data: {
				getSettings: () => ({ enabled: true, allowDrag: true, allowRightClick: false, allowAgentCommands: false }),
				getRules: () => [],
				takeAttachment: () => undefined,
				returnAttachment: () => undefined,
			},
			callbacks: {
				onChange: () => undefined,
				onSlotsSnapshot: () => undefined,
				onOpenStatusPanel: () => undefined,
				onOpenFillMenu: () => undefined,
				onOpenMcpPicker: (kw) => opened.push(kw),
				onBubbleContextMenu: () => undefined,
				onWorkspaceHighlight: () => undefined,
			},
		});
		engine.attach();

		const hits = Array.from(hitLayer.querySelectorAll<HTMLElement>(".inno-smart-kw-hit.is-mcp"));
		expect(hits).toHaveLength(2);
		hits[0]!.click();
		expect(opened).toHaveLength(1);
		expect(opened[0]).toMatchObject({ kind: "mcp", word: "MCP" });

		engine.convertMcpKeywordToBubble(opened[0]!, "weather", "使用 MCP「weather」");
		expect(engine.buildOutgoing().mcpRefs).toEqual([{
			serverName: "weather",
			word: "使用 MCP「weather」",
			wordIndex: 0,
		}]);
		expect(engine.buildOutgoing().visibleText).toBe("用 使用 MCP「weather」 查天气，或通过连接器查询，不要匹配 my_mcp");
	});

	it("skips MCP keyword detection and bubble insertion when allowMcpKeywords is false", () => {
		const textarea = document.createElement("textarea");
		const mirror = document.createElement("div");
		const hitLayer = document.createElement("div");
		textarea.value = "用 MCP 和 连接器 查询";
		document.body.append(textarea, mirror, hitLayer);
		const engine = new SmartInputEngine({
			textarea,
			mirror,
			hitLayer,
			labels: () => ({ kwHitTitle: "" }),
			data: {
				getSettings: () => ({ enabled: true, allowDrag: true, allowRightClick: false, allowAgentCommands: false, allowMcpKeywords: false }),
				getRules: () => [],
				takeAttachment: () => undefined,
				returnAttachment: () => undefined,
			},
			callbacks: {
				onChange: () => undefined,
				onSlotsSnapshot: () => undefined,
				onOpenStatusPanel: () => undefined,
				onOpenFillMenu: () => undefined,
				onBubbleContextMenu: () => undefined,
				onWorkspaceHighlight: () => undefined,
			},
		});
		engine.attach();

		expect(hitLayer.querySelectorAll(".inno-smart-kw-hit.is-mcp")).toHaveLength(0);
		expect(engine.insertMcpAsBubble("github", "使用 MCP「github」", 0, 0)).toBeNull();
	});

	it("keeps keyword hit targets aligned when a selection splits an earlier keyword span", () => {
		const rules = [makeRule("pdf"), makeRule("文档")];
		const { engine, textarea, mirror, hitLayer } = makeEngine("查看 pdf 和 文档 内容", undefined, undefined, true, rules);
		engine.attach();

		// Partially select across the first keyword ("pdf" spans [3, 6)) so the
		// mirror splits it into two `.inno-smart-kw` spans.
		textarea.setSelectionRange(0, 4);
		engine.syncNow();

		const mirrorKwSpans = Array.from(mirror.querySelectorAll<HTMLElement>("span.inno-smart-kw"));
		expect(mirrorKwSpans.length).toBe(3);

		const hitButtons = Array.from(hitLayer.querySelectorAll<HTMLElement>(".inno-smart-kw-hit"));
		expect(hitButtons.map((btn) => [btn.dataset.smartKwStart, btn.dataset.smartKwEnd])).toEqual([
			["3", "6"],
			["9", "11"],
		]);

		// Clicking the second keyword hit must convert "文档" at [9, 11), not shift
		// onto the split fragment of "pdf".
		hitButtons[1]!.click();
		expect(engine.slots).toHaveLength(1);
		expect(engine.slots[0]?.word).toBe("文档");
		expect(engine.buildOutgoing().visibleText).toBe("查看 pdf 和 文档 内容");
	});

	it("cuts bubbles without leaking PUA tokens to the clipboard and deletes them atomically", () => {
		const sourceSlot = slot();
		sourceSlot.files = [
			{ uid: 1, name: "lesson.pdf", path: "lesson.pdf", source: "workspace", state: "workspace", pct: 100 },
		];
		const token = `{${slotChar(sourceSlot.id)}}\u00A0\u00A0`;
		const returned: EngineAttachmentItem[] = [];
		const { engine, textarea } = makeEngine(`前${token}后`, sourceSlot, (item) => returned.push(item));
		engine.attach();

		textarea.setSelectionRange(0, textarea.value.length);
		const cutData = new Map<string, string>();
		const cut = clipboardEvent("cut", cutData);
		textarea.dispatchEvent(cut);

		expect(cut.defaultPrevented).toBe(true);
		expect(cutData.get("text/plain")).toBe("前pdf后\nlesson.pdf");
		expect(cutData.get("text/plain")).not.toMatch(/[\uE000-\uF8FF]/);
		expect(cutData.get("application/x-inno-agent-smart-bubble")).toBeTruthy();
		expect(textarea.value).toBe("");
		expect(engine.slots).toHaveLength(0);
		expect(returned.map((file) => file.name)).toEqual(["lesson.pdf"]);
	});

	it("flips smart-input panels above the anchor when bottom viewport space is insufficient", () => {
		// Fits below
		expect(computeSmartPanelPosition(
			{ left: 120, top: 200, bottom: 220 },
			{ width: 280, height: 180 },
			{ width: 1200, height: 800 },
		)).toEqual({ left: 120, top: 224 });

		// Bottom-docked composer: insufficient space below, flips above
		expect(computeSmartPanelPosition(
			{ left: 120, top: 720, bottom: 740 },
			{ width: 280, height: 180 },
			{ width: 1200, height: 800 },
		)).toEqual({ left: 120, top: 536 });

		// Right-edge horizontal clamping
		expect(computeSmartPanelPosition(
			{ left: 1100, top: 720, bottom: 740 },
			{ width: 280, height: 180 },
			{ width: 1200, height: 800 },
		)).toEqual({ left: 912, top: 536 });

		// Conversation composer prefers above and keeps locked side even when height grows
		const first = computeSmartPanelPlacement(
			{ left: 120, top: 700, bottom: 720 },
			{ width: 320, height: 90 },
			{ width: 1200, height: 800 },
			{ gap: 6, preferredSide: "top" },
		);
		expect(first.side).toBe("top");
		const afterToggle = computeSmartPanelPlacement(
			{ left: 120, top: 700, bottom: 720 },
			{ width: 320, height: 110 },
			{ width: 1200, height: 800 },
			{ gap: 6, preferredSide: "top", lockedSide: first.side },
		);
		expect(afterToggle.side).toBe("top");
		expect(afterToggle.top).toBe(700 - 110 - 6);
	});

	it("renders shared-style tooltips instead of native title attributes and supports keyboard bubble controls", () => {
		vi.useFakeTimers();
		const textarea = document.createElement("textarea");
		const mirror = document.createElement("div");
		const hitLayer = document.createElement("div");
		try {
			const currentSlot = slot();
			const token = `{${slotChar(currentSlot.id)}}\u00A0\u00A0`;
			let fillOpened = 0;
			textarea.value = `查看 ${token} 和 pdf`;
			document.body.append(textarea, mirror, hitLayer);
			const engine = new SmartInputEngine({
				textarea,
				mirror,
				hitLayer,
				labels: () => ({
					kwHitTitle: "点击转为气泡",
					emptyBubbleTitle: "拖入文件，或点击选择",
					removeBubble: "删除气泡",
				}),
				data: {
					getSettings: () => ({ enabled: true, allowDrag: true, allowRightClick: false, allowAgentCommands: false }),
					getRules: () => [makeRule("pdf")],
					takeAttachment: () => undefined,
					returnAttachment: () => undefined,
				},
				callbacks: {
					onChange: () => undefined,
					onSlotsSnapshot: () => undefined,
					onOpenStatusPanel: () => undefined,
					onOpenFillMenu: () => { fillOpened += 1; },
					onBubbleContextMenu: () => undefined,
					onWorkspaceHighlight: () => undefined,
				},
			});
			engine.adoptSlots([currentSlot]);
			engine.attach();

			const kwHit = hitLayer.querySelector<HTMLElement>(".inno-smart-kw-hit");
			const chip = hitLayer.querySelector<HTMLElement>(".inno-smart-chip");
			expect(kwHit).not.toBeNull();
			expect(chip).not.toBeNull();
			expect(kwHit?.getAttribute("title")).toBeNull();
			expect(chip?.getAttribute("title")).toBeNull();
			expect(chip?.getAttribute("role")).toBe("button");
			expect(chip?.tabIndex).toBe(0);

			// Hovering keyword renders the shared `.inno-tooltip-content` surface.
			kwHit!.dispatchEvent(new Event("mouseenter"));
			vi.advanceTimersByTime(400);
			const tooltip = document.body.querySelector<HTMLElement>(".inno-tooltip-content.inno-smart-tooltip");
			expect(tooltip?.textContent).toBe("点击转为气泡");

			kwHit!.dispatchEvent(new Event("mouseleave"));
			expect(tooltip?.classList.contains("is-leaving")).toBe(true);
			vi.advanceTimersByTime(130);
			expect(document.body.querySelector(".inno-tooltip-content.inno-smart-tooltip")).toBeNull();

			// Keyboard Enter opens fill menu; Backspace removes the bubble.
			chip!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			expect(fillOpened).toBe(1);
			chip!.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
			expect(engine.slots).toHaveLength(0);
			expect(textarea.value).toBe("查看 pdf 和 pdf");
			engine.detach();
		} finally {
			vi.useRealTimers();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("omits plain-filename tooltips on filled file bubbles and suppresses tooltips while a panel is open or context menu opens", () => {
		vi.useFakeTimers();
		const textarea = document.createElement("textarea");
		const mirror = document.createElement("div");
		const hitLayer = document.createElement("div");
		let panelOpen = false;
		const filledSlot: Slot = {
			id: 1,
			word: "pdf",
			rule: makeRule("pdf"),
			files: [{ uid: 1, name: "report.pdf", path: "/ws/report.pdf", source: "workspace", state: "workspace", pct: 100 }],
		};
		const emptySlot: Slot = { id: 2, word: "pdf", rule: makeRule("pdf"), files: [] };
		const filledToken = `{${slotChar(filledSlot.id)}}\u00A0\u00A0`;
		const emptyToken = `{${slotChar(emptySlot.id)}}\u00A0\u00A0`;
		textarea.value = `查看 ${filledToken} 和 ${emptyToken} 以及 pdf`;
		document.body.append(textarea, mirror, hitLayer);
		try {
			const engine = new SmartInputEngine({
				textarea,
				mirror,
				hitLayer,
				labels: () => ({
					kwHitTitle: "点击转为气泡",
					emptyBubbleTitle: "拖入文件，或点击选择",
					removeBubble: "删除气泡",
				}),
				data: {
					getSettings: () => ({ enabled: true, allowDrag: true, allowRightClick: true, allowAgentCommands: false }),
					getRules: () => [makeRule("pdf")],
					takeAttachment: () => undefined,
					returnAttachment: () => undefined,
				},
				callbacks: {
					onChange: () => undefined,
					onSlotsSnapshot: () => undefined,
					onOpenStatusPanel: () => undefined,
					onOpenFillMenu: () => undefined,
					onBubbleContextMenu: () => undefined,
					isPanelOpen: () => panelOpen,
					onWorkspaceHighlight: () => undefined,
				},
			});
			engine.adoptSlots([filledSlot, emptySlot]);
			engine.attach();

			const filledChip = hitLayer.querySelector<HTMLElement>(`.inno-smart-chip[data-slot-id="${filledSlot.id}"]`);
			const emptyChip = hitLayer.querySelector<HTMLElement>(`.inno-smart-chip[data-slot-id="${emptySlot.id}"]`);
			const kwHit = hitLayer.querySelector<HTMLElement>(".inno-smart-kw-hit");
			expect(filledChip?.getAttribute("aria-label")).toBe("pdf: report.pdf");

			// Filled file bubbles rely on the status panel; neither hover nor focus opens a plain-filename tooltip.
			filledChip!.dispatchEvent(new Event("mouseenter"));
			filledChip!.dispatchEvent(new Event("focus"));
			vi.advanceTimersByTime(400);
			expect(document.body.querySelector(".inno-tooltip-content.inno-smart-tooltip")).toBeNull();

			// Empty bubble tooltips dismiss immediately on contextmenu.
			emptyChip!.dispatchEvent(new Event("mouseenter"));
			vi.advanceTimersByTime(400);
			expect(document.body.querySelector(".inno-tooltip-content.inno-smart-tooltip")?.textContent).toBe("拖入文件，或点击选择");
			emptyChip!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
			expect(document.body.querySelector(".inno-tooltip-content.inno-smart-tooltip")).toBeNull();

			// hideTooltip() dismisses an active tooltip, and isPanelOpen suppresses subsequent hover/focus hints.
			kwHit!.dispatchEvent(new Event("mouseenter"));
			vi.advanceTimersByTime(400);
			expect(document.body.querySelector(".inno-tooltip-content.inno-smart-tooltip")?.textContent).toBe("点击转为气泡");
			panelOpen = true;
			engine.hideTooltip();
			expect(document.body.querySelector(".inno-tooltip-content.inno-smart-tooltip")).toBeNull();

			kwHit!.dispatchEvent(new Event("mouseenter"));
			emptyChip!.dispatchEvent(new Event("focus"));
			vi.advanceTimersByTime(400);
			expect(document.body.querySelector(".inno-tooltip-content.inno-smart-tooltip")).toBeNull();

			// Pending tooltip timer is also aborted if a panel opens before the delay expires.
			panelOpen = false;
			kwHit!.dispatchEvent(new Event("mouseenter"));
			panelOpen = true;
			vi.advanceTimersByTime(400);
			expect(document.body.querySelector(".inno-tooltip-content.inno-smart-tooltip")).toBeNull();

			engine.detach();
		} finally {
			vi.useRealTimers();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("reuses a single text node on plain-text typing and skips mirror rebuild on collapsed caret moves", () => {
		const { engine, textarea, mirror, hitLayer } = makeEngine("hello world");
		try {
			engine.attach();
			const initialNode = mirror.firstChild;
			expect(initialNode?.nodeType).toBe(Node.TEXT_NODE);
			expect(initialNode?.textContent).toBe("hello world\n");
			expect(hitLayer.childElementCount).toBe(0);

			// Plain-text update reuses the same Text node without rebuilding DOM.
			textarea.value = "hello world!";
			engine.syncNow();
			expect(mirror.firstChild).toBe(initialNode);
			expect(initialNode?.textContent).toBe("hello world!\n");

			// Moving a collapsed caret (no active selection) must not touch mirror DOM.
			const replaceSpy = vi.spyOn(mirror, "replaceChildren");
			textarea.focus();
			textarea.setSelectionRange(2, 2);
			document.dispatchEvent(new Event("selectionchange"));
			textarea.setSelectionRange(5, 5);
			document.dispatchEvent(new Event("selectionchange"));
			expect(replaceSpy).not.toHaveBeenCalled();
			expect(mirror.firstChild).toBe(initialNode);
			replaceSpy.mockRestore();
		} finally {
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("defers keyword analysis, hit-layer rebuilds, and onChange callbacks during IME composition", () => {
		const onChange = vi.fn();
		const textarea = document.createElement("textarea");
		const mirror = document.createElement("div");
		const hitLayer = document.createElement("div");
		document.body.append(textarea, mirror, hitLayer);
		const engine = new SmartInputEngine({
			textarea,
			mirror,
			hitLayer,
			labels: () => ({ kwHitTitle: "" }),
			data: {
				getSettings: () => ({ enabled: true, allowDrag: true, allowRightClick: false, allowAgentCommands: false }),
				getRules: () => [makeRule("pdf")],
				takeAttachment: () => undefined,
				returnAttachment: () => undefined,
			},
			callbacks: {
				onChange,
				onSlotsSnapshot: () => undefined,
				onOpenStatusPanel: () => undefined,
				onOpenFillMenu: () => undefined,
				onBubbleContextMenu: () => undefined,
				onWorkspaceHighlight: () => undefined,
			},
		});
		try {
			engine.attach();
			onChange.mockClear();

			textarea.dispatchEvent(new Event("compositionstart"));
			textarea.value = "cha'kan'pdf";
			const composingInput = new Event("input");
			Object.defineProperty(composingInput, "isComposing", { value: true });
			textarea.dispatchEvent(composingInput);

			// Mirror reflects live pinyin text, but keyword hit-layer and React onChange wait for compositionend.
			expect(mirror.textContent).toBe("cha'kan'pdf\n");
			expect(hitLayer.querySelector(".inno-smart-kw-hit")).toBeNull();
			expect(onChange).not.toHaveBeenCalled();

			textarea.value = "查看pdf";
			textarea.dispatchEvent(new Event("compositionend"));
			expect(mirror.querySelector(".inno-smart-kw")).not.toBeNull();
			expect(hitLayer.querySelector(".inno-smart-kw-hit")).not.toBeNull();
			expect(onChange).toHaveBeenCalledTimes(1);
		} finally {
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("renders a fixed inline right slot (+/-count and hover close) on file chips without external badges", () => {
		const textarea = document.createElement("textarea");
		const mirror = document.createElement("div");
		const hitLayer = document.createElement("div");
		const onOpenStatusPanel = vi.fn();
		const onOpenFillMenu = vi.fn();
		const returned: string[] = [];
		document.body.append(textarea, mirror, hitLayer);

		const makePdfFile = (uid: number) => ({
			uid,
			name: `file-${uid}.pdf`,
			path: `/ws/file-${uid}.pdf`,
			source: "workspace" as const,
			state: "workspace" as const,
			pct: 100,
		});
		const emptySlot: Slot = { id: 1, word: "pdf", rule: makeRule("pdf"), files: [] };
		const singleSlot: Slot = { id: 2, word: "pdf", rule: makeRule("pdf"), files: [makePdfFile(1)] };
		const overflowSlot: Slot = {
			id: 3,
			word: "pdf",
			rule: makeRule("pdf"),
			files: Array.from({ length: 11 }, (_, index) => makePdfFile(index + 10)),
		};
		textarea.value = `{${slotChar(1)}}\u00A0 {${slotChar(2)}}\u00A0 {${slotChar(3)}}\u00A0`;

		const engine = new SmartInputEngine({
			textarea,
			mirror,
			hitLayer,
			labels: () => ({ removeBubble: "删除气泡", emptyBubbleTitle: "拖入文件，或点击选择" }),
			data: {
				getSettings: () => ({ enabled: true, allowDrag: true, allowRightClick: false, allowAgentCommands: false }),
				getRules: () => [makeRule("pdf")],
				takeAttachment: () => undefined,
				returnAttachment: (item) => { returned.push(item.path); },
			},
			callbacks: {
				onChange: () => undefined,
				onSlotsSnapshot: () => undefined,
				onOpenStatusPanel,
				onOpenFillMenu,
				onBubbleContextMenu: () => undefined,
				onWorkspaceHighlight: () => undefined,
			},
		});

		try {
			engine.adoptSlots([emptySlot, singleSlot, overflowSlot]);
			engine.attach();

			expect(hitLayer.querySelector(".inno-smart-badge")).toBeNull();

			const emptyChip = hitLayer.querySelector<HTMLElement>('.inno-smart-chip.is-file-slot[data-slot-id="1"]');
			const singleChip = hitLayer.querySelector<HTMLElement>('.inno-smart-chip.is-file-slot[data-slot-id="2"]');
			const overflowChip = hitLayer.querySelector<HTMLElement>('.inno-smart-chip.is-file-slot[data-slot-id="3"]');

			const emptyCap = emptyChip?.querySelector<HTMLButtonElement>(".inno-smart-slot-cap");
			const singleCap = singleChip?.querySelector<HTMLButtonElement>(".inno-smart-slot-cap");
			const overflowCap = overflowChip?.querySelector<HTMLButtonElement>(".inno-smart-slot-cap");

			expect(emptyCap?.classList.contains("is-empty")).toBe(true);
			expect(emptyCap?.querySelector(".inno-smart-slot-val svg")).not.toBeNull();
			expect(emptyCap?.querySelector(".inno-smart-slot-x svg")).not.toBeNull();

			expect(singleCap?.classList.contains("is-filled")).toBe(true);
			expect(singleCap?.querySelector(".inno-smart-slot-val")?.textContent).toBe("1");

			expect(overflowCap?.querySelector(".inno-smart-slot-val")?.textContent).toBe("9+");
			expect(overflowChip?.getAttribute("aria-label")).toContain("file-10.pdf");

			// Pressing Enter on the slot button removes the chip directly without opening the fill menu.
			emptyCap!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
			emptyCap!.click();
			expect(onOpenFillMenu).not.toHaveBeenCalled();

			// Pointerdown on the slot cap must not initiate chip reordering.
			const pointerDown = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 });
			Object.defineProperty(pointerDown, "pointerType", { value: "mouse" });
			singleCap!.dispatchEvent(pointerDown);
			expect(document.body.classList.contains("inno-smart-bubble-dragging")).toBe(false);

			// Clicking the slot cap removes the bound slot and returns its file without opening status panel.
			vi.stubGlobal("matchMedia", () => ({ matches: true }));
			singleCap!.click();
			expect(onOpenStatusPanel).not.toHaveBeenCalled();
			expect(returned).toEqual(["/ws/file-1.pdf"]);
			expect(hitLayer.querySelector('.inno-smart-chip[data-slot-id="2"]')).toBeNull();
		} finally {
			vi.unstubAllGlobals();
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("lets mirror slot tokens size naturally without pinning a stale pixel width", () => {
		const currentSlot: Slot = { ...slot(1), _w: 123 };
		const token = `{${slotChar(currentSlot.id)}}\u00A0\u00A0\u00A0`;
		const { engine, textarea, mirror, hitLayer } = makeEngine(`${token} 文本`, currentSlot);
		try {
			engine.attach();
			const span = mirror.querySelector<HTMLElement>('.inno-smart-slot-tok[data-slot-id="1"]');
			expect(span).not.toBeNull();
			expect(span?.style.width).toBe("");
			expect(span?.textContent).toBe(token);
		} finally {
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("ignores seam clicks on a different line from the bubble token", () => {
		const currentSlot = slot(1);
		const token = `{${slotChar(currentSlot.id)}}\u00A0\u00A0\u00A0`;
		const value = `${token} 第一行\n第二行测试文本`;
		const { engine, textarea, mirror, hitLayer } = makeEngine(value, currentSlot);
		const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
			cb(0);
			return 1;
		});
		try {
			engine.attach();
			const span = mirror.querySelector<HTMLElement>('.inno-smart-slot-tok[data-slot-id="1"]')!;
			Object.defineProperty(span, "offsetLeft", { value: 10, configurable: true });
			Object.defineProperty(span, "offsetTop", { value: 8, configurable: true });
			Object.defineProperty(span, "offsetHeight", { value: 20, configurable: true });
			vi.spyOn(span, "getBoundingClientRect").mockReturnValue({
				left: 10,
				top: 8,
				right: 70,
				bottom: 28,
				width: 60,
				height: 20,
				x: 10,
				y: 8,
				toJSON: () => ({}),
			});
			vi.spyOn(mirror, "getBoundingClientRect").mockReturnValue({
				left: 0,
				top: 0,
				right: 300,
				bottom: 100,
				width: 300,
				height: 100,
				x: 0,
				y: 0,
				toJSON: () => ({}),
			});
			engine.syncNow();

			// Place caret on line 2, then click near the token's x-seam (x = 72) on line 2 (y = 40).
			textarea.setSelectionRange(value.length, value.length);
			textarea.dispatchEvent(new MouseEvent("mousedown", { clientX: 72, clientY: 40, bubbles: true }));
			expect(textarea.selectionStart).toBe(value.length);

			// Clicking the same x-seam on line 1 (y = 16) snaps to token end.
			textarea.dispatchEvent(new MouseEvent("mousedown", { clientX: 72, clientY: 16, bubbles: true }));
			expect(textarea.selectionStart).toBe(token.length);
		} finally {
			raf.mockRestore();
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("snaps caret out of a token when selectionchange lands inside it", () => {
		const currentSlot = slot(1);
		const token = `{${slotChar(currentSlot.id)}}\u00A0\u00A0\u00A0\u00A0`;
		const { engine, textarea, mirror, hitLayer } = makeEngine(`${token} 文本`, currentSlot);
		try {
			engine.attach();
			textarea.focus();
			// Land inside the trailing half of the token (simulating ArrowUp/ArrowDown).
			textarea.setSelectionRange(token.length - 1, token.length - 1);
			document.dispatchEvent(new Event("selectionchange"));
			expect(textarea.selectionStart).toBe(token.length);
			expect(textarea.selectionEnd).toBe(token.length);
		} finally {
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("extends Shift+ArrowLeft and Shift+ArrowRight atomically across a token", () => {
		const currentSlot = slot(1);
		const token = `{${slotChar(currentSlot.id)}}\u00A0\u00A0\u00A0`;
		const value = `前${token}后`;
		const { engine, textarea, mirror, hitLayer } = makeEngine(value, currentSlot);
		try {
			engine.attach();
			// Start right before the token and Shift+ArrowRight across it.
			textarea.setSelectionRange(1, 1);
			textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true, cancelable: true }));
			expect(textarea.selectionStart).toBe(1);
			expect(textarea.selectionEnd).toBe(1 + token.length);

			// Start right after the token and Shift+ArrowLeft across it.
			textarea.setSelectionRange(1 + token.length, 1 + token.length);
			textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", shiftKey: true, bubbles: true, cancelable: true }));
			expect(textarea.selectionStart).toBe(1);
			expect(textarea.selectionEnd).toBe(1 + token.length);
		} finally {
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("preserves non-collapsed drag selection started near a token seam", () => {
		const currentSlot = slot(1);
		const token = `{${slotChar(currentSlot.id)}}\u00A0\u00A0\u00A0`;
		const value = `${token} 文本`;
		const { engine, textarea, mirror, hitLayer } = makeEngine(value, currentSlot);
		const pendingFrames: FrameRequestCallback[] = [];
		const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
			pendingFrames.push(cb);
			return pendingFrames.length;
		});
		try {
			engine.attach();
			const span = mirror.querySelector<HTMLElement>('.inno-smart-slot-tok[data-slot-id="1"]')!;
			vi.spyOn(span, "getClientRects").mockReturnValue([
				{ left: 10.5, top: 8, right: 70.5, bottom: 28, width: 60, height: 20, x: 10.5, y: 8, toJSON: () => ({}) } as DOMRect,
			] as unknown as DOMRectList);
			vi.spyOn(mirror, "getBoundingClientRect").mockReturnValue({
				left: 0,
				top: 0,
				right: 300,
				bottom: 100,
				width: 300,
				height: 100,
				x: 0,
				y: 0,
				toJSON: () => ({}),
			});
			engine.syncNow();

			// Verify chip uses subpixel mirror-relative geometry via CSS translate.
			const chip = hitLayer.querySelector<HTMLElement>('.inno-smart-chip[data-slot-id="1"]')!;
			expect(chip.style.translate).toBe("13.5px 8px");
			expect(chip.style.width).toBe("54px");

			// Mousedown near seam, then drag to create a selection before rAF fires.
			textarea.dispatchEvent(new MouseEvent("mousedown", { clientX: 72, clientY: 16, bubbles: true }));
			textarea.setSelectionRange(token.length, value.length);
			for (const cb of pendingFrames) cb(0);
			expect(textarea.selectionStart).toBe(token.length);
			expect(textarea.selectionEnd).toBe(value.length);
		} finally {
			raf.mockRestore();
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("wraps built tokens with zero-width break boundaries and reuses unchanged chip DOM nodes", () => {
		const currentSlot = slot(1);
		const { engine, textarea, mirror, hitLayer } = makeEngine("", currentSlot);
		try {
			const { token, re } = engine.buildToken(currentSlot);
			expect(token.startsWith("\u200B")).toBe(true);
			expect(token.endsWith("\u200B")).toBe(true);
			expect(re.test(token)).toBe(true);

			textarea.value = `${token}a`;
			engine.attach();
			const chipBefore = hitLayer.querySelector<HTMLElement>('.inno-smart-chip[data-slot-id="1"]');
			expect(chipBefore).not.toBeNull();

			// Typing after the bubble should reuse the exact same chip DOM element.
			textarea.value = `${token}abc`;
			engine.syncNow();
			const chipAfter = hitLayer.querySelector<HTMLElement>('.inno-smart-chip[data-slot-id="1"]');
			expect(chipAfter).toBe(chipBefore);
		} finally {
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("rebuilds agent bubble token padding bidirectionally when localized label changes across remount", () => {
		const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
			const text = this.textContent ?? "";
			const isChip = this.classList.contains("inno-smart-chip-probe");
			const width = isChip ? text.length * 10 + 12 : text.length * 5;
			return { width, height: 18, top: 0, left: 0, right: width, bottom: 18, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
		});
		const textarea = document.createElement("textarea");
		const mirror = document.createElement("div");
		const hitLayer = document.createElement("div");
		document.body.append(textarea, mirror, hitLayer);

		const createLocalizedEngine = (label: string, onChange = vi.fn()) => new SmartInputEngine({
			textarea,
			mirror,
			hitLayer,
			labels: () => ({ kwHitTitle: "" }),
			agentCommandLabel: () => label,
			data: {
				getSettings: () => ({ enabled: true, allowDrag: true, allowRightClick: false, allowAgentCommands: true }),
				getRules: () => [makeRule()],
				takeAttachment: () => undefined,
				returnAttachment: () => undefined,
			},
			callbacks: {
				onChange,
				onSlotsSnapshot: () => undefined,
				onOpenStatusPanel: () => undefined,
				onOpenFillMenu: () => undefined,
				onBubbleContextMenu: () => undefined,
				onWorkspaceHighlight: () => undefined,
			},
		});

		const zhEngine = createLocalizedEngine("教案生成");
		let enEngine: SmartInputEngine | null = null;
		let zhAgainEngine: SmartInputEngine | null = null;
		try {
			zhEngine.attach();
			const inserted = zhEngine.insertAgentCommandAsBubble("skill:lesson-plan", 0, 0);
			expect(inserted).not.toBeNull();
			textarea.value += "帮我设计一节 45 分钟教案";
			const zhValue = textarea.value;
			const zhNbspCount = (zhValue.match(/\u00A0/g) ?? []).length;
			const stashed = zhEngine.slots;
			zhEngine.detachForRemount();

			const onEnChange = vi.fn();
			enEngine = createLocalizedEngine("Lesson Plan Generator", onEnChange);
			enEngine.adoptSlots(stashed);
			enEngine.attach();
			const enValue = textarea.value;
			const enNbspCount = (enValue.match(/\u00A0/g) ?? []).length;
			expect(enNbspCount).toBeGreaterThan(zhNbspCount);
			expect(enValue.endsWith("帮我设计一节 45 分钟教案")).toBe(true);
			expect(hitLayer.querySelector(".inno-smart-chip-word")?.textContent).toBe("Lesson Plan Generator");
			expect(onEnChange).toHaveBeenCalled();

			const stashedAfterEn = enEngine.slots;
			enEngine.detachForRemount();

			zhAgainEngine = createLocalizedEngine("教案生成");
			zhAgainEngine.adoptSlots(stashedAfterEn);
			zhAgainEngine.attach();
			const zhAgainValue = textarea.value;
			expect(zhAgainValue).toBe(zhValue);
			expect(hitLayer.querySelector(".inno-smart-chip-word")?.textContent).toBe("教案生成");
		} finally {
			zhAgainEngine?.detach();
			enEngine?.detach();
			zhEngine.detach();
			rectSpy.mockRestore();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("reuses unchanged mirror spans and keyword hit buttons when typing in the tail", () => {
		const pendingFrames: FrameRequestCallback[] = [];
		const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
			pendingFrames.push(cb);
			return pendingFrames.length;
		});
		const currentSlot = slot(1);
		const { engine, textarea, mirror, hitLayer } = makeEngine("", currentSlot);
		try {
			const { token } = engine.buildToken(currentSlot);
			textarea.value = `${token} 查看 pdf a`;
			engine.attach();
			const slotSpanBefore = mirror.querySelector(".inno-smart-slot-tok");
			const kwHitBefore = hitLayer.querySelector(".inno-smart-kw-hit");
			const chipBefore = hitLayer.querySelector('.inno-smart-chip[data-slot-id="1"]');
			expect(slotSpanBefore).not.toBeNull();
			expect(kwHitBefore).not.toBeNull();

			textarea.value = `${token} 查看 pdf abc`;
			textarea.setSelectionRange(textarea.value.length, textarea.value.length);
			textarea.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
			for (const cb of pendingFrames.splice(0)) cb(0);

			expect(mirror.querySelector(".inno-smart-slot-tok")).toBe(slotSpanBefore);
			expect(hitLayer.querySelector(".inno-smart-kw-hit")).toBe(kwHitBefore);
			expect(hitLayer.querySelector('.inno-smart-chip[data-slot-id="1"]')).toBe(chipBefore);
			expect(mirror.lastChild?.textContent).toBe(" abc\n");
		} finally {
			raf.mockRestore();
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("disables spawn, despawn, and count pop animations once the draft exceeds 10 bubbles", () => {
		const pastePayload = (count: number) => {
			let text = "";
			const bubbles = [];
			for (let i = 0; i < count; i += 1) {
				const start = text.length;
				text += "pdf";
				bubbles.push({
					start,
					end: start + 3,
					word: "pdf",
					rule: makeRule(),
					files: [{ name: `a-${i}.pdf`, path: `/a-${i}.pdf`, source: "workspace" }],
				});
				text += " ";
			}
			const raw = JSON.stringify({ version: 1, text, clipboardId: `batch-${count}`, bubbles });
			const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
			Object.defineProperty(event, "clipboardData", {
				value: {
					getData: (type: string) => (type === SMART_BUBBLE_CLIPBOARD_TYPE ? raw : ""),
					types: [SMART_BUBBLE_CLIPBOARD_TYPE],
				},
			});
			return event;
		};

		const exact = makeEngine("");
		const over = makeEngine("");
		const originalMatchMedia = window.matchMedia;
		window.matchMedia = vi.fn().mockImplementation((query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addListener: vi.fn(),
			removeListener: vi.fn(),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			dispatchEvent: vi.fn(),
		}));
		try {
			// Exactly 10 bubbles: spawn and despawn animations still apply.
			exact.engine.attach();
			exact.textarea.dispatchEvent(pastePayload(10));
			const exactChips = Array.from(exact.hitLayer.querySelectorAll(".inno-smart-chip"));
			expect(exactChips).toHaveLength(10);
			expect(exactChips.every((chip) => chip.classList.contains("is-spawn"))).toBe(true);
			expect(exactChips.every((chip) => chip.querySelector(".inno-smart-slot-val")?.classList.contains("is-pop"))).toBe(true);
			exactChips[0]!.querySelector<HTMLButtonElement>(".inno-smart-slot-cap")!.click();
			expect(exactChips[0]!.classList.contains("is-despawning")).toBe(true);
			expect(exact.engine.slots).toHaveLength(10);

			// Adding the 11th bubble disables spawn and count pop animations, and removing while > 10 removes immediately.
			exact.textarea.setSelectionRange(exact.textarea.value.length, exact.textarea.value.length);
			exact.textarea.dispatchEvent(pastePayload(1));
			expect(exact.engine.slots).toHaveLength(11);
			const eleventhChip = exact.hitLayer.querySelector<HTMLElement>('.inno-smart-chip[data-slot-id="11"]')!;
			expect(eleventhChip.classList.contains("is-spawn")).toBe(false);
			expect(eleventhChip.querySelector(".inno-smart-slot-val")?.classList.contains("is-pop")).toBe(false);
			eleventhChip.querySelector<HTMLButtonElement>(".inno-smart-slot-cap")!.click();
			expect(eleventhChip.classList.contains("is-despawning")).toBe(false);
			expect(exact.engine.slots).toHaveLength(10);

			// Pasting 11 bubbles at once skips spawn and count pop animations for all of them.
			over.engine.attach();
			over.textarea.dispatchEvent(pastePayload(11));
			const overChips = Array.from(over.hitLayer.querySelectorAll(".inno-smart-chip"));
			expect(overChips).toHaveLength(11);
			expect(overChips.some((chip) => chip.classList.contains("is-spawn"))).toBe(false);
			expect(overChips.some((chip) => chip.querySelector(".inno-smart-slot-val")?.classList.contains("is-pop"))).toBe(false);
		} finally {
			window.matchMedia = originalMatchMedia;
			exact.engine.detach();
			exact.textarea.remove();
			exact.mirror.remove();
			exact.hitLayer.remove();
			over.engine.detach();
			over.textarea.remove();
			over.mirror.remove();
			over.hitLayer.remove();
		}
	});

	it("disables hit-layer interaction while a pointer button is held and ignores held-button hover", () => {
		const currentSlot = slot(1);
		const { engine, textarea, mirror, hitLayer } = makeEngine("", currentSlot);
		try {
			const { token } = engine.buildToken(currentSlot);
			textarea.value = `${token} 查看 pdf`;
			engine.attach();
			const kwHit = hitLayer.querySelector<HTMLElement>(".inno-smart-kw-hit")!;
			const kwSpan = mirror.querySelector<HTMLElement>(".inno-smart-kw")!;
			const chip = hitLayer.querySelector<HTMLElement>('.inno-smart-chip[data-slot-id="1"]')!;

			const makePointer = (type: string, x: number, y: number, button = 0) => {
				const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
				Object.defineProperties(ev, {
					pointerId: { value: 1 },
					pointerType: { value: "mouse" },
					button: { value: button },
					clientX: { value: x },
					clientY: { value: y },
				});
				return ev;
			};

			// Pressing outside hitLayer (e.g. inside textarea to drag-select) activates passthrough immediately.
			textarea.dispatchEvent(makePointer("pointerdown", 10, 10));
			expect(hitLayer.classList.contains("is-pointer-down")).toBe(true);
			window.dispatchEvent(makePointer("pointerup", 50, 10));
			expect(hitLayer.classList.contains("is-pointer-down")).toBe(false);

			// File drags release passthrough so dragover/drop keep reaching bubbles and keywords.
			textarea.dispatchEvent(makePointer("pointerdown", 10, 10));
			expect(hitLayer.classList.contains("is-pointer-down")).toBe(true);
			window.dispatchEvent(new Event("dragstart", { bubbles: true }));
			expect(hitLayer.classList.contains("is-pointer-down")).toBe(false);

			// Hovering a keyword while a mouse button is held must not activate hot styling.
			kwHit.dispatchEvent(new MouseEvent("mouseenter", { buttons: 1 }));
			expect(kwSpan.classList.contains("is-hot")).toBe(false);
			kwHit.dispatchEvent(new MouseEvent("mouseenter", { buttons: 0 }));
			expect(kwSpan.classList.contains("is-hot")).toBe(true);

			// Pressing on a chip defers passthrough until dragging past 4px so normal clicks stay intact.
			chip.dispatchEvent(makePointer("pointerdown", 20, 10));
			expect(hitLayer.classList.contains("is-pointer-down")).toBe(false);
			window.dispatchEvent(makePointer("pointermove", 30, 10));
			expect(hitLayer.classList.contains("is-pointer-down")).toBe(true);
			window.dispatchEvent(makePointer("pointerup", 30, 10));
			expect(hitLayer.classList.contains("is-pointer-down")).toBe(false);
		} finally {
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("aligns the drag follower shell with PopoverSurface and keeps the status divider flat", () => {
		const single = buildDragFilePanel([{ name: "report.pdf" }]);
		const multi = buildDragFilePanel([{ name: "report.pdf" }, { name: "notes.pdf" }]);
		expect(single.className).toContain("inno-popover-surface");
		expect(single.className).toContain("bg-inno-bg");
		expect(single.className).toContain("shadow-inno-soft");
		expect(single.querySelector(".inno-drag-follower-ext")?.className).toContain("bg-inno-surface-muted");
		expect(multi.className).toContain("is-multi");
		expect(multi.className).toContain("var(--inno-shadow-soft)");

		const currentSlot = slot(1);
		const { engine, textarea, mirror, hitLayer } = makeEngine("", currentSlot);
		try {
			const { token } = engine.buildToken(currentSlot);
			textarea.value = `${token} pdf`;
			engine.attach();
			engine.markDragStart({ name: "report.pdf", path: "/report.pdf", source: "workspace" }, "page:report.pdf");
			const chip = hitLayer.querySelector<HTMLElement>('.inno-smart-chip[data-slot-id="1"]')!;
			const dragOver = new Event("dragover", { bubbles: true, cancelable: true }) as DragEvent;
			Object.defineProperty(dragOver, "dataTransfer", { value: { dropEffect: "none", files: [], types: [], getData: () => "" } });
			chip.dispatchEvent(dragOver);
			const status = document.querySelector(".inno-drag-follower-status");
			expect(status).not.toBeNull();
			expect(status?.className).not.toContain("rounded-");
			expect(status?.className).toContain("[.has-status_&]:border-t");
		} finally {
			engine.cancelBubbleDrag();
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("invalidates lastMirrorHtml after tailFastPath edits so undo never leaves ghost text", () => {
		const { engine, textarea, mirror, hitLayer } = makeEngine("查看 pdf ");
		try {
			engine.attach();
			const baseText = textarea.value;

			// Trigger tailFastPath by appending plain text after the keyword.
			textarea.value = `${baseText}tail`;
			engine.sync(true);
			expect(mirror.textContent).toBe(`${baseText}tail\n`);

			// Reverting back to the pre-fast-path value must repaint the mirror instead of matching stale lastMirrorHtml.
			textarea.value = baseText;
			engine.syncNow();
			expect(mirror.textContent).toBe(`${baseText}\n`);
		} finally {
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});

	it("self-heals pointer-hold passthrough when mouse re-enters with no buttons pressed", () => {
		const { engine, textarea, mirror, hitLayer } = makeEngine("查看 pdf");
		try {
			engine.attach();
			const makePointer = (type: string, buttons: number) => {
				const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
				Object.defineProperties(ev, {
					pointerId: { value: 1 },
					pointerType: { value: "mouse" },
					button: { value: 0 },
					buttons: { value: buttons },
					clientX: { value: 10 },
					clientY: { value: 10 },
				});
				return ev;
			};

			textarea.dispatchEvent(makePointer("pointerdown", 1));
			expect(hitLayer.classList.contains("is-pointer-down")).toBe(true);
			window.dispatchEvent(makePointer("pointermove", 0));
			expect(hitLayer.classList.contains("is-pointer-down")).toBe(false);
		} finally {
			engine.detach();
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});
});
