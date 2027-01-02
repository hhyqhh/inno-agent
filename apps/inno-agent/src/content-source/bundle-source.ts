import { execFile } from "node:child_process";
import { cp, lstat, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import type { InnoContentHubConfig } from "../config.js";
import { logger } from "../logger.js";
import {
	assertSafeProbeUrl,
	readBoundedResponseBytes,
	readBoundedResponseText,
	safeOutboundFetch,
} from "../utils/network-safety.js";
import {
	isSafeItemName,
	type ContentCategory,
	type ListOpts,
	type RemoteContentSource,
	type RemoteItem,
} from "./types.js";

const execFileAsync = promisify(execFile);
const INDEX_FETCH_TIMEOUT_MS = 30_000;
const BUNDLE_FETCH_TIMEOUT_MS = 60_000;
const TAR_EXEC_TIMEOUT_MS = 60_000;
const TAR_MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const MAX_INDEX_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_BUNDLE_DOWNLOAD_BYTES = 100 * 1024 * 1024;
const MAX_BUNDLE_FILES = 5_000;
const MAX_BUNDLE_BYTES = 500 * 1024 * 1024;

async function validateTarEntriesAsync(tarPath: string): Promise<void> {
	const execOpts = {
		encoding: "utf-8" as const,
		timeout: TAR_EXEC_TIMEOUT_MS,
		maxBuffer: TAR_MAX_BUFFER_BYTES,
	};
	const [{ stdout: nameStdout }, { stdout: detailStdout }] = await Promise.all([
		execFileAsync("tar", ["-tzf", tarPath], execOpts),
		execFileAsync("tar", ["-tvzf", tarPath], execOpts),
	]);

	let nameCount = 0;
	for (const rawLine of nameStdout.split(/\r?\n/)) {
		const entry = rawLine.trim();
		if (!entry) continue;
		if (
			entry.startsWith("/")
			|| entry.startsWith("\\")
			|| /^[A-Za-z]:/.test(entry)
			|| entry.includes("\\")
			|| entry.split("/").some((segment) => segment === "..")
		) {
			throw new Error(`Unsafe bundle archive entry path: ${entry}`);
		}
		nameCount += 1;
		if (nameCount > MAX_BUNDLE_FILES) {
			throw new Error(`Bundle archive exceeds maximum entry count (${MAX_BUNDLE_FILES})`);
		}
	}

	let count = 0;
	let totalBytes = 0;
	for (const rawLine of detailStdout.split(/\r?\n/)) {
		const trimmed = rawLine.trim();
		if (!trimmed) continue;
		const typeChar = trimmed[0];
		if (typeChar !== "-" && typeChar !== "d") {
			throw new Error(`Unsafe bundle archive entry type: ${typeChar}`);
		}
		if (/(?:^|[\s/])\.\.(?:\/|$)/.test(trimmed) || trimmed.includes(" -> ") || trimmed.includes(" link to ")) {
			throw new Error("Unsafe bundle archive path traversal or link entry");
		}
		// Parse size column from GNU (`perms owner/group size ...`) or BSD (`perms links owner group size ...`) `tar -tv` output.
		const sizeMatch = /^[-d]\S+\s+(?:\d+\s+\S+\s+\S+|\S+)\s+(\d+)\s+/.exec(trimmed);
		if (sizeMatch) {
			totalBytes += Number.parseInt(sizeMatch[1], 10);
			if (totalBytes > MAX_BUNDLE_BYTES) {
				throw new Error("Bundle archive exceeds extracted file/size limits");
			}
		}
		count += 1;
		if (count > MAX_BUNDLE_FILES) {
			throw new Error(`Bundle archive exceeds maximum entry count (${MAX_BUNDLE_FILES})`);
		}
	}
}

async function assertExtractedBundleSafeAsync(
	dir: string,
	totals: { files: number; bytes: number } = { files: 0, bytes: 0 },
): Promise<void> {
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const fullPath = join(dir, entry.name);
		const info = await lstat(fullPath);
		if (info.isSymbolicLink()) {
			throw new Error(`Unsafe bundle entry: symbolic links are not allowed (${entry.name})`);
		}
		if (info.isDirectory()) {
			await assertExtractedBundleSafeAsync(fullPath, totals);
		} else if (info.isFile()) {
			if (info.nlink > 1) {
				throw new Error(`Unsafe bundle entry: hard links are not allowed (${entry.name})`);
			}
			totals.files += 1;
			totals.bytes += info.size;
			if (totals.files > MAX_BUNDLE_FILES || totals.bytes > MAX_BUNDLE_BYTES) {
				throw new Error("Bundle archive exceeds extracted file/size limits");
			}
		} else {
			throw new Error(`Unsafe bundle entry: unsupported file type (${entry.name})`);
		}
	}
}

async function copyRegularBundleTreeAsync(sourceDir: string, targetDir: string): Promise<void> {
	await mkdir(targetDir, { recursive: true });
	for (const entry of await readdir(sourceDir, { withFileTypes: true })) {
		const source = join(sourceDir, entry.name);
		const target = join(targetDir, entry.name);
		const info = await lstat(source);
		if (info.isSymbolicLink()) continue;
		if (info.isDirectory()) {
			await copyRegularBundleTreeAsync(source, target);
		} else if (info.isFile()) {
			await cp(source, target);
		}
	}
}

/**
 * index.json shape served by a bundle service:
 *   {
 *     "skills":  [{ "id": "...", "name": "...", "description": "...", ... }],
 *     "presets": [{ "id": "...", "name": "...", "description": "...", "icon": "..." }]
 *   }
 * `id` is the directory name (used for routing/download); `name` is the display
 * name. For backward compatibility, `name` is used as the id when `id` is absent.
 * Each listed item's files are fetched as a single tarball from
 *   GET {baseUrl}/{skills|presets}/{id}.tar.gz
 */
