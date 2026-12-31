import { execFile as execFileCb } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, unlinkSync } from "node:fs";
import { link, mkdir, open, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFileCb);

export const RUNTIME_OWNER_LEASE_FILENAME = ".inno-server.owner";
const LEASE_SCHEMA_VERSION = 1;
const RECLAIM_GUARD_STALE_MS = 10_000;
const LINK_FALLBACK_CODES = new Set(["EXDEV", "EPERM", "ENOTSUP", "EACCES"]);

export type RuntimeOwnerConflictReason = "owner_alive" | "unreadable_lease" | "reclaim_busy";

export class RuntimeOwnerConflictError extends Error {
	readonly reason: RuntimeOwnerConflictReason;
	readonly leasePath: string;
	readonly ownerPid?: number;

	constructor(reason: RuntimeOwnerConflictReason, leasePath: string, message: string, ownerPid?: number) {
		super(message);
		this.name = "RuntimeOwnerConflictError";
		this.reason = reason;
		this.leasePath = leasePath;
		this.ownerPid = ownerPid;
	}
}

export type ParsedRuntimeOwnerLease =
	| {
		readonly format: "structured";
		readonly pid: number;
		readonly token: string;
		readonly startToken?: string;
	}
	| { readonly format: "absent" }
	| { readonly format: "unreadable" };

export interface RuntimeOwnerLeaseHandle {
	readonly leasePath: string;
	readonly pid: number;
	readonly token: string;
	readonly startToken?: string;
	release(): Promise<void>;
	releaseSync(): void;
}

export interface AcquireRuntimeOwnerLeaseOptions {
	filename?: string;
	pid?: number;
	platform?: NodeJS.Platform;
	probeStartToken?: (pid: number) => Promise<string | undefined>;
	isPidAlive?: (pid: number) => boolean;
}

/**
 * Extract Linux `/proc/<pid>/stat` field 22 (`starttime` ticks after boot).
 * Splits after the last `)` so process names containing spaces or parentheses
 * cannot shift field indices.
 */
export function parseLinuxProcStatStartTime(statText: string): string | undefined {
	const closeParen = statText.lastIndexOf(")");
	if (closeParen < 0) return undefined;
	const fields = statText.slice(closeParen + 1).trim().split(/\s+/);
	// Field 3 (`state`) is index 0; field 22 (`starttime`) is index 19.
	const starttime = fields[19];
	return starttime && /^\d+$/.test(starttime) ? starttime : undefined;
}

/**
 * Format: first line is the bare PID, second line is a JSON record carrying
 * `schemaVersion`, `pid`, random ownership `token`, and optional `startToken`.
 */
export function serializeRuntimeOwnerLease(input: {
	readonly pid: number;
	readonly token: string;
	readonly startToken?: string;
}): string {
	const record = {
		schemaVersion: LEASE_SCHEMA_VERSION,
		pid: input.pid,
		token: input.token,
		...(input.startToken ? { startToken: input.startToken } : {}),
	};
	return `${String(input.pid)}\n${JSON.stringify(record)}\n`;
}

