import { describe, expect, it } from "vitest";
import { extractToolContent } from "./chat-tool-stream.js";

describe("extractToolContent", () => {
	it("reads newText from object tool arguments", () => {
		expect(extractToolContent({ newText: "updated content" })).toBe("updated content");
	});

	it("preserves even trailing backslashes and decodes escapes in a single pass", () => {
		expect(extractToolContent('{"content":"a\\\\')).toBe("a\\");
		// Force fallback decode path via an invalid escape sequence (\q) alongside literal \\n.
		expect(extractToolContent('{"content":"\\\\n\\n\\q')).toBe("\\n\n\\q");
	});

	it("handles escaped quotes and backslash-escaped closing quotes inside partial JSON", () => {
		expect(extractToolContent('{"path":"demo.ts","content":"say \\"hi\\"\\\\"')).toBe('say "hi"\\');
		expect(extractToolContent('{"path":"demo.ts","content":"line 1\\n\\"quoted')).toBe('line 1\n"quoted');
	});
});
