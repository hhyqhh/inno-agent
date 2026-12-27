import type { Dirent } from "node:fs";
import { access, cp, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import type { RemoteContentSource } from "../content-source/index.js";
import {
	computeSkillContentHash,
	SKILL_SOURCE_META_FILE,
	type SkillSourceMeta,
} from "../content-source/skill-update.js";
import type { RuntimePaths } from "../runtime.js";
import { extractFrontmatterFields } from "../shared/skill-frontmatter.js";
import {
	readJsonAsync,
	readTextAsync,
	updateJsonLockedAsync,
	writeJsonAsync,
	writeTextAsync,
} from "../storage/file-store.js";
import { slugifySkillName } from "../utils/file-helpers.js";
import { ensureSkillDocument, installSkillFromExtractedDir } from "./archive-importer.js";

interface SkillRegistryFile {
	disabled: string[];
}

export interface LoadedSkillsSnapshot {
	skills: Array<{ filePath: string }>;
	diagnostics: Array<{ path?: string; message: string }>;
}

export interface ProjectSkillSummary {
	name: string;
	description: string;
	category?: string;
	enabled: boolean;
	loaded: boolean;
	filePath: string;
	size: number;
	updatedAt: string;
	diagnostics: string[];
}

export interface SkillRegistryDeps {
	paths: Pick<RuntimePaths, "configDir" | "skillsDir" | "workspaceDir">;
	getLoadedSkills: () => LoadedSkillsSnapshot;
	getContentSource: () => RemoteContentSource;
}

async function pathExists(filePath: string): Promise<boolean> {
	try {
		await access(filePath);
		return true;
	} catch {
		return false;
	}
}

const MAX_LIBRARY_SKILL_CONTENT_CACHE = 64;

/**
 * Single owner of skill enablement state (`<configDir>/skills.json` +
 * `<skillsDir>/.ignore`), project skill listing, legacy `.pi/skills` migration,
 * and remote skill library preview/import. Uses non-blocking async I/O so HTTP
 * route handlers never stall the event loop.
 */
export function createSkillRegistry(deps: SkillRegistryDeps) {
	const { paths, getLoadedSkills, getContentSource } = deps;
	const { skillsDir } = paths;
	const librarySkillContentCache = new Map<string, string>();
	let writeChain: Promise<void> = Promise.resolve();

	function registryPath(): string {
		return join(paths.configDir, "skills.json");
	}

	async function readRegistry(): Promise<SkillRegistryFile> {
		const registry = await readJsonAsync<Partial<SkillRegistryFile>>(registryPath(), {});
		return {
			disabled: Array.isArray(registry.disabled)
				? registry.disabled.filter((item): item is string => typeof item === "string")
				: [],
		};
	}

	async function writeDisabledSkillsIgnoreFile(disabled: Set<string>): Promise<void> {
		const lines = Array.from(disabled)
			.sort()
			.map((name) => `${name}/`);
		await writeTextAsync(join(skillsDir, ".ignore"), lines.length > 0 ? `${lines.join("\n")}\n` : "");
	}

	/**
	 * Toggle a skill's enabled flag under a cross-process file lock and sync
	 * `<skillsDir>/.ignore` atomically inside the same serialized queue.
	 */
	function setSkillEnabled(name: string, enabled: boolean): Promise<void> {
		const run = writeChain.then(async () => {
			await mkdir(paths.configDir, { recursive: true });
			const saved = await updateJsonLockedAsync<Partial<SkillRegistryFile>>(
				registryPath(),
				{},
				(disk) => {
					const disabled = new Set(
						Array.isArray(disk.disabled)
							? disk.disabled.filter((item): item is string => typeof item === "string")
							: [],
					);
					if (enabled) disabled.delete(name);
					else disabled.add(name);
					return { disabled: Array.from(disabled).sort() };
				},
			);
			const nextDisabled = new Set(
				Array.isArray(saved.disabled)
					? saved.disabled.filter((item): item is string => typeof item === "string")
					: [],
			);
			await writeDisabledSkillsIgnoreFile(nextDisabled);
		});
		writeChain = run.then(() => undefined, () => undefined);
		return run;
	}

	async function listProjectSkills(): Promise<ProjectSkillSummary[]> {
		await mkdir(skillsDir, { recursive: true });
		const disabled = new Set((await readRegistry()).disabled);
		const loaded = getLoadedSkills();
		const loadedByPath = new Map(loaded.skills.map((skill) => [resolve(skill.filePath), skill]));
		const diagnosticsByPath = new Map<string, string[]>();
		for (const diagnostic of loaded.diagnostics) {
			if (!diagnostic.path) continue;
			const diagnosticPath = resolve(diagnostic.path);
			const list = diagnosticsByPath.get(diagnosticPath) ?? [];
			list.push(diagnostic.message);
			diagnosticsByPath.set(diagnosticPath, list);
		}

		let entries: Dirent[];
		try {
			entries = await readdir(skillsDir, { withFileTypes: true });
		} catch {
			return [];
		}

		const items = await Promise.all(
			entries
				.filter((entry) => entry.isDirectory())
				.map(async (entry): Promise<ProjectSkillSummary> => {
					const name = entry.name;
					const filePath = join(skillsDir, name, "SKILL.md");
					const hasSkillFile = await pathExists(filePath);
					const content = hasSkillFile ? await readTextAsync(filePath) : "";
					const fileStat = await stat(hasSkillFile ? filePath : join(skillsDir, name));
					const loadedSkill = loadedByPath.get(resolve(filePath));
					const fields = extractFrontmatterFields(content);
					return {
						name,
						description: fields.description,
						category: fields.category || undefined,
						enabled: !disabled.has(name),
						loaded: Boolean(loadedSkill),
						filePath: relative(paths.workspaceDir, filePath),
						size: hasSkillFile ? fileStat.size : 0,
						updatedAt: fileStat.mtime.toISOString(),
						diagnostics: diagnosticsByPath.get(resolve(filePath)) ?? [],
					};
				}),
		);

		return items.sort((a, b) => a.name.localeCompare(b.name));
	}

	async function migrateLegacyPiSkills(): Promise<void> {
		const legacySkillsDir = join(paths.workspaceDir, ".pi", "skills");
		if (!(await pathExists(legacySkillsDir))) return;
		await mkdir(skillsDir, { recursive: true });
		const entries = await readdir(legacySkillsDir, { withFileTypes: true });
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			const legacySkillDir = join(legacySkillsDir, entry.name);
			const legacySkillFile = join(legacySkillDir, "SKILL.md");
			if (!(await pathExists(legacySkillFile))) continue;
			const content = await readTextAsync(legacySkillFile);
			const skill = ensureSkillDocument(content, entry.name);
			const targetDir = join(skillsDir, skill.name);
			if (!(await pathExists(targetDir))) {
				await mkdir(targetDir, { recursive: true });
				await cp(legacySkillDir, targetDir, { recursive: true });
				await writeTextAsync(join(targetDir, "SKILL.md"), skill.content);
			}
		}
	}

	async function getSkillLibraryContent(skillName: string): Promise<string> {
		const cached = librarySkillContentCache.get(skillName);
		if (cached !== undefined) {
			// Refresh LRU recency on hit.
			librarySkillContentCache.delete(skillName);
			librarySkillContentCache.set(skillName, cached);
			return cached;
		}
		const source = getContentSource();
		const tempRoot = join(tmpdir(), `inno-libskill-preview-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		const extractDir = join(tempRoot, "extract");
		await mkdir(extractDir, { recursive: true });
		try {
			await source.downloadItem("skills", skillName, extractDir);
			const content = await readFile(join(extractDir, "SKILL.md"), "utf-8");
			librarySkillContentCache.delete(skillName);
			while (librarySkillContentCache.size >= MAX_LIBRARY_SKILL_CONTENT_CACHE) {
				const oldest = librarySkillContentCache.keys().next().value;
				if (oldest === undefined) break;
				librarySkillContentCache.delete(oldest);
			}
			librarySkillContentCache.set(skillName, content);
			return content;
		} finally {
			await rm(tempRoot, { recursive: true, force: true });
		}
	}

	async function importSkillFromLibrary(skillName: string): Promise<{ name: string; filePath: string }> {
		const source = getContentSource();
		const tempRoot = join(tmpdir(), `inno-libskill-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		const extractDir = join(tempRoot, "extract");
		await mkdir(extractDir, { recursive: true });
		try {
			await source.downloadItem("skills", skillName, extractDir);
			const installed = await installSkillFromExtractedDir(extractDir, slugifySkillName(skillName), skillsDir);
			librarySkillContentCache.delete(skillName);
			try {
				const installedContent = await readFile(installed.filePath, "utf-8");
				const remoteSourceContent = installed.rawSkillContent || installedContent;
				const remoteFields = extractFrontmatterFields(remoteSourceContent);
				const meta: SkillSourceMeta = {
					source: "library",
					skillName,
					...(remoteFields.version ? { remoteVersion: remoteFields.version } : {}),
					remoteHash: computeSkillContentHash(remoteSourceContent),
					installedHash: computeSkillContentHash(installedContent),
					installedAt: new Date().toISOString(),
				};
				await writeJsonAsync(join(skillsDir, installed.name, SKILL_SOURCE_META_FILE), meta);
			} catch {
				// Best-effort source metadata; never fail skill installation.
			}
			return { name: installed.name, filePath: installed.filePath };
		} finally {
			await rm(tempRoot, { recursive: true, force: true });
		}
	}

	function invalidateLibraryContentCache(): void {
		librarySkillContentCache.clear();
	}

	return {
		listProjectSkills,
		setSkillEnabled,
		migrateLegacyPiSkills,
		getSkillLibraryContent,
		importSkillFromLibrary,
		invalidateLibraryContentCache,
	};
}