export function parseRuntimeOwnerLease(text: string | undefined): ParsedRuntimeOwnerLease {
	if (text === undefined) return { format: "absent" };
	const [head = "", ...rest] = text.split(/\r?\n/);
	const pid = Number.parseInt(head.trim(), 10);
	if (!Number.isSafeInteger(pid) || pid <= 0) return { format: "unreadable" };
	const payload = rest.join("\n").trim();
	if (!payload) return { format: "unreadable" };
	let parsed: unknown;
	try {
		parsed = JSON.parse(payload);
	} catch {
		return { format: "unreadable" };
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { format: "unreadable" };
	const rec = parsed as Record<string, unknown>;
	if (rec.schemaVersion !== LEASE_SCHEMA_VERSION) return { format: "unreadable" };
	if (rec.pid !== pid) return { format: "unreadable" };
	if (typeof rec.token !== "string" || !rec.token) return { format: "unreadable" };
	if (rec.startToken !== undefined && (typeof rec.startToken !== "string" || !rec.startToken)) {
		return { format: "unreadable" };
	}
	return {
		format: "structured",
		pid,
		token: rec.token,
		...(typeof rec.startToken === "string" ? { startToken: rec.startToken } : {}),
	};
}

function defaultIsPidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

export async function probeProcessStartToken(
	pid: number,
	platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
	if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
	if (platform === "linux") {
		try {
			const statText = await readFile(`/proc/${pid}/stat`, "utf-8");
			return parseLinuxProcStatStartTime(statText);
		} catch {
			return undefined;
		}
	}
	if (platform === "darwin") {
		try {
			const { stdout } = await execFileAsync("ps", ["-p", String(pid), "-o", "lstart="], {
				encoding: "utf-8",
				timeout: 1_000,
			});
			const trimmed = stdout.trim();
			return trimmed || undefined;
		} catch {
			return undefined;
		}
	}
	return undefined;
}

async function readLeaseText(leasePath: string): Promise<string | undefined> {
	try {
		return await readFile(leasePath, "utf-8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw err;
	}
}

async function isLeaseOwnerLive(
	lease: Extract<ParsedRuntimeOwnerLease, { format: "structured" }>,
	currentPid: number,
	isPidAlive: (pid: number) => boolean,
	probeStart: (pid: number) => Promise<string | undefined>,
): Promise<boolean> {
	if (lease.pid === currentPid) return true;
	if (!isPidAlive(lease.pid)) return false;
	if (!lease.startToken) return true;
	const liveStartToken = await probeStart(lease.pid);
	// Only treat a live PID as reusable when the OS positively proves a different
	// start token; failed/unavailable probes fail closed to protect the data dir.
	if (liveStartToken !== undefined && liveStartToken !== lease.startToken) {
		return false;
	}
	return true;
}

async function writeLeaseAtomically(leasePath: string, content: string): Promise<boolean> {
	const tmpPath = `${leasePath}.${process.pid}.${randomUUID()}.tmp`;
	await writeFile(tmpPath, content, { encoding: "utf-8", mode: 0o600 });
	try {
		try {
			// Hard-link creation is atomic and fails with EEXIST without ever
			// exposing an empty or partially written lease file to another starter.
			await link(tmpPath, leasePath);
			return true;
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (code === "EEXIST") return false;
			if (!code || !LINK_FALLBACK_CODES.has(code)) throw err;
			let handle: Awaited<ReturnType<typeof open>>;
			try {
				handle = await open(leasePath, "wx", 0o600);
			} catch (openErr) {
				if ((openErr as NodeJS.ErrnoException).code === "EEXIST") return false;
				throw openErr;
			}
			try {
				await handle.writeFile(content, "utf-8");
			} finally {
				await handle.close();
			}
			return true;
		}
	} finally {
		await unlink(tmpPath).catch(() => {});
	}
}

async function tryReclaimDeadLease(
	leasePath: string,
	expectedToken: string,
	currentPid: number,
	isPidAlive: (pid: number) => boolean,
	probeStart: (pid: number) => Promise<string | undefined>,
): Promise<"reclaimed" | "missing" | "busy" | "unreadable"> {
	const guardPath = `${leasePath}.reclaim`;
	for (let attempt = 0; attempt < 2; attempt += 1) {
		let guard: Awaited<ReturnType<typeof open>>;
		try {
			guard = await open(guardPath, "wx", 0o600);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") return "busy";
			if (attempt === 1) return "busy";
			const info = await stat(guardPath).catch(() => null);
			const rawPid = await readFile(guardPath, "utf-8").catch(() => "");
			const guardPid = Number.parseInt(rawPid.trim(), 10);
			const guardDead = Number.isSafeInteger(guardPid) && guardPid > 0 && guardPid !== currentPid && !isPidAlive(guardPid);
			if (!info || (!guardDead && Date.now() - info.mtimeMs < RECLAIM_GUARD_STALE_MS)) {
				return "busy";
			}
			await unlink(guardPath).catch(() => {});
			continue;
		}

		try {
			try {
				await guard.writeFile(String(currentPid), "utf-8");
			} finally {
				await guard.close().catch(() => {});
			}
			const currentText = await readLeaseText(leasePath);
			const current = parseRuntimeOwnerLease(currentText);
			if (current.format === "absent") return "missing";
			if (current.format === "unreadable") return "unreadable";
			if (current.token !== expectedToken) return "busy";
			if (await isLeaseOwnerLive(current, currentPid, isPidAlive, probeStart)) return "busy";
			await unlink(leasePath).catch(() => {});
			return "reclaimed";
		} finally {
			await unlink(guardPath).catch(() => {});
		}
	}
	return "busy";
}

/**
 * Acquire an exclusive long-lived owner lease for `dataDir` before starting
 * `StateDb`, `CronScheduler`, or `WorkerPoolExecutor`. Fail-fast prevents two
 * backend processes on different ports from corrupting the same data directory.
 */
export async function acquireRuntimeOwnerLease(
	dataDir: string,
	options?: AcquireRuntimeOwnerLeaseOptions,
): Promise<RuntimeOwnerLeaseHandle> {
	await mkdir(dataDir, { recursive: true });
	const leasePath = join(dataDir, options?.filename ?? RUNTIME_OWNER_LEASE_FILENAME);
	const pid = options?.pid ?? process.pid;
	const platform = options?.platform ?? process.platform;
	const isPidAlive = options?.isPidAlive ?? defaultIsPidAlive;
	const probeStart = options?.probeStartToken ?? ((targetPid) => probeProcessStartToken(targetPid, platform));
	const startToken = await probeStart(pid);
	const token = randomUUID();
	const serialized = serializeRuntimeOwnerLease({ pid, token, startToken });

	for (let attempt = 0; attempt < 3; attempt += 1) {
		if (await writeLeaseAtomically(leasePath, serialized)) {
			let released = false;
			return {
				leasePath,
				pid,
				token,
				...(startToken ? { startToken } : {}),
				async release() {
					if (released) return;
					released = true;
					try {
						const current = parseRuntimeOwnerLease(await readLeaseText(leasePath));
						if (current.format === "structured" && current.token === token) {
							await unlink(leasePath).catch(() => {});
						}
					} catch {
						// Best-effort cleanup on shutdown.
					}
				},
				releaseSync() {
					if (released) return;
					released = true;
					try {
						const current = parseRuntimeOwnerLease(readFileSync(leasePath, "utf-8"));
						if (current.format === "structured" && current.token === token) {
							unlinkSync(leasePath);
						}
					} catch {
						// Best-effort cleanup on process exit.
					}
				},
			};
		}

		const existing = parseRuntimeOwnerLease(await readLeaseText(leasePath));
		if (existing.format === "absent") continue;
		if (existing.format === "unreadable") {
			throw new RuntimeOwnerConflictError(
				"unreadable_lease",
				leasePath,
				`Refusing to start: runtime owner lease ${leasePath} is unreadable. Confirm no other backend instance is using this data directory before removing it.`,
			);
		}
		if (await isLeaseOwnerLive(existing, pid, isPidAlive, probeStart)) {
			throw new RuntimeOwnerConflictError(
				"owner_alive",
				leasePath,
				`Refusing to start: another backend instance (PID ${existing.pid}) already owns this data directory.`,
				existing.pid,
			);
		}
		const reclaimed = await tryReclaimDeadLease(leasePath, existing.token, pid, isPidAlive, probeStart);
		if (reclaimed === "unreadable") {
			throw new RuntimeOwnerConflictError(
				"unreadable_lease",
				leasePath,
				`Refusing to start: runtime owner lease ${leasePath} became unreadable during stale-lease check.`,
			);
		}
		if (reclaimed === "busy") {
			throw new RuntimeOwnerConflictError(
				"reclaim_busy",
				leasePath,
				`Refusing to start: runtime owner lease ${leasePath} is currently held or being updated by another instance.`,
				existing.pid,
			);
		}
	}

	throw new RuntimeOwnerConflictError(
		"reclaim_busy",
		leasePath,
		`Refusing to start: could not acquire runtime owner lease ${leasePath} after retries.`,
	);
}
