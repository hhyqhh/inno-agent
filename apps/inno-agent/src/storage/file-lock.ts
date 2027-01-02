import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, stat, unlink, utimes } from "node:fs/promises";
import { dirname } from "node:path";

export interface FileLockOptions {
	/** Maximum time to wait for another process to release the lock (ms). */
	timeoutMs?: number;
	/** Age after which an existing lock file is considered orphaned and reclaimed (ms). */
	staleMs?: number;
	/** Initial retry delay (ms), doubled up to 100ms. */
	retryDelayMs?: number;
}

// Keep timeoutMs > staleMs so an unreadable/orphaned lockfile can be reclaimed
// before the waiter times out, even when PID inspection cannot identify the owner.
const DEFAULT_LOCK_TIMEOUT_MS = 15_000;
const DEFAULT_LOCK_STALE_MS = 10_000;
const DEFAULT_LOCK_RETRY_MS = 10;
const TRANSIENT_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

interface LockPayload {
	pid?: number;
	token?: string;
	createdAt?: number;
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

async function inspectLockFileAsync(lockPath: string): Promise<{ mtimeMs: number; payload: LockPayload | null } | "missing" | "error"> {
	try {
		const info = await stat(lockPath);
		let payload: LockPayload | null = null;
		try {
			const raw = await readFile(lockPath, "utf-8");
			const parsed = JSON.parse(raw) as unknown;
			if (parsed && typeof parsed === "object") {
				payload = parsed as LockPayload;
			}
		} catch {
			// Freshly created lock before writeFile completes, or corrupted payload: rely on mtime.
		}
		return { mtimeMs: info.mtimeMs, payload };
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "error";
	}
}

function isLockReclaimable(info: { mtimeMs: number; payload: LockPayload | null }, staleMs: number): boolean {
	if (Date.now() - info.mtimeMs >= staleMs) return true;
	const pid = info.payload?.pid;
	if (typeof pid === "number" && Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
		return !isProcessAlive(pid);
	}
	return false;
}

async function tryReclaimStaleLockAsync(
	lockPath: string,
	staleMs: number,
	deadline: number,
): Promise<"reclaimed" | "missing" | "busy"> {
	const initial = await inspectLockFileAsync(lockPath);
	if (initial === "missing") return "missing";
	if (initial === "error" || !isLockReclaimable(initial, staleMs)) return "busy";

	const reclaimPath = `${lockPath}.reclaim`;
	while (true) {
		try {
			const guard = await open(reclaimPath, "wx");
			try {
				await guard.close();
				// Re-inspect inside the exclusive reclaim guard so two waiters seeing
				// the same stale lock cannot unlink a newer acquisition's fresh lock.
				const current = await inspectLockFileAsync(lockPath);
				if (current === "missing") return "missing";
				if (current !== "error" && isLockReclaimable(current, staleMs)) {
					await unlink(lockPath).catch(() => {});
					return "reclaimed";
				}
				return "busy";
			} finally {
				await unlink(reclaimPath).catch(() => {});
			}
		} catch (guardErr) {
			if ((guardErr as NodeJS.ErrnoException).code !== "EEXIST") return "busy";
			const guardStat = await stat(reclaimPath).catch(() => null);
			if (!guardStat || Date.now() - guardStat.mtimeMs < staleMs) return "busy";
			await unlink(reclaimPath).catch(() => {});
			if (Date.now() >= deadline) return "busy";
		}
	}
}

/**
 * Atomic rename with bounded exponential backoff for Windows transient
 * `EPERM`/`EBUSY`/`EACCES` errors caused by concurrent readers or AV scanners.
 */
export async function renameWithRetryAsync(fromPath: string, toPath: string, maxAttempts = 5): Promise<void> {
	let retryMs = 15;
	for (let attempt = 1; ; attempt++) {
		try {
			await rename(fromPath, toPath);
			return;
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (attempt >= maxAttempts || !code || !TRANSIENT_RENAME_CODES.has(code)) {
				throw err;
			}
			await delay(retryMs);
			retryMs = Math.min(retryMs * 2, 160);
		}
	}
}

/**
 * Cross-process cooperative lock using exclusive lockfile creation (`O_CREAT | O_EXCL`),
 * PID-liveness orphan reclamation, and periodic mtime heartbeat renewal while held.
 */
export async function withFileLockAsync<T>(
	filePath: string,
	fn: () => Promise<T>,
	options?: FileLockOptions,
): Promise<T> {
	const timeoutMs = options?.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
	const staleMs = options?.staleMs ?? DEFAULT_LOCK_STALE_MS;
	let retryMs = options?.retryDelayMs ?? DEFAULT_LOCK_RETRY_MS;
	const lockPath = `${filePath}.lock`;
	const token = `${process.pid}:${randomUUID()}`;
	const deadline = Date.now() + timeoutMs;

	await mkdir(dirname(filePath), { recursive: true });

	let acquired = false;
	while (!acquired) {
		try {
			const handle = await open(lockPath, "wx");
			try {
				await handle.writeFile(JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }) + "\n", "utf-8");
			} finally {
				await handle.close();
			}
			acquired = true;
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (code !== "EEXIST") throw err;
			const status = await tryReclaimStaleLockAsync(lockPath, staleMs, deadline);
			if (Date.now() >= deadline) {
				throw new Error(`Timed out waiting for file lock on ${filePath}`);
			}
			if (status !== "busy") {
				continue;
			}
			await delay(Math.min(retryMs, 100));
			retryMs = Math.min(retryMs * 2, 100);
		}
	}

	// Keep lock mtime fresh during legitimate long critical sections so other
	// waiters do not reclaim an active lock whose duration approaches `staleMs`.
	const heartbeatMs = Math.max(500, Math.floor(staleMs / 3));
	const heartbeat = setInterval(() => {
		const now = new Date();
		void utimes(lockPath, now, now).catch(() => {});
	}, heartbeatMs);
	heartbeat.unref?.();

	try {
		return await fn();
	} finally {
		clearInterval(heartbeat);
		// Only remove the lock if it still belongs to this acquisition token.
		try {
			const raw = await readFile(lockPath, "utf-8");
			if (raw.includes(token)) {
				await unlink(lockPath);
			}
		} catch {
			// Already gone or unreadable — leave untouched.
		}
	}
}
