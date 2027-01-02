// electron-builder beforePack hook.
//
// Append per-(platform, arch) exclusions to top-level `config.files` instead of
// setting `build.{mac,win,linux}.files`. In electron-builder 26, top-level
// `build.files` is normalized to `[{ filter: [...] }]` while platform-level
// ignore-only string arrays become matchers[0] and trigger `**/*` fallback,
// pulling repo-root caches/runtime/source directories into app.asar.
const { existsSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { Arch } = require("builder-util");

const baseFilesByConfig = new WeakMap();

function getPlatformExcludes(platform, archName, repoRoot) {
	if (platform === "darwin") {
		const isArm64 = archName === "arm64";
		const wrongMacArch = isArm64 ? "x64" : "arm64";
		return [
			"!node_modules/@llamaindex/liteparse/*.{so,node}",
			"!node_modules/@injaneity/pi-computer-use/prebuilt/{linux,windows}{,/**/*}",
			`!node_modules/@injaneity/pi-computer-use/prebuilt/macos/${wrongMacArch}{,/**/*}`,
			"!node_modules/@injaneity/pi-computer-use/native/linux{,/**/*}",
			`!node_modules/tree-sitter-bash/prebuilds/{darwin-${wrongMacArch},linux-arm64,linux-x64,win32-arm64,win32-x64}{,/**/*}`,
			`!node_modules/node-pty/prebuilds/{darwin-${wrongMacArch},win32-arm64,win32-x64}{,/**/*}`,
			"!node_modules/node-pty/third_party/conpty{,/**/*}",
			"!node_modules/@earendil-works/pi-tui/native/{linux,win32}{,/**/*}",
			`!node_modules/@earendil-works/pi-tui/native/darwin/prebuilds/darwin-${wrongMacArch}{,/**/*}`,
			"!node_modules/@carderne/sandbox-runtime/vendor/{seccomp,srt-win}{,/**/*}",
		];
	}

	if (platform === "linux") {
		const isArm64 = archName === "arm64";
		const wrongLinuxArch = isArm64 ? "x64" : "arm64";
		const hasSeparateLinuxX64 = existsSync(join(repoRoot, "node_modules", "@llamaindex", "liteparse-linux-x64-gnu"));
		// On linux-x64, @llamaindex/liteparse's base package ships the fallback
		// `liteparse.linux-x64-gnu.node` and `libpdfium.so`; keep them unless the
		// dedicated optional package is installed.
		const liteparseExcludes =
			isArm64 || hasSeparateLinuxX64
				? ["!node_modules/@llamaindex/liteparse/*.{dylib,so,node}"]
				: ["!node_modules/@llamaindex/liteparse/*.dylib"];
		return [
			...liteparseExcludes,
			"!node_modules/@injaneity/pi-computer-use/prebuilt/{macos,windows}{,/**/*}",
			`!node_modules/@injaneity/pi-computer-use/prebuilt/linux/${wrongLinuxArch}{,/**/*}`,
			"!node_modules/@injaneity/pi-computer-use/native/macos{,/**/*}",
			`!node_modules/tree-sitter-bash/prebuilds/{darwin-arm64,darwin-x64,linux-${wrongLinuxArch},win32-arm64,win32-x64}{,/**/*}`,
			"!node_modules/node-pty/prebuilds/{darwin-arm64,darwin-x64,win32-arm64,win32-x64}{,/**/*}",
			"!node_modules/node-pty/third_party/conpty{,/**/*}",
			"!node_modules/@earendil-works/pi-tui/native/{darwin,win32}{,/**/*}",
			`!node_modules/@earendil-works/pi-tui/native/linux/prebuilds/linux-${wrongLinuxArch}{,/**/*}`,
			"!node_modules/@carderne/sandbox-runtime/vendor/srt-win{,/**/*}",
		];
	}

	if (platform === "win32") {
		const isArm64 = archName === "arm64";
		const wrongWinArch = isArm64 ? "x64" : "arm64";
		return [
			"!node_modules/@llamaindex/liteparse/*.{so,dylib,node}",
			"!node_modules/@injaneity/pi-computer-use/prebuilt/{linux,macos}{,/**/*}",
			"!node_modules/@injaneity/pi-computer-use/native/{linux,macos}{,/**/*}",
			`!node_modules/tree-sitter-bash/prebuilds/{darwin-arm64,darwin-x64,linux-arm64,linux-x64,win32-${wrongWinArch}}{,/**/*}`,
			`!node_modules/node-pty/prebuilds/{darwin-arm64,darwin-x64,win32-${wrongWinArch}}{,/**/*}`,
			"!node_modules/@earendil-works/pi-tui/native/{darwin,linux}{,/**/*}",
			`!node_modules/@earendil-works/pi-tui/native/win32/prebuilds/win32-${wrongWinArch}{,/**/*}`,
			"!node_modules/@carderne/sandbox-runtime/vendor/seccomp{,/**/*}",
		];
	}

	return [];
}

exports.default = async function beforePack(context) {
	const config = context.packager.info.config;
	if (!config.files) return;

	if (!baseFilesByConfig.has(config)) {
		baseFilesByConfig.set(config, structuredClone(config.files));
	}
	const baseFiles = structuredClone(baseFilesByConfig.get(config));
	const archName = Arch[context.arch] || String(context.arch);
	const repoRoot = context.packager.info.projectDir || resolve(__dirname, "..");
	const excludes = getPlatformExcludes(context.electronPlatformName, archName, repoRoot);

	if (Array.isArray(baseFiles) && baseFiles.length > 0 && baseFiles[0] && typeof baseFiles[0] === "object" && Array.isArray(baseFiles[0].filter)) {
		baseFiles[0].filter.push(...excludes);
	} else if (Array.isArray(baseFiles)) {
		baseFiles.push(...excludes);
	}
	config.files = baseFiles;
	console.log(`[beforePack] applied ${excludes.length} platform exclusions for ${context.electronPlatformName}-${archName}`);
};

module.exports.getPlatformExcludes = getPlatformExcludes;
