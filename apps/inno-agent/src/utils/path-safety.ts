/**
 * Symlink-aware path containment checks, shared by the HTTP file endpoints
 * (server/file-helpers.ts) and the agent-side workspace path guard
 * (agent/workspace-path-guard.ts).
 *
 * A purely lexical `resolve` + `relative` check is not enough for paths that
 * may contain symlinks: a symlink planted inside an allowed root (e.g. by the
 * agent's bash tool inside a workspace) lets a request escape to any file on
 * the host. The checks here resolve the closest *existing* ancestor through
 * `realpathSync` and project the non-existent suffix from there, so symlink
 * escapes are caught for both reads and writes.
 *
 * "Existing" is determined with `lstatSync`, not `existsSync`: `existsSync`
 * follows links, so a *dangling* symlink (target missing) would look like a
 * non-existent suffix and skip the realpath check — and a subsequent write
 * would follow the link and create the file outside the root. With lstat the
 * symlink itself counts as existing, and `realpathSync` on a dangling link
 * throws, which fails closed.
 */

import { constants, lstatSync, realpathSync } from "node:fs";
import { lstat, mkdir, open, realpath, stat, type FileHandle } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export function isWithin(root: string, target: string): boolean {
	const rel = relative(root, target);
	return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

/**
 * Closest ancestor of `target` that exists, where a symlink itself counts as
 * existing even when its target does not (see module header). Returns null
 * when nothing exists or a component cannot be inspected.
 */
export function findExistingAncestor(target: string): string | null {
	let current = target;
	for (;;) {
		try {
			lstatSync(current);
			return current;
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			// Only "not there" keeps the walk going; anything else (EACCES,
			// ELOOP, ...) fails closed instead of skipping past a component
			// we cannot inspect.
			if (code !== "ENOENT" && code !== "ENOTDIR") return null;
			const parent = dirname(current);
			if (parent === current) return null;
			current = parent;
		}
	}
}

/**
 * Canonicalize a containment root. The root itself may contain symlink
 * components (e.g. macOS /tmp → /private/tmp); children's realpaths never
 * match a non-canonical root, which would silently reject every legitimate
 * path. Falls back to the lexical path when the root does not exist yet.
 */
export function canonicalContainmentRoot(dir: string): string {
	try {
		return realpathSync(dir);
	} catch {
		return dir;
	}
}

/**
 * Canonicalize a path that may not exist yet: realpath the closest existing
 * ancestor and project the missing suffix from there. Unlike a bare
 * realpath-or-lexical fallback, this stays correct when the path is missing
 * but an ancestor contains a symlink (macOS /var → /private/var, symlinked
 * $HOME) — the mixed lexical/canonical comparison would otherwise reject
 * every legitimate path under the not-yet-created directory.
 */
function canonicalizePossiblyMissing(target: string): string | null {
	const ancestor = findExistingAncestor(target);
	if (!ancestor) return null;
	try {
		return resolve(realpathSync(ancestor), relative(ancestor, target));
	} catch {
		return null;
	}
}

/**
 * Resolve `userPath` against `baseDir` and verify that the canonical
 * (symlink-resolved) target stays inside the canonical base. Returns the
 * lexically resolved path (not the canonical one — callers keep their
 * existing path semantics) or null when the path escapes.
 */
export function resolveContainedPath(baseDir: string, userPath: string): string | null {
	try {
		const resolvedBase = resolve(baseDir);
		const resolvedPath = resolve(resolvedBase, userPath);
		// Fast lexical reject for relative paths before touching the filesystem.
		// Absolute paths may differ lexically from `baseDir` when a root ancestor
		// is a symlink (e.g. macOS `/tmp` -> `/private/tmp`), so verify after canonicalization.
		if (!isAbsolute(userPath) && !isWithin(resolvedBase, resolvedPath)) return null;

		// The base may not exist yet (e.g. the L2 dir before the first wiki
		// page is written); canonicalize it through its own existing ancestor
		// so a symlinked ancestor cannot make every legitimate path mismatch.
		const canonicalBase = canonicalizePossiblyMissing(resolvedBase);
		if (!canonicalBase) return null;
		const canonicalTarget = canonicalizePossiblyMissing(resolvedPath);
		if (!canonicalTarget) return null;
		if (!isWithin(canonicalBase, canonicalTarget)) return null;

		return resolvedPath;
	} catch {
		return null;
	}
}

/** Async counterpart for request-time reads; dangling links still fail closed. */
export async function resolveContainedPathAsync(baseDir: string, userPath: string): Promise<string | null> {
	const canonicalize = async (target: string): Promise<string | null> => {
		let ancestor = target;
		for (;;) {
			try {
				await lstat(ancestor);
			} catch (err) {
				const code = (err as NodeJS.ErrnoException).code;
				if (code !== "ENOENT" && code !== "ENOTDIR") return null;
				const parent = dirname(ancestor);
				if (parent === ancestor) return null;
				ancestor = parent;
				continue;
			}
			// lstat succeeded, so realpath failure (including a dangling link) fails closed.
			try { return resolve(await realpath(ancestor), relative(ancestor, target)); } catch { return null; }
		}
	};
	const base = resolve(baseDir);
	const target = resolve(base, userPath);
	if (!isAbsolute(userPath) && !isWithin(base, target)) return null;
	const [canonicalBase, canonicalTarget] = await Promise.all([canonicalize(base), canonicalize(target)]);
	return canonicalBase && canonicalTarget && isWithin(canonicalBase, canonicalTarget) ? target : null;
}

/**
 * Resolve a readable file against an ordered allowlist of root directories.
 * Relative paths only resolve against the primary root (`allowedDirs[0]`);
 * absolute paths must fall inside one of the canonicalized allowed roots.
 */
export async function resolveAllowedReadPathAsync(
	filePath: string,
	allowedDirs: readonly string[],
): Promise<string | null> {
	const trimmed = filePath.trim();
	if (!trimmed || trimmed.includes("\0")) return null;
	const roots = [...new Set(allowedDirs.filter((d) => typeof d === "string" && d.trim()))];
	if (roots.length === 0) return null;
	if (!isAbsolute(trimmed)) {
		return resolveContainedPathAsync(roots[0], trimmed);
	}
	for (const root of roots) {
		const resolved = await resolveContainedPathAsync(root, trimmed);
		if (resolved) return resolved;
	}
	return null;
}

export class ContainedFileEscapeError extends Error {
	readonly code = "EPERM";
	constructor(message = "Path escapes the allowed root directory") {
		super(message);
		this.name = "ContainedFileEscapeError";
	}
}

export type ContainedFileOpenMode = "read" | "write" | "create" | "readwrite";

export interface OpenContainedFileOptions {
	/** Create missing intermediate directories inside `baseDir` (only for `"write"` / `"create"`). */
	createParents?: boolean;
	signal?: AbortSignal;
}

export interface OpenedContainedFile {
	handle: FileHandle;
	/** Lexically resolved path inside `baseDir` (same semantics as `resolveContainedPathAsync`). */
	resolvedPath: string;
	/** Canonical symlink-resolved path verified after `open()`. */
	realPath: string;
}

/**
 * Open a file inside `baseDir` with TOCTOU protection against symlink swaps:
 * 1. Canonical containment pre-check via `resolveContainedPathAsync`.
 * 2. Resolve the target's canonical path (`realpath`) so legitimate in-root
 *    symlinks resolve cleanly while outside escapes fail closed.
 * 3. Open the resolved path with `O_NOFOLLOW` (and without `O_TRUNC`, so an
 *    unverified target is never truncated).
 * 4. Post-open verification comparing `handle.stat()` against a fresh
 *    `realpath` + `stat` (`ino`/`dev` match and still inside canonical `baseDir`),
 *    catching swapped parent directories during check/use races.
 */
export async function openContainedFileAsync(
	baseDir: string,
	userPath: string,
	mode: ContainedFileOpenMode,
	options: OpenContainedFileOptions = {},
): Promise<OpenedContainedFile> {
	options.signal?.throwIfAborted();
	const contained = await resolveContainedPathAsync(baseDir, userPath);
	if (!contained) {
		throw new ContainedFileEscapeError();
	}

	const resolvedBase = resolve(baseDir);
	let canonicalBase: string;
	try {
		canonicalBase = await realpath(resolvedBase);
	} catch {
		if (mode === "read" || mode === "readwrite" || !options.createParents) {
			throw new ContainedFileEscapeError("Allowed root directory does not exist");
		}
		await mkdir(resolvedBase, { recursive: true });
		canonicalBase = await realpath(resolvedBase);
	}

	const canCreate = mode === "write" || mode === "create";
	let real: string;
	try {
		real = await realpath(contained);
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (!canCreate || code !== "ENOENT") throw err;
		const parentDir = dirname(contained);
		if (options.createParents) {
			await mkdir(parentDir, { recursive: true });
		}
		const realParent = await realpath(parentDir);
		if (!isWithin(canonicalBase, realParent)) {
			throw new ContainedFileEscapeError();
		}
		real = join(realParent, basename(contained));
	}

	if (!isWithin(canonicalBase, real)) {
		throw new ContainedFileEscapeError();
	}

	const noFollow = constants.O_NOFOLLOW ?? 0;
	let flags: number;
	switch (mode) {
		case "read":
			flags = constants.O_RDONLY | noFollow;
			break;
		case "readwrite":
			flags = constants.O_RDWR | noFollow;
			break;
		case "create":
			flags = constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | noFollow;
			break;
		case "write":
			flags = constants.O_WRONLY | constants.O_CREAT | noFollow;
			break;
	}

	let handle: FileHandle;
	try {
		handle = await open(real, flags);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ELOOP") {
			throw new ContainedFileEscapeError("Refused to follow symlink during file open");
		}
		throw err;
	}

	try {
		options.signal?.throwIfAborted();
		const verifiedReal = await realpath(real);
		if (!isWithin(canonicalBase, verifiedReal)) {
			throw new ContainedFileEscapeError();
		}
		const [openedStat, resolvedStat] = await Promise.all([handle.stat(), stat(verifiedReal)]);
		const hasInodeIdentity = openedStat.ino !== 0 || resolvedStat.ino !== 0;
		if (hasInodeIdentity && (openedStat.ino !== resolvedStat.ino || openedStat.dev !== resolvedStat.dev)) {
			throw new ContainedFileEscapeError("File identity changed during open verification");
		}
		return { handle, resolvedPath: contained, realPath: verifiedReal };
	} catch (err) {
		await handle.close().catch(() => {});
		throw err;
	}
}

