import { describe, expect, it } from "vitest";
import { parseDelimited } from "./workspace-file-utils.js";

describe("parseDelimited", () => {
	it("treats mid-field quotes as literals and splits CRLF and standalone CR rows", () => {
		expect(parseDelimited('a,b"c,d\re,f\r\n"g,h",i', ",")).toEqual([
			["a", 'b"c', "d"],
			["e", "f"],
			["g,h", "i"],
		]);
	});
});
