import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { basename, dirname, join } from "node:path";
import { logger } from "../logger.js";
import { publishDirectoryAsync } from "../storage/directory-publish.js";
import { isBlockedPublicOnlyHost, readBoundedResponseText } from "../utils/network-safety.js";
import { isWithin, resolveContainedPathAsync } from "../utils/path-safety.js";
import { inspectOfficeEngine, setManagedLibreOfficeDir } from "./engine-locator.js";

export const LIBREOFFICE_INSTALL_VERSION = "26.8.3";

const MAX_DOWNLOAD_REDIRECTS = 5;
const MAX_CHECKSUM_RESPONSE_BYTES = 16 * 1024;
const MAX_INSTALLER_DOWNLOAD_BYTES = 1024 * 1024 * 1024;
const TRUSTED_CHECKSUM_HOSTS = new Set([
	"download.documentfoundation.org",
	"downloadarchive.documentfoundation.org",
]);

type LibreOfficeInstallStage =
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
let activeInstall: { abort: AbortController; finished: Promise<void> } | null = null;
let uninstalling: Promise<void> | null = null;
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
): { url: string; checksumUrl: string; filename: string; kind: "dmg" | "msi" } | null {
	if (platform === "darwin") {
		const macArch = arch === "arm64" ? "aarch64" : "x86-64";
		const urlArch = arch === "arm64" ? "aarch64" : "x86_64";
		const filename = `LibreOffice_${version}_MacOS_${macArch}.dmg`;
		const url = `https://download.documentfoundation.org/libreoffice/stable/${version}/mac/${urlArch}/${filename}`;
		return {
			url,
			checksumUrl: `${url}.sha256`,
			filename,
			kind: "dmg",
		};
	}
	if (platform === "win32") {
		const filename = `LibreOffice_${version}_Win_x86-64.msi`;
		const url = `https://download.documentfoundation.org/libreoffice/stable/${version}/win/x86_64/${filename}`;
		return {
			url,
			checksumUrl: `${url}.sha256`,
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
			stdio: ["ignore", "ignore", "pipe"],
			windowsHide: true,
		});
		let processError: Error | undefined;
		let stderr = "";
		child.stderr?.on("data", (chunk: Buffer) => {
			if (stderr.length < 2048) stderr += chunk.toString("utf8");
		});
		// Wait for close before cleaning up files that the extractor may still hold.
		const onAbort = () => {
			try {
				child.kill("SIGTERM");
			} catch {
				// Process may have already exited.
			}
		};
		signal.addEventListener("abort", onAbort, { once: true });
		child.on("error", (err) => { processError = err; });
		child.on("close", (code) => {
			signal.removeEventListener("abort", onAbort);
			if (signal.aborted) {
				reject(new Error("INSTALL_CANCELLED"));
				return;
			}
			if (processError) reject(processError);
			else if (code === 0) resolve();
			else reject(new Error(stderr.trim() || `${command} exited with code ${code ?? "unknown"}`));
		});
	});
}

function assertSafeHttpsDownloadUrl(
	rawUrl: string,
	label: string,
	allowedHosts?: ReadonlySet<string>,
): URL {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new Error(`Invalid ${label} URL`);
	}
	if (parsed.protocol !== "https:") {
		throw new Error(`Refusing insecure non-HTTPS ${label} URL (${parsed.protocol})`);
	}
	if (parsed.username || parsed.password) {
		throw new Error(`Refusing ${label} URL with embedded credentials`);
	}
	if (isBlockedPublicOnlyHost(parsed.hostname)) {
		throw new Error(`Refusing blocked ${label} host (${parsed.hostname})`);
	}
	if (allowedHosts && !allowedHosts.has(parsed.hostname.toLowerCase())) {
		throw new Error(`Refusing untrusted ${label} host (${parsed.hostname})`);
	}
	return parsed;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export async function fetchHttpsWithSafeRedirects(
	initialUrl: string,
	signal: AbortSignal,
	options?: {
		label?: string;
		allowedHosts?: ReadonlySet<string>;
		maxRedirects?: number;
		fetchImpl?: typeof fetch;
	},
): Promise<Response> {
	const label = options?.label ?? "LibreOffice download";
	const maxRedirects = options?.maxRedirects ?? MAX_DOWNLOAD_REDIRECTS;
	const fetchFn = options?.fetchImpl ?? fetch;
	let current = assertSafeHttpsDownloadUrl(initialUrl, label, options?.allowedHosts);

	for (let hop = 0; hop <= maxRedirects; hop += 1) {
		if (signal.aborted) throw new Error("INSTALL_CANCELLED");
		const response = await fetchFn(current.toString(), { redirect: "manual", signal });
		if (REDIRECT_STATUSES.has(response.status)) {
			const location = response.headers.get("location");
			await response.body?.cancel().catch(() => {});
			if (!location) {
				throw new Error(`Redirect response missing Location header (HTTP ${response.status})`);
			}
			if (hop >= maxRedirects) {
				throw new Error(`Too many redirects while fetching ${label}`);
			}
			const nextHref = new URL(location, current).toString();
			current = assertSafeHttpsDownloadUrl(nextHref, `${label} redirect`, options?.allowedHosts);
			continue;
		}
		if (response.url) {
			assertSafeHttpsDownloadUrl(response.url, label, options?.allowedHosts);
		}
		return response;
	}
	throw new Error(`Too many redirects while fetching ${label}`);
}

