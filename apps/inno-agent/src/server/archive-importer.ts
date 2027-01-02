import { execFile } from "node:child_process";
import { copyFile, cp, lstat, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { promisify } from "node:util";
import { logger } from "../logger.js";
import { parseSkillFrontmatter } from "../shared/skill-frontmatter.js";
import { readTextAsync, writeTextAsync } from "../storage/file-store.js";
import { slugifySkillName } from "../utils/file-helpers.js";
import { resolveContainedPathAsync } from "../utils/path-safety.js";
import type { WorkspaceMeta, WorkspaceRegistry } from "../workspace/workspace-registry.js";

const execFileAsync = promisify(execFile);
const ZIP_EXEC_TIMEOUT_MS = 60_000;
const ZIP_MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const MAX_ARCHIVE_FILES = 5_000;
const MAX_ARCHIVE_BYTES = 500 * 1024 * 1024;

// Keep Windows PowerShell scripts static and pass filesystem paths exclusively
// through env vars so PowerShell quoting rules (including Unicode curly quotes)
// can never interpret path data as script source.
const WINDOWS_LIST_ZIP_ENTRIES_SCRIPT = [
	"$ErrorActionPreference = 'Stop';",
	"Add-Type -AssemblyName System.IO.Compression.FileSystem;",
	"$zip = [System.IO.Compression.ZipFile]::OpenRead($env:INNO_ZIP_PATH);",
	"try {",
	"  $zip.Entries | ForEach-Object { $mode = ($_.ExternalAttributes -shr 16) -band 0xF000; ($mode, $_.Length, $_.FullName) -join [char]9 }",
	"} finally { $zip.Dispose() }",
].join(" ");

const WINDOWS_EXTRACT_ZIP_SCRIPT = [
	"$ErrorActionPreference = 'Stop';",
	"Add-Type -AssemblyName System.IO.Compression.FileSystem;",
	"[System.IO.Compression.ZipFile]::ExtractToDirectory($env:INNO_ZIP_PATH, $env:INNO_ZIP_DEST);",
].join(" ");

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

async function assertExtractedTreeSafeAsync(
	dir: string,
	totals: { files: number; bytes: number } = { files: 0, bytes: 0 },
): Promise<void> {
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		if (entry.name === "__MACOSX" || entry.name === ".DS_Store") continue;
		const fullPath = join(dir, entry.name);
		const info = await lstat(fullPath);
		// Reject symlinks in extracted archives so neither skills nor workspaces can
		// point outside their containment root or expose host files.
		if (info.isSymbolicLink()) {
			throw new Error(`Unsafe archive entry: symbolic links are not allowed (${entry.name})`);
		}
		if (info.isDirectory()) {
			await assertExtractedTreeSafeAsync(fullPath, totals);
		} else if (info.isFile()) {
			if (info.nlink > 1) {
				throw new Error(`Unsafe archive entry: hard links are not allowed (${entry.name})`);
			}
			totals.files += 1;
			totals.bytes += info.size;
			if (totals.files > MAX_ARCHIVE_FILES) {
				throw new Error(`Archive exceeds maximum file count (${MAX_ARCHIVE_FILES})`);
			}
			if (totals.bytes > MAX_ARCHIVE_BYTES) {
				throw new Error(`Archive exceeds maximum extracted size (${Math.round(MAX_ARCHIVE_BYTES / (1024 * 1024))} MB)`);
			}
		} else {
			throw new Error(`Unsafe archive entry: unsupported file type (${entry.name})`);
		}
	}
}

