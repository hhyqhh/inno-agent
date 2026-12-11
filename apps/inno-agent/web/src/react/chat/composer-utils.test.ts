// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { resizeComposerTextarea } from "./composer-utils.js";

it("reuses the last composer height until the content or wrapping width changes", () => {
	const textarea = document.createElement("textarea");
	textarea.style.width = "320px";
	textarea.style.lineHeight = "20px";
	textarea.style.padding = "0";
	textarea.style.border = "0";
	const readHeight = vi.fn().mockReturnValue(60);
	Object.defineProperty(textarea, "scrollHeight", { get: readHeight });
	document.body.append(textarea);
	try {
		expect(resizeComposerTextarea(textarea)).toBe(40);
		expect(textarea.style.height).toBe("60px");

		resizeComposerTextarea(textarea);
		expect(readHeight).toHaveBeenCalledTimes(1);

		textarea.value = "Longer draft";
		readHeight.mockReturnValue(180);
		resizeComposerTextarea(textarea);
		expect(textarea.style.height).toBe("160px");
		expect(textarea.style.overflowY).toBe("auto");

		textarea.style.width = "640px";
		readHeight.mockReturnValue(40);
		resizeComposerTextarea(textarea);
		expect(textarea.style.height).toBe("40px");
		expect(textarea.style.overflowY).toBe("hidden");
		expect(readHeight).toHaveBeenCalledTimes(3);
	} finally {
		textarea.remove();
	}
});

it("avoids resetting height to auto when typing forward within the current height", () => {
	const textarea = document.createElement("textarea");
	textarea.style.width = "320px";
	textarea.style.lineHeight = "20px";
	textarea.style.padding = "0";
	textarea.style.border = "0";
	const heightWrites: string[] = [];
	const originalSetProperty = textarea.style.setProperty.bind(textarea.style);
	const originalGetPropertyValue = textarea.style.getPropertyValue.bind(textarea.style);
	Object.defineProperty(textarea.style, "height", {
		configurable: true,
		get: () => originalGetPropertyValue("height"),
		set: (value: string) => {
			heightWrites.push(value);
			originalSetProperty("height", value);
		},
	});
	Object.defineProperty(textarea, "scrollHeight", { get: () => 40, configurable: true });
	document.body.append(textarea);
	try {
		textarea.value = "a";
		resizeComposerTextarea(textarea);
		expect(heightWrites).toEqual(["auto", "40px"]);

		heightWrites.length = 0;
		textarea.value = "ab";
		resizeComposerTextarea(textarea);
		expect(heightWrites).toEqual([]);
	} finally {
		textarea.remove();
	}
});

it("skips getComputedStyle and scrollHeight on empty drafts across width changes until uiScale changes", () => {
	const textarea = document.createElement("textarea");
	textarea.style.width = "320px";
	textarea.style.lineHeight = "20px";
	textarea.style.padding = "0";
	textarea.style.border = "0";
	// Simulate CSS min-height (64px) exceeding 2*lineHeight (40px), as in .inno-composer-textarea.
	Object.defineProperty(textarea, "scrollHeight", { get: () => 64, configurable: true });
	document.body.append(textarea);
	const computedSpy = vi.spyOn(window, "getComputedStyle");
	try {
		expect(resizeComposerTextarea(textarea)).toBe(40);
		expect(textarea.style.height).toBe("64px");
		expect(computedSpy).toHaveBeenCalledTimes(1);

		computedSpy.mockClear();
		textarea.style.width = "500px";
		expect(resizeComposerTextarea(textarea)).toBe(40);
		expect(computedSpy).not.toHaveBeenCalled();

		// Switching UI scale invalidates the pre-getComputedStyle fast path.
		document.documentElement.dataset.uiScale = "compact";
		expect(resizeComposerTextarea(textarea)).toBe(40);
		expect(computedSpy).toHaveBeenCalledTimes(1);
	} finally {
		delete document.documentElement.dataset.uiScale;
		computedSpy.mockRestore();
		textarea.remove();
	}
});