/** Read a file inside `baseDir` using `openContainedFileAsync` TOCTOU protection. */
export async function readContainedFileAsync(
	baseDir: string,
	userPath: string,
	options?: { signal?: AbortSignal },
): Promise<Buffer>;
export async function readContainedFileAsync(
	baseDir: string,
	userPath: string,
	options: { encoding: BufferEncoding; signal?: AbortSignal },
): Promise<string>;
export async function readContainedFileAsync(
	baseDir: string,
	userPath: string,
	options?: { encoding?: BufferEncoding; signal?: AbortSignal },
): Promise<Buffer | string> {
	const opened = await openContainedFileAsync(baseDir, userPath, "read", { signal: options?.signal });
	try {
		return options?.encoding
			? await opened.handle.readFile({ encoding: options.encoding })
			: await opened.handle.readFile();
	} finally {
		await opened.handle.close();
	}
}

/**
 * Write a file inside `baseDir` using `openContainedFileAsync` without
 * truncating before symlink/inode verification completes.
 */
export async function writeContainedFileAsync(
	baseDir: string,
	userPath: string,
	data: string | Uint8Array,
	options: OpenContainedFileOptions & { encoding?: BufferEncoding } = {},
): Promise<{ resolvedPath: string; size: number; mtime: Date }> {
	const bytes = typeof data === "string" ? Buffer.from(data, options.encoding ?? "utf-8") : Buffer.from(data);
	const opened = await openContainedFileAsync(baseDir, userPath, "write", options);
	try {
		let offset = 0;
		while (offset < bytes.length) {
			const res = await opened.handle.write(bytes, offset, bytes.length - offset, offset);
			offset += res.bytesWritten;
		}
		await opened.handle.truncate(bytes.length);
		const info = await opened.handle.stat();
		return { resolvedPath: opened.resolvedPath, size: info.size, mtime: info.mtime };
	} finally {
		await opened.handle.close();
	}
}
