import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { expandInnoSlashCommand } from "../shared/inno-slash-commands.js";
import type { SteerTurnContextEntry } from "./native-image-fallback.js";

interface PendingSteerRecord {
	steerId: string;
	queuedText: string;
	queueMessage: unknown;
	contextEntry?: SteerTurnContextEntry;
}

interface InternalSteerSession {
	agent?: {
		steeringQueue?: {
			messages?: unknown[];
		};
	};
	_steeringMessages?: string[];
	_emitQueueUpdate?: () => void;
}

/**
 * Tracks unconsumed mid-turn steering entries in the active PI AgentSession so a
 * steer can be deterministically cancelled before the agent loop drains it.
 */
export class TurnSteerTracker {
	readonly contexts: SteerTurnContextEntry[] = [];
	private readonly pending: PendingSteerRecord[] = [];
	private opChain: Promise<void> = Promise.resolve();

	reset(): void {
		this.pending.length = 0;
		this.contexts.length = 0;
	}

	private serialize<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.opChain.then(fn, fn);
		this.opChain = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	enqueue(
		session: AgentSession,
		prompt: string,
		images?: ImageContent[],
		attachmentContext?: string,
		steerId?: string,
	): Promise<boolean> {
		return this.serialize(async () => {
			const expanded = expandInnoSlashCommand(prompt) ?? prompt;
			const internal = session as unknown as InternalSteerSession;
			const queueMessages = internal.agent?.steeringQueue?.messages;
			const beforeMessages = Array.isArray(queueMessages) ? new Set(queueMessages) : null;
			const beforeTextCount = session.getSteeringMessages().length;

			const contextEntry = attachmentContext
				? { prompt: expanded, context: attachmentContext }
				: undefined;
			if (contextEntry) {
				this.contexts.push(contextEntry);
			}

			try {
				await session.steer(expanded, images);
			} catch (error) {
				if (contextEntry) {
					const idx = this.contexts.indexOf(contextEntry);
					if (idx >= 0) this.contexts.splice(idx, 1);
				}
				throw error;
			}

			if (steerId && beforeMessages && Array.isArray(queueMessages)) {
				const addedMsg = queueMessages.find((msg) => !beforeMessages.has(msg));
				if (addedMsg !== undefined) {
					const steeringTexts = session.getSteeringMessages();
					const queuedText = steeringTexts.length > beforeTextCount
						? steeringTexts[steeringTexts.length - 1]!
						: expanded;
					this.pending.push({ steerId, queuedText, queueMessage: addedMsg, contextEntry });
				}
			}
			return true;
		});
	}

	cancel(session: AgentSession, steerId: string): Promise<boolean> {
		return this.serialize(async () => {
			const idx = this.pending.findIndex((entry) => entry.steerId === steerId);
			if (idx < 0) return false;
			const [entry] = this.pending.splice(idx, 1);

			const internal = session as unknown as InternalSteerSession;
			const queueMessages = internal.agent?.steeringQueue?.messages;
			if (!Array.isArray(queueMessages)) return false;

			// Once `agent-loop` drains the steering queue into the active step's
			// `pendingMessages`, cancelling would desync UI from the model context.
			const queueIndex = queueMessages.indexOf(entry.queueMessage);
			if (queueIndex < 0) return false;

			queueMessages.splice(queueIndex, 1);
			if (Array.isArray(internal._steeringMessages)) {
				if (
					queueIndex < internal._steeringMessages.length
					&& internal._steeringMessages[queueIndex] === entry.queuedText
				) {
					internal._steeringMessages.splice(queueIndex, 1);
				} else {
					const textIdx = internal._steeringMessages.indexOf(entry.queuedText);
					if (textIdx >= 0) internal._steeringMessages.splice(textIdx, 1);
				}
				internal._emitQueueUpdate?.();
			}

			if (entry.contextEntry) {
				const ctxIdx = this.contexts.indexOf(entry.contextEntry);
				if (ctxIdx >= 0) this.contexts.splice(ctxIdx, 1);
			}
			return true;
		});
	}
}
