import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	validatePluginManifestFile,
	validatePresetDir,
	validateRepositorySkillsAndPlugins,
	validateSkillDir,
} from "./check-skills-plugins.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const tempDirs = [];

function makeTempDir() {
	const dir = mkdtempSync(join(tmpdir(), "inno-skill-check-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		rmSync(tempDirs.pop(), { recursive: true, force: true });
	}
});

test("validateSkillDir accepts valid SKILL.md and local relative links", () => {
	const root = makeTempDir();
	const skillDir = join(root, "valid-skill");
	mkdirSync(join(skillDir, "references"), { recursive: true });
	writeFileSync(join(skillDir, "references", "guide.md"), "# Guide\n");
	writeFileSync(
		join(skillDir, "SKILL.md"),
		"---\nname: valid-skill\ndescription: Valid skill\n---\n\nSee [Guide](references/guide.md).\n",
	);

	const res = validateSkillDir(skillDir, root);
	assert.equal(res.ok, true, JSON.stringify(res.errors));
});

test("validateSkillDir rejects mismatched names, escaping relative links, and escaping symlinks", () => {
	const root = makeTempDir();
	const outsideFile = join(root, "secret.txt");
	writeFileSync(outsideFile, "secret\n");

	const mismatchDir = join(root, "alpha-skill");
	mkdirSync(mismatchDir, { recursive: true });
	writeFileSync(join(mismatchDir, "SKILL.md"), "---\nname: beta-skill\ndescription: Mismatch\n---\n\nBody\n");
	assert.equal(validateSkillDir(mismatchDir, root).ok, false);

	const escapeLinkDir = join(root, "escape-link");
	mkdirSync(escapeLinkDir, { recursive: true });
	writeFileSync(
		join(escapeLinkDir, "SKILL.md"),
		"---\nname: escape-link\ndescription: Escape link\n---\n\nSee [Secret](../secret.txt).\n",
	);
	const linkRes = validateSkillDir(escapeLinkDir, root);
	assert.equal(linkRes.ok, false);
	assert.match(linkRes.errors.join("\n"), /escapes skill directory/);

	const escapeSymlinkDir = join(root, "escape-sym");
	mkdirSync(escapeSymlinkDir, { recursive: true });
	writeFileSync(
		join(escapeSymlinkDir, "SKILL.md"),
		"---\nname: escape-sym\ndescription: Escape sym\n---\n\nSee [Out](out.txt).\n",
	);
	symlinkSync(outsideFile, join(escapeSymlinkDir, "out.txt"));
	const symRes = validateSkillDir(escapeSymlinkDir, root);
	assert.equal(symRes.ok, false);
	assert.match(symRes.errors.join("\n"), /escapes boundary/);
});

test("validatePresetDir and validatePluginManifestFile reject invalid schemas and path escapes", () => {
	const root = makeTempDir();
	const presetDir = join(root, "bad-preset");
	mkdirSync(presetDir, { recursive: true });
	writeFileSync(join(presetDir, "preset.json"), JSON.stringify({ id: "wrong", name: "", description: "x" }));
	writeFileSync(join(presetDir, "agent.md"), "# Agent\n");
	const presetRes = validatePresetDir(presetDir, root);
	assert.equal(presetRes.ok, false);
	assert.match(presetRes.errors.join("\n"), /must match directory/);

	const pluginRoot = join(root, "sample-plugin");
	mkdirSync(join(pluginRoot, ".claude-plugin"), { recursive: true });
	const manifestPath = join(pluginRoot, ".claude-plugin", "plugin.json");
	writeFileSync(
		manifestPath,
		JSON.stringify({ name: "sample-plugin", skills: "../../outside" }),
	);
	const pluginRes = validatePluginManifestFile(manifestPath, pluginRoot);
	assert.equal(pluginRes.ok, false);
	assert.match(pluginRes.errors.join("\n"), /escapes plugin directory/);
});

test("current repository skills and presets pass validation", () => {
	const result = validateRepositorySkillsAndPlugins(REPO_ROOT);
	assert.equal(result.ok, true, JSON.stringify(result.errors, null, 2));
	assert.ok(result.skillCount >= 1);
	assert.ok(result.presetCount >= 5);
});
