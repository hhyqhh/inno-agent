import { logger } from "../logger.js";

export const DEFAULT_PROVIDER_FAILURE_THRESHOLD = 5;
export const DEFAULT_PROVIDER_COOLDOWN_MS = 30_000;

export class ProviderCircuitOpenError extends Error {
	readonly provider: string;
	readonly retryAfterMs: number;

	constructor(provider: string, retryAfterMs: number) {
		const waitSec = Math.max(1, Math.ceil(retryAfterMs / 1_000));
		super(
			`Provider "${provider}" is temporarily paused after repeated hard failures. Retry in ~${waitSec}s or update provider settings.`,
		);
		this.name = "ProviderCircuitOpenError";
		this.provider = provider;
		this.retryAfterMs = retryAfterMs;
	}
}

/**
 * Conservative classifier for cross-session provider circuit breaking.
 * Only clear hard infrastructure/auth failures (5xx, unreachable network, 401)
 * trip the breaker; aborts, rate limits (429), context overflow, modality
 * mismatches, and 4xx request errors always return `false`.
 */
export function isHardProviderFailure(errorMessage: string | undefined): boolean {
	if (!errorMessage) return false;
	const msg = errorMessage.trim().toLowerCase();
	if (!msg) return false;

	// Explicit exclusions come first so compound error texts never false-trip.
	if (
		msg.includes("abort")
		|| msg.includes("cancel")
		|| msg.includes("stopped by user")
		|| msg.includes("已取消")
		|| msg.includes("context length")
		|| msg.includes("context_length")
		|| msg.includes("maximum context")
		|| msg.includes("too many tokens")
		|| msg.includes("payload too large")
		|| /\b413\b/.test(msg)
		|| msg.includes("rate limit")
		|| msg.includes("rate_limit")
		|| msg.includes("too many requests")
		|| msg.includes("quota")
		|| /\b429\b/.test(msg)
		|| msg.includes("invalid_request")
		|| msg.includes("bad request")
		|| msg.includes("model_not_found")
		|| msg.includes("not found")
		|| msg.includes("unsupported")
		|| /\b(400|404|422)\b/.test(msg)
		|| msg.includes("image")
		|| msg.includes("multimodal")
	) {
		return false;
	}

	// Hard auth rejection.
	if (
		/\b401\b/.test(msg)
		|| msg.includes("unauthorized")
		|| msg.includes("invalid api key")
		|| msg.includes("invalid_api_key")
		|| msg.includes("incorrect api key")
		|| msg.includes("authentication failed")
	) {
		return true;
	}

	// Hard network / transport outage.
	if (
		msg.includes("econnrefused")
		|| msg.includes("econnreset")
		|| msg.includes("enotfound")
		|| msg.includes("eai_again")
		|| msg.includes("etimedout")
		|| msg.includes("fetch failed")
		|| msg.includes("network error")
		|| msg.includes("socket hang up")
	) {
		return true;
	}

	// Hard upstream 5xx errors (anchored to avoid matching arbitrary numbers).
	if (
		/(?:http|status|code|error)[\s:=/-]*50[0234]\b/.test(msg)
		|| /^\s*50[0234]\b/.test(msg)
		|| msg.includes("internal server error")
		|| msg.includes("bad gateway")
		|| msg.includes("service unavailable")
		|| msg.includes("gateway timeout")
		|| msg.includes("overloaded")
	) {
		return true;
	}

	return false;
}

interface ProviderCircuitEntry {
	consecutiveFailures: number;
	openedUntil: number;
	halfOpenInFlight: boolean;
}

export interface ProviderCircuitBreakerOptions {
	failureThreshold?: number;
	cooldownMs?: number;
	now?: () => number;
}

/**
 * Master-side per-provider circuit breaker shared across all concurrent Workers.
 * Uses a single half-open probe after cooldown so recovering providers do not
 * face a thundering herd from queued Web/IM sessions.
 */
export class ProviderCircuitBreaker {
	private readonly failureThreshold: number;
	private readonly cooldownMs: number;
	private readonly now: () => number;
	private readonly entries = new Map<string, ProviderCircuitEntry>();

	constructor(options: ProviderCircuitBreakerOptions = {}) {
		this.failureThreshold = options.failureThreshold ?? DEFAULT_PROVIDER_FAILURE_THRESHOLD;
		this.cooldownMs = options.cooldownMs ?? DEFAULT_PROVIDER_COOLDOWN_MS;
		this.now = options.now ?? Date.now;
	}

	/** Reserve execution permission; returns whether this call is the half-open probe. */
	acquire(provider: string | undefined): { isProbe: boolean } {
		if (!provider) return { isProbe: false };
		const entry = this.entries.get(provider);
		if (!entry || entry.openedUntil === 0) return { isProbe: false };
		const nowMs = this.now();
		if (nowMs < entry.openedUntil) {
			throw new ProviderCircuitOpenError(provider, entry.openedUntil - nowMs);
		}
		if (entry.halfOpenInFlight) {
			throw new ProviderCircuitOpenError(provider, 1_000);
		}
		entry.halfOpenInFlight = true;
		return { isProbe: true };
	}

	recordSuccess(provider: string | undefined): void {
		if (!provider) return;
		const entry = this.entries.get(provider);
		if (!entry) return;
		if (entry.openedUntil > 0 || entry.consecutiveFailures >= this.failureThreshold) {
			logger.info({ provider }, "provider circuit breaker closed after healthy turn");
		}
		this.entries.delete(provider);
	}

	recordFailure(provider: string | undefined, errorMessage: string | undefined, isProbe = false): void {
		if (!provider) return;
		const entry = this.entries.get(provider);
		if (!isHardProviderFailure(errorMessage)) {
			// Release an aborted/non-hard half-open probe without resetting open cooldown.
			if (isProbe && entry) entry.halfOpenInFlight = false;
			return;
		}
		const nowMs = this.now();
		const next: ProviderCircuitEntry = entry ?? {
			consecutiveFailures: 0,
			openedUntil: 0,
			halfOpenInFlight: false,
		};
		next.halfOpenInFlight = false;
		next.consecutiveFailures += 1;
		if (isProbe || next.consecutiveFailures >= this.failureThreshold) {
			next.openedUntil = nowMs + this.cooldownMs;
			logger.warn(
				{ provider, consecutiveFailures: next.consecutiveFailures, cooldownMs: this.cooldownMs, isProbe },
				"provider circuit breaker opened after repeated hard failures",
			);
		}
		this.entries.set(provider, next);
	}

	/** Always release a half-open probe token if execution ended via abort or unexpected throw. */
	releaseProbe(provider: string | undefined, isProbe: boolean): void {
		if (!provider || !isProbe) return;
		const entry = this.entries.get(provider);
		if (entry) entry.halfOpenInFlight = false;
	}

	reset(provider?: string): void {
		if (provider) this.entries.delete(provider);
		else this.entries.clear();
	}

	isOpen(provider: string): boolean {
		const entry = this.entries.get(provider);
		return Boolean(entry && entry.openedUntil > this.now());
	}
}
