#!/usr/bin/env node
// Synchronize release versions across the root package and app workspaces so
// Electron (app.getVersion() -> root package.json) and the backend HTTP API
// (/api/version/check -> apps/inno-agent/package.json) never drift apart.
const { existsSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const SYNCED_PACKAGE_PATHS = [
	"package.json",
	"apps/inno-agent/package.json",
	"apps/inno-agent/web/package.json",
];

const SYNCED_LOCK_KEYS = ["", "apps/inno-agent", "apps/inno-agent/web"];

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;

function detectIndent(raw) {
	const match = raw.match(/\n([ \t]+)"/);
	return match ? match[1] : "\t";
}

function writeJsonPreservingStyle(filePath, rawOriginal, data) {
	const indent = detectIndent(rawOriginal);
	const trailingNewline = rawOriginal.endsWith("\n") ? "\n" : "";
	writeFileSync(filePath, JSON.stringify(data, null, indent) + trailingNewline, "utf8");
}

function computeNextVersion(currentVersion, spec) {
	const trimmed = String(spec || "").trim();
	if (!trimmed) {
		throw new Error("Missing version argument (expected patch|minor|major or X.Y.Z)");
	}
	if (trimmed === "patch" || trimmed === "minor" || trimmed === "major") {
		const match = SEMVER_RE.exec(String(currentVersion || "").trim());
		if (!match) {
			throw new Error(`Current version "${currentVersion}" is not valid semver`);
		}
		const major = Number.parseInt(match[1], 10);
		const minor = Number.parseInt(match[2], 10);
		const patch = Number.parseInt(match[3], 10);
		if (trimmed === "major") return `${major + 1}.0.0`;
		if (trimmed === "minor") return `${major}.${minor + 1}.0`;
		return `${major}.${minor}.${patch + 1}`;
	}
	const explicit = SEMVER_RE.exec(trimmed);
	if (!explicit) {
		throw new Error(`Invalid version "${trimmed}" (expected patch|minor|major or semver X.Y.Z[-prerelease])`);
	}
	return trimmed.replace(/^v/, "");
}

function checkSyncedVersions(repoRoot) {
	const versions = {};
	for (const relPath of SYNCED_PACKAGE_PATHS) {
		const absPath = join(repoRoot, relPath);
		const pkg = JSON.parse(readFileSync(absPath, "utf8"));
		versions[relPath] = pkg.version;
	}
	const unique = new Set(Object.values(versions));
	if (unique.size !== 1) {
		const summary = Object.entries(versions).map(([file, ver]) => `${file}=${ver}`).join(", ");
		throw new Error(`Version drift detected across workspaces: ${summary}`);
	}
	const version = versions["package.json"];
	const lockPath = join(repoRoot, "package-lock.json");
	if (existsSync(lockPath)) {
		const lock = JSON.parse(readFileSync(lockPath, "utf8"));
		const mismatches = [];
		if (lock.version !== version) mismatches.push(`package-lock.json#version=${lock.version}`);
		if (lock.packages && typeof lock.packages === "object") {
			for (const key of SYNCED_LOCK_KEYS) {
				if (lock.packages[key] && lock.packages[key].version !== version) {
					mismatches.push(`package-lock.json#packages["${key}"]=${lock.packages[key].version}`);
				}
			}
		}
		if (mismatches.length > 0) {
			throw new Error(`Lockfile version drift (expected ${version}): ${mismatches.join(", ")}`);
		}
	}
	return version;
}

function syncVersion(repoRoot, spec) {
	const rootPkgPath = join(repoRoot, "package.json");
	const rootPkg = JSON.parse(readFileSync(rootPkgPath, "utf8"));
	const nextVersion = computeNextVersion(rootPkg.version, spec);

	for (const relPath of SYNCED_PACKAGE_PATHS) {
		const absPath = join(repoRoot, relPath);
		const raw = readFileSync(absPath, "utf8");
		const parsed = JSON.parse(raw);
		parsed.version = nextVersion;
		writeJsonPreservingStyle(absPath, raw, parsed);
	}

	const lockPath = join(repoRoot, "package-lock.json");
	if (existsSync(lockPath)) {
		const rawLock = readFileSync(lockPath, "utf8");
		const parsedLock = JSON.parse(rawLock);
		parsedLock.version = nextVersion;
		if (parsedLock.packages && typeof parsedLock.packages === "object") {
			for (const key of SYNCED_LOCK_KEYS) {
				if (parsedLock.packages[key] && typeof parsedLock.packages[key] === "object") {
					parsedLock.packages[key].version = nextVersion;
				}
			}
		}
		writeJsonPreservingStyle(lockPath, rawLock, parsedLock);
	}

	return nextVersion;
}

module.exports = {
	SYNCED_PACKAGE_PATHS,
	SYNCED_LOCK_KEYS,
	computeNextVersion,
	checkSyncedVersions,
	syncVersion,
};

if (require.main === module) {
	const repoRoot = join(__dirname, "..");
	const arg = process.argv[2];
	try {
		if (arg === "--check") {
			const version = checkSyncedVersions(repoRoot);
			console.log(`Synced version OK: ${version}`);
		} else {
			const nextVersion = syncVersion(repoRoot, arg);
			console.log(`Synced workspaces to version ${nextVersion}`);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
