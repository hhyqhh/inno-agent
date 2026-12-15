import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { InnoConfig } from "../config.js";
import type { DiagnosticsSnapshot } from "./diagnostics.js";
import { redactLogSecrets } from "../utils/redact-log-secret.js";

export type DiagnosticLogFamily = "server" | "channels" | "electron";

export interface DiagnosticLogFileEntry {
	family: DiagnosticLogFamily;
	fileName: string;
	sizeBytes: number;
	truncated: boolean;
	content: string;
}

export interface DiagnosticClientLogEntry {
	time: string;
	level: string;
	scope: string;
	message: string;
	detail?: string;
}

export interface DiagnosticsBundle {
	schemaVersion: 1;
	exportedAt: string;
	environment: {
		platform: NodeJS.Platform;
		arch: string;
		nodeVersion: string;
		desktop: boolean;
	};
	configSummary: {
		defaultProvider?: string;
		defaultModel?: string;
		providers: Array<{ id: string; api?: string; modelCount: number }>;
		memory?: { l1Enabled?: boolean; l2Enabled?: boolean; l3Enabled?: boolean };
		channels: Record<string, { enabled: boolean }>;
	};
	runtimeSnapshot: DiagnosticsSnapshot;
	clientLogs: DiagnosticClientLogEntry[];
	logs: DiagnosticLogFileEntry[];
}

export interface BuildDiagnosticsBundleOptions {
	logDir: string;
	diagnostics: DiagnosticsSnapshot;
	config?: Partial<InnoConfig> | null;
	clientLogs?: unknown[];
	days?: number;
	maxBytesPerFile?: number;
	maxTotalBytes?: number;
	now?: () => Date;
	homeDir?: string;
}

