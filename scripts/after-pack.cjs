// electron-builder afterPack hook.
//
// node-pty ships its macOS/Linux `spawn-helper` binary without the executable
// bit. node-pty execs the *asar.unpacked* copy via posix_spawn, so when the bit
// is missing the terminal fails with "posix_spawnp failed.". The app bundle is
// read-only once installed, so this must be fixed at pack time, not runtime.
const { existsSync, chmodSync, statSync } = require("node:fs");
const { join } = require("node:path");
const { flipFuses, FuseVersion, FuseV1Options } = require("@electron/fuses");
const { verifyPackagedAsarDeps } = require("./verify-packaged-deps.cjs");

function resolveElectronBinaryPath(context) {
	const productFilename = context.packager.appInfo.productFilename;
	if (context.electronPlatformName === "darwin") {
		return join(context.appOutDir, `${productFilename}.app`);
	}
	if (context.electronPlatformName === "win32") {
		return join(context.appOutDir, `${productFilename}.exe`);
	}
	return join(context.appOutDir, context.packager.executableName || productFilename);
}

function getElectronFuseConfig(platform) {
	return {
		version: FuseVersion.V1,
		// Keep RunAsNode enabled because `electron/server-process.js` spawns the
		// bundled Node backend using the Electron executable with ELECTRON_RUN_AS_NODE=1.
		[FuseV1Options.RunAsNode]: true,
		[FuseV1Options.EnableCookieEncryption]: true,
		[FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
		[FuseV1Options.EnableNodeCliInspectArguments]: false,
		[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
		[FuseV1Options.OnlyLoadAppFromAsar]: true,
		[FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
		...(platform === "darwin" ? { resetAdHocDarwinSignature: true } : {}),
	};
}

exports.resolveElectronBinaryPath = resolveElectronBinaryPath;
exports.getElectronFuseConfig = getElectronFuseConfig;

exports.default = async function afterPack(context) {
	const resourcesDir =
		context.electronPlatformName === "darwin"
			? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources")
			: join(context.appOutDir, "resources");

	// Fail fast on all platforms if backend or shell runtime dependencies (e.g. pino)
	// were pruned from app.asar during packaging.
	const asarPath = join(resourcesDir, "app.asar");
	const { checkedCount } = verifyPackagedAsarDeps(asarPath);
	console.log(`[afterPack] verified ${checkedCount} runtime dependencies in ${asarPath}`);

	if (context.electronPlatformName !== "win32") {
		const unpackedBases = [
			join(resourcesDir, "app.asar.unpacked", "node_modules", "node-pty"),
			join(resourcesDir, "app.asar.unpacked", "apps", "inno-agent", "node_modules", "node-pty"),
		];
		const candidates = unpackedBases.flatMap((unpacked) => [
			join(unpacked, "build", "Release", "spawn-helper"),
			join(unpacked, "build", "Debug", "spawn-helper"),
			join(unpacked, "prebuilds", "darwin-arm64", "spawn-helper"),
			join(unpacked, "prebuilds", "darwin-x64", "spawn-helper"),
			join(unpacked, "prebuilds", "linux-x64", "spawn-helper"),
			join(unpacked, "prebuilds", "linux-arm64", "spawn-helper"),
		]);

		let fixed = 0;
		for (const helper of candidates) {
			if (!existsSync(helper)) continue;
			const mode = statSync(helper).mode;
			if ((mode & 0o111) === 0) {
				chmodSync(helper, mode | 0o755);
				console.log(`[afterPack] chmod +x ${helper}`);
				fixed++;
			}
		}
		if (fixed === 0) {
			console.log("[afterPack] spawn-helper already executable (or not found)");
		}
	}

	// Flip Electron Fuses after file mutations and before codesigning to lock down
	// NODE_OPTIONS, --inspect, ASAR integrity validation, and app.asar-only loading.
	const binaryPath = resolveElectronBinaryPath(context);
	await flipFuses(binaryPath, getElectronFuseConfig(context.electronPlatformName));
	console.log(`[afterPack] applied Electron Fuses to ${binaryPath}`);
};
