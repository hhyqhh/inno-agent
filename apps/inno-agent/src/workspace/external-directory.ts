import { randomBytes, timingSafeEqual } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { copyFile, lstat, mkdir, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";

export interface ExternalDirectoryForbiddenRoots {
	dataDir: string;
	workspaceDir: string;
	configDir?: string;
	managedWorkspaceDirs?: string[];
}

export type ExternalDirectoryValidationResult =
	| { ok: true; realPath: string }
	| { ok: false; reason: string };

export interface WorkspaceMigrationResult {
	copied: number;
	skippedConflicts: string[];
	failed: number;
}

const POSIX_FORBIDDEN_EXACT_OR_SUBTREE = [
	"/System",
	"/Library",
	"/Applications",
	"/usr",
	"/etc",
	"/private/etc",
	"/bin",
	"/sbin",
	"/proc",
	"/sys",
	"/dev",
	"/root",
];

const POSIX_FORBIDDEN_EXACT_ONLY = [
	"/var",
	"/private/var",
	"/private",
	"/Users",
	"/home",
];

const WINDOWS_FORBIDDEN_PREFIXES = [
	"c:\\windows",
	"c:\\program files",
	"c:\\program files (x86)",
	"c:\\programdata",
];

const HOME_SENSITIVE_SUBDIRS = [
	".ssh",
	".gnupg",
	".aws",
	".kube",
	".config",
	".inno-agent",
];

function normalizeForCompare(p: string): string {
	const resolved = resolve(p);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isSameOrInside(candidate: string, root: string): boolean {
	const c = normalizeForCompare(candidate);
	const r = normalizeForCompare(root);
	if (c === r) return true;
	const rel = relative(r, c);
	// Guard against sibling/child names starting with ".." (e.g. "..foo"):
	// only reject actual parent traversal (".." or "../..."), not "..foo".
	return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function resolveRealOrFallback(p: string): Promise<string> {
	try {
		return await realpath(p);
	} catch {
		return resolve(p);
	}
}

/**
 * Validate a candidate local directory before binding it as an external
 * workspace root. Blocks filesystem roots, user home, OS directories,
 * sensitive dot-directories, and Inno Agent's own runtime/data roots.
 */
export async function validateExternalWorkspaceDirAsync(
	candidatePath: string,
	forbiddenRoots: ExternalDirectoryForbiddenRoots,
): Promise<ExternalDirectoryValidationResult> {
	if (typeof candidatePath !== "string" || !candidatePath.trim()) {
		return { ok: false, reason: "请选择一个有效的本地文件夹" };
	}
	const trimmed = candidatePath.trim();
	if (!isAbsolute(trimmed)) {
		return { ok: false, reason: "工作区目录必须是绝对路径" };
	}

	let realDir: string;
	try {
		realDir = await realpath(trimmed);
		const info = await stat(realDir);
		if (!info.isDirectory()) {
			return { ok: false, reason: "所选路径不是文件夹" };
		}
	} catch {
		return { ok: false, reason: "所选文件夹不存在或无法访问" };
	}

	// Block filesystem root (e.g. `/` or `C:\`).
	if (parse(realDir).root === realDir) {
		return { ok: false, reason: "不允许将系统根目录绑定为工作区" };
	}

	const realHome = await resolveRealOrFallback(homedir());
	if (normalizeForCompare(realDir) === normalizeForCompare(realHome)) {
		return { ok: false, reason: "不允许将用户主目录直接绑定为工作区，请选择具体子文件夹" };
	}

	for (const sub of HOME_SENSITIVE_SUBDIRS) {
		const sensitiveRoot = join(realHome, sub);
		if (isSameOrInside(realDir, sensitiveRoot)) {
			return { ok: false, reason: `不允许将系统或敏感配置目录（~/${sub}）绑定为工作区` };
		}
	}

	if (process.platform === "win32") {
		const lower = normalizeForCompare(realDir);
		for (const prefix of WINDOWS_FORBIDDEN_PREFIXES) {
			if (lower === prefix || lower.startsWith(`${prefix}\\`)) {
				return { ok: false, reason: "不允许将系统程序目录绑定为工作区" };
			}
		}
	} else {
		for (const exact of POSIX_FORBIDDEN_EXACT_ONLY) {
			if (normalizeForCompare(realDir) === normalizeForCompare(exact)) {
				return { ok: false, reason: "不允许将系统顶层目录绑定为工作区，请选择具体项目文件夹" };
			}
		}
		for (const forbidden of POSIX_FORBIDDEN_EXACT_OR_SUBTREE) {
			if (isSameOrInside(realDir, forbidden)) {
				return { ok: false, reason: "不允许将系统目录绑定为工作区" };
			}
		}
	}

	const realDataDir = await resolveRealOrFallback(forbiddenRoots.dataDir);
	if (isSameOrInside(realDir, realDataDir) || isSameOrInside(realDataDir, realDir)) {
		return { ok: false, reason: "不允许绑定 Inno Agent 数据目录或其上级目录" };
	}

	if (forbiddenRoots.configDir) {
		const realConfigDir = await resolveRealOrFallback(forbiddenRoots.configDir);
		if (isSameOrInside(realDir, realConfigDir) || isSameOrInside(realConfigDir, realDir)) {
			return { ok: false, reason: "不允许绑定 Inno Agent 配置目录" };
		}
	}

	const realWorkspaceDir = await resolveRealOrFallback(forbiddenRoots.workspaceDir);
	if (normalizeForCompare(realDir) === normalizeForCompare(realWorkspaceDir)) {
		return { ok: false, reason: "不允许直接绑定托管工作区根目录，请选择具体子文件夹" };
	}

	if (forbiddenRoots.managedWorkspaceDirs) {
		for (const managed of forbiddenRoots.managedWorkspaceDirs) {
			const realManaged = await resolveRealOrFallback(managed);
			// Block both the managed workspace root and any subdirectory inside it
			// to prevent recursive migration copies and accidental deletion cascades.
			if (isSameOrInside(realDir, realManaged)) {
				return { ok: false, reason: "所选文件夹已是应用托管工作区目录或其子目录" };
			}
		}
	}

	return { ok: true, realPath: realDir };
}

/**
 * Verify the main-process-only secret header sent by Electron when authorizing
 * a directory selected through the native folder picker.
 */
export function verifyDesktopGrantSecret(headerValue: string | string[] | undefined, expectedSecret: string | undefined): boolean {
	if (!expectedSecret || typeof headerValue !== "string" || !headerValue) return false;
	const a = Buffer.from(headerValue, "utf8");
	const b = Buffer.from(expectedSecret, "utf8");
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}

const DEFAULT_GRANT_TTL_MS = 15 * 60_000;
const MAX_ACTIVE_GRANTS = 64;

/**
 * In-memory single-use directory authorization store. Ensures external paths
 * bound via HTTP routes originated from the trusted Electron native dialog.
 */
export class DesktopDirectoryGrantStore {
	private readonly grants = new Map<string, { realPath: string; expiresAt: number }>();

	constructor(private readonly ttlMs = DEFAULT_GRANT_TTL_MS) {}

	private prune(now = Date.now()): void {
		for (const [token, entry] of this.grants) {
			if (entry.expiresAt <= now) this.grants.delete(token);
		}
	}

	issueGrant(realPath: string): string {
		const now = Date.now();
		this.prune(now);
		while (this.grants.size >= MAX_ACTIVE_GRANTS) {
			const oldestKey = this.grants.keys().next().value;
			if (oldestKey === undefined) break;
			this.grants.delete(oldestKey);
		}
		const token = randomBytes(32).toString("hex");
		this.grants.set(token, { realPath: normalizeForCompare(realPath), expiresAt: now + this.ttlMs });
		return token;
	}

	hasValidGrant(token: string | undefined, expectedRealPath: string): boolean {
		if (typeof token !== "string" || !token) return false;
		const now = Date.now();
		this.prune(now);
		const entry = this.grants.get(token);
		if (!entry) return false;
		return entry.realPath === normalizeForCompare(expectedRealPath);
	}

	consumeGrant(token: string | undefined, expectedRealPath: string): boolean {
		if (typeof token !== "string" || !token) return false;
		const now = Date.now();
		this.prune(now);
		const entry = this.grants.get(token);
		if (!entry) return false;
		if (entry.realPath !== normalizeForCompare(expectedRealPath)) return false;
		this.grants.delete(token);
		return true;
	}
}

export const desktopDirectoryGrantStore = new DesktopDirectoryGrantStore();

function isIgnoredMigrationEntry(name: string): boolean {
	return name === ".DS_Store" || name === "Thumbs.db";
}

export async function hasUserVisibleFilesAsync(dir: string): Promise<boolean> {
	try {
		const entries = await readdir(dir, { withFileTypes: true });
		return entries.some((entry) => !isIgnoredMigrationEntry(entry.name));
	} catch {
		return false;
	}
}

/**
 * Non-blocking recursive copy from a managed workspace directory into a newly
 * bound external directory. Existing files at the destination are never
 * overwritten; conflicts are skipped and reported back to the caller.
 */
export async function copyManagedWorkspaceFilesAsync(
	sourceDir: string,
	targetDir: string,
): Promise<WorkspaceMigrationResult> {
	const result: WorkspaceMigrationResult = { copied: 0, skippedConflicts: [], failed: 0 };
	// Refuse copying when destination is the source itself or nested inside it
	// to prevent infinite recursive duplication.
	const realSource = await resolveRealOrFallback(sourceDir);
	const realTarget = await resolveRealOrFallback(targetDir);
	if (isSameOrInside(realTarget, realSource)) {
		return result;
	}

	async function walk(currentSource: string, currentTarget: string, relPrefix: string): Promise<void> {
		let entries;
		try {
			entries = await readdir(currentSource, { withFileTypes: true });
		} catch {
			result.failed += 1;
			return;
		}
		for (const entry of entries) {
			if (isIgnoredMigrationEntry(entry.name)) continue;
			const srcPath = join(currentSource, entry.name);
			const dstPath = join(currentTarget, entry.name);
			const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
			let srcInfo;
			try {
				srcInfo = await lstat(srcPath);
			} catch {
				result.failed += 1;
				continue;
			}
			// Skip symlinks to avoid leaking files outside the managed workspace.
			if (srcInfo.isSymbolicLink()) continue;
			if (srcInfo.isDirectory()) {
				try {
					const dstInfo = await lstat(dstPath).catch(() => null);
					if (dstInfo && !dstInfo.isDirectory()) {
						result.skippedConflicts.push(relPath);
						continue;
					}
					if (!dstInfo) {
						await mkdir(dstPath, { recursive: true });
					}
					await walk(srcPath, dstPath, relPath);
				} catch {
					result.failed += 1;
				}
			} else if (srcInfo.isFile()) {
				const dstExists = await lstat(dstPath).then(() => true, () => false);
				if (dstExists) {
					result.skippedConflicts.push(relPath);
					continue;
				}
				try {
					await mkdir(currentTarget, { recursive: true });
					// Use COPYFILE_EXCL to prevent TOCTOU overwrites if destination appears concurrently.
					await copyFile(srcPath, dstPath, fsConstants.COPYFILE_EXCL);
					result.copied += 1;
				} catch (err) {
					if ((err as NodeJS.ErrnoException)?.code === "EEXIST") {
						result.skippedConflicts.push(relPath);
					} else {
						result.failed += 1;
					}
				}
			}
		}
	}

	await walk(sourceDir, targetDir, "");
	return result;
}
