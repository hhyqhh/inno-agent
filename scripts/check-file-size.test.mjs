import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
	collectProductionSourceFiles,
	evaluateFileSizeBudget,
	ratchetFileSizeBudget,
} from "./check-file-size.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

test("evaluateFileSizeBudget rejects new oversized files and growing grandfathered files", () => {
	const budget = {
		maxLines: 800,
		ratchetReminderDelta: 20,
		overrides: {
			"src/legacy.ts": 950,
		},
	};

	const newOversized = evaluateFileSizeBudget(
		[
			{ path: "src/legacy.ts", lines: 950 },
			{ path: "src/new-big.ts", lines: 801 },
		],
		budget,
	);
	assert.equal(newOversized.ok, false);
	assert.deepEqual(newOversized.violations, [
		{ path: "src/new-big.ts", lines: 801, limit: 800, kind: "exceeds_max" },
	]);

	const grewLegacy = evaluateFileSizeBudget(
		[{ path: "src/legacy.ts", lines: 951 }],
		budget,
	);
	assert.equal(grewLegacy.ok, false);
	assert.deepEqual(grewLegacy.violations, [
		{ path: "src/legacy.ts", lines: 951, limit: 950, kind: "override_grew" },
	]);
});

test("ratchetFileSizeBudget tightens ceilings downward, retires <= maxLines, and drops deleted files", () => {
	const budget = {
		maxLines: 800,
		ratchetReminderDelta: 20,
		overrides: {
			"src/a.ts": 1000,
			"src/b.ts": 850,
			"src/deleted.ts": 900,
		},
	};

	const tightened = ratchetFileSizeBudget(
		[
			{ path: "src/a.ts", lines: 910 },
			{ path: "src/b.ts", lines: 780 },
			{ path: "src/small.ts", lines: 200 },
		],
		budget,
	);
	assert.deepEqual(tightened.overrides, {
		"src/a.ts": 910,
	});

	assert.throws(
		() => ratchetFileSizeBudget([{ path: "src/a.ts", lines: 1005 }], budget),
		/Cannot ratchet file-size budget/,
	);
});

test("current repository production files stay within scripts/file-size-budget.json", () => {
	const budget = JSON.parse(readFileSync(resolve(REPO_ROOT, "scripts/file-size-budget.json"), "utf8"));
	const files = collectProductionSourceFiles(REPO_ROOT, budget.scanRoots);
	const result = evaluateFileSizeBudget(files, budget);
	assert.equal(result.ok, true, JSON.stringify(result, null, 2));
});
