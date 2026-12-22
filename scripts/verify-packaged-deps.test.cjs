const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync, writeFileSync, mkdirSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const {
	collectExpectedRuntimeDeps,
	verifyPackagedAsarDeps,
} = require("./verify-packaged-deps.cjs");

function writeFakeAsar(asarPath, headerObj) {
	const jsonBuf = Buffer.from(JSON.stringify(headerObj), "utf8");
	const padding = (4 - (jsonBuf.length % 4)) % 4;
	const headerSize = jsonBuf.length + padding + 4;
	const header = Buffer.alloc(16 + jsonBuf.length + padding);
	header.writeUInt32LE(4, 0);
	header.writeUInt32LE(headerSize + 4, 4);
	header.writeUInt32LE(headerSize, 8);
	header.writeUInt32LE(jsonBuf.length, 12);
	jsonBuf.copy(header, 16);
	writeFileSync(asarPath, header);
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
