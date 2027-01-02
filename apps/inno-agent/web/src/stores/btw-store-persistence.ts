import { getBtwState, saveBtwState } from "../api/btw.js";
import type { BtwExchange, BtwSessionState, BtwStateResponse } from "../types/btw.js";
import { pruneLruMap, touchLruMap } from "../utils/bounded-cache.js";
import { cloneExchange, cloneSession, normalizeSession } from "./btw-store-helpers.js";

export interface BtwPersistenceHost {
	readonly globalSessionId: string;
	readonly maxCachedSessions: number;
	readonly sessions: Map<string, BtwSessionState>;
	readonly hydratedSessions: Set<string>;
	readonly hydrationRequests: Map<string, Promise<void>>;
	readonly hydrationFailures: Map<string, string>;
	readonly activeRequests: ReadonlyMap<string, { previous?: BtwExchange }>;
	getActiveSessionId: () => string | null;
	sessionFor: (sessionId: string) => BtwSessionState;
	snapshotWindowState: () => Pick<BtwStateResponse, "window" | "windowInitialized" | "minimized" | "docked">;
	onBootHydrate: () => void;
	onRemoteStateLoaded: (sessionId: string, remote: BtwStateResponse, normalized: BtwSessionState) => void;
	publish: () => void;
}

export function createBtwStreamEmitter(publish: () => void, intervalMs: number) {
	let timer: ReturnType<typeof setTimeout> | null = null;
	let lastEmitAt = -intervalMs;

	const clear = (): void => {
		if (timer !== null) {
			clearTimeout(timer);
			timer = null;
		}
	};

	const schedule = (): void => {
		const now = typeof performance !== "undefined" ? performance.now() : Date.now();
		const elapsed = now - lastEmitAt;
		if (elapsed >= intervalMs && timer === null) {
			lastEmitAt = now;
			publish();
			return;
		}
		if (timer !== null) return;
		const delay = Math.max(0, intervalMs - elapsed);
		timer = setTimeout(() => {
			timer = null;
			lastEmitAt = typeof performance !== "undefined" ? performance.now() : Date.now();
			publish();
		}, delay);
	};

	return { clear, schedule };
}

/**
 * Owns debounced/serialized BTW session persistence, generation fencing, and
 * inactive session LRU eviction for `btw-store.ts`.
 */
export function createBtwPersistenceController(host: BtwPersistenceHost) {
	const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
	const sessionGenerations = new Map<string, number>();
	let persistQueue: Promise<void> = Promise.resolve();

	const hasActiveExchange = (session: BtwSessionState): boolean =>
		session.tabs.some((tab) => tab.exchanges.some((exchange) => host.activeRequests.has(exchange.id)));

	const canEvictSession = (sessionId: string, session: BtwSessionState): boolean =>
		sessionId !== host.globalSessionId
		&& sessionId !== host.getActiveSessionId()
		&& !host.hydrationRequests.has(sessionId)
		&& !persistTimers.has(sessionId)
		&& !hasActiveExchange(session);

	const evictInactiveSessions = (): void => {
		const evicted = pruneLruMap(host.sessions, host.maxCachedSessions, canEvictSession);
		for (const id of evicted) {
			host.hydratedSessions.delete(id);
			host.hydrationFailures.delete(id);
		}
		pruneLruMap(
			host.hydrationFailures,
			host.maxCachedSessions,
			(id) => id !== host.globalSessionId && id !== host.getActiveSessionId() && !host.hydrationRequests.has(id),
		);
	};

	const persistNow = (sessionId: string): void => {
		if (host.hydrationFailures.has(sessionId) || !host.sessions.has(sessionId)) return;
		const expectedGen = sessionGenerations.get(sessionId) ?? 0;
		const winState = host.snapshotWindowState();
		// An interrupted regeneration should reopen with the last complete answer.
		const session = cloneSession(host.sessionFor(sessionId), exchange => {
			const previous = exchange.status === "pending" ? host.activeRequests.get(exchange.id)?.previous : undefined;
			return cloneExchange(previous ?? exchange);
		});
		const payload: BtwStateResponse = {
			session,
			window: { ...winState.window },
			windowInitialized: winState.windowInitialized,
			minimized: winState.minimized,
			docked: winState.docked,
		};
		persistQueue = persistQueue
			.catch(() => undefined)
			.then(() => {
				if ((sessionGenerations.get(sessionId) ?? 0) !== expectedGen || !host.sessions.has(sessionId)) return;
				return saveBtwState(sessionId, payload);
			})
			.then(() => undefined)
			.catch(() => undefined);
	};

	const schedulePersist = (sessionId: string | null, delay = 180): void => {
		if (!sessionId || !host.sessions.has(sessionId) || host.hydrationFailures.has(sessionId)) return;
		const previous = persistTimers.get(sessionId);
		if (previous) clearTimeout(previous);
		const timer = setTimeout(() => {
			persistTimers.delete(sessionId);
			persistNow(sessionId);
		}, delay);
		persistTimers.set(sessionId, timer);
	};

	const flushPersistence = (sessionId = host.getActiveSessionId()): void => {
		if (!sessionId) return;
		const timer = persistTimers.get(sessionId);
		if (timer) clearTimeout(timer);
		persistTimers.delete(sessionId);
		persistNow(sessionId);
	};

	const invalidateSession = (sessionId: string): void => {
		sessionGenerations.set(sessionId, (sessionGenerations.get(sessionId) ?? 0) + 1);
		const timer = persistTimers.get(sessionId);
		if (timer) clearTimeout(timer);
		persistTimers.delete(sessionId);
	};

	let bootInitialized = false;

	const hydrateSession = async (sessionId: string): Promise<void> => {
		if (!sessionId) return;
		if (host.hydratedSessions.has(sessionId)) {
			touchLruMap(host.sessions, sessionId);
			return;
		}
		const existing = host.hydrationRequests.get(sessionId);
		if (existing) return existing;

		let request!: Promise<void>;
		request = (async () => {
			if (!bootInitialized) {
				bootInitialized = true;
				host.onBootHydrate();
			}
			try {
				const remote = await getBtwState(sessionId);
				if (host.hydrationRequests.get(sessionId) !== request) return;
				host.onRemoteStateLoaded(sessionId, remote, normalizeSession(remote.session));
				host.hydrationFailures.delete(sessionId);
				host.hydratedSessions.add(sessionId);
			} catch (err) {
				if (host.hydrationRequests.get(sessionId) !== request) return;
				// A failed GET says nothing about whether the server holds history.
				// Record the failure and leave the session unloaded (retryable via
				// hydrateSession/openOrRestore) instead of fabricating an empty
				// state that a later full-session PUT would persist over the real
				// tabs, drafts and exchanges.
				host.hydrationFailures.set(sessionId, err instanceof Error ? err.message : "Failed to load");
				evictInactiveSessions();
			}
			if (host.hydrationRequests.get(sessionId) === request) {
				host.hydrationRequests.delete(sessionId);
			}
			host.publish();
		})().catch((err) => {
			if (host.hydrationRequests.get(sessionId) === request) {
				host.hydrationRequests.delete(sessionId);
			}
			throw err;
		});
		host.hydrationRequests.set(sessionId, request);
		return request;
	};

	return {
		evictInactiveSessions,
		schedulePersist,
		flushPersistence,
		invalidateSession,
		hydrateSession,
	};
}
