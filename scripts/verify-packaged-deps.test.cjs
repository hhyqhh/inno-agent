const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync, writeFileSync, mkdirSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const {
	collectExpectedRuntimeDeps,
	verifyPackagedAsarDeps,
} = require("./verify-packaged-deps.cjs");

function writeFakeAsar(asarPath, headerObj, payloadBuf = Buffer.alloc(0)) {
	const jsonBuf = Buffer.from(JSON.stringify(headerObj), "utf8");
	const padding = (4 - (jsonBuf.length % 4)) % 4;
	const headerSize = jsonBuf.length + padding + 4;
	const header = Buffer.alloc(16 + jsonBuf.length + padding);
	header.writeUInt32LE(4, 0);
	header.writeUInt32LE(headerSize + 4, 4);
	header.writeUInt32LE(headerSize, 8);
	header.writeUInt32LE(jsonBuf.length, 12);
	jsonBuf.copy(header, 16);
	writeFileSync(asarPath, payloadBuf.length > 0 ? Buffer.concat([header, payloadBuf]) : header);
}

function makeFakeAsarWithFiles(fileMap) {
	const chunks = [];
	let offset = 0;
	const root = { files: {} };
	for (const [relPath, content] of Object.entries(fileMap)) {
		const buf = Buffer.from(content, "utf8");
		const parts = relPath.split("/");
		let cursor = root.files;
		for (let i = 0; i < parts.length - 1; i++) {
			const part = parts[i];
			cursor[part] = cursor[part] || { files: {} };
			cursor = cursor[part].files;
		}
		cursor[parts[parts.length - 1]] = { size: buf.length, offset: String(offset) };
		chunks.push(buf);
		offset += buf.length;
	}
	return { headerObj: root, payloadBuf: Buffer.concat(chunks) };
}

function makeMinimalTree(modules) {
	const nodeModules = { files: {} };
	for (const mod of modules) {
		const parts = mod.split("/");
		let cursor = nodeModules.files;
		for (let i = 0; i < parts.length; i++) {
			const part = parts[i];
			cursor[part] = cursor[part] || { files: {} };
			cursor = cursor[part].files;
		}
		cursor["package.json"] = { size: 2, offset: "0" };
	}
	return {
		files: {
			electron: { files: { "main.js": { size: 1, offset: "0" } } },
			apps: {
				files: {
					"inno-agent": {
						files: {
							dist: {
								files: {
									"server.js": { size: 1, offset: "0" },
									"logger.js": { size: 1, offset: "0" },
								},
							},
							web: {
								files: {
									dist: {
										files: {
											"index.html": { size: 1, offset: "0" },
										},
									},
								},
							},
						},
					},
				},
			},
			node_modules: nodeModules,
		},
	};
}

test("repo packaging metadata avoids root/workspace name collision and includes backend workspace dep", () => {
	const rootPkg = require("../package.json");
	const backendPkg = require("../apps/inno-agent/package.json");
	assert.notEqual(
		rootPkg.name,
		backendPkg.name,
		"root package.json name must differ from apps/inno-agent name so electron-builder collects both root and backend dependencies",
	);
	assert.ok(
		rootPkg.dependencies && rootPkg.dependencies[backendPkg.name],
		`root package.json dependencies must include workspace package "${backendPkg.name}"`,
	);
	assert.equal(
		rootPkg.build?.extraMetadata?.name,
		backendPkg.name,
		"build.extraMetadata.name should preserve packaged app name and artifact naming",
	);
});