interface BundleIndex {
	skills?: Array<{ id?: unknown; name?: unknown } & Record<string, unknown>>;
	presets?: Array<{ id?: unknown; name?: unknown } & Record<string, unknown>>;
}

const INDEX_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Fetch content from a self-hosted bundle service. Designed for private
 * deployments: one request returns the whole catalog (no GitHub rate limits),
 * and each item ships as a single tarball — far simpler and more robust than
 * re-implementing a per-file tree walk. The service is expected to be built
 * from a private git repo by an out-of-band job (the git repo holds content;
 * the service just packages + serves it).
 */
export class BundleServiceSource implements RemoteContentSource {
	private indexCache: { index: BundleIndex; fetchedAt: number } | null = null;

	constructor(private readonly hub: InnoContentHubConfig) {
		if (!hub.baseUrl?.trim()) {
			throw new Error("Content Hub type is 'bundle' but baseUrl is not set");
		}
	}

	private get base(): string {
		return this.hub.baseUrl.replace(/\/+$/, "");
	}

	private headers(): Record<string, string> {
		const headers: Record<string, string> = { "User-Agent": "inno-agent" };
		const token = this.hub.token?.trim();
		if (token) headers.Authorization = `Bearer ${token}`;
		return headers;
	}

	private async getIndex(forceRefresh = false): Promise<BundleIndex> {
		const now = Date.now();
		if (!forceRefresh && this.indexCache && now - this.indexCache.fetchedAt < INDEX_CACHE_TTL_MS) {
			return this.indexCache.index;
		}
		assertSafeProbeUrl(this.base, "contentHub.baseUrl");
		const res = await safeOutboundFetch(
			`${this.base}/index.json`,
			{
				headers: this.headers(),
				signal: AbortSignal.timeout(INDEX_FETCH_TIMEOUT_MS),
			},
			{ policy: "probe", label: "contentHub.baseUrl" },
		);
		if (!res.ok) {
			throw new Error(`Bundle service index request failed (${res.status} ${res.statusText})`);
		}
		const body = await readBoundedResponseText(res, MAX_INDEX_RESPONSE_BYTES);
		const index = JSON.parse(body) as BundleIndex;
		this.indexCache = { index, fetchedAt: now };
		return index;
	}

	async listItems(category: ContentCategory, opts: ListOpts = {}): Promise<RemoteItem[]> {
		const index = await this.getIndex(opts.forceRefresh);
		const raw = (category === "skills" ? index.skills : index.presets) ?? [];
		const items: RemoteItem[] = [];
		for (const entry of raw) {
			// `id` is the directory name (routing/download key). Fall back to
			// `name` for older services that didn't distinguish the two.
			const id = typeof entry.id === "string" && entry.id.trim()
				? entry.id.trim()
				: typeof entry.name === "string" ? entry.name.trim() : "";
			if (!id || !isSafeItemName(id)) continue;
			items.push({ name: id, meta: entry });
		}
		return items.sort((a, b) => a.name.localeCompare(b.name));
	}

	async readItemTextFile(category: ContentCategory, name: string, _relPath: string): Promise<string | null> {
		// The bundle service ships metadata inline in index.json, so callers
		// should read RemoteItem.meta. We don't fetch individual files here —
		// returning null lets callers fall back to meta gracefully.
		void category; void name; void _relPath;
		return null;
	}

	async downloadItem(category: ContentCategory, name: string, targetDir: string): Promise<void> {
		if (!isSafeItemName(name)) throw new Error(`Invalid item name: ${name}`);
		assertSafeProbeUrl(this.base, "contentHub.baseUrl");
		const url = `${this.base}/${category}/${encodeURIComponent(name)}.tar.gz`;
		const res = await safeOutboundFetch(
			url,
			{
				headers: this.headers(),
				signal: AbortSignal.timeout(BUNDLE_FETCH_TIMEOUT_MS),
			},
			{ policy: "probe", label: "contentHub.baseUrl" },
		);
		if (!res.ok) {
			throw new Error(`Failed to download ${category}/${name} (${res.status} ${res.statusText})`);
		}
		const buf = Buffer.from(await readBoundedResponseBytes(res, MAX_BUNDLE_DOWNLOAD_BYTES));
		const tmpRoot = join(tmpdir(), `inno-bundle-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		const tarPath = join(tmpRoot, "item.tar.gz");
		const extractDir = join(tmpRoot, "extract");
		await mkdir(extractDir, { recursive: true });
		try {
			await writeFile(tarPath, buf);
			await validateTarEntriesAsync(tarPath);
			// Extract into an isolated staging dir first, validate symlink-free tree,
			// then copy regular files into targetDir.
			try {
				await execFileAsync("tar", ["-xzf", tarPath, "-C", extractDir, "--strip-components=1"], {
					encoding: "utf-8",
					timeout: TAR_EXEC_TIMEOUT_MS,
					maxBuffer: TAR_MAX_BUFFER_BYTES,
				});
			} catch (err) {
				const stderr = typeof (err as { stderr?: unknown }).stderr === "string"
					? (err as { stderr: string }).stderr.trim()
					: "";
				throw new Error(stderr || (err instanceof Error ? err.message : "Unable to extract bundle tarball"));
			}
			await assertExtractedBundleSafeAsync(extractDir);
			await copyRegularBundleTreeAsync(extractDir, targetDir);
		} finally {
			await rm(tmpRoot, { recursive: true, force: true });
		}
		logger.info({ category, name }, "content-source: extracted bundle item");
	}

	invalidate(): void {
		this.indexCache = null;
	}
}
