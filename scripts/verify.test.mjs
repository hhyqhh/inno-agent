import assert from "node:assert/strict";
import { test } from "node:test";
import { parseVerifyArgs, selectSteps } from "./verify.mjs";

test("parseVerifyArgs defaults to full profile and list=false", () => {
	assert.deepEqual(parseVerifyArgs([]), { profile: "full", list: false });
	assert.deepEqual(parseVerifyArgs(["--profile", "quick", "--list"]), { profile: "quick", list: true });
});

test("selectSteps returns expected gates for quick vs ci profiles", () => {
	const quickNames = selectSteps("quick").map((s) => s.name);
	assert.deepEqual(quickNames, [
		"lint",
		"knip",
		"test:unit",
		"test:release",
		"sync-version",
		"check:translations",
		"check:css-budget",
		"check:file-size",
		"check:skills-plugins",
		"check:docs",
	]);

	const ciNames = selectSteps("ci").map((s) => s.name);
	assert.deepEqual(ciNames, [
		"lint",
		"knip",
		"test:unit",
		"test:integration",
		"test:release",
		"sync-version",
		"check:translations",
		"check:css-budget",
		"check:file-size",
		"check:skills-plugins",
		"check:docs",
		"build:backend",
		"build:web",
		"build:showcase",
	]);
});

test("selectSteps rejects unknown profiles", () => {
	assert.throws(() => selectSteps("invalid"), /Unknown verify profile/);
});
