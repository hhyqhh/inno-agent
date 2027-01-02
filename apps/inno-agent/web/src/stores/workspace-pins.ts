export function workspacePinBucketKey(workspaceId: string | null): string {
	return workspaceId ?? "__temp__";
}

function pinStorageKey(workspaceId: string | null): string {
	return `inno-start-pins:${workspacePinBucketKey(workspaceId)}`;
}

export function readStoredWorkspacePins(workspaceId: string | null): string[] {
	try {
		if (typeof localStorage === "undefined") return [];
		const raw = localStorage.getItem(pinStorageKey(workspaceId));
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
	} catch {
		return [];
	}
}

export function writeStoredWorkspacePins(workspaceId: string | null, pins: string[]): void {
	try {
		if (typeof localStorage === "undefined") return;
		localStorage.setItem(pinStorageKey(workspaceId), JSON.stringify(pins));
	} catch {
		// Ignore storage quota or private-mode failures.
	}
}

export function relocatePinEntries(
	current: readonly string[],
	oldPath: string,
	newPath: string,
): { next: string[]; changed: boolean } {
	const oldPrefix = `file:${oldPath}`;
	const oldDirPrefix = `${oldPrefix}/`;
	let changed = false;
	const next = current.map((entry) => {
		if (entry === oldPrefix) {
			changed = true;
			return `file:${newPath}`;
		}
		if (entry.startsWith(oldDirPrefix)) {
			changed = true;
			return `file:${newPath}${entry.slice(oldPrefix.length)}`;
		}
		return entry;
	});
	return { next, changed };
}

export function removePinEntries(current: readonly string[], path: string): string[] {
	const target = `file:${path}`;
	const dirPrefix = `${target}/`;
	return current.filter((entry) => entry !== target && !entry.startsWith(dirPrefix));
}
