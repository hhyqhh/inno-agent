import { describe, expect, it } from "vitest";
import { stabilizeOpenUiHeader } from "./streaming-signal.js";

describe("OpenUI streaming signal helpers", () => {
	it("holds only a trailing partial OpenUI language token", () => {
		expect(stabilizeOpenUiHeader("前文\n```op")).toBe("前文\n");
		expect(stabilizeOpenUiHeader("前文\n```openui-la")).toBe("前文\n```openui");
		for (const text of ["正文 ```op", "```opencl", "```openui-l\n", "```openui-lang\nroot = Col([])", "x".repeat(64) + "```op"]) {
			expect(stabilizeOpenUiHeader(text)).toBe(text);
		}
	});
});
