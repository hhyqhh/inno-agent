import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { renameWithRetryAsync, withFileLockAsync } from "./file-lock.js";

/** Publish a fully prepared directory on the destination volume. Keep rollback
 * outside the caller's staging tree so a failed restore cannot erase it. */
export async function publishDirectoryAsync(staged: string, target: string, signal?: AbortSignal): Promise<void> {
	await withFileLockAsync(target, async () => {
		signal?.throwIfAborted();
		const previous = join(dirname(target), `.previous-${randomUUID()}`);
		let moved = false;
		let promoted = false;
		try {
			await renameWithRetryAsync(target, previous);
			moved = true;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		}
		try {
			signal?.throwIfAborted();
			await renameWithRetryAsync(staged, target);
			promoted = true;
			if (signal?.aborted) {
				await renameWithRetryAsync(target, staged);
				promoted = false;
				signal.throwIfAborted();
			}
		} catch (err) {
			if (moved && !promoted) {
				await renameWithRetryAsync(previous, target).catch(() => undefined);
			} else if (moved && promoted) {
				await rm(previous, { recursive: true, force: true }).catch(() => undefined);
			}
			throw err;
		}
		if (moved) await rm(previous, { recursive: true, force: true }).catch(() => undefined);
	});
}

/** Populate an isolated path next to the target. Nothing becomes visible at
 * the live path until the producer has completed all writes and validation. */
export async function stageDirectoryAsync(target: string, populate: (staged: string) => Promise<void>): Promise<void> {
	const parent = dirname(target);
	await mkdir(parent, { recursive: true });
	const temp = await mkdtemp(join(parent, ".download-"));
	try {
		const staged = join(temp, "item");
		await populate(staged);
		await publishDirectoryAsync(staged, target);
	} finally {
		await rm(temp, { recursive: true, force: true }).catch(() => undefined);
	}
}