test("verifyPackagedAsarDeps passes when all runtime dependencies are present and fails when pino is missing", () => {
	const dir = mkdtempSync(join(tmpdir(), "inno-verify-deps-"));
	try {
		mkdirSync(join(dir, "apps", "inno-agent"), { recursive: true });
		writeFileSync(
			join(dir, "package.json"),
			JSON.stringify({
				name: "inno-agent-workspace",
				dependencies: { "electron-updater": "^6.8.11", "inno-agent": "*" },
			}),
		);
		writeFileSync(
			join(dir, "apps", "inno-agent", "package.json"),
			JSON.stringify({
				name: "inno-agent",
				dependencies: {
					"@types/ws": "^8.0.0",
					"@earendil-works/pi-ai": "^1.7.0",
					pino: "^10.4.0",
				},
			}),
		);

		const expected = collectExpectedRuntimeDeps(dir);
		assert.deepEqual(expected, ["@earendil-works/pi-ai", "electron-updater", "pino"]);

		const okAsar = join(dir, "ok.asar");
		writeFakeAsar(okAsar, makeMinimalTree(["electron-updater", "pino", "@earendil-works/pi-ai"]));
		const result = verifyPackagedAsarDeps(okAsar, dir);
		assert.equal(result.checkedCount, 3);

		const badAsar = join(dir, "bad.asar");
		writeFakeAsar(badAsar, makeMinimalTree(["electron-updater"]));
		assert.throws(
			() => verifyPackagedAsarDeps(badAsar, dir),
			/missing 2 required runtime dependencies: @earendil-works\/pi-ai, pino/,
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("verifyPackagedAsarDeps rejects bloated workspace/frontend copies and skewed undici/yaml versions", () => {
	const dir = mkdtempSync(join(tmpdir(), "inno-verify-deps-bloat-"));
	try {
		mkdirSync(join(dir, "apps", "inno-agent"), { recursive: true });
		writeFileSync(
			join(dir, "package.json"),
			JSON.stringify({
				name: "inno-agent-workspace",
				dependencies: { "electron-updater": "^6.8.11", "inno-agent": "*" },
			}),
		);
		writeFileSync(
			join(dir, "apps", "inno-agent", "package.json"),
			JSON.stringify({
				name: "inno-agent",
				dependencies: {
					undici: "^8.14.0",
					yaml: "^2.9.1",
				},
			}),
		);

		const baseFiles = {
			"electron/main.js": "x",
			"apps/inno-agent/dist/server.js": "x",
			"apps/inno-agent/dist/logger.js": "x",
			"apps/inno-agent/web/dist/index.html": "x",
			"node_modules/electron-updater/package.json": JSON.stringify({ version: "6.8.11" }),
			"node_modules/undici/package.json": JSON.stringify({ version: "8.12.4" }),
			"node_modules/yaml/package.json": JSON.stringify({ version: "2.9.0" }),
		};

		// Root hoisted versions alone fail version pin check.
		const skewedAsar = join(dir, "skewed.asar");
		const skewed = makeFakeAsarWithFiles(baseFiles);
		writeFakeAsar(skewedAsar, skewed.headerObj, skewed.payloadBuf);
		assert.throws(
			() => verifyPackagedAsarDeps(skewedAsar, dir),
			/backend dependency version mismatches: undici \(expected >= \^8\.14\.0, got 8\.12\.4\), yaml \(expected >= \^2\.9\.1, got 2\.9\.0\)/,
		);

		// Backend-local apps/inno-agent/node_modules overrides satisfy the pin check.
		const okAsar = join(dir, "ok.asar");
		const ok = makeFakeAsarWithFiles({
			...baseFiles,
			"apps/inno-agent/node_modules/undici/package.json": JSON.stringify({ version: "8.14.0" }),
			"apps/inno-agent/node_modules/yaml/package.json": JSON.stringify({ version: "2.9.1" }),
		});
		writeFakeAsar(okAsar, ok.headerObj, ok.payloadBuf);
		assert.equal(verifyPackagedAsarDeps(okAsar, dir).checkedCount, 3);

		// Duplicated workspace web dir or frontend-only pdfjs-dist are rejected.
		const bloatedAsar = join(dir, "bloated.asar");
		const bloated = makeFakeAsarWithFiles({
			...baseFiles,
			"apps/inno-agent/node_modules/undici/package.json": JSON.stringify({ version: "8.14.0" }),
			"apps/inno-agent/node_modules/yaml/package.json": JSON.stringify({ version: "2.9.1" }),
			"runtime/data/log/app.log": "x",
			"apps/inno-agent/src/server.ts": "x",
			"node_modules/inno-agent/web/dist/index.html": "x",
			"apps/inno-agent/node_modules/pdfjs-dist/package.json": JSON.stringify({ version: "6.5.438" }),
		});
		writeFakeAsar(bloatedAsar, bloated.headerObj, bloated.payloadBuf);
		assert.throws(
			() => verifyPackagedAsarDeps(bloatedAsar, dir),
			/bloated\/forbidden entries: runtime, apps\/inno-agent\/src, node_modules\/inno-agent\/web, apps\/inno-agent\/node_modules\/pdfjs-dist/,
		);

		// Missing pi-coding-agent changelog.js when interactive-mode.js is present must fail.
		const missingChangelogAsar = join(dir, "missing-changelog.asar");
		const missingChangelog = makeFakeAsarWithFiles({
			...baseFiles,
			"apps/inno-agent/node_modules/undici/package.json": JSON.stringify({ version: "8.14.0" }),
			"apps/inno-agent/node_modules/yaml/package.json": JSON.stringify({ version: "2.9.1" }),
			"node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/interactive-mode.js": "x",
		});
		writeFakeAsar(missingChangelogAsar, missingChangelog.headerObj, missingChangelog.payloadBuf);
		assert.throws(
			() => verifyPackagedAsarDeps(missingChangelogAsar, dir),
			/missing required runtime module: node_modules\/@earendil-works\/pi-coding-agent\/dist\/utils\/changelog\.js/,
		);

		const withChangelogAsar = join(dir, "with-changelog.asar");
		const withChangelog = makeFakeAsarWithFiles({
			...baseFiles,
			"apps/inno-agent/node_modules/undici/package.json": JSON.stringify({ version: "8.14.0" }),
			"apps/inno-agent/node_modules/yaml/package.json": JSON.stringify({ version: "2.9.1" }),
			"node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/interactive-mode.js": "x",
			"node_modules/@earendil-works/pi-coding-agent/dist/utils/changelog.js": "x",
		});
		writeFakeAsar(withChangelogAsar, withChangelog.headerObj, withChangelog.payloadBuf);
		assert.equal(verifyPackagedAsarDeps(withChangelogAsar, dir).checkedCount, 3);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