export function parseSha256ChecksumText(rawText: string, expectedFilename: string): string {
	const expectedBase = basename(expectedFilename).toLowerCase();
	const lines = rawText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
	for (const line of lines) {
		const match = /^([0-9a-fA-F]{64})(?:\s+\*?(.+))?$/.exec(line);
		if (!match) continue;
		const digest = match[1].toLowerCase();
		const listedName = match[2]?.trim();
		if (!listedName) return digest;
		if (basename(listedName).toLowerCase() === expectedBase) {
			return digest;
		}
	}
	throw new Error(`Unable to parse official SHA-256 checksum for ${expectedFilename}`);
}

export async function fetchOfficialLibreOfficeSha256(
	checksumUrl: string,
	expectedFilename: string,
	signal: AbortSignal,
	fetchImpl?: typeof fetch,
): Promise<string> {
	const response = await fetchHttpsWithSafeRedirects(checksumUrl, signal, {
		label: "LibreOffice checksum",
		allowedHosts: TRUSTED_CHECKSUM_HOSTS,
		fetchImpl,
	});
	if (!response.ok) {
		await response.body?.cancel().catch(() => {});
		throw new Error(`Checksum download failed (HTTP ${response.status})`);
	}
	const text = await readBoundedResponseText(response, MAX_CHECKSUM_RESPONSE_BYTES);
	return parseSha256ChecksumText(text, expectedFilename);
}

export async function downloadFileWithProgress(
	url: string,
	destPath: string,
	signal: AbortSignal,
	onChunk: (receivedBytes: number, totalBytes: number | null) => void,
	options?: { expectedSha256?: string; fetchImpl?: typeof fetch; maxBytes?: number },
): Promise<{ sha256: string; receivedBytes: number }> {
	const maxBytes = options?.maxBytes ?? MAX_INSTALLER_DOWNLOAD_BYTES;
	const response = await fetchHttpsWithSafeRedirects(url, signal, {
		label: "LibreOffice installer",
		fetchImpl: options?.fetchImpl,
	});
	if (!response.ok || !response.body) {
		await response.body?.cancel().catch(() => {});
		throw new Error(`Download failed (HTTP ${response.status})`);
	}
	const contentLengthHeader = response.headers.get("content-length");
	const parsedLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : NaN;
	const totalBytes = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : null;
	if (totalBytes !== null && totalBytes > maxBytes) {
		await response.body.cancel().catch(() => {});
		throw new Error(`LibreOffice installer exceeds maximum allowed download size (${maxBytes} bytes)`);
	}

	const hash = createHash("sha256");
	let receivedBytes = 0;
	let lastReportedAt = 0;
	const progress = new Transform({
		transform(chunk: Buffer, _encoding, callback) {
			receivedBytes += chunk.byteLength;
			if (receivedBytes > maxBytes) {
				callback(new Error(`LibreOffice installer exceeds maximum allowed download size (${maxBytes} bytes)`));
				return;
			}
			hash.update(chunk);
			const now = Date.now();
			if (now - lastReportedAt >= 150) {
				lastReportedAt = now;
				onChunk(receivedBytes, totalBytes);
			}
			callback(null, chunk);
		},
	});
	try {
		await pipeline(
			Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>),
			progress, createWriteStream(destPath), { signal },
		);
		onChunk(receivedBytes, totalBytes);
		signal.throwIfAborted();
		const actualSha256 = hash.digest("hex");
		const expectedSha256 = options?.expectedSha256?.trim().toLowerCase();
		if (expectedSha256 && actualSha256 !== expectedSha256) {
			throw new Error(
				`LibreOffice installer SHA-256 checksum mismatch (expected ${expectedSha256}, got ${actualSha256})`,
			);
		}
		return { sha256: actualSha256, receivedBytes };
	} catch (err) {
		await rm(destPath, { force: true }).catch(() => undefined);
		throw err;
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
	signal: AbortSignal,
): Promise<string> {
	const mountDir = join(tmpDir, "mnt");
	await mkdir(mountDir, { recursive: true });
	let attachAttempted = false;
	try {
		// Mark before spawning so cancellation racing with mount completion still attempts detach.
		attachAttempted = true;
		await runProcess("hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", mountDir, dmgPath], signal);

		const stagingApp = join(tmpDir, "LibreOffice.app");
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
		for (const entry of resourceEntries) {
			if (!entry.isDirectory() || !entry.name.endsWith(".lproj") || keepLocales.has(entry.name)) continue;
			signal.throwIfAborted();
			await rm(join(resourcesDir, entry.name), { recursive: true, force: true });
		}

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

		return stagingApp;
	} finally {
		if (attachAttempted) {
			await runProcess("hdiutil", ["detach", mountDir, "-quiet"], new AbortController().signal).catch(() => undefined);
		}
	}
}

