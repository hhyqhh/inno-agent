import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const PPTX_TIMEOUT_MS = 60_000;
const MAX_PPTX_SLIDES = 200;
export const MAX_PPTX_BYTES = 50 * 1024 * 1024;
const execFileAsync = promisify(execFile);
let cachedPythonExe: string | null | undefined;

export interface PptxSvgSlide {
	index: number;
	svg: string;
}

export interface PptxConvertResult {
	slides: PptxSvgSlide[];
	canvasPx?: [number, number];
}

/** Absolute path to the vendored pptx_to_svg CLI (dev = repo, prod = bundled). */
export function pptxScriptPath(codeDir: string): string {
	// In a packaged Electron app, codeDir points inside app.asar but the script
	// is unpacked (asarUnpack) to app.asar.unpacked — Python can't read asar.
	const base = codeDir.replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
	return join(base, "scripts", "pptx_to_svg.py");
}

/** Resolve a usable Python executable, caching the result. */
export async function resolvePythonExecutable(): Promise<string | null> {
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

/**
 * Convert a .pptx to per-slide SVG strings via the vendored Python converter.
 * Runs asynchronously (never blocks the HTTP loop) and always cleans up its
 * temp directory. Throws on failure so the caller can return a 422 fallback.
 */
export async function convertPptxToSvg(codeDir: string, filePath: string): Promise<PptxConvertResult> {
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
		const { stdout } = await execFileAsync(
			python,
			[script, filePath, "--embed-images", "--inheritance-mode", "flat", "-o", outDir],
			{ timeout: PPTX_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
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
		return { slides, canvasPx };
	} finally {
		await rm(outDir, { recursive: true, force: true });
	}
}
