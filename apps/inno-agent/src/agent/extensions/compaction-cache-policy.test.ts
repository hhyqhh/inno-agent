import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import {
	CACHE_FRIENDLY_COMPACTION_RULES,
	isCacheFriendlySectionOrder,
	registerCompactionCachePolicy,
	type CompactionCacheObservation,
} from "./compaction-cache-policy.js";

describe("cache-friendly compaction policy", () => {
	it("enforces volatile-after-static ordering for prefix cache stability", () => {
		expect(CACHE_FRIENDLY_COMPACTION_RULES.autoTriggerStrategy).toBe("settled");
		expect(CACHE_FRIENDLY_COMPACTION_RULES.contextPressureOnly).toBe(true);
		expect(
			isCacheFriendlySectionOrder([
				{ kind: "static" },
				{ kind: "static" },
				{ kind: "volatile" },
				{ kind: "volatile" },
			]),
		).toBe(true);
		expect(
			isCacheFriendlySectionOrder([
				{ kind: "static" },
				{ kind: "volatile" },
				{ kind: "static" },
			]),
		).toBe(false);
	});

	it("restores drifted active tool sets across session_before_compact and session_compact", () => {
		let activeTools = ["read", "grep", "tool_search", "mcp__docs__search"];
		const setActiveTools = vi.fn((names: string[]) => {
			activeTools = [...names];
		});
		const handlers = new Map<string, (event: Record<string, unknown>) => void>();
		const pi = {
			on: vi.fn((name: string, fn: (event: Record<string, unknown>) => void) => {
				handlers.set(name, fn);
			}),
			getActiveTools: () => activeTools,
			setActiveTools,
		} as unknown as ExtensionAPI;

		const observations: CompactionCacheObservation[] = [];
		registerCompactionCachePolicy(pi, (obs) => observations.push(obs));

		handlers.get("session_start")?.({ reason: "startup" });
		handlers.get("session_before_compact")?.({ reason: "threshold", branchEntries: [] });

		// Simulate an extension unexpectedly mutating active tools mid-compaction.
		activeTools = ["read"];

		handlers.get("session_compact")?.({
			reason: "threshold",
			fromExtension: true,
			compactionEntry: { tokensBefore: 240_000 },
		});

		expect(setActiveTools).toHaveBeenCalledWith(["read", "grep", "tool_search", "mcp__docs__search"]);
		expect(activeTools).toEqual(["read", "grep", "tool_search", "mcp__docs__search"]);
		expect(observations[0]).toMatchObject({
			reason: "threshold",
			restoredTools: true,
			activeToolsPreserved: true,
			tokensBefore: 240_000,
		});
	});
});