const LOG_FAMILIES: readonly DiagnosticLogFamily[] = ["server", "channels", "electron"];
const LOG_FILE_RE = /^(server|channels|electron)-(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.log$/;
const DEFAULT_BUNDLE_DAYS = 3;
const DEFAULT_MAX_FILE_TAIL_BYTES = 512 * 1024; // 512 KiB per file
const DEFAULT_MAX_TOTAL_LOG_BYTES = 4 * 1024 * 1024; // 4 MiB total logs
const MAX_CLIENT_LOGS = 200;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

async function readTailUtf8(filePath: string, sizeBytes: number, maxBytes: number): Promise<{ content: string; truncated: boolean }> {
	if (sizeBytes <= 0 || maxBytes <= 0) return { content: "", truncated: false };
	const truncated = sizeBytes > maxBytes;
	const bytesToRead = truncated ? maxBytes : sizeBytes;
	const offset = truncated ? sizeBytes - bytesToRead : 0;

	const handle = await open(filePath, "r");
	try {
		const buffer = Buffer.allocUnsafe(bytesToRead);
		let filled = 0;
		while (filled < bytesToRead) {
			const { bytesRead } = await handle.read(buffer, filled, bytesToRead - filled, offset + filled);
			if (bytesRead <= 0) break;
			filled += bytesRead;
		}
		let text = buffer.subarray(0, filled).toString("utf8");
		// Drop a potentially split leading UTF-8/JSONL line when taking a tail slice.
		if (truncated) {
			const firstNewline = text.indexOf("\n");
			if (firstNewline >= 0 && firstNewline < text.length - 1) {
				text = text.slice(firstNewline + 1);
			}
		}
		return { content: text, truncated };
	} finally {
		await handle.close();
	}
}

function summarizeConfig(config?: Partial<InnoConfig> | null): DiagnosticsBundle["configSummary"] {
	const providersObj = config?.providers && typeof config.providers === "object" ? config.providers : {};
	const providers = Object.entries(providersObj).map(([id, provider]) => ({
		id,
		api: typeof provider?.api === "string" ? provider.api : undefined,
		modelCount: Array.isArray(provider?.models) ? provider.models.length : 0,
	}));
	const channelsObj = config?.channels && typeof config.channels === "object" ? config.channels : {};
	const channels: Record<string, { enabled: boolean }> = {};
	for (const [key, value] of Object.entries(channelsObj)) {
		if (value && typeof value === "object" && "enabled" in value) {
			channels[key] = { enabled: Boolean((value as { enabled?: unknown }).enabled) };
		}
	}
	return {
		defaultProvider: config?.defaultProvider,
		defaultModel: config?.defaultModel,
		providers,
		memory: config?.memory
			? {
				l1Enabled: config.memory.l1Enabled,
				l2Enabled: config.memory.l2Enabled,
				l3Enabled: config.memory.l3Enabled,
			}
			: undefined,
		channels,
	};
}

function sanitizeClientLogs(raw: unknown[] | undefined, homeDir?: string): DiagnosticClientLogEntry[] {
	if (!Array.isArray(raw)) return [];
	const out: DiagnosticClientLogEntry[] = [];
	for (const entry of raw.slice(-MAX_CLIENT_LOGS)) {
		if (!entry || typeof entry !== "object") continue;
		const rec = entry as Record<string, unknown>;
		out.push({
			time: typeof rec.time === "string" ? rec.time.slice(0, 64) : "",
			level: typeof rec.level === "string" ? rec.level.slice(0, 16) : "info",
			scope: typeof rec.scope === "string" ? rec.scope.slice(0, 64) : "web",
			message: redactLogSecrets(typeof rec.message === "string" ? rec.message.slice(0, 1000) : "", homeDir),
			...(typeof rec.detail === "string" && rec.detail
				? { detail: redactLogSecrets(rec.detail.slice(0, 2000), homeDir) }
				: {}),
		});
	}
	return out;
}

/**
 * Collect recent logs across all families (`server-*`, `channels-*`, `electron-*`),
 * combine with runtime diagnostics and non-secret config summary, and run a
 * second-pass secret & home-path scrub before returning serialized JSON.
 */
export async function buildDiagnosticsBundle(options: BuildDiagnosticsBundleOptions): Promise<{
	fileName: string;
	jsonText: string;
	bundle: DiagnosticsBundle;
}> {
	const now = (options.now ?? (() => new Date()))();
	const today = now.toISOString().slice(0, 10);
	const days = Math.max(1, Math.min(7, Math.floor(options.days ?? DEFAULT_BUNDLE_DAYS)));
	const maxBytesPerFile = Math.max(4096, options.maxBytesPerFile ?? DEFAULT_MAX_FILE_TAIL_BYTES);
	const maxTotalBytes = Math.max(maxBytesPerFile, options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_LOG_BYTES);

	const cutoffMs = Date.parse(`${today}T00:00:00.000Z`) - (days - 1) * MS_PER_DAY;
	const candidates: Array<{ family: DiagnosticLogFamily; fileName: string; date: string; shard: number; size: number }> = [];

	try {
		const entries = await readdir(options.logDir);
		for (const fileName of entries) {
			const match = LOG_FILE_RE.exec(fileName);
			if (!match) continue;
			const family = match[1] as DiagnosticLogFamily;
			if (!LOG_FAMILIES.includes(family)) continue;
			const date = match[2];
			const fileMs = Date.parse(`${date}T00:00:00.000Z`);
			if (!Number.isFinite(fileMs) || fileMs < cutoffMs) continue;
			try {
				const info = await stat(join(options.logDir, fileName));
				if (!info.isFile()) continue;
				candidates.push({
					family,
					fileName,
					date,
					shard: match[3] ? Number.parseInt(match[3], 10) : 0,
					size: info.size,
				});
			} catch {
				// File vanished concurrently; skip.
			}
		}
	} catch {
		// Log directory may not exist yet; return bundle with empty logs array.
	}

	// Newest date and highest shard first so the most recent logs always fit within budget.
	candidates.sort((a, b) => b.date.localeCompare(a.date) || b.shard - a.shard || a.family.localeCompare(b.family));

	const logs: DiagnosticLogFileEntry[] = [];
	let remainingBudget = maxTotalBytes;

	for (const item of candidates) {
		if (remainingBudget <= 0) break;
		const allowance = Math.min(maxBytesPerFile, remainingBudget);
		try {
			const { content, truncated } = await readTailUtf8(join(options.logDir, item.fileName), item.size, allowance);
			const scrubbed = redactLogSecrets(content, options.homeDir);
			logs.push({
				family: item.family,
				fileName: item.fileName,
				sizeBytes: item.size,
				truncated,
				content: scrubbed,
			});
			remainingBudget -= Buffer.byteLength(scrubbed, "utf8");
		} catch {
			// Skip unreadable file rather than failing entire export.
		}
	}

	const bundle: DiagnosticsBundle = {
		schemaVersion: 1,
		exportedAt: now.toISOString(),
		environment: {
			platform: process.platform,
			arch: process.arch,
			nodeVersion: process.version,
			desktop: process.env.INNO_DESKTOP === "1",
		},
		configSummary: summarizeConfig(options.config),
		runtimeSnapshot: options.diagnostics,
		clientLogs: sanitizeClientLogs(options.clientLogs, options.homeDir),
		logs,
	};

	const jsonText = redactLogSecrets(JSON.stringify(bundle, null, 2), options.homeDir);
	return {
		fileName: `inno-agent-diagnostics-${today}.json`,
		jsonText,
		bundle: JSON.parse(jsonText) as DiagnosticsBundle,
	};
}
