import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
	WORKBENCH_PAGE_TAB_COUNT_CLASS,
	WorkbenchPageTabCount,
	workbenchPageTabClass,
} from "./WorkbenchPage.js";

afterEach(() => {
	cleanup();
});

describe("WorkbenchPageTabCount", () => {
	it("renders positive counts with the shared muted tabular-nums rolling label", () => {
		const { container } = render(<WorkbenchPageTabCount count={12} />);
		const label = container.querySelector(".inno-ui-rolling-label");
		expect(label).not.toBeNull();
		expect(label?.textContent).toBe("12");
		for (const token of WORKBENCH_PAGE_TAB_COUNT_CLASS.split(" ")) {
			expect(label?.className).toContain(token);
		}
		expect(WORKBENCH_PAGE_TAB_COUNT_CLASS).not.toContain("translate-y-");
	});

	it("hides zero, negative, and missing counts", () => {
		for (const value of [0, -1, null, undefined]) {
			const { container, unmount } = render(<WorkbenchPageTabCount count={value} />);
			expect(container.firstChild).toBeNull();
			unmount();
		}
	});

	it("includes inline-flex alignment and nowrap guard in workbenchPageTabClass", () => {
		expect(workbenchPageTabClass(true)).toContain("inline-flex");
		expect(workbenchPageTabClass(true)).toContain("gap-1.5");
		expect(workbenchPageTabClass(true)).toContain("shrink-0");
		expect(workbenchPageTabClass(true)).toContain("whitespace-nowrap");
		expect(workbenchPageTabClass(false)).toContain("inline-flex");
		expect(workbenchPageTabClass(false)).toContain("whitespace-nowrap");
	});
});
