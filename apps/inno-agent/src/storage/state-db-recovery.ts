/**
 * Corruption detection, quarantine, and retry backoff helpers for `StateDb`.
 *
 * Leaf-level `storage/` submodule keeping `state-db.ts` within the 800-line
 * budget without altering external `state-db.ts` exports.
 */

import { randomUUID } from "node:crypto";
import { existsSync, renameSync } from "node:fs";
import { rename } from "node:fs/promises";
import type { StateDbWarnHandler } from "./state-db-schema.js";

const BASE_OPEN_BACKOFF_MS = 1_000;
const MAX_OPEN_BACKOFF_MS = 60_000;

const openRetryBackoff = new Map<string, { nextAttemptAt: number; failures: number }>();

/** Identify genuine SQLite file-corruption errors so transient locks are never quarantined. */
export function isSqliteCorruptionError(err: unknown): boolean {
	if (!err || typeof err !== "object") return false;
	const rec = err as { code?: unknown; errstr?: unknown; message?: unknown };
	const code = typeof rec.code === "string" ? rec.code : "";
	const errstr = typeof rec.errstr === "string" ? rec.errstr : "";
	const message = typeof rec.message === "string" ? rec.message : "";
	if (code === "SQLITE_CORRUPT" || code === "SQLITE_NOTADB") return true;
	const combined = `${code} ${errstr} ${message}`;
	return /SQLITE_CORRUPT|SQLITE_NOTADB|file is not a database|database disk image is malformed/i.test(combined);
}

export function recordOpenFailureBackoff(key: string): void {
	const prev = openRetryBackoff.get(key);
	const failures = (prev?.failures ?? 0) + 1;
	const delayMs = Math.min(MAX_OPEN_BACKOFF_MS, BASE_OPEN_BACKOFF_MS * 2 ** Math.min(failures - 1, 6));
	openRetryBackoff.set(key, { nextAttemptAt: Date.now() + delayMs, failures });
}

export function isInOpenBackoff(key: string): boolean {
	const entry = openRetryBackoff.get(key);
	if (!entry) return false;
	return Date.now() < entry.nextAttemptAt;
}

export function clearOpenBackoff(key: string): void {
	openRetryBackoff.delete(key);
}

export function clearAllOpenBackoffs(): void {
	openRetryBackoff.clear();
}

function quarantineSuffix(): string {
	return `corrupt.${new Date().toISOString().replace(/[:.]/g, "-")}.${randomUUID().slice(0, 6)}`;
}

/** Rename a corrupt `state.db` and any surviving `-wal`/`-shm` sidecars out of the active path. */
export async function quarantineCorruptStateDbAsync(dbFile: string, onWarn?: StateDbWarnHandler): Promise<void> {
	const suffix = quarantineSuffix();
	for (const candidate of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) {
		if (!existsSync(candidate)) continue;
		const target = `${candidate}.${suffix}`;
		try {
			await rename(candidate, target);
			onWarn?.(`[state-db] quarantined corrupt database file to ${target}`);
		} catch (renameErr) {
			onWarn?.(`[state-db] failed to quarantine corrupt database file ${candidate}`, renameErr);
		}
	}
}

/** Synchronous counterpart of {@link quarantineCorruptStateDbAsync} for `getOrOpenStateDbSync`. */
export function quarantineCorruptStateDbSync(dbFile: string, onWarn?: StateDbWarnHandler): void {
	const suffix = quarantineSuffix();
	for (const candidate of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) {
		if (!existsSync(candidate)) continue;
		const target = `${candidate}.${suffix}`;
		try {
			renameSync(candidate, target);
			onWarn?.(`[state-db] quarantined corrupt database file to ${target}`);
		} catch (renameErr) {
			onWarn?.(`[state-db] failed to quarantine corrupt database file ${candidate}`, renameErr);
		}
	}
}
