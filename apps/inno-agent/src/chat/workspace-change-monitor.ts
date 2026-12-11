import { existsSync, watch } from "node:fs";
import { stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { logger } from "../logger.js";
import { WORKSPACE_IGNORES } from "../utils/file-helpers.js";

export interface WorkspaceFileChange {
	path: string;
	change: "created" | "modified" | "deleted";
}

export interface WorkspaceChangeMonitor {
	noteToolStart?(): void;
	noteToolEnd(toolCallId: string, toolName: string): void;
	close(): void;
}

const MAX_WORKSPACE_CHANGE_EVENTS = 40;
const MAX_PENDING_WORKSPACE_CHANGES = 500;
const WORKSPACE_CHANGE_SETTLE_MS = 80;

/**
 * Watches a session workspace during an active chat turn and publishes debounced
 * `workspace_change` stream events attributed to the most recent completed tool.
 */
export function createWorkspaceChangeMonitor(
	rootDir: string | null,
	publish: (event: unknown) => void,
): WorkspaceChangeMonitor | null {
	if (!rootDir || !existsSync(rootDir)) return null;
	const root = resolve(rootDir);
	const pending = new Map<string, "change" | "rename">();
	let overflowTruncated = false;
	let context: { toolCallId: string; toolName: string } | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let closed = false;

	const flushAsync = async () => {
		if (timer) clearTimeout(timer);
		timer = null;
		if (pending.size === 0 || !context) return;
		const activeContext = context;
		const entries = Array.from(pending.entries());
		const wasTruncated = overflowTruncated || entries.length > MAX_WORKSPACE_CHANGE_EVENTS;
		pending.clear();
		overflowTruncated = false;
		const changes: WorkspaceFileChange[] = [];
		for (const [path, eventType] of entries.slice(0, MAX_WORKSPACE_CHANGE_EVENTS)) {
			const fullPath = resolve(root, path);
			try {
				const info = await stat(fullPath);
				if (!info.isFile()) continue;
				changes.push({ path, change: eventType === "rename" ? "created" : "modified" });
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code === "ENOENT") {
					changes.push({ path, change: "deleted" });
				}
			}
		}
		if (changes.length > 0 && !closed) {
			try {
				publish({
					type: "workspace_change",
					...activeContext,
					changes,
					truncated: wasTruncated,
				});
			} catch (err) {
				logger.warn({ err }, "failed to publish workspace_change event");
			}
		}
	};

	const scheduleFlush = () => {
		if (!context || closed) return;
		if (timer) clearTimeout(timer);
		timer = setTimeout(() => { void flushAsync(); }, WORKSPACE_CHANGE_SETTLE_MS);
	};

	let watcher: ReturnType<typeof watch>;
	try {
		watcher = watch(root, { recursive: true }, (eventType, filename) => {
			if (!filename || closed) return;
			const fullPath = resolve(root, filename.toString());
			const relativePath = relative(root, fullPath);
			if (!relativePath || relativePath.startsWith("..") || isAbsolute(relativePath)) return;
			const normalizedPath = relativePath.replaceAll("\\", "/");
			if (normalizedPath.split("/").some((part) => WORKSPACE_IGNORES.has(part))) return;
			if (!pending.has(normalizedPath) && pending.size >= MAX_PENDING_WORKSPACE_CHANGES) {
				overflowTruncated = true;
			} else {
				pending.set(normalizedPath, eventType);
			}
			scheduleFlush();
		});
	} catch (err) {
		logger.warn({ err }, "workspace file monitoring unavailable");
		return null;
	}

	watcher.on("error", (err) => {
		logger.warn({ err }, "workspace file monitor failed");
		closed = true;
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
		try {
			watcher.close();
		} catch { /* ignore */ }
	});

	return {
		noteToolStart() {
			// Clear previous tool attribution so changes made by the next tool are not misattributed.
			context = null;
		},
		noteToolEnd(toolCallId, toolName) {
			context = { toolCallId, toolName };
			scheduleFlush();
		},
		close() {
			if (closed) return;
			closed = true;
			if (timer) {
				clearTimeout(timer);
				timer = null;
			}
			try {
				pending.clear();
			} finally {
				try {
					watcher.close();
				} catch { /* ignore */ }
			}
		},
	};
}