async function copyDirectoryContentsAsync(sourceDir: string, targetDir: string): Promise<void> {
	await mkdir(targetDir, { recursive: true });
	for (const entry of await readdir(sourceDir, { withFileTypes: true })) {
		if (entry.name === "__MACOSX" || entry.name === ".DS_Store") continue;
		const source = join(sourceDir, entry.name);
		const target = join(targetDir, entry.name);
		const info = await lstat(source);
		if (info.isSymbolicLink()) continue;
		if (info.isDirectory()) {
			await copyDirectoryContentsAsync(source, target);
		} else if (info.isFile()) {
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
	const execOptions = { encoding: "utf-8" as const, timeout: ZIP_EXEC_TIMEOUT_MS, maxBuffer: ZIP_MAX_BUFFER_BYTES, windowsHide: true };
	if (process.platform === "win32") {
		let stdout: string;
		try {
			({ stdout } = await execFileAsync(
				"powershell.exe",
				["-NoProfile", "-NonInteractive", "-Command", WINDOWS_LIST_ZIP_ENTRIES_SCRIPT],
				{
					...execOptions,
					env: {
						...process.env,
						INNO_ZIP_PATH: zipPath,
					},
				},
			));
		} catch (err) {
			const stderr = (err as { stderr?: string }).stderr;
			throw new Error((stderr || "").trim() || "Unable to inspect zip file");
		}
		let count = 0;
		let totalBytes = 0;
		for (const rawLine of stdout.split(/\r?\n/)) {
			if (!rawLine.trim()) continue;
			const [modeStr, sizeStr, ...nameParts] = rawLine.split("\t");
			const entry = nameParts.join("\t").trim();
			const mode = Number.parseInt(modeStr ?? "0", 10);
			const size = Number.parseInt(sizeStr ?? "0", 10) || 0;
			// POSIX S_IFLNK is 0o120000 = 0xA000 = 40960
			if (mode === 0xa000) {
				throw new Error(`Unsafe archive entry: symbolic links are not allowed (${entry})`);
			}
			if (!entry) continue;
			if (entry.startsWith("/") || entry.startsWith("\\") || /^[A-Za-z]:/.test(entry) || entry.includes("..")) {
				throw new Error(`Unsafe zip entry path: ${entry}`);
			}
			count += 1;
			totalBytes += Math.max(0, size);
			if (count > MAX_ARCHIVE_FILES) {
				throw new Error(`Archive exceeds maximum file count (${MAX_ARCHIVE_FILES})`);
			}
			if (totalBytes > MAX_ARCHIVE_BYTES) {
				throw new Error(`Archive exceeds maximum extracted size (${Math.round(MAX_ARCHIVE_BYTES / (1024 * 1024))} MB)`);
			}
		}
		return;
	}
	let nameListStdout: string;
	let detailStdout: string;
	try {
		[{ stdout: nameListStdout }, { stdout: detailStdout }] = await Promise.all([
			execFileAsync("/usr/bin/unzip", ["-Z1", zipPath], execOptions),
			execFileAsync("/usr/bin/unzip", ["-Z", zipPath], execOptions),
		]);
	} catch (err) {
		const stderr = (err as { stderr?: string }).stderr;
		throw new Error((stderr || "").trim() || "Unable to inspect zip file");
	}
	let entryCount = 0;
	for (const rawLine of nameListStdout.split("\n")) {
		const entry = rawLine.trim();
		if (!entry) continue;
		if (entry.startsWith("/") || /^[A-Za-z]:/.test(entry) || entry.includes("..") || entry.includes("\\")) {
			throw new Error(`Unsafe zip entry path: ${entry}`);
		}
		entryCount += 1;
		if (entryCount > MAX_ARCHIVE_FILES) {
			throw new Error(`Archive exceeds maximum file count (${MAX_ARCHIVE_FILES})`);
		}
	}
	let cumulativeBytes = 0;
	for (const line of detailStdout.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		if (/^[lcbps][-dl?rwxstST]{9}\s/.test(trimmed)) {
			throw new Error("Unsafe archive entry: symbolic links and special files are not allowed");
		}
		// Standard `unzip -Z` entry line: `<perms> <ver> <os> <uncompressed_bytes> ...`
		const entrySizeMatch = /^[-d][-dl?rwxstST]{9}\s+\S+\s+\S+\s+(\d+)\s+/.exec(trimmed);
		if (entrySizeMatch) {
			cumulativeBytes += Number.parseInt(entrySizeMatch[1], 10);
			if (cumulativeBytes > MAX_ARCHIVE_BYTES) {
				throw new Error(`Archive exceeds maximum extracted size (${Math.round(MAX_ARCHIVE_BYTES / (1024 * 1024))} MB)`);
			}
		}
		const summary = /^(\d+)\s+files?,\s+(\d+)\s+bytes uncompressed/i.exec(trimmed);
		if (summary) {
			const files = Number.parseInt(summary[1], 10);
			const bytes = Number.parseInt(summary[2], 10);
			if (files > MAX_ARCHIVE_FILES) {
				throw new Error(`Archive exceeds maximum file count (${MAX_ARCHIVE_FILES})`);
			}
			if (bytes > MAX_ARCHIVE_BYTES) {
				throw new Error(`Archive exceeds maximum extracted size (${Math.round(MAX_ARCHIVE_BYTES / (1024 * 1024))} MB)`);
			}
		}
	}
}

async function extractZipAsync(zipPath: string, extractDir: string, errorMessage: string): Promise<void> {
	const execOptions = { encoding: "utf-8" as const, timeout: ZIP_EXEC_TIMEOUT_MS, maxBuffer: ZIP_MAX_BUFFER_BYTES, windowsHide: true };
	if (process.platform === "win32") {
		try {
			await execFileAsync(
				"powershell.exe",
				["-NoProfile", "-NonInteractive", "-Command", WINDOWS_EXTRACT_ZIP_SCRIPT],
				{
					...execOptions,
					env: {
						...process.env,
						INNO_ZIP_PATH: zipPath,
						INNO_ZIP_DEST: extractDir,
					},
				},
			);
		} catch (err) {
			const stderr = (err as { stderr?: string }).stderr;
			throw new Error((stderr || "").trim() || errorMessage);
		}
		return;
	}
	try {
		await execFileAsync("/usr/bin/unzip", ["-qq", "-o", zipPath, "-d", extractDir], execOptions);
	} catch (err) {
		const stderr = (err as { stderr?: string }).stderr;
		throw new Error((stderr || "").trim() || errorMessage);
	}
}

export async function installSkillFromExtractedDir(
	extractDir: string,
	fallbackName: string,
	targetRoot: string,
): Promise<{ name: string; filePath: string; rawSkillContent: string }> {
	await assertExtractedTreeSafeAsync(extractDir);
	const skillFile = await findSkillFileAsync(extractDir);
	if (!skillFile) {
		throw new Error("Skill package must contain a SKILL.md file");
	}
	const skillRoot = dirname(skillFile);
	const rawSkillContent = await readTextAsync(skillFile);
	const skill = ensureSkillDocument(rawSkillContent, fallbackName);
	const targetDir = await resolveContainedPathAsync(targetRoot, skill.name);
	if (!targetDir) {
		throw new Error(`Unsafe skill target name: ${skill.name}`);
	}
	await rm(targetDir, { recursive: true, force: true });
	await copyDirectoryContentsAsync(skillRoot, targetDir);
	const targetFile = join(targetDir, "SKILL.md");
	await writeTextAsync(targetFile, skill.content);
	return { name: skill.name, filePath: targetFile, rawSkillContent };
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
	const skillDir = await resolveContainedPathAsync(targetRoot, skill.name);
	if (!skillDir) {
		throw new Error(`Unsafe skill target name: ${skill.name}`);
	}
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
		const info = await lstat(source);
		if (info.isSymbolicLink()) continue;
		if (info.isDirectory()) {
			await copyWorkspaceImportContentsAsync(source, target);
		} else if (info.isFile()) {
			await copyFile(source, target);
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
		await assertExtractedTreeSafeAsync(extractDir);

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
		const ws = await workspaceRegistry.createWorkspaceAsync({ name: wsName });
		try {
			const destDir = await workspaceRegistry.resolveWorkspaceDirAsync(ws);
			if (!destDir) {
				throw new Error(`Failed to resolve workspace dir for ${ws.id}`);
			}
			await copyWorkspaceImportContentsAsync(contentRoot, destDir);
		} catch (err) {
			// Roll back the newly registered workspace if file copy fails so no orphan entry remains.
			await workspaceRegistry.deleteWorkspaceAsync(ws.id, { removeFiles: true });
			throw err;
		}
		logger.info({ workspaceId: ws.id, fileName }, "imported workspace from zip archive");
		return ws;
	} finally {
		await rm(tempRoot, { recursive: true, force: true });
	}
}
