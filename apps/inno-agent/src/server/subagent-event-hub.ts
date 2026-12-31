import type { SubagentEventHint, SubagentEventKind } from "../shared/subagent-protocol.js";

export type SubagentEventListener = (eventType: SubagentEventKind, hint: SubagentEventHint) => void;

/**
 * In-memory per-session pub/sub hub forwarding lightweight worker subagent
 * lifecycle hints to active SSE subscribers. Automatically drops empty session
 * listener sets so disconnected tabs retain zero memory.
 */
export class SubagentEventHub {
	private readonly listeners = new Map<string, Set<SubagentEventListener>>();

	subscribe(sessionId: string, listener: SubagentEventListener): () => void {
		let set = this.listeners.get(sessionId);
		if (!set) {
			set = new Set();
			this.listeners.set(sessionId, set);
		}
		set.add(listener);
		return () => {
			const current = this.listeners.get(sessionId);
			if (!current) return;
			current.delete(listener);
			if (current.size === 0) this.listeners.delete(sessionId);
		};
	}

	publish(sessionId: string, eventType: SubagentEventKind, hint: SubagentEventHint): void {
		const set = this.listeners.get(sessionId);
		if (!set || set.size === 0) return;
		for (const listener of [...set]) {
			try {
				listener(eventType, hint);
			} catch {
				// Listener failures must never disrupt other subscribers.
			}
		}
	}

	clear(): void {
		this.listeners.clear();
	}
}
