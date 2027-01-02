#!/usr/bin/env node
// Verify that a packaged Electron app.asar contains every runtime dependency
// declared by the desktop shell (root package.json) and the backend workspace
// (apps/inno-agent/package.json).
//
// Background: In v0.9.0, root package.json and apps/inno-agent/package.json
// shared the name "inno-agent". When root added "electron-updater",
// electron-builder's npm collector matched the workspace sub-package (missing
// electron-updater), failed dependency validation, and fell back to manual
// traversal of root dependencies only — dropping all 400+ backend packages
// (starting with "pino"). This gate catches any regression on all platforms.
const { closeSync, existsSync, openSync, readFileSync, readSync } = require("node:fs");
const { join, resolve } = require("node:path");

function readAsarHeader(asarPath) {
	if (!existsSync(asarPath)) {
		throw new Error(`Packaged app.asar not found: ${asarPath}`);
	}
	const fd = openSync(asarPath, "r");
	try {
		const sizeBuf = Buffer.alloc(16);
		const bytesRead = readSync(fd, sizeBuf, 0, 16, 0);
		if (bytesRead < 16) {
			throw new Error(`Invalid app.asar header (too short): ${asarPath}`);
		}
		const jsonSize = sizeBuf.readUInt32LE(12);
		const headerBuf = Buffer.alloc(jsonSize);
		const headerRead = readSync(fd, headerBuf, 0, jsonSize, 16);
		if (headerRead < jsonSize) {
			throw new Error(`Truncated app.asar header: ${asarPath}`);
		}
		return JSON.parse(headerBuf.toString("utf8"));
	} finally {
		closeSync(fd);
	}
}

function hasAsarPath(header, segments) {
	let node = header;
	for (const seg of segments) {
		if (!node || typeof node !== "object" || !node.files || !(seg in node.files)) {
			return false;
		}
		node = node.files[seg];
	}
	return Boolean(node);
}

function hasPackagedModule(header, pkgName) {
	const pkgSegments = pkgName.split("/");
	return (
		hasAsarPath(header, ["node_modules", ...pkgSegments, "package.json"]) ||
		hasAsarPath(header, ["apps", "inno-agent", "node_modules", ...pkgSegments, "package.json"])
	);
}

function collectExpectedRuntimeDeps(repoRoot) {
	const rootPkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
	const backendPkg = JSON.parse(readFileSync(join(repoRoot, "apps", "inno-agent", "package.json"), "utf8"));
	const workspaceNames = new Set([backendPkg.name]);

	const expected = new Set();
	for (const dep of Object.keys(rootPkg.dependencies || {})) {
		if (dep.startsWith("@types/") || workspaceNames.has(dep)) continue;
		expected.add(dep);
	}
	for (const dep of Object.keys(backendPkg.dependencies || {})) {
		if (dep.startsWith("@types/")) continue;
		expected.add(dep);
	}
	return Array.from(expected).sort();
}

function readAsarFile(asarPath, header, segments) {
	let node = header;
	for (const seg of segments) {
		if (!node || typeof node !== "object" || !node.files || !(seg in node.files)) {
			return null;
		}
		node = node.files[seg];
	}
	if (!node || node.files) return null;
	if (node.unpacked) {
		const unpackedPath = join(`${asarPath}.unpacked`, ...segments);
		return existsSync(unpackedPath) ? readFileSync(unpackedPath, "utf8") : null;
	}
	const fd = openSync(asarPath, "r");
	try {
		const sizeBuf = Buffer.alloc(16);
		if (readSync(fd, sizeBuf, 0, 16, 0) < 16) return null;
		const payloadOffset = sizeBuf.readUInt32LE(4) + 8;
		const fileBuf = Buffer.alloc(node.size);
		if (readSync(fd, fileBuf, 0, node.size, payloadOffset + Number(node.offset)) < node.size) {
			return null;
		}
		return fileBuf.toString("utf8");
	} finally {
		closeSync(fd);
	}
}

function parseSemver(version) {
	const match = String(version || "").match(/^(\d+)\.(\d+)\.(\d+)/);
	return match ? match.slice(1).map(Number) : null;
}

function meetsMinVersion(actualVersion, declaredRange) {
	const actual = parseSemver(actualVersion);
	const expected = parseSemver(String(declaredRange || "").replace(/^[\^~>=<=\s]+/, ""));
	if (!actual || !expected) return false;
	for (let i = 0; i < 3; i++) {
		if (actual[i] !== expected[i]) return actual[i] > expected[i];
	}
	return true;
}

