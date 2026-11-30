import { execFile } from "node:child_process";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { promisify } from "node:util";
import { logger } from "../logger.js";
import { parseSkillFrontmatter } from "../shared/skill-frontmatter.js";
import { readTextAsync, writeTextAsync } from "../storage/file-store.js";
import { slugifySkillName } from "../utils/file-helpers.js";
import type { WorkspaceMeta, WorkspaceRegistry } from "../workspace/workspace-registry.js";

const execFileAsync = promisify(execFile);

/**
 * Async skill-package and workspace-archive importers extracted from server.ts.
 * Uses non-blocking `fs/promises` + promisified `execFile` so large archives
 * never stall the HTTP event loop.
 */

export function ensureSkillDocument(content: string, fallbackName: string): { name: string; content: string } {
	const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	const frontmatter = parseSkillFrontmatter(normalized);
	const name = slugifySkillName(typeof frontmatter.name === "string" ? frontmatter.name : fallbackName);
	const description = typeof frontmatter.description === "string" && frontmatter.description.trim()
		? frontmatter.description.trim()
		: `Project skill uploaded for ${name}. Use when the user's task matches this skill package.`;

	if (normalized.startsWith("---\n")) {
		return { name, content: normalized };
	}

	return {
		name,
		content: `---\nname: ${name}\ndescription: ${description}\n---\n\n${normalized.trim()}\n`,
	};
}

async function copyDirectoryContentsAsync(sourceDir: string, targetDir: string): Promise<void> {
	await mkdir(targetDir, { recursive: true });
	for (const entry of await readdir(sourceDir, { withFileTypes: true })) {
		if (entry.name === "__MACOSX" || entry.name === ".DS_Store") continue;
		const source = join(sourceDir, entry.name);
		const target = join(targetDir, entry.name);
		if (entry.isDirectory()) {
			await cp(source, target, { recursive: true });
		} else if (entry.isFile()) {
			await cp(source, target);
		}
	}
}

async function findSkillFileAsync(dir: string): Promise<string | null> {
	const entries = await readdir(dir, { withFileTypes: true });
	for (const entry of entries) {
		if (entry.name === "__MACOSX") continue;
		const fullPath = join(dir, entry.name);
		if (entry.isFile() && entry.name === "SKILL.md") return fullPath;
	}
	for (const entry of entries) {
		if (entry.name.startsWith(".") || entry.name === "__MACOSX") continue;
		const fullPath = join(dir, entry.name);
		if (!entry.isDirectory()) continue;
		const nested = await findSkillFileAsync(fullPath);
		if (nested) return nested;
	}
	return null;
}

