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

	const expectedDeps = collectExpectedRuntimeDeps(repoRoot);
	const missingDeps = expectedDeps.filter((dep) => !hasPackagedModule(header, dep));
	if (missingDeps.length > 0) {
		throw new Error(
			`Packaged app.asar is missing ${missingDeps.length} required runtime dependencies: ${missingDeps.join(", ")}`,
		);
	}

	return { checkedCount: expectedDeps.length };
}

module.exports = {
	readAsarHeader,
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
