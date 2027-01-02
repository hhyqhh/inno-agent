import { statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { channelsLogger as logger } from "../logger.js";
import { readJsonl, appendJsonl, appendJsonlAsync, writeJsonl, writeTextAsync } from "../storage/file-store.js";

interface DedupeEntry {
	key: string;
	seenAt: string;
	expiresAt: string;
}

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * dedupe.jsonl is compacted (rewritten with live entries only) once it
 * exceeds this size. Rotation is unsafe here — it would drop live entries
 * and re-admit duplicates — so growth is bounded by compaction instead.
 */
const DEFAULT_MAX_BYTES = 1024 * 1024;

export class DedupeStore {
	private seen = new Map<string, number>();
	private writeChain: Promise<void> = Promise.resolve();
	private nextCompactAtBytes: number;

	constructor(
		private filePath: string,
		private ttlMs = DEFAULT_TTL_MS,
		private maxBytes = DEFAULT_MAX_BYTES,
	) {
		this.nextCompactAtBytes = maxBytes;
		const now = Date.now();
		let total = 0;
		for (const entry of readJsonl<DedupeEntry>(filePath)) {
			total++;
			const expires = new Date(entry.expiresAt).getTime();
			if (expires > now) {
				this.seen.set(entry.key, expires);
			}
		}
		// Boot-time compaction: if the file held expired or duplicate-key lines,
		// rewrite it with live entries only so it doesn't grow across restarts.
		if (total > this.seen.size) this.compact();
	}

	isDuplicate(channel: string, messageId: string): boolean {
		const key = `${channel}:${messageId}`;
		const expires = this.seen.get(key);
		if (expires && expires > Date.now()) return true;
		return false;
	}

	mark(channel: string, messageId: string): void {
		const key = `${channel}:${messageId}`;
		const now = new Date();
		const expiresAt = new Date(now.getTime() + this.ttlMs);
		this.seen.set(key, expiresAt.getTime());
		appendJsonl(this.filePath, {
			key,
			seenAt: now.toISOString(),
			expiresAt: expiresAt.toISOString(),
		});
		// Long-running processes never reboot, so bound the file here too.
		if (statSync(this.filePath).size > this.nextCompactAtBytes) this.compact();
	}

	/**
	 * Non-blocking mark for hot request/channel paths: updates in-memory dedupe
	 * map synchronously so immediate duplicate deliveries are caught, then
	 * serializes disk append/compaction asynchronously.
	 */
	markAsync(channel: string, messageId: string): Promise<void> {
		const key = `${channel}:${messageId}`;
		const now = new Date();
		const expiresAt = new Date(now.getTime() + this.ttlMs);
		this.seen.set(key, expiresAt.getTime());
		const entry: DedupeEntry = {
			key,
			seenAt: now.toISOString(),
			expiresAt: expiresAt.toISOString(),
		};
		const task = this.writeChain.then(async () => {
			await appendJsonlAsync(this.filePath, entry);
			try {
				if ((await stat(this.filePath)).size > this.nextCompactAtBytes) {
					await this.compactAsync();
				}
			} catch (err) {
				logger.warn({ err }, "dedupe-store async size check failed");
			}
		});
		this.writeChain = task.catch((err) => {
			logger.warn({ err }, "dedupe-store async persist failed");
		});
		return task;
	}

	flush(): Promise<void> {
		return this.writeChain;
	}

	cleanup(): void {
		const now = Date.now();
		for (const [key, expires] of this.seen) {
			if (expires <= now) this.seen.delete(key);
		}
	}

	private collectLiveEntries(): DedupeEntry[] {
		const now = Date.now();
		const live: DedupeEntry[] = [];
		for (const [key, expires] of this.seen) {
			if (expires <= now) {
				this.seen.delete(key);
				continue;
			}
			live.push({
				key,
				seenAt: new Date(now).toISOString(),
				expiresAt: new Date(expires).toISOString(),
			});
		}
		return live;
	}

	/** Rewrite the log with live entries only (atomic via writeJsonl). */
	private compact(): void {
		const live = this.collectLiveEntries();
		writeJsonl(this.filePath, live);
		const payload = live.map((r) => JSON.stringify(r)).join("\n") + (live.length > 0 ? "\n" : "");
		// Geometric backoff avoids O(N^2) rewrites when all entries remain live past maxBytes.
		this.nextCompactAtBytes = Math.max(this.maxBytes, Buffer.byteLength(payload, "utf-8") * 2);
	}

	private async compactAsync(): Promise<void> {
		const live = this.collectLiveEntries();
		const payload = live.map((r) => JSON.stringify(r)).join("\n") + (live.length > 0 ? "\n" : "");
		await writeTextAsync(this.filePath, payload);
		this.nextCompactAtBytes = Math.max(this.maxBytes, Buffer.byteLength(payload, "utf-8") * 2);
	}
}
