import { describe, expect, it } from "vitest";
import { matchSkillReadEvent, type TraceSkillInfo } from "./chat-helpers.js";

describe("matchSkillReadEvent", () => {
	const workspaceRoot = "/tmp/ws-project";
	const skills: TraceSkillInfo[] = [
		{ name: "docx", source: "global", path: "/opt/inno/skills/docx/SKILL.md", description: "Create Word documents" },
		{ name: "math-prep", source: "workspace", path: "/tmp/ws-project/.skills/math-prep/SKILL.md", description: "Math lesson helper" },
		{ name: "custom-dir-skill", source: "global", path: "/custom/catalog/my-pack/SKILL.md", description: "Custom path skill" },
	];

	it("matches global and custom-path skills by resolved path", () => {
		expect(matchSkillReadEvent("read", { path: "/opt/inno/skills/docx/SKILL.md" }, skills, workspaceRoot, "tc-1")).toEqual({
			type: "skill_invoked",
			skillName: "docx",
			source: "global",
			path: "/opt/inno/skills/docx/SKILL.md",
			description: "Create Word documents",
			toolCallId: "tc-1",
		});

		expect(matchSkillReadEvent("read_file", { file_path: "/custom/catalog/my-pack/SKILL.md" }, skills, workspaceRoot, "tc-2")).toEqual({
			type: "skill_invoked",
			skillName: "custom-dir-skill",
			source: "global",
			path: "/custom/catalog/my-pack/SKILL.md",
			description: "Custom path skill",
			toolCallId: "tc-2",
		});
	});

	it("matches workspace-relative private skill paths", () => {
		expect(matchSkillReadEvent("read", { path: ".skills/math-prep/SKILL.md" }, skills, workspaceRoot, "tc-3")).toMatchObject({
			type: "skill_invoked",
			skillName: "math-prep",
			source: "workspace",
			toolCallId: "tc-3",
		});
	});

	it("falls back to skills/.skills pattern matching when a skill was loaded from a linked workspace", () => {
		expect(matchSkillReadEvent("read", { path: "/other-ws/.skills/linked-skill/SKILL.md" }, skills, workspaceRoot, "tc-4")).toEqual({
			type: "skill_invoked",
			skillName: "linked-skill",
			source: "workspace",
			path: "/other-ws/.skills/linked-skill/SKILL.md",
			description: undefined,
			toolCallId: "tc-4",
		});
	});

	it("ignores skill reference subfiles, arbitrary files, and non-read tools", () => {
		expect(matchSkillReadEvent("read", { path: "/opt/inno/skills/docx/references/create.md" }, skills, workspaceRoot, "tc-5")).toBeNull();
		expect(matchSkillReadEvent("read", { path: "/tmp/ws-project/notes/SKILL.md" }, skills, workspaceRoot, "tc-6")).toBeNull();
		expect(matchSkillReadEvent("bash", { command: "cat /opt/inno/skills/docx/SKILL.md" }, skills, workspaceRoot, "tc-7")).toBeNull();
		expect(matchSkillReadEvent("write", { path: "/opt/inno/skills/docx/SKILL.md" }, skills, workspaceRoot, "tc-8")).toBeNull();
	});
});