async function extractWindowsMsi(
	msiPath: string,
	tmpDir: string,
	signal: AbortSignal,
): Promise<string> {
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
	return dirname(dirname(soffice));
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
		await mkdir(destRoot, { recursive: true });
		tmpDir = await mkdtemp(join(destRoot, ".install-"));
		abort.signal.throwIfAborted();
		const archivePath = join(tmpDir, spec.filename);

		emitProgress({
			stage: "downloading",
			percent: 1,
			receivedBytes: 0,
			totalBytes: null,
			version: LIBREOFFICE_INSTALL_VERSION,
		});

		// Fetch the official SHA-256 digest directly from Document Foundation over HTTPS
		// before downloading or extracting the installer from any mirror.
		const expectedSha256 = await fetchOfficialLibreOfficeSha256(
			spec.checksumUrl,
			spec.filename,
			abort.signal,
		);

		await downloadFileWithProgress(
			spec.url,
			archivePath,
			abort.signal,
			(receivedBytes, totalBytes) => {
				const ratio = totalBytes ? Math.min(1, receivedBytes / totalBytes) : 0;
				const percent = totalBytes ? Math.max(1, Math.round(ratio * 75)) : Math.min(70, Math.max(5, Math.round(receivedBytes / (5 * 1024 * 1024))));
				emitProgress({
					stage: "downloading",
					percent,
					receivedBytes,
					totalBytes,
					version: LIBREOFFICE_INSTALL_VERSION,
				});
			},
			{ expectedSha256 },
		);

		emitProgress({
			...currentProgress,
			stage: "extracting",
			percent: 78,
		});

		const mac = spec.kind === "dmg";
		const staged = mac
			? await extractMacDmg(archivePath, tmpDir, abort.signal)
			: await extractWindowsMsi(archivePath, tmpDir, abort.signal);
		abort.signal.throwIfAborted();

		emitProgress({
			...currentProgress,
			stage: "verifying",
			percent: 96,
		});

		// A configured or system engine must not mask a broken new installation.
		const candidate = await resolveContainedPathAsync(staged, mac ? "Contents/MacOS/soffice" : "program/soffice.exe");
		if (!candidate) throw new Error("Invalid LibreOffice installation path");
		abort.signal.throwIfAborted();
		const inspection = await inspectOfficeEngine(candidate);
		if (inspection.status !== "available") {
			throw new Error("LibreOffice installation completed, but engine verification failed.");
		}

		await publishDirectoryAsync(staged, join(destRoot, mac ? "LibreOffice.app" : "LibreOffice"), abort.signal);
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
	}
}

export function startLibreOfficeInstall(dataDir: string): LibreOfficeInstallProgress {
	if (activeInstall || uninstalling) {
		return getLibreOfficeInstallProgress();
	}
	const abort = new AbortController();
	const finished = Promise.resolve().then(() => runInstallPipeline(dataDir, abort)).finally(() => {
		activeInstall = null;
	});
	activeInstall = { abort, finished };
	emitProgress({
		stage: "downloading",
		percent: 0,
		receivedBytes: 0,
		totalBytes: null,
		version: LIBREOFFICE_INSTALL_VERSION,
	});
	return getLibreOfficeInstallProgress();
}

export function cancelLibreOfficeInstall(): boolean {
	if (!activeInstall || ["done", "cancelled", "error"].includes(currentProgress.stage)) return false;
	activeInstall.abort.abort();
	return true;
}

/** Cancel any in-flight LibreOffice install during server shutdown and wait briefly for child exit/detach. */
export async function shutdownLibreOfficeInstall(timeoutMs = 800): Promise<void> {
	const install = activeInstall;
	if (!install) return;
	install.abort.abort();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			install.finished,
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, timeoutMs);
				timer.unref?.();
			}),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

export function uninstallManagedLibreOffice(dataDir: string): Promise<void> {
	uninstalling ??= removeManagedInstallation(dataDir).finally(() => { uninstalling = null; });
	return uninstalling;
}

async function removeManagedInstallation(dataDir: string): Promise<void> {
	const install = activeInstall;
	if (install) {
		install.abort.abort();
		await install.finished;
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
