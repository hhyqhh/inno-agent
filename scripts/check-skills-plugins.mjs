#!/usr/bin/env node
// Schema & containment validator for Skills (SKILL.md), Workspace Presets
// (preset.json + agent.md), and Plugin manifests (.claude-plugin/*.json).
//
// Usage:
//   node scripts/check-skills-plugins.mjs
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SKILL_CHARS = 64_000;
const IGNORED_DIRS = new Set(["node_modules", "dist", "dist-electron", ".git"]);
const MARKDOWN_LINK_RE = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

export const DEFAULT_PRESET_ROOTS = [
	"apps/inno-agent/presets",
	"scripts/content-hub-server/content-example/workspace-templates",
];

export const DEFAULT_SKILL_COLLECTION_ROOTS = [
	"scripts/content-hub-server/content-example/skill-library",
];

function isContainedInside(rootDir, candidatePath) {
	const rel = relative(rootDir, candidatePath);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function checkRealContainment(boundaryDir, targetPath, label, errors) {
	if (!existsSync(targetPath)) {
		errors.push(`${label}: missing path "${targetPath}"`);
		return false;
	}
	let lstat;
	try {
		lstat = lstatSync(targetPath);
	} catch (err) {
		errors.push(`${label}: cannot stat "${targetPath}": ${err instanceof Error ? err.message : String(err)}`);
		return false;
	}
	if (lstat.isSymbolicLink()) {
		const realBoundary = realpathSync(boundaryDir);
		const realTarget = realpathSync(targetPath);
		if (!isContainedInside(realBoundary, realTarget)) {
			errors.push(`${label}: symlink "${targetPath}" escapes boundary "${boundaryDir}"`);
			return false;
		}
	}
	const realBoundary = realpathSync(boundaryDir);
	const realTarget = realpathSync(targetPath);
	if (!isContainedInside(realBoundary, realTarget)) {
		errors.push(`${label}: path "${targetPath}" escapes boundary "${boundaryDir}"`);
		return false;
	}
	return true;
}

export function extractFrontmatter(content) {
	const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
	const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
	if (!match) {
		return { ok: false, error: "SKILL.md must start with YAML frontmatter delimited by ---" };
	}
	let data;
	try {
		data = parseYaml(match[1]);
	} catch (err) {
		return { ok: false, error: `Invalid YAML frontmatter: ${err instanceof Error ? err.message : String(err)}` };
	}
	if (!data || typeof data !== "object" || Array.isArray(data)) {
		return { ok: false, error: "SKILL.md frontmatter must be a mapping object" };
	}
	const body = normalized.slice(match[0].length).trim();
	return { ok: true, frontmatter: data, body, normalized };
}

export function validateSkillDir(skillDir, boundaryRoot = dirname(skillDir)) {
	const errors = [];
	const dirName = basename(skillDir);
	if (!SLUG_RE.test(dirName) || dirName.length > 64) {
		errors.push(`Skill directory "${dirName}" must be a lowercase hyphenated slug (1-64 chars)`);
	}
	if (!checkRealContainment(boundaryRoot, skillDir, `skill:${dirName}`, errors)) {
		return { ok: false, name: dirName, errors };
	}
	const skillMdPath = join(skillDir, "SKILL.md");
	if (!checkRealContainment(skillDir, skillMdPath, `skill:${dirName}/SKILL.md`, errors)) {
		return { ok: false, name: dirName, errors };
	}

	const raw = readFileSync(skillMdPath, "utf8");
	if (raw.length > MAX_SKILL_CHARS) {
		errors.push(`skill:${dirName}: SKILL.md exceeds ${MAX_SKILL_CHARS} characters`);
	}
	const parsed = extractFrontmatter(raw);
	if (!parsed.ok) {
		errors.push(`skill:${dirName}: ${parsed.error}`);
		return { ok: false, name: dirName, errors };
	}

	if (parsed.frontmatter.name !== dirName) {
		errors.push(
			`skill:${dirName}: frontmatter name "${String(parsed.frontmatter.name ?? "")}" must match directory name "${dirName}"`,
		);
	}
	if (typeof parsed.frontmatter.description !== "string" || !parsed.frontmatter.description.trim()) {
		errors.push(`skill:${dirName}: frontmatter must contain a non-empty description`);
	}
	if (!parsed.body) {
		errors.push(`skill:${dirName}: SKILL.md must contain non-empty instructions after frontmatter`);
	}

	// Validate relative local links inside the body don't escape the skill folder
	// and point to existing files when targeting sibling assets.
	const strippedBody = parsed.body.replace(/```[\s\S]*?```/g, "");
	for (const match of strippedBody.matchAll(MARKDOWN_LINK_RE)) {
		const rawTarget = match[1].trim();
		if (
			!rawTarget
			|| rawTarget.startsWith("#")
			|| /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawTarget)
		) {
			continue;
		}
		const cleanTarget = rawTarget.split("#")[0].split("?")[0];
		if (!cleanTarget) continue;
		if (isAbsolute(cleanTarget)) {
			errors.push(`skill:${dirName}: forbidden absolute path link "${rawTarget}" in SKILL.md`);
			continue;
		}
		const resolvedTarget = resolve(skillDir, cleanTarget);
		if (!isContainedInside(skillDir, resolvedTarget)) {
			errors.push(`skill:${dirName}: relative link "${rawTarget}" escapes skill directory`);
			continue;
		}
		if (!existsSync(resolvedTarget)) {
			errors.push(`skill:${dirName}: referenced local asset "${rawTarget}" does not exist`);
		} else {
			checkRealContainment(skillDir, resolvedTarget, `skill:${dirName}:${rawTarget}`, errors);
		}
	}

	return { ok: errors.length === 0, name: dirName, errors };
}