function resolvePackagedModuleVersion(asarPath, header, pkgName) {
	const pkgSegments = pkgName.split("/");
	// Prefer backend-local apps/inno-agent/node_modules over hoisted root node_modules
	// to match Node module resolution order from apps/inno-agent/dist/*.js.
	for (const base of [
		["apps", "inno-agent", "node_modules"],
		["node_modules"],
	]) {
		const raw = readAsarFile(asarPath, header, [...base, ...pkgSegments, "package.json"]);
		if (!raw) continue;
		try {
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed.version === "string") return parsed.version;
		} catch {
			// Ignore malformed package.json and fall through to missing error.
		}
	}
	return null;
}

function collectBackendVersionPinnedDeps(repoRoot) {
	const backendPkg = JSON.parse(readFileSync(join(repoRoot, "apps", "inno-agent", "package.json"), "utf8"));
	const pins = {};
	for (const dep of ["undici", "yaml"]) {
		if (backendPkg.dependencies?.[dep]) {
			pins[dep] = backendPkg.dependencies[dep];
		}
	}
	return pins;
}

function verifyPackagedAsarDeps(asarPath, repoRoot = resolve(__dirname, "..")) {
	const header = readAsarHeader(asarPath);
	const requiredEntries = [
		["electron", "main.js"],
		["apps", "inno-agent", "dist", "server.js"],
		["apps", "inno-agent", "dist", "logger.js"],
		["apps", "inno-agent", "web", "dist", "index.html"],
	];
	const missingEntries = requiredEntries
		.filter((segments) => !hasAsarPath(header, segments))
		.map((segments) => segments.join("/"));
	if (missingEntries.length > 0) {
		throw new Error(`Packaged app.asar is missing required entry files: ${missingEntries.join(", ")}`);
	}

	// Guard against regressing back to duplicating the workspace directory,
	// frontend-only node_modules, or repo-root runtime/source directories into app.asar.
	const forbiddenEntries = [
		[".code-review-graph"],
		[".tmp"],
		[".zcode"],
		["runtime"],
		["apps", "inno-agent", "src"],
		["apps", "inno-agent", "web", "src"],
		["node_modules", "inno-agent", "web"],
		["apps", "inno-agent", "node_modules", "pdfjs-dist"],
	];
	const presentForbidden = forbiddenEntries
		.filter((segments) => hasAsarPath(header, segments))
		.map((segments) => segments.join("/"));
	if (presentForbidden.length > 0) {
		throw new Error(`Packaged app.asar contains bloated/forbidden entries: ${presentForbidden.join(", ")}`);
	}

	// Regression guard: broad filename excludes like `{,.*}` previously pruned
	// runtime `.js` modules (e.g. pi-coding-agent's `dist/utils/changelog.js`).
	const piInteractivePath = ["node_modules", "@earendil-works", "pi-coding-agent", "dist", "modes", "interactive", "interactive-mode.js"];
	const piChangelogPath = ["node_modules", "@earendil-works", "pi-coding-agent", "dist", "utils", "changelog.js"];
	if (hasAsarPath(header, piInteractivePath) && !hasAsarPath(header, piChangelogPath)) {
		throw new Error(`Packaged app.asar is missing required runtime module: ${piChangelogPath.join("/")}`);
	}

	const expectedDeps = collectExpectedRuntimeDeps(repoRoot);
	const missingDeps = expectedDeps.filter((dep) => !hasPackagedModule(header, dep));
	if (missingDeps.length > 0) {
		throw new Error(
			`Packaged app.asar is missing ${missingDeps.length} required runtime dependencies: ${missingDeps.join(", ")}`,
		);
	}

	const versionPins = collectBackendVersionPinnedDeps(repoRoot);
	const versionMismatches = [];
	for (const [dep, declaredRange] of Object.entries(versionPins)) {
		const actualVersion = resolvePackagedModuleVersion(asarPath, header, dep);
		if (!actualVersion || !meetsMinVersion(actualVersion, declaredRange)) {
			versionMismatches.push(`${dep} (expected >= ${declaredRange}, got ${actualVersion || "missing"})`);
		}
	}
	if (versionMismatches.length > 0) {
		throw new Error(`Packaged app.asar has backend dependency version mismatches: ${versionMismatches.join(", ")}`);
	}

	return { checkedCount: expectedDeps.length };
}

module.exports = {
	readAsarHeader,
	readAsarFile,
	hasAsarPath,
	hasPackagedModule,
	collectExpectedRuntimeDeps,
	verifyPackagedAsarDeps,
};

if (require.main === module) {
	const asarPath = process.argv[2];
	if (!asarPath) {
		console.error("Usage: node scripts/verify-packaged-deps.cjs <path/to/app.asar>");
		process.exit(1);
	}
	try {
		const { checkedCount } = verifyPackagedAsarDeps(asarPath);
		console.log(`[verify-packaged-deps] OK: verified ${checkedCount} runtime dependencies in ${asarPath}`);
	} catch (error) {
		console.error(`[verify-packaged-deps] FAILED: ${error instanceof Error ? error.message : String(error)}`);
		process.exit(1);
	}
}
