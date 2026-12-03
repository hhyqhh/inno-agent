const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const {
	computeNextVersion,
	checkSyncedVersions,
	syncVersion,
} = require("./sync-version.cjs");

function makeFixtureRepo(version = "0.8.0") {
	const root = mkdtempSync(join(tmpdir(), "inno-sync-version-"));
	mkdirSync(join(root, "apps", "inno-agent", "web"), { recursive: true });
	writeFileSync(join(root, "package.json"), `{\n\t"name": "inno-agent",\n\t"version": "${version}"\n}\n`);
	writeFileSync(join(root, "apps", "inno-agent", "package.json"), `{\n\t"name": "inno-agent",\n\t"version": "${version}"\n}\n`);
	writeFileSync(join(root, "apps", "inno-agent", "web", "package.json"), `{\n\t"name": "inno-agent-web",\n\t"version": "${version}"\n}\n`);
	writeFileSync(
		join(root, "package-lock.json"),
		JSON.stringify({
			name: "inno-agent",
			version,
			packages: {
				"": { name: "inno-agent", version },
				"apps/inno-agent": { version },
				"apps/inno-agent/web": { version },
				"apps/showcase": { version: "0.1.0" },
			},
		}, null, "\t") + "\n",
	);
	return root;
}

test("computeNextVersion supports patch/minor/major and explicit semver", () => {
	assert.equal(computeNextVersion("0.8.0", "patch"), "0.8.1");
	assert.equal(computeNextVersion("0.8.0", "minor"), "0.9.0");
	assert.equal(computeNextVersion("0.8.0", "major"), "1.0.0");
	assert.equal(computeNextVersion("0.8.0", "v0.9.1-beta.2"), "0.9.1-beta.2");
	assert.throws(() => computeNextVersion("0.8.0", "not-a-version"), /Invalid version/);
});

test("syncVersion updates root, backend, web, and package-lock while preserving tab indent", () => {
	const root = makeFixtureRepo("0.8.0");
	try {
		const next = syncVersion(root, "0.9.0-rc.1");
		assert.equal(next, "0.9.0-rc.1");
		assert.equal(checkSyncedVersions(root), "0.9.0-rc.1");
		const backendRaw = readFileSync(join(root, "apps", "inno-agent", "package.json"), "utf8");
		assert.ok(backendRaw.includes('\n\t"version": "0.9.0-rc.1"'));
		const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
		assert.equal(lock.packages["apps/showcase"].version, "0.1.0");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("checkSyncedVersions fails when backend package.json drifts from root", () => {
	const root = makeFixtureRepo("0.8.0");
	try {
		writeFileSync(join(root, "apps", "inno-agent", "package.json"), '{\n\t"name": "inno-agent",\n\t"version": "0.7.9"\n}\n');
		assert.throws(() => checkSyncedVersions(root), /Version drift/);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("current repository package versions are in sync", () => {
	const repoRoot = join(__dirname, "..");
	const version = checkSyncedVersions(repoRoot);
	assert.match(version, /^\d+\.\d+\.\d+/);
});
