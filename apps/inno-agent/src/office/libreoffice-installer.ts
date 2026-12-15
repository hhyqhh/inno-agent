import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { logger } from "../logger.js";
import { isWithin, resolveContainedPathAsync } from "../utils/path-safety.js";
import { inspectOfficeEngine, setManagedLibreOfficeDir } from "./engine-locator.js";

export const LIBREOFFICE_INSTALL_VERSION = "26.8.3";

export type LibreOfficeInstallStage =
	| "idle"
	| "downloading"
	| "extracting"
	| "configuring"
	| "verifying"
	| "done"
	| "cancelled"
	| "error";

export interface LibreOfficeInstallProgress {
	stage: LibreOfficeInstallStage;
	percent: number;
	receivedBytes: number;
	totalBytes: number | null;
	version: string;
	error?: string;
}

type ProgressListener = (progress: LibreOfficeInstallProgress) => void;

const listeners = new Set<ProgressListener>();
let activeAbort: AbortController | null = null;
let currentProgress: LibreOfficeInstallProgress = {
	stage: "idle",
	percent: 0,
	receivedBytes: 0,
	totalBytes: null,
	version: LIBREOFFICE_INSTALL_VERSION,
};

function emitProgress(next: LibreOfficeInstallProgress): void {
	currentProgress = next;
	for (const listener of listeners) {
		try {
			listener(next);
		} catch {
			// Isolate listener failures from the installer pipeline.
		}
	}
}

export function getLibreOfficeInstallProgress(): LibreOfficeInstallProgress {
	return { ...currentProgress };
}

export function subscribeLibreOfficeInstall(listener: ProgressListener): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function resolveLibreOfficeDownloadSpec(
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
	version: string = LIBREOFFICE_INSTALL_VERSION,
): { url: string; filename: string; kind: "dmg" | "msi" } | null {
	if (platform === "darwin") {
		const macArch = arch === "arm64" ? "aarch64" : "x86-64";
		const urlArch = arch === "arm64" ? "aarch64" : "x86_64";
		const filename = `LibreOffice_${version}_MacOS_${macArch}.dmg`;
		return {
			url: `https://download.documentfoundation.org/libreoffice/stable/${version}/mac/${urlArch}/${filename}`,
			filename,
			kind: "dmg",
		};
	}
	if (platform === "win32") {
		const filename = `LibreOffice_${version}_Win_x86-64.msi`;
		return {
			url: `https://download.documentfoundation.org/libreoffice/stable/${version}/win/x86_64/${filename}`,
			filename,
			kind: "msi",
		};
	}
	return null;
}

export function isLibreOfficeInstallSupported(
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
): boolean {
	return resolveLibreOfficeDownloadSpec(platform, arch) !== null;
}

export function getManagedLibreOfficeRoot(dataDir: string): string {
	const target = join(dataDir, "plugins", "libreoffice");
	if (!isWithin(dataDir, target)) {
		throw new Error("Invalid managed LibreOffice directory");
	}
	return target;
}

function runProcess(
	command: string,
	args: string[],
	signal: AbortSignal,
): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(new Error("INSTALL_CANCELLED"));
			return;
		}
		const child = spawn(command, args, {
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		});
		let stderr = "";
		child.stderr?.on("data", (chunk: Buffer) => {
			if (stderr.length < 2048) stderr += chunk.toString("utf8");
		});
		const onAbort = () => {
			try {
				child.kill("SIGTERM");
			} catch {
				// Process may have already exited.
			}
			reject(new Error("INSTALL_CANCELLED"));
		};
		signal.addEventListener("abort", onAbort, { once: true });
		child.on("error", (err) => {
			signal.removeEventListener("abort", onAbort);
			reject(err);
		});
		child.on("close", (code) => {
			signal.removeEventListener("abort", onAbort);
			if (signal.aborted) {
				reject(new Error("INSTALL_CANCELLED"));
				return;
			}
			if (code === 0) resolve();
			else reject(new Error(stderr.trim() || `${command} exited with code ${code ?? "unknown"}`));
		});
	});
}

async function downloadFileWithProgress(
	url: string,
	destPath: string,
	signal: AbortSignal,
	onChunk: (receivedBytes: number, totalBytes: number | null) => void,
): Promise<void> {
	const response = await fetch(url, { redirect: "follow", signal });
	if (!response.ok || !response.body) {
		throw new Error(`Download failed (HTTP ${response.status})`);
	}
	const contentLengthHeader = response.headers.get("content-length");
	const parsedLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : NaN;
	const totalBytes = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : null;

	const reader = response.body.getReader();
	const out = createWriteStream(destPath);
	let receivedBytes = 0;
	let lastReportedAt = 0;

	try {
		while (true) {
			if (signal.aborted) throw new Error("INSTALL_CANCELLED");
			const { done, value } = await reader.read();
			if (done) break;
			if (value && value.byteLength > 0) {
				receivedBytes += value.byteLength;
				if (!out.write(value)) {
					await new Promise<void>((resolve, reject) => {
						out.once("drain", resolve);
						out.once("error", reject);
					});
				}
				const now = Date.now();
				if (now - lastReportedAt >= 150) {
					lastReportedAt = now;
					onChunk(receivedBytes, totalBytes);
				}
			}
		}
		onChunk(receivedBytes, totalBytes);
		await new Promise<void>((resolve, reject) => {
			out.end(() => resolve());
			out.on("error", reject);
		});
	} catch (err) {
		out.destroy();
		throw err;
	} finally {
		reader.releaseLock();
	}
}