export function validatePresetDir(presetDir, boundaryRoot = dirname(presetDir)) {
	const errors = [];
	const dirName = basename(presetDir);
	if (!SLUG_RE.test(dirName) || dirName.length > 64) {
		errors.push(`Preset directory "${dirName}" must be a lowercase hyphenated slug (1-64 chars)`);
	}
	if (!checkRealContainment(boundaryRoot, presetDir, `preset:${dirName}`, errors)) {
		return { ok: false, id: dirName, errors };
	}

	const manifestPath = join(presetDir, "preset.json");
	if (checkRealContainment(presetDir, manifestPath, `preset:${dirName}/preset.json`, errors)) {
		let manifest;
		try {
			manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
		} catch (err) {
			errors.push(`preset:${dirName}: invalid preset.json (${err instanceof Error ? err.message : String(err)})`);
		}
		if (manifest !== undefined) {
			if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
				errors.push(`preset:${dirName}: preset.json must be a JSON object`);
			} else {
				if (manifest.id !== dirName) {
					errors.push(`preset:${dirName}: preset.json id "${String(manifest.id ?? "")}" must match directory "${dirName}"`);
				}
				if (typeof manifest.name !== "string" || !manifest.name.trim()) {
					errors.push(`preset:${dirName}: preset.json must declare a non-empty name`);
				}
				if (typeof manifest.description !== "string" || !manifest.description.trim()) {
					errors.push(`preset:${dirName}: preset.json must declare a non-empty description`);
				}
				if (manifest.icon !== undefined && (typeof manifest.icon !== "string" || !manifest.icon.trim())) {
					errors.push(`preset:${dirName}: preset.json icon must be a non-empty string when provided`);
				}
				if (manifest.category !== undefined && (typeof manifest.category !== "string" || !manifest.category.trim())) {
					errors.push(`preset:${dirName}: preset.json category must be a non-empty string when provided`);
				}
			}
		}
	}

	const agentMdPath = join(presetDir, "agent.md");
	if (checkRealContainment(presetDir, agentMdPath, `preset:${dirName}/agent.md`, errors)) {
		const agentContent = readFileSync(agentMdPath, "utf8").trim();
		if (!agentContent) {
			errors.push(`preset:${dirName}: agent.md must not be empty`);
		}
	}

	const embeddedSkillsRoot = join(presetDir, ".skills");
	if (existsSync(embeddedSkillsRoot) && checkRealContainment(presetDir, embeddedSkillsRoot, `preset:${dirName}/.skills`, errors)) {
		for (const entry of readdirSync(embeddedSkillsRoot, { withFileTypes: true })) {
			if (entry.name.startsWith(".")) continue;
			const childDir = join(embeddedSkillsRoot, entry.name);
			const res = validateSkillDir(childDir, embeddedSkillsRoot);
			errors.push(...res.errors);
		}
	}

	return { ok: errors.length === 0, id: dirName, errors };
}

