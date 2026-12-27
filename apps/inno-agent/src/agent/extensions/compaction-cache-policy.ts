/**
 * Cache-friendly compaction rules & telemetry guard.
 *
 * Enforces invariant ordering and active-tool signature stability across
 * compaction events so summarizing older history does not unnecessarily churn
 * the static prompt prefix or active tool declaration schema (preserving LLM
 * KV-cache hit rates after `/smart-compact` or native compaction).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { logger } from "../../logger.js";

const policyLogger = logger.child({ module: "compaction-cache-policy" });

export interface CacheFriendlyCompactionRules {
	/** Wait for an idle turn boundary instead of breaking mid-stream prefix caches. */
	autoTriggerStrategy: "settled";
	/** Only compact automatically under real context pressure. */
	contextPressureOnly: boolean;
	/** Restore active tool set if a compaction hook unintentionally mutates declared tools. */
	preserveActiveToolsAcrossCompaction: boolean;
	/** Keep volatile recall/timestamp sections strictly at the end of systemPrompt. */
	enforceVolatileTailOrdering: boolean;
}

export const CACHE_FRIENDLY_COMPACTION_RULES: Readonly<CacheFriendlyCompactionRules> = {
	autoTriggerStrategy: "settled",
	contextPressureOnly: true,
	preserveActiveToolsAcrossCompaction: true,
	enforceVolatileTailOrdering: true,
};

export function signatureForActiveTools(toolNames: readonly string[]): string {
	return [...new Set(toolNames)].sort().join(",");
}

export interface CompactionCacheObservation {
	reason: "manual" | "threshold" | "overflow";
	preToolsSignature: string;
	postToolsSignature: string;
	activeToolsPreserved: boolean;
	restoredTools: boolean;
	tokensBefore?: number;
}

/**
 * Inspect whether an ordered list of labeled prompt sections places all
 * volatile sections after the last static prefix section.
 */
export function isCacheFriendlySectionOrder(
	sections: ReadonlyArray<{ kind: "static" | "volatile" }>,
): boolean {
	let seenVolatile = false;
	for (const section of sections) {
		if (section.kind === "volatile") {
			seenVolatile = true;
		} else if (seenVolatile) {
			return false;
		}
	}
	return true;
}

/**
 * Guard active tool declarations across `session_before_compact` -> `session_compact`
 * and emit structured diagnostics whenever cache stability could be affected.
 */
export function registerCompactionCachePolicy(
	pi: ExtensionAPI,
	onObserve?: (obs: CompactionCacheObservation) => void,
): void {
	let baselineTools: string[] | null = null;
	let baselineSignature = "";
	let preCompactTools: string[] | null = null;
	let preCompactSignature = "";

	const snapshotTools = () => {
		const active = typeof pi.getActiveTools === "function" ? pi.getActiveTools() : [];
		return {
			list: [...active],
			signature: signatureForActiveTools(active),
		};
	};

	pi.on("session_start", () => {
		const snap = snapshotTools();
		baselineTools = snap.list;
		baselineSignature = snap.signature;
		preCompactTools = null;
		preCompactSignature = "";
	});

	pi.on("session_before_compact", (event) => {
		const snap = snapshotTools();
		preCompactTools = snap.list;
		preCompactSignature = snap.signature;
		if (baselineSignature && snap.signature !== baselineSignature) {
			policyLogger.debug(
				{
					reason: event.reason,
					baselineToolsCount: baselineTools?.length ?? 0,
					currentToolsCount: snap.list.length,
				},
				"Active tool set changed prior to compaction; post-compaction KV prefix will realign cleanly",
			);
		}
	});

	pi.on("session_compact", (event) => {
		const expectedList = preCompactTools ?? baselineTools;
		const expectedSig = preCompactSignature || baselineSignature;
		const after = snapshotTools();
		let restoredTools = false;

		if (
			expectedList
			&& expectedSig
			&& after.signature !== expectedSig
			&& typeof pi.setActiveTools === "function"
		) {
			pi.setActiveTools(expectedList);
			restoredTools = true;
			policyLogger.info(
				{
					reason: event.reason,
					fromExtension: event.fromExtension,
					beforeCount: expectedList.length,
					driftedCount: after.list.length,
				},
				"Restored active tool declarations after compaction to preserve KV prefix cache",
			);
		}

		const observation: CompactionCacheObservation = {
			reason: event.reason,
			preToolsSignature: expectedSig,
			postToolsSignature: restoredTools ? expectedSig : after.signature,
			activeToolsPreserved: !expectedSig || restoredTools || after.signature === expectedSig,
			restoredTools,
			tokensBefore: event.compactionEntry?.tokensBefore,
		};
		baselineTools = expectedList ? [...expectedList] : after.list;
		baselineSignature = expectedSig || after.signature;
		preCompactTools = null;
		preCompactSignature = "";
		onObserve?.(observation);
	});

	pi.on("session_compact_failed", () => {
		preCompactTools = null;
		preCompactSignature = "";
	});
}
