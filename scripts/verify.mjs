#!/usr/bin/env node
// Single source of truth for local and CI verification gates.
// GitHub Actions (.github/workflows/ci.yml) runs `npm run verify -- --profile ci`
// so local runs execute the exact same gates in the same order.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const VALID_PROFILES = ["full", "quick", "ci"];

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const NPM_CMD = process.platform === "win32" ? "npm.cmd" : "npm";
const NODE_CMD = process.execPath;

export const STEPS = [
	{
		name: "lint",
		cmd: NPM_CMD,
		args: ["run", "lint"],
		profiles: ["full", "quick", "ci"],
	},
	{
		name: "knip",
		cmd: NPM_CMD,
		args: ["run", "knip"],
		profiles: ["full", "quick", "ci"],
	},
	{
		name: "test:unit",
		cmd: NPM_CMD,
		args: ["test"],
		profiles: ["full", "quick", "ci"],
	},
	{
		name: "test:integration",
		cmd: NPM_CMD,
		args: ["run", "test:integration"],
		profiles: ["full", "ci"],
	},
	{
		name: "test:release",
		cmd: NPM_CMD,
		args: ["run", "test:release"],
		profiles: ["full", "quick", "ci"],
	},
	{
		name: "sync-version",
		cmd: NODE_CMD,
		args: ["scripts/sync-version.cjs", "--check"],
		profiles: ["full", "quick", "ci"],
	},
	{
		name: "check:translations",
		cmd: NPM_CMD,
		args: ["run", "check:translations"],
		profiles: ["full", "quick", "ci"],
	},
	{
		name: "check:css-budget",
		cmd: NPM_CMD,
		args: ["run", "check:css-budget"],
		profiles: ["full", "quick", "ci"],
	},
	{
		name: "check:file-size",
		cmd: NPM_CMD,
		args: ["run", "check:file-size"],
		profiles: ["full", "quick", "ci"],
	},
	{
		name: "check:skills-plugins",
		cmd: NPM_CMD,
		args: ["run", "check:skills-plugins"],
		profiles: ["full", "quick", "ci"],
	},
	{
		name: "check:docs",
		cmd: NPM_CMD,
		args: ["run", "check:docs"],
		profiles: ["full", "quick", "ci"],
	},
	{
		name: "build:backend",
		cmd: NPM_CMD,
		args: ["--workspace", "inno-agent", "run", "build"],
		profiles: ["full", "ci"],
	},
	{
		name: "build:web",
		cmd: NPM_CMD,
		args: ["--workspace", "inno-agent-web", "run", "build"],
		env: { NODE_OPTIONS: "--max-old-space-size=4096" },
		profiles: ["full", "ci"],
	},
	{
		name: "build:showcase",
		cmd: NPM_CMD,
		args: ["run", "showcase:build"],
		env: { NODE_OPTIONS: "--max-old-space-size=4096" },
		profiles: ["full", "ci"],
	},
];

export function selectSteps(profile) {
	if (!VALID_PROFILES.includes(profile)) {
		throw new Error(`Unknown verify profile "${profile}". Expected one of: ${VALID_PROFILES.join(", ")}`);
	}
	return STEPS.filter((step) => step.profiles.includes(profile));
}

export function parseVerifyArgs(argv) {
	const { values } = parseArgs({
		args: argv,
		options: {
			profile: { type: "string", default: "full" },
			list: { type: "boolean", default: false },
		},
	});
	return { profile: values.profile, list: values.list };
}

function runVerify(argv) {
	const { profile, list } = parseVerifyArgs(argv);
	const selected = selectSteps(profile);

	if (list) {
		console.log(`Verify profile: ${profile}`);
		for (const [index, step] of selected.entries()) {
			console.log(`  ${index + 1}. ${step.name}`);
		}
		return;
	}

	const startedAt = Date.now();
	for (const [index, step] of selected.entries()) {
		const stepStart = Date.now();
		console.log(`\n[verify ${index + 1}/${selected.length}] ${step.name}`);
		const result = spawnSync(step.cmd, step.args, {
			cwd: REPO_ROOT,
			stdio: "inherit",
			env: step.env ? { ...process.env, ...step.env } : process.env,
		});
		if (result.error) {
			throw result.error;
		}
		if (result.status !== 0) {
			const elapsed = ((Date.now() - stepStart) / 1000).toFixed(1);
			console.error(`\n[verify] FAILED at "${step.name}" after ${elapsed}s (exit ${result.status ?? 1}).`);
			process.exit(result.status ?? 1);
		}
		const elapsed = ((Date.now() - stepStart) / 1000).toFixed(1);
		console.log(`[verify] OK "${step.name}" (${elapsed}s)`);
	}

	const totalElapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
	console.log(`\n[verify] All ${selected.length} gates passed for profile "${profile}" in ${totalElapsed}s.`);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	runVerify(process.argv.slice(2));
}