async function findFileRecursive(rootDir: string, targetName: string, maxDepth = 5): Promise<string | null> {
	if (maxDepth < 0) return null;
	const entries = await readdir(rootDir, { withFileTypes: true }).catch(() => []);
	for (const entry of entries) {
		const fullPath = join(rootDir, entry.name);
		if (entry.isFile() && entry.name.toLowerCase() === targetName.toLowerCase()) {
			return fullPath;
		}
	}
	for (const entry of entries) {
		if (entry.isDirectory()) {
			const nested = await findFileRecursive(join(rootDir, entry.name), targetName, maxDepth - 1);
			if (nested) return nested;
		}
	}
	return null;
}

async function extractMacDmg(
	dmgPath: string,
	tmpDir: string,
	destRoot: string,
	signal: AbortSignal,
): Promise<void> {
	const mountDir = join(tmpDir, "mnt");
	await mkdir(mountDir, { recursive: true });
	let attached = false;
	try {
		await runProcess("hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", mountDir, dmgPath], signal);
		attached = true;

		const stagingApp = join(destRoot, "LibreOffice.app.staging");
		const finalApp = join(destRoot, "LibreOffice.app");
		await rm(stagingApp, { recursive: true, force: true });
		await mkdir(destRoot, { recursive: true });
		await runProcess("cp", ["-R", join(mountDir, "LibreOffice.app"), stagingApp], signal);

		emitProgress({
			...currentProgress,
			stage: "configuring",
			percent: 90,
		});

		// Strip unused interface locales to cut installed footprint in half while
		// keeping English and Chinese locales intact.
		const resourcesDir = join(stagingApp, "Contents", "Resources");
		const keepLocales = new Set(["en.lproj", "zh_CN.lproj", "zh_TW.lproj", "Base.lproj"]);
		const resourceEntries = await readdir(resourcesDir, { withFileTypes: true }).catch(() => []);
		await Promise.all(
			resourceEntries
				.filter((entry) => entry.isDirectory() && entry.name.endsWith(".lproj") && !keepLocales.has(entry.name))
				.map((entry) => rm(join(resourcesDir, entry.name), { recursive: true, force: true })),
		);

		// Mark LibreOffice.app and its nested Python.app as background agent
		// bundles (LSUIElement=true) so headless soffice / uno-bridge never
		// bounce or linger in the macOS Dock.
		const setLsuielement = async (plistPath: string | null): Promise<void> => {
			if (!plistPath) return;
			try {
				await runProcess("/usr/libexec/PlistBuddy", ["-c", "Set :LSUIElement true", plistPath], signal);
			} catch {
				await runProcess("/usr/libexec/PlistBuddy", ["-c", "Add :LSUIElement bool true", plistPath], signal).catch(() => undefined);
			}
		};
		await setLsuielement(await resolveContainedPathAsync(stagingApp, "Contents/Info.plist"));
		const pyApp = await resolveContainedPathAsync(
			stagingApp,
			"Contents/Frameworks/LibreOfficePython.framework/Versions/Current/Resources/Python.app",
		);
		if (pyApp) {
			await setLsuielement(await resolveContainedPathAsync(pyApp, "Contents/Info.plist"));
		}

		// Re-sign the bundled LibreOfficePython launcher ad hoc to remove macOS
		// launch constraints so the backend UNO bridge can spawn it directly,
		// and re-seal the outer bundles after updating Info.plist.
		const pyBin = await resolveContainedPathAsync(
			stagingApp,
			"Contents/Frameworks/LibreOfficePython.framework/Versions/Current/Resources/Python.app/Contents/MacOS/LibreOfficePython",
		);
		if (pyBin) {
			await runProcess("codesign", ["--remove-signature", pyBin], signal).catch(() => undefined);
			await runProcess("codesign", ["--sign", "-", "--force", pyBin], signal);
		}
		if (pyApp) {
			await runProcess("codesign", ["--sign", "-", "--force", pyApp], signal).catch(() => undefined);
		}
		await runProcess("codesign", ["--sign", "-", "--force", stagingApp], signal).catch(() => undefined);

		await rm(finalApp, { recursive: true, force: true });
		await rename(stagingApp, finalApp);
	} finally {
		if (attached) {
			await runProcess("hdiutil", ["detach", mountDir, "-quiet"], new AbortController().signal).catch(() => undefined);
		}
	}
}

