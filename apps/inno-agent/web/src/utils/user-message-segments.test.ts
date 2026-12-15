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

	it("does not misclassify filesystem paths or URLs as agent command bubbles", () => {
		const result = parseUserMessageSegments("查看 /usr/local/bin/node 和 https://example.com/skill:fake 路径");
		expect(result.hasInlineBubbles).toBe(false);
		expect(result.segments).toEqual([{ kind: "text", text: "查看 /usr/local/bin/node 和 https://example.com/skill:fake 路径" }]);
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
