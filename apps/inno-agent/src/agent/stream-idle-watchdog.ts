import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";

/**
 * Watchdog that aborts half-open / stalled LLM response streams.
 *
 * Only arms while an assistant message stream is open (between assistant
 * `message_start` and `message_end` / tool execution / retry / end), so slow
 * tools (`bash`, `l2_archive`, `office_render_document`, `ask_user_question`)
 * are never interrupted. Uses a longer budget before the first non-empty delta
 * (for slow prefill / hidden-reasoning models) and a tighter idle window once
 * tokens have already started streaming.
 */
const DEFAULT_STREAM_FIRST_DELTA_TIMEOUT_MS = 180_000;
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 90_000;

export interface StreamIdleTrip {
	readonly timeoutMs: number;
	readonly receivedAnyDelta: boolean;
	readonly deltaCount: number;
	readonly lastEventType: string;
}

export interface StreamIdleWatchdogOptions {
	/** Max silence after assistant `message_start` before the first non-empty delta. */
	firstDeltaTimeoutMs?: number;
	/** Max silence between streaming updates once at least one delta has arrived. */
	idleTimeoutMs?: number;
	onTimeout: (trip: StreamIdleTrip) => void;
}

export function streamIdleTimeoutMessage(trip: StreamIdleTrip): string {
	const seconds = Math.max(1, Math.round(trip.timeoutMs / 1000));
	return trip.receivedAnyDelta
		? `模型响应流中断：收到部分输出后超过 ${seconds} 秒无新内容，已自动停止，请重试。`
		: `模型响应超时：连接建立后超过 ${seconds} 秒未收到任何输出，已自动停止，请重试。`;
}

export class StreamIdleWatchdog {
	private readonly firstDeltaTimeoutMs: number;
	private readonly idleTimeoutMs: number;
	private readonly onTimeout: (trip: StreamIdleTrip) => void;

	private timer: ReturnType<typeof setTimeout> | null = null;
	private activeStream = false;
	private receivedAnyDelta = false;
	private deltaCount = 0;
	private lastEventType = "idle";
	private tripped = false;

	constructor(options: StreamIdleWatchdogOptions) {
		this.firstDeltaTimeoutMs = options.firstDeltaTimeoutMs ?? DEFAULT_STREAM_FIRST_DELTA_TIMEOUT_MS;
		this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
		this.onTimeout = options.onTimeout;
	}

	observe(event: AgentSessionEvent): void {
		if (this.tripped) return;

		switch (event.type) {
			case "turn_start": {
				// Arm before the provider returns HTTP response headers so pre-header
				// network blackholes cannot bypass the first-delta timeout budget.
				this.activeStream = true;
				this.receivedAnyDelta = false;
				this.deltaCount = 0;
				this.lastEventType = "turn_start";
				this.arm(this.firstDeltaTimeoutMs);
				return;
			}
			case "message_start": {
				const role = (event.message as { role?: string } | undefined)?.role;
				if (role === "assistant") {
					this.activeStream = true;
					this.receivedAnyDelta = false;
					this.deltaCount = 0;
					this.lastEventType = "message_start";
					this.arm(this.firstDeltaTimeoutMs);
				} else if (role !== "user" && role !== "toolResult") {
					this.disarm();
				}
				return;
			}
			case "message_update": {
				const ev = event.assistantMessageEvent;
				if (!ev || typeof ev.type !== "string") return;
				if (ev.type === "error" || ev.type === "done") {
					this.disarm();
					return;
				}
				if (!this.activeStream) {
					this.activeStream = true;
					this.receivedAnyDelta = false;
					this.deltaCount = 0;
				}
				const isDelta = ev.type === "thinking_delta" || ev.type === "text_delta" || ev.type === "toolcall_delta";
				if (isDelta) {
					if (typeof ev.delta !== "string" || ev.delta.length === 0) return;
					this.receivedAnyDelta = true;
					this.deltaCount += 1;
					this.lastEventType = ev.type;
					this.arm(this.idleTimeoutMs);
					return;
				}
				// Block start/end boundaries refresh the active window without shrinking
				// the pre-first-delta budget prematurely.
				this.lastEventType = ev.type;
				this.arm(this.receivedAnyDelta ? this.idleTimeoutMs : this.firstDeltaTimeoutMs);
				return;
			}
			case "message_end": {
				const role = (event.message as { role?: string } | undefined)?.role;
				if (role === undefined || role === "assistant") {
					this.disarm();
				}
				return;
			}
			case "tool_execution_start":
			case "auto_retry_start":
			case "compaction_start":
			case "turn_end":
			case "agent_end":
				this.disarm();
				return;
			default:
				return;
		}
	}

	reset(): void {
		this.disarm();
		this.tripped = false;
	}

	dispose(): void {
		this.disarm();
	}

	private disarm(): void {
		if (this.timer !== null) {
			clearTimeout(this.timer);
			this.timer = null;
		}
		this.activeStream = false;
	}

	private arm(timeoutMs: number): void {
		if (this.timer !== null) {
			clearTimeout(this.timer);
		}
		this.timer = setTimeout(() => {
			this.timer = null;
			if (!this.activeStream || this.tripped) return;
			this.tripped = true;
			this.activeStream = false;
			this.onTimeout({
				timeoutMs,
				receivedAnyDelta: this.receivedAnyDelta,
				deltaCount: this.deltaCount,
				lastEventType: this.lastEventType,
			});
		}, timeoutMs);
		this.timer.unref?.();
	}
}