async function validateZipEntriesAsync(zipPath: string): Promise<void> {
	if (process.platform === "win32") {
		const ps = `Add-Type -AssemblyName System.IO.Compression.FileSystem; ` +
			`$zip = [System.IO.Compression.ZipFile]::OpenRead('${zipPath.replace(/'/g, "''")}'); ` +
			`try { $zip.Entries | ForEach-Object { $_.FullName } } finally { $zip.Dispose() }`;
		let stdout: string;
		try {
			({ stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-Command", ps], { encoding: "utf-8" }));
		} catch (err) {
			const stderr = (err as { stderr?: string }).stderr;
			throw new Error((stderr || "").trim() || "Unable to inspect zip file");
		}
		for (const rawLine of stdout.split(/\r?\n/)) {
			const entry = rawLine.trim();
			if (!entry) continue;
			if (entry.startsWith("/") || entry.startsWith("\\") || entry.includes("..")) {
				throw new Error(`Unsafe zip entry path: ${entry}`);
			}
		}
		return;
	}
	let stdout: string;
	try {
		({ stdout } = await execFileAsync("/usr/bin/unzip", ["-Z1", zipPath], { encoding: "utf-8" }));
	} catch (err) {
		const stderr = (err as { stderr?: string }).stderr;
		throw new Error((stderr || "").trim() || "Unable to inspect zip file");
	}
	for (const rawLine of stdout.split("\n")) {
		const entry = rawLine.trim();
		if (!entry) continue;
		if (entry.startsWith("/") || entry.includes("..") || entry.includes("\\")) {
			throw new Error(`Unsafe zip entry path: ${entry}`);
		}
	}
}

async function extractZipAsync(zipPath: string, extractDir: string, errorMessage: string): Promise<void> {
	if (process.platform === "win32") {
		const ps = `Add-Type -AssemblyName System.IO.Compression.FileSystem; ` +
			`[System.IO.Compression.ZipFile]::ExtractToDirectory(` +
			`'${zipPath.replace(/'/g, "''")}', '${extractDir.replace(/'/g, "''")}')`;
		try {
			await execFileAsync("powershell.exe", ["-NoProfile", "-Command", ps], { encoding: "utf-8" });
		} catch (err) {
			const stderr = (err as { stderr?: string }).stderr;
			throw new Error((stderr || "").trim() || errorMessage);
		}
		return;
	}
	try {
		await execFileAsync("/usr/bin/unzip", ["-qq", "-o", zipPath, "-d", extractDir], { encoding: "utf-8" });
	} catch (err) {
		const stderr = (err as { stderr?: string }).stderr;
		throw new Error((stderr || "").trim() || errorMessage);
	}
}

export async function installSkillFromExtractedDir(
	extractDir: string,
	fallbackName: string,
	targetRoot: string,
): Promise<{ name: string; filePath: string }> {
	const skillFile = await findSkillFileAsync(extractDir);
	if (!skillFile) {
		throw new Error("Skill package must contain a SKILL.md file");
	}
	const skillRoot = dirname(skillFile);
	const skill = ensureSkillDocument(await readTextAsync(skillFile), fallbackName);
	const targetDir = join(targetRoot, skill.name);
	await rm(targetDir, { recursive: true, force: true });
	await copyDirectoryContentsAsync(skillRoot, targetDir);
	const targetFile = join(targetDir, "SKILL.md");
	await writeTextAsync(targetFile, skill.content);
	return { name: skill.name, filePath: targetFile };
}

export async function installSkillZip(
	fileName: string,
	data: Buffer,
	targetRoot: string,
): Promise<{ name: string; filePath: string }> {
	const fallbackName = slugifySkillName(basename(fileName, extname(fileName)));
	const tempRoot = join(tmpdir(), `inno-skill-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	const zipPath = join(tempRoot, `${fallbackName}.zip`);
	const extractDir = join(tempRoot, "extract");
	await mkdir(extractDir, { recursive: true });
	await writeFile(zipPath, data);

	try {
		await validateZipEntriesAsync(zipPath);
		await extractZipAsync(zipPath, extractDir, "Unable to unzip skill package");
		return await installSkillFromExtractedDir(extractDir, fallbackName, targetRoot);
	} finally {
		await rm(tempRoot, { recursive: true, force: true });
	}
}

export async function installSkillMarkdown(
	fileName: string,
	data: Buffer,
	targetRoot: string,
): Promise<{ name: string; filePath: string }> {
	const skill = ensureSkillDocument(data.toString("utf-8"), basename(fileName, extname(fileName)));
	const skillDir = join(targetRoot, skill.name);
	await rm(skillDir, { recursive: true, force: true });
	await mkdir(skillDir, { recursive: true });
	const targetFile = join(skillDir, "SKILL.md");
	await writeTextAsync(targetFile, skill.content);
	return { name: skill.name, filePath: targetFile };
}

/** Entries that are archive noise, not workspace content. */
function isImportNoise(name: string): boolean {
	return name === "__MACOSX" || name === ".DS_Store" || name.startsWith("._");
}

async function findWorkspaceContentRootAsync(extractDir: string): Promise<string | null> {
	const entries = (await readdir(extractDir, { withFileTypes: true }))
		.filter((entry) => !isImportNoise(entry.name));
	if (entries.length === 0) return null;
	if (entries.length === 1 && entries[0].isDirectory()) {
		const nested = join(extractDir, entries[0].name);
		const inner = (await readdir(nested, { withFileTypes: true }))
			.filter((entry) => !isImportNoise(entry.name));
		return inner.length > 0 ? nested : null;
	}
	return extractDir;
}

/**
 * Recursively copy imported content into the new workspace directory.
 * Reads/writes file-by-file for robustness against asar-unpacked paths in
 * Electron packaged builds. `preset.json` is hub metadata, not content.
 */
async function copyWorkspaceImportContentsAsync(sourceDir: string, targetDir: string): Promise<void> {
	await mkdir(targetDir, { recursive: true });
	for (const entry of await readdir(sourceDir, { withFileTypes: true })) {
		if (isImportNoise(entry.name) || entry.name === "preset.json") continue;
		const source = join(sourceDir, entry.name);
		const target = join(targetDir, entry.name);
		if (entry.isDirectory()) {
			await copyWorkspaceImportContentsAsync(source, target);
		} else if (entry.isFile()) {
			await writeFile(target, await readFile(source));
		}
	}
}

export async function importWorkspaceZip(
	workspaceRegistry: WorkspaceRegistry,
	fileName: string,
	data: Buffer,
	name?: string,
): Promise<WorkspaceMeta> {
	const fallbackName = basename(fileName, extname(fileName)).trim() || "导入的工作区";
	const tempRoot = join(tmpdir(), `inno-ws-import-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	const zipPath = join(tempRoot, "workspace.zip");
	const extractDir = join(tempRoot, "extract");
	await mkdir(extractDir, { recursive: true });
	await writeFile(zipPath, data);

	try {
		await validateZipEntriesAsync(zipPath);
		await extractZipAsync(zipPath, extractDir, "Unable to unzip workspace archive");

		const contentRoot = await findWorkspaceContentRootAsync(extractDir);
		if (!contentRoot) {
			throw new Error("The archive does not contain any importable files");
		}

		let presetName = "";
		const presetJsonPath = join(contentRoot, "preset.json");
		try {
			const info = await stat(presetJsonPath);
			if (info.isFile()) {
				const meta = JSON.parse(await readFile(presetJsonPath, "utf-8")) as { name?: unknown };
				if (typeof meta.name === "string") presetName = meta.name.trim();
			}
		} catch {
			// Missing or malformed preset.json is ignored — it is optional metadata.
		}

		const wsName = name?.trim()
			|| presetName
			|| (contentRoot !== extractDir ? basename(contentRoot).trim() : "")
			|| fallbackName;
		const ws = workspaceRegistry.createWorkspace({ name: wsName });
		const destDir = workspaceRegistry.resolveWorkspaceDir(ws.id);
		if (!destDir) {
			throw new Error(`Failed to resolve workspace dir for ${ws.id}`);
		}
		await copyWorkspaceImportContentsAsync(contentRoot, destDir);
		logger.info({ workspaceId: ws.id, fileName }, "imported workspace from zip archive");
		return ws;
	} finally {
		await rm(tempRoot, { recursive: true, force: true });
	}
}
