/**
 * Tiny unidirectional session lifecycle bus so `stores/` can announce session
 * deletion to higher-level UI runtimes (e.g. `react/chat/composer/`) without
 * introducing a `stores -> react` dependency or breaking existing store mocks.
 */
const sessionDeletedListeners = new Set<(sessionId: string) => void>();

export function onSessionDeleted(listener: (sessionId: string) => void): () => void {
	sessionDeletedListeners.add(listener);
	return () => {
		sessionDeletedListeners.delete(listener);
	};
}

export function notifySessionDeleted(sessionId: string): void {
	for (const listener of sessionDeletedListeners) {
		listener(sessionId);
	}
}
