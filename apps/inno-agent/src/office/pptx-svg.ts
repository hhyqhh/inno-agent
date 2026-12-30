import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { sanitizeSubprocessEnv } from "../utils/subprocess-env.js";

const PPTX_TIMEOUT_MS = 60_000;
const MAX_PPTX_SLIDES = 200;
export const MAX_PPTX_BYTES = 50 * 1024 * 1024;
const execFileAsync = promisify(execFile);
let cachedPythonExe: string | null | undefined;

interface PptxSvgSlide {
	index: number;
	svg: string;
}

export interface PptxConvertResult {
	slides: PptxSvgSlide[];
	canvasPx?: [number, number];
}

/** Absolute path to the vendored pptx_to_svg CLI (dev = repo, prod = bundled). */
function pptxScriptPath(codeDir: string): string {
	// In a packaged Electron app, codeDir points inside app.asar but the script
	// is unpacked (asarUnpack) to app.asar.unpacked — Python can't read asar.
	const base = codeDir.replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
	return join(base, "scripts", "pptx_to_svg.py");
}

/** Resolve a usable Python executable, caching the result. */
async function resolvePythonExecutable(): Promise<string | null> {
	if (cachedPythonExe !== undefined) return cachedPythonExe;
	const candidates: string[] = [];
	const override = process.env.INNO_PYTHON?.trim();
	if (override) candidates.push(override);
	if (process.platform === "win32") candidates.push("python", "python3");
	else candidates.push("python3", "python");
	for (const candidate of candidates) {
		try {
			await execFileAsync(candidate, ["--version"], { windowsHide: true });
			cachedPythonExe = candidate;
			return candidate;
		} catch {
			// try next candidate
		}
	}
	cachedPythonExe = null;
	return null;
}

const MAX_PPTX_CACHE_ENTRIES = 16;
const MAX_PPTX_CACHE_BYTES = 64 * 1024 * 1024;

export function estimatePptxResultBytes(result: PptxConvertResult): number {
	let bytes = 64;
	for (const slide of result.slides) {
		bytes += slide.svg.length * 2 + 32;
	}
	return bytes;
}

interface PptxCacheEntry {
	revision: string;
	bytes: number;
	result: PptxConvertResult;
}

/** Byte- and entry-bounded LRU cache for embedded-SVG PPTX previews. */
export class PptxSvgCache {
	private readonly entries = new Map<string, PptxCacheEntry>();
	private totalBytes = 0;

	constructor(
		private readonly maxEntries = MAX_PPTX_CACHE_ENTRIES,
		private readonly maxBytes = MAX_PPTX_CACHE_BYTES,
	) {}

	get(filePath: string, revision: string): PptxConvertResult | undefined {
		const cached = this.entries.get(filePath);
		if (!cached) return undefined;
		if (cached.revision !== revision) {
			this.delete(filePath);
			return undefined;
		}
		// Refresh LRU recency on hit.
		this.entries.delete(filePath);
		this.entries.set(filePath, cached);
		return cached.result;
	}

	set(filePath: string, revision: string, result: PptxConvertResult): boolean {
		// Remove any prior revision first so byte accounting remains exact even when
		// the replacement exceeds the cache budget and is skipped.
		this.delete(filePath);
		const bytes = estimatePptxResultBytes(result);
		if (this.maxEntries <= 0 || this.maxBytes <= 0 || bytes > this.maxBytes) {
			return false;
		}
		while (this.entries.size >= this.maxEntries || this.totalBytes + bytes > this.maxBytes) {
			const oldest = this.entries.keys().next().value;
			if (oldest === undefined) break;
			this.delete(oldest);
		}
		this.entries.set(filePath, { revision, bytes, result });
		this.totalBytes += bytes;
		return true;
	}

	delete(filePath: string): void {
		const existing = this.entries.get(filePath);
		if (!existing) return;
		this.entries.delete(filePath);
		this.totalBytes = Math.max(0, this.totalBytes - existing.bytes);
	}

	clear(): void {
		this.entries.clear();
		this.totalBytes = 0;
	}

	stats(): { entries: number; bytes: number; keys: string[] } {
		return {
			entries: this.entries.size,
			bytes: this.totalBytes,
			keys: [...this.entries.keys()],
		};
	}
}

const pptxSvgCache = new PptxSvgCache();

/**
 * Convert a .pptx to per-slide SVG strings via the vendored Python converter.
 * Caches converted slide SVGs by `(filePath, size, mtimeMs)` with an LRU byte
 * budget so repeat previews return immediately without unbounded RAM retention.
 */
export async function convertPptxToSvg(codeDir: string, filePath: string): Promise<PptxConvertResult> {
	let sourceRevision: string | null = null;
	try {
		const info = await stat(filePath);
		sourceRevision = `${info.size}:${info.mtimeMs}`;
		const cached = pptxSvgCache.get(filePath, sourceRevision);
		if (cached) return cached;
	} catch {
		// Let the converter surface missing-file errors consistently.
	}

	const python = await resolvePythonExecutable();
	if (!python) {
		throw new Error("Python is not available; set INNO_PYTHON or install python3");
	}
	const script = pptxScriptPath(codeDir);
	try {
		await stat(script);
	} catch {
		throw new Error(`pptx converter not found at ${script}`);
	}
	const outDir = join(tmpdir(), `inno-pptx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
	await mkdir(outDir, { recursive: true });
	try {
		const pptxEnv = sanitizeSubprocessEnv(process.env, {
			mode: "strict",
			allowlist: ["FONTCONFIG_FILE", "FONTCONFIG_PATH", "PYTHONPATH", "PYTHONHOME", "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH"],
		}).env;
		const { stdout } = await execFileAsync(
			python,
			[script, filePath, "--embed-images", "--inheritance-mode", "flat", "-o", outDir],
			{ env: pptxEnv, timeout: PPTX_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
		);
		const svgDir = join(outDir, "svg");
		let dirEntries: string[];
		try {
			dirEntries = await readdir(svgDir);
		} catch {
			throw new Error("converter produced no output");
		}
		const files = dirEntries
			.filter((f) => /^slide_\d+\.svg$/i.test(f))
			.sort((a, b) => {
				const na = Number(a.match(/\d+/)?.[0] ?? 0);
				const nb = Number(b.match(/\d+/)?.[0] ?? 0);
				return na - nb;
			});
		const slides = await Promise.all(
			files.slice(0, MAX_PPTX_SLIDES).map(async (file, idx) => {
				const index = Number(file.match(/\d+/)?.[0] ?? idx + 1);
				return { index, svg: await readFile(join(svgDir, file), "utf-8") };
			}),
		);
		if (slides.length === 0) {
			throw new Error("converter produced no slides");
		}
		let canvasPx: [number, number] | undefined;
		const match = /Canvas:\s*([\d.]+)\s*x\s*([\d.]+)\s*px/i.exec(stdout);
		if (match) canvasPx = [Number(match[1]), Number(match[2])];
		const result: PptxConvertResult = { slides, canvasPx };
		if (sourceRevision) {
			pptxSvgCache.set(filePath, sourceRevision, result);
		}
		return result;
	} finally {
		await rm(outDir, { recursive: true, force: true });
	}
}
