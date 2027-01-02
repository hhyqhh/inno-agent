/**
 * Small, dependency-free LRU/FIFO bounding helpers for in-memory frontend Maps
 * and Sets so long-lived desktop sessions do not grow caches indefinitely.
 * Relies on JS Map/Set insertion order (oldest entry first, MRU last).
 */

export function touchLruMap<K, V>(map: Map<K, V>, key: K): V | undefined {
	if (!map.has(key)) return undefined;
	const value = map.get(key) as V;
	map.delete(key);
	map.set(key, value);
	return value;
}

export function pruneLruMap<K, V>(
	map: Map<K, V>,
	maxEntries: number,
	canEvict?: (key: K, value: V) => boolean,
): K[] {
	const limit = Math.max(0, Math.floor(maxEntries));
	if (map.size <= limit) return [];
	const evicted: K[] = [];
	for (const [key, value] of [...map.entries()]) {
		if (map.size <= limit) break;
		if (canEvict && !canEvict(key, value)) continue;
		map.delete(key);
		evicted.push(key);
	}
	return evicted;
}

export function setLruMap<K, V>(
	map: Map<K, V>,
	key: K,
	value: V,
	maxEntries: number,
	canEvict?: (key: K, value: V) => boolean,
): K[] {
	if (map.has(key)) map.delete(key);
	map.set(key, value);
	return pruneLruMap(map, maxEntries, canEvict);
}

export function addBoundedSet<T>(set: Set<T>, value: T, maxEntries: number): void {
	const limit = Math.max(0, Math.floor(maxEntries));
	if (limit === 0) {
		set.clear();
		return;
	}
	if (set.has(value)) set.delete(value);
	set.add(value);
	while (set.size > limit) {
		const oldest = set.values().next().value;
		if (oldest === undefined) break;
		set.delete(oldest);
	}
}

export interface ByteBudgetLruCache<V> {
	readonly size: number;
	readonly totalBytes: number;
	get(key: string): V | undefined;
	has(key: string): boolean;
	set(key: string, value: V, bytes: number): boolean;
	/** Update the tracked byte size of an in-place entry (e.g. when a cached Promise resolves).
	 *  Deletes and returns false if `expectedValue` was replaced or exceeds `maxBytes`. */
	updateBytes(key: string, expectedValue: V, bytes: number): boolean;
	delete(key: string): boolean;
	/** Delete `key` only if it still maps to `expectedValue`. */
	deleteValue(key: string, expectedValue: V): boolean;
	clear(): void;
}

export function createByteBudgetLruCache<V>(options: {
	maxBytes: number;
	maxEntries: number;
}): ByteBudgetLruCache<V> {
	const maxBytes = Math.max(0, options.maxBytes);
	const maxEntries = Math.max(0, Math.floor(options.maxEntries));
	const entries = new Map<string, { value: V; bytes: number }>();
	let totalBytes = 0;

	const removeEntry = (key: string): boolean => {
		const existing = entries.get(key);
		if (!existing) return false;
		entries.delete(key);
		totalBytes -= existing.bytes;
		return true;
	};

	const evictOverflow = (protectedKey?: string): void => {
		if (entries.size <= maxEntries && totalBytes <= maxBytes) return;
		for (const [key] of [...entries.entries()]) {
			if (entries.size <= maxEntries && totalBytes <= maxBytes) break;
			if (key === protectedKey) continue;
			removeEntry(key);
		}
	};

	return {
		get size() {
			return entries.size;
		},
		get totalBytes() {
			return totalBytes;
		},
		get(key) {
			const entry = entries.get(key);
			if (!entry) return undefined;
			entries.delete(key);
			entries.set(key, entry);
			return entry.value;
		},
		has(key) {
			return entries.has(key);
		},
		set(key, value, bytes) {
			const normalizedBytes = Math.max(0, bytes);
			removeEntry(key);
			if (maxEntries === 0 || normalizedBytes > maxBytes) return false;
			entries.set(key, { value, bytes: normalizedBytes });
			totalBytes += normalizedBytes;
			evictOverflow(key);
			return true;
		},
		updateBytes(key, expectedValue, bytes) {
			const entry = entries.get(key);
			if (!entry || entry.value !== expectedValue) return false;
			const normalizedBytes = Math.max(0, bytes);
			if (normalizedBytes > maxBytes) {
				removeEntry(key);
				return false;
			}
			totalBytes += normalizedBytes - entry.bytes;
			entry.bytes = normalizedBytes;
			entries.delete(key);
			entries.set(key, entry);
			evictOverflow(key);
			return true;
		},
		delete: removeEntry,
		deleteValue(key, expectedValue) {
			const entry = entries.get(key);
			if (!entry || entry.value !== expectedValue) return false;
			return removeEntry(key);
		},
		clear() {
			entries.clear();
			totalBytes = 0;
		},
	};
}
