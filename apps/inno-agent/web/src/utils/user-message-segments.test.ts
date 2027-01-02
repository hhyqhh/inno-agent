import { describe, expect, it } from "vitest";
import { parseUserMessageSegments } from "./user-message-segments.js";

describe("parseUserMessageSegments", () => {
	it("combines leading expanded skill, mid-sentence skill, file binding, and session reference without mutual exclusion", () => {
		const content = '<skill name="ppt" location="/tmp/SKILL.md">\nbody\n</skill>\n\n请参考这份 pdf 和 参考对话「架构评审」 再结合 /skill:excel 输出';
		const result = parseUserMessageSegments(content, {
			bindings: [{ word: "pdf", wordIndex: 0, files: [{ path: "doc.pdf", kind: "pdf", source: "workspace" }] }],
			loose: [],
			sessionRefs: [{ sessionId: "sess-42", name: "架构评审", word: "参考对话「架构评审」", wordIndex: 0 }],
		});

		expect(result.segments).toEqual([
			{ kind: "agent", command: "skill:ppt", raw: "/skill:ppt" },
			{ kind: "text", text: " 请参考这份 " },
			{ kind: "binding", binding: { word: "pdf", wordIndex: 0, files: [{ path: "doc.pdf", kind: "pdf", source: "workspace" }] } },
			{ kind: "text", text: " 和 " },
			{ kind: "sessionRef", sessionRef: { sessionId: "sess-42", name: "架构评审", word: "参考对话「架构评审」", wordIndex: 0 } },
			{ kind: "text", text: " 再结合 " },
			{ kind: "agent", command: "skill:excel", raw: "/skill:excel" },
			{ kind: "text", text: " 输出" },
		]);
		expect(result.unplacedBindings).toEqual([]);
		expect(result.unplacedSessionRefs).toEqual([]);
	});

	it("does not misclassify plain slash text, filesystem paths, or URLs as agent command bubbles", () => {
		for (const plain of [
			"/2026",
			"/2026 年度总结",
			"/的的的的",
			"/的的的的 说明",
			"/tmp/test",
			"//wiki 注释",
			"/skill:",
			"/skill:foo/bar",
			"查看 /usr/local/bin/node 和 https://example.com/skill:fake 路径",
		]) {
			const result = parseUserMessageSegments(plain);
			expect(result.hasInlineBubbles, plain).toBe(false);
			expect(result.segments, plain).toEqual([{ kind: "text", text: plain }]);
		}
	});

	it("recognizes built-in slash commands such as /wiki without recorded metadata", () => {
		const bare = parseUserMessageSegments("/wiki");
		expect(bare.hasInlineBubbles).toBe(true);
		expect(bare.segments).toEqual([{ kind: "agent", command: "wiki", raw: "/wiki" }]);

		const withArgs = parseUserMessageSegments("/wiki 量子力学");
		expect(withArgs.hasInlineBubbles).toBe(true);
		expect(withArgs.segments).toEqual([
			{ kind: "agent", command: "wiki", raw: "/wiki" },
			{ kind: "text", text: " 量子力学" },
		]);
	});

	it("prefers send-time recorded commandRefs for historical messages over current command lists", () => {
		const result = parseUserMessageSegments("/review src/app.ts 和 /2026", {
			bindings: [],
			loose: [],
			commandRefs: [{ command: "review", word: "/review", wordIndex: 0 }],
		});
		expect(result.hasInlineBubbles).toBe(true);
		expect(result.segments).toEqual([
			{ kind: "agent", command: "review", raw: "/review" },
			{ kind: "text", text: " src/app.ts 和 /2026" },
		]);

		// Without recorded commandRefs, unknown /review stays plain text.
		const unrecorded = parseUserMessageSegments("/review src/app.ts");
		expect(unrecorded.hasInlineBubbles).toBe(false);
		expect(unrecorded.segments).toEqual([{ kind: "text", text: "/review src/app.ts" }]);
	});

	it("moves unlocatable sessionRefs into unplacedSessionRefs so nothing silently vanishes", () => {
		const result = parseUserMessageSegments("继续聊聊", {
			bindings: [],
			loose: [],
			sessionRefs: [{ sessionId: "sess-9", name: "旧对话", word: "参考对话「旧对话」", wordIndex: 0 }],
		});
		expect(result.unplacedSessionRefs).toHaveLength(1);
		expect(result.hasInlineBubbles).toBe(true);
	});
});
