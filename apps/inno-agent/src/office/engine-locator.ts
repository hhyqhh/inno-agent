import { execFile } from "node:child_process";
import { access, realpath, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { resolveContainedPathAsync } from "../utils/path-safety.js";

const ALLOWED_SOFFICE_BASENAMES = new Set([
	"soffice",
	"soffice.exe",
	"soffice.bin",
	"libreoffice",
	"libreoffice.exe",
]);

const LIBREOFFICE_BANNER_RE = /^LibreOffice\s+\d+\.\d+/i;

/**
 * Validate caller-supplied LibreOffice binary paths before executing `--version`.
 * Prevents arbitrary local executable invocation via `/api/plugins/office-engine/*`.
 */
export function isAllowedSofficeCandidatePath(candidatePath: string): boolean {
	const trimmed = candidatePath.trim();
	if (!trimmed || trimmed.includes("\0")) return false;
	const isWinAbs = /^[A-Za-z]:[\\/]/.test(trimmed);
	if (!isAbsolute(trimmed) && !isWinAbs) return false;
	const leaf = trimmed.split(/[\\/]/).pop() ?? "";
	return ALLOWED_SOFFICE_BASENAMES.has(leaf.toLowerCase());
}

/** Same bundled/staged layouts as feat/doc-comments, with asynchronous request-time lookup. */
const ENGINE_PATHS: Record<string, string[]> = {
	darwin: ["libreoffice/LibreOffice.app/Contents/MacOS/soffice", "LibreOffice.app/Contents/MacOS/soffice"],
	win32: ["libreoffice/LibreOffice/program/soffice.exe", "LibreOffice/program/soffice.exe"],
	linux: ["libreoffice/program/soffice", "program/soffice"],
};
const SYSTEM_PATHS: Record<string, string[]> = {
	darwin: ["/Applications/LibreOffice.app/Contents/MacOS/soffice", "/opt/homebrew/bin/soffice", "/usr/local/bin/soffice"],
	win32: ["C:\\Program Files\\LibreOffice\\program\\soffice.exe", "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe"],
	linux: ["/usr/bin/soffice", "/usr/local/bin/soffice", "/snap/bin/libreoffice"],
};

async function executable(path: string): Promise<boolean> {
	try {
		await access(path, process.platform === "win32" ? constants.F_OK : constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

let configuredLibreOfficePath: string | null = null;
let managedLibreOfficeDir: string | null = null;

export function setConfiguredLibreOfficePath(path?: string | null): void {
	const trimmed = typeof path === "string" ? path.trim() : "";
	configuredLibreOfficePath = trimmed || null;
}

export function setManagedLibreOfficeDir(dir?: string | null): void {
	const trimmed = typeof dir === "string" ? dir.trim() : "";
	managedLibreOfficeDir = trimmed || null;
}

export type OfficeEngineSource = "env" | "configured" | "managed" | "bundled" | "staged" | "system" | "path";

export interface OfficeEngineLocation {
	path: string;
	source: OfficeEngineSource;
}

export interface OfficeEngineInspection {
	status: "available" | "incompatible" | "missing";
	source: OfficeEngineSource | null;
	path: string | null;
	configuredPath: string | null;
	version: string | null;
	pythonAvailable: boolean;
	platform: NodeJS.Platform;
	reason?: string;
}

export async function findSofficeWithSource(
	stagedRoot = fileURLToPath(new URL(`../../../../vendor/libreoffice/${process.platform}-${process.arch}/`, import.meta.url)),
): Promise<OfficeEngineLocation | null> {
	const explicit = process.env.INNOAGENT_BASE_LIBREOFFICE_PATH?.trim();
	if (explicit && await executable(explicit)) return { path: explicit, source: "env" };
	if (configuredLibreOfficePath && await executable(configuredLibreOfficePath)) {
		return { path: configuredLibreOfficePath, source: "configured" };
	}
	if (managedLibreOfficeDir) {
		for (const relativePath of ENGINE_PATHS[process.platform] ?? []) {
			const path = await resolveContainedPathAsync(managedLibreOfficeDir, relativePath);
			if (path && await executable(path)) return { path, source: "managed" };
		}
	}
	const toolsDir = process.env.INNOAGENT_BASE_BUNDLED_TOOLS_DIR;
	if (toolsDir) {
		for (const relativePath of ENGINE_PATHS[process.platform] ?? []) {
			const path = await resolveContainedPathAsync(toolsDir, relativePath);
			if (path && await executable(path)) return { path, source: "bundled" };
		}
	}
	// Development previously skipped the staged engine and picked system 26.8.0,
	// whose CJK grid regression doubled the reported document's line spacing.
	for (const relativePath of ENGINE_PATHS[process.platform] ?? []) {
		const path = await resolveContainedPathAsync(stagedRoot, relativePath);
		if (path && await executable(path)) return { path, source: "staged" };
	}
	for (const path of SYSTEM_PATHS[process.platform] ?? []) {
		if (await executable(path)) return { path, source: "system" };
	}
	for (const directory of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
		const path = await resolveContainedPathAsync(directory, process.platform === "win32" ? "soffice.exe" : "soffice");
		if (path && await executable(path)) return { path, source: "path" };
	}
	return null;
}

export async function findSoffice(stagedRoot = fileURLToPath(new URL(`../../../../vendor/libreoffice/${process.platform}-${process.arch}/`, import.meta.url))): Promise<string | null> {
	const found = await findSofficeWithSource(stagedRoot);
	return found?.path ?? null;
}

export interface OfficeEngine { path: string; fingerprint: string; version: string | null }
const exec = promisify(execFile);

async function probeSofficeVersion(path: string): Promise<{ version: string | null; stdout: string; incompatible: boolean }> {
	// Windows' GUI launcher does not provide console output for --version.
	const consolePath = process.platform === "win32" ? await resolveContainedPathAsync(dirname(path), "soffice.com") : null;
	const { stdout } = await exec(consolePath && await executable(consolePath) ? consolePath : path, ["--version"], { timeout: 10_000, maxBuffer: 16 * 1024, windowsHide: true });
	const firstLine = stdout.split("\n", 1)[0]?.trim() || "";
	// Reject non-LibreOffice binaries that happen to exit 0 on `--version`.
	if (!LIBREOFFICE_BANNER_RE.test(firstLine)) {
		throw new Error("NOT_LIBREOFFICE_BINARY");
	}
	// tdf#171275: 26.8.0 adds CJK extra leading even when Word's document
	// grid already provides it. 26.8.1 fixes CalcAscent's SnapToGrid check.
	const incompatible = /LibreOffice\s+26\.8\.0(?:\.|\s|$)/i.test(stdout);
	const version = firstLine || null;
	return { version, stdout, incompatible };
}

export async function getOfficeEngine(): Promise<OfficeEngine> {
	const path = await findSoffice();
	if (!path) throw new Error("WORD_ENGINE_UNAVAILABLE");
	const { version, stdout, incompatible } = await probeSofficeVersion(path);
	if (incompatible) throw new Error("WORD_ENGINE_INCOMPATIBLE");
	const info = await stat(path);
	return { path, fingerprint: `${path}\0${stdout.trim()}\0${info.size}:${info.mtimeMs}`, version };
}

/**
 * Inspect the resolved LibreOffice engine (or a caller-provided candidate path)
 * for the Plugins UI without throwing on missing or incompatible installs.
 */
export async function inspectOfficeEngine(candidatePath?: string): Promise<OfficeEngineInspection> {
	const trimmedCandidate = typeof candidatePath === "string" ? candidatePath.trim() : "";
	let location: OfficeEngineLocation | null = null;
	if (trimmedCandidate) {
		if (!isAllowedSofficeCandidatePath(trimmedCandidate)) {
			return {
				status: "missing",
				source: null,
				path: null,
				configuredPath: configuredLibreOfficePath,
				version: null,
				pythonAvailable: false,
				platform: process.platform,
				reason: "invalid_binary_name",
			};
		}
		if (await executable(trimmedCandidate)) {
			location = { path: trimmedCandidate, source: "configured" };
		} else {
			return {
				status: "missing",
				source: null,
				path: null,
				configuredPath: configuredLibreOfficePath,
				version: null,
				pythonAvailable: false,
				platform: process.platform,
				reason: "path_not_executable",
			};
		}
	} else {
		location = await findSofficeWithSource();
	}

	if (!location) {
		return {
			status: "missing",
			source: null,
			path: null,
			configuredPath: configuredLibreOfficePath,
			version: null,
			pythonAvailable: false,
			platform: process.platform,
			reason: "not_found",
		};
	}

	try {
		const { version, incompatible } = await probeSofficeVersion(location.path);
		const pythonPath = await findOfficePython(location.path);
		if (incompatible) {
			return {
				status: "incompatible",
				source: location.source,
				path: location.path,
				configuredPath: configuredLibreOfficePath,
				version,
				pythonAvailable: Boolean(pythonPath),
				platform: process.platform,
				reason: "version_26_8_0_regression",
			};
		}
		return {
			status: "available",
			source: location.source,
			path: location.path,
			configuredPath: configuredLibreOfficePath,
			version,
			pythonAvailable: Boolean(pythonPath),
			platform: process.platform,
		};
	} catch {
		return {
			status: "missing",
			source: location.source,
			path: location.path,
			configuredPath: configuredLibreOfficePath,
			version: null,
			pythonAvailable: false,
			platform: process.platform,
			reason: "probe_failed",
		};
	}
}

/**
 * Prepend the resolved engine's directory to PATH so downstream consumers
 * that do their own lookup — notably @llamaindex/liteparse, which shells out
 * to `which soffice` — find the bundled/explicit copy too. Returns the applied
 * soffice path, or null when no engine was found. Idempotent; called once from
 * applyRuntimeEnvironment (awaited), never per request.
 */
export async function prependLibreOfficeToPath(): Promise<string | null> {
	const soffice = await findSoffice();
	if (!soffice) return null;
	const dir = dirname(soffice);
	const entries = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
	if (!entries.includes(dir)) {
		process.env.PATH = [dir, ...entries].join(delimiter);
	}
	return soffice;
}

/**
 * Locate the python interpreter that can drive UNO for a given soffice
 * binary. The UNO bridge must run under LibreOffice's bundled python (it is
 * the only interpreter with a matching pyuno):
 *   - macOS:  <LibreOffice.app>/Contents/Resources/python (wrapper script
 *     that sets PYTHONHOME/PYTHONPATH and execs the framework interpreter)
 *   - win32:  <program>/python.exe next to soffice.exe
 *   - linux:  <program>/python when present (distro packages usually ship
 *     python3-uno for the system python instead — returns null there and the
 *     caller may fall back to system python3 with PYTHONPATH set)
 *
 * macOS caveat: the bundled interpreter binary is signed with a launch
 * constraint and can only be exec'd from LibreOffice's own processes until
 * re-signed — scripts/prepare-libreoffice.sh re-signs it ad hoc at staging
 * time. A user's own /Applications install is NOT re-signed, so the bridge
 * may fail to spawn against system engines on macOS.
 */
export async function findOfficePython(sofficePath: string): Promise<string | null> {
	const dir = dirname(await realpath(sofficePath).catch(() => sofficePath));
	const candidates = process.platform === "darwin"
		// MacOS/soffice -> Contents/Resources/python
		? [join(dir, "..", "Resources", "python")]
		: process.platform === "win32"
			? [join(dir, "python.exe")]
			: [join(dir, "python"), join(dir, "python3")];
	for (const candidate of candidates) {
		if (await executable(candidate)) return candidate;
	}
    if (process.platform === "linux") {
        // Distro packages expose UNO to system python, not a bundled python.
        for (const python of ["/usr/bin/python3", "python3"]) {
            try { await exec(python, ["-c", "import uno"], { timeout: 5_000 }); return python; }
            catch { /* try the next interpreter */ }
        }
    }
    return null;
}