export function validatePluginManifestFile(manifestPath, pluginRoot = dirname(dirname(manifestPath))) {
	const errors = [];
	const label = `plugin:${basename(pluginRoot)}`;
	if (!checkRealContainment(pluginRoot, manifestPath, label, errors)) {
		return { ok: false, errors };
	}
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
	} catch (err) {
		errors.push(`${label}: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
		return { ok: false, errors };
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		errors.push(`${label}: manifest must be a JSON object`);
		return { ok: false, errors };
	}
	if (typeof parsed.name !== "string" || !SLUG_RE.test(parsed.name)) {
		errors.push(`${label}: plugin manifest name "${String(parsed.name ?? "")}" must be a lowercase hyphenated slug`);
	}
	for (const pathKey of ["skills", "commands", "agents", "hooks"]) {
		const value = parsed[pathKey];
		if (value === undefined) continue;
		const items = Array.isArray(value) ? value : [value];
		for (const item of items) {
			if (typeof item !== "string" || !item.trim()) {
				errors.push(`${label}: ${pathKey} path entry must be a non-empty string`);
				continue;
			}
			if (isAbsolute(item)) {
				errors.push(`${label}: ${pathKey} path "${item}" must be relative`);
				continue;
			}
			const resolved = resolve(pluginRoot, item);
			if (!isContainedInside(pluginRoot, resolved)) {
				errors.push(`${label}: ${pathKey} path "${item}" escapes plugin directory`);
			} else if (!existsSync(resolved)) {
				errors.push(`${label}: ${pathKey} path "${item}" does not exist`);
			} else {
				checkRealContainment(pluginRoot, resolved, `${label}:${pathKey}`, errors);
			}
		}
	}
	return { ok: errors.length === 0, errors };
}

export function validateRepositorySkillsAndPlugins(repoRoot = REPO_ROOT) {
	const errors = [];
	let skillCount = 0;
	let presetCount = 0;
	let pluginCount = 0;

	for (const relRoot of DEFAULT_SKILL_COLLECTION_ROOTS) {
		const absRoot = join(repoRoot, relRoot);
		if (!existsSync(absRoot)) continue;
		for (const entry of readdirSync(absRoot, { withFileTypes: true })) {
			if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
			if (entry.name.startsWith(".")) continue;
			skillCount++;
			const res = validateSkillDir(join(absRoot, entry.name), absRoot);
			errors.push(...res.errors);
		}
	}

	for (const relRoot of DEFAULT_PRESET_ROOTS) {
		const absRoot = join(repoRoot, relRoot);
		if (!existsSync(absRoot)) continue;
		for (const entry of readdirSync(absRoot, { withFileTypes: true })) {
			if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
			if (entry.name.startsWith(".")) continue;
			presetCount++;
			const res = validatePresetDir(join(absRoot, entry.name), absRoot);
			errors.push(...res.errors);
		}
	}

	// Scan any checked-in .claude-plugin manifests outside build/node_modules outputs.
	function walkPluginManifests(dir) {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (IGNORED_DIRS.has(entry.name)) continue;
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				if (entry.name === ".claude-plugin") {
					const pluginJson = join(full, "plugin.json");
					if (existsSync(pluginJson)) {
						pluginCount++;
						errors.push(...validatePluginManifestFile(pluginJson, dir).errors);
					}
					continue;
				}
				walkPluginManifests(full);
			}
		}
	}
	walkPluginManifests(repoRoot);

	return {
		ok: errors.length === 0,
		skillCount,
		presetCount,
		pluginCount,
		errors,
	};
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const result = validateRepositorySkillsAndPlugins(REPO_ROOT);
	if (!result.ok) {
		console.error("Skill / preset / plugin validation failed:");
		for (const err of result.errors) {
			console.error(`  - ${err}`);
		}
		process.exit(1);
	}
	console.log(
		`Skills & Plugins OK (${result.skillCount} skills, ${result.presetCount} presets, ${result.pluginCount} plugin manifests validated).`,
	);
}