async function extractWindowsMsi(
	msiPath: string,
	tmpDir: string,
	destRoot: string,
	signal: AbortSignal,
): Promise<void> {
	const extractDir = join(tmpDir, "extract");
	await mkdir(extractDir, { recursive: true });
	await runProcess("msiexec.exe", ["/a", msiPath, "/qn", `TARGETDIR=${extractDir}`], signal);

	emitProgress({
		...currentProgress,
		stage: "configuring",
		percent: 90,
	});

	const soffice = await findFileRecursive(extractDir, "soffice.exe");
	if (!soffice) {
		throw new Error("Extracted LibreOffice archive did not contain program/soffice.exe");
	}
	const officeRoot = dirname(dirname(soffice));
	const finalDir = join(destRoot, "LibreOffice");
	await mkdir(destRoot, { recursive: true });
	await rm(finalDir, { recursive: true, force: true });
	await rename(officeRoot, finalDir);
}

async function runInstallPipeline(dataDir: string, abort: AbortController): Promise<void> {
	const spec = resolveLibreOfficeDownloadSpec();
	if (!spec) {
		emitProgress({
			stage: "error",
			percent: 0,
			receivedBytes: 0,
			totalBytes: null,
			version: LIBREOFFICE_INSTALL_VERSION,
			error: "Automatic installation is currently supported on macOS and Windows. On Linux, please install via your package manager.",
		});
		return;
	}

	const destRoot = getManagedLibreOfficeRoot(dataDir);
	setManagedLibreOfficeDir(destRoot);

	let tmpDir: string | null = null;
	try {
		tmpDir = await mkdtemp(join(tmpdir(), "inno-lo-install-"));
		const archivePath = join(tmpDir, spec.filename);

		emitProgress({
			stage: "downloading",
			percent: 1,
			receivedBytes: 0,
			totalBytes: null,
			version: LIBREOFFICE_INSTALL_VERSION,
		});

		await downloadFileWithProgress(spec.url, archivePath, abort.signal, (receivedBytes, totalBytes) => {
			const ratio = totalBytes ? Math.min(1, receivedBytes / totalBytes) : 0;
			const percent = totalBytes ? Math.max(1, Math.round(ratio * 75)) : Math.min(70, Math.max(5, Math.round(receivedBytes / (5 * 1024 * 1024))));
			emitProgress({
				stage: "downloading",
				percent,
				receivedBytes,
				totalBytes,
				version: LIBREOFFICE_INSTALL_VERSION,
			});
		});

		emitProgress({
			...currentProgress,
			stage: "extracting",
			percent: 78,
		});

		if (spec.kind === "dmg") {
			await extractMacDmg(archivePath, tmpDir, destRoot, abort.signal);
		} else {
			await extractWindowsMsi(archivePath, tmpDir, destRoot, abort.signal);
		}

		emitProgress({
			...currentProgress,
			stage: "verifying",
			percent: 96,
		});

		const inspection = await inspectOfficeEngine();
		if (inspection.status !== "available") {
			throw new Error("LibreOffice installation completed, but engine verification failed.");
		}

		emitProgress({
			...currentProgress,
			stage: "done",
			percent: 100,
		});
		logger.info({ version: inspection.version }, "[office-installer] LibreOffice installed successfully");
	} catch (err) {
		const isCancelled = abort.signal.aborted || (err instanceof Error && err.message === "INSTALL_CANCELLED");
		if (isCancelled) {
			emitProgress({
				...currentProgress,
				stage: "cancelled",
				error: undefined,
			});
			logger.info("[office-installer] LibreOffice installation cancelled by user");
		} else {
			const message = err instanceof Error ? err.message : "Installation failed";
			emitProgress({
				...currentProgress,
				stage: "error",
				error: message,
			});
			logger.warn({ err }, "[office-installer] LibreOffice installation failed");
		}
	} finally {
		if (tmpDir) {
			await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
		}
		if (activeAbort === abort) {
			activeAbort = null;
		}
	}
}

export function startLibreOfficeInstall(dataDir: string): LibreOfficeInstallProgress {
	if (activeAbort) {
		return getLibreOfficeInstallProgress();
	}
	const abort = new AbortController();
	activeAbort = abort;
	emitProgress({
		stage: "downloading",
		percent: 0,
		receivedBytes: 0,
		totalBytes: null,
		version: LIBREOFFICE_INSTALL_VERSION,
	});
	void runInstallPipeline(dataDir, abort);
	return getLibreOfficeInstallProgress();
}

export function cancelLibreOfficeInstall(): boolean {
	if (!activeAbort) return false;
	activeAbort.abort();
	return true;
}

export async function uninstallManagedLibreOffice(dataDir: string): Promise<void> {
	if (activeAbort) {
		activeAbort.abort();
	}
	const destRoot = getManagedLibreOfficeRoot(dataDir);
	await rm(destRoot, { recursive: true, force: true });
	emitProgress({
		stage: "idle",
		percent: 0,
		receivedBytes: 0,
		totalBytes: null,
		version: LIBREOFFICE_INSTALL_VERSION,
	});
}
