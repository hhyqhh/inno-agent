#!/usr/bin/env node
/**
 * Generate raster/icns app icons from build/icon.svg (single source of truth)
 * and tray icons from electron/assets/trayTemplate.svg.
 *
 * Uses sharp (librsvg, preserves alpha transparency) when available, with
 * fallback to rsvg-convert or magick. Never uses macOS qlmanage because
 * qlmanage flattens SVG transparency onto an opaque white background (which
 * turns macOS trayTemplate icons into solid white squares).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const ICON_SVG = path.join(ROOT, "build", "icon.svg");
const TRAY_SVG = path.join(ROOT, "electron", "assets", "trayTemplate.svg");

const PNG_TARGETS = [
	{ out: path.join(ROOT, "build", "icon.png"), size: 1024 },
	{ out: path.join(ROOT, "electron", "assets", "app-icon.png"), size: 512 },
	{ out: path.join(ROOT, "apps", "inno-agent", "web", "public", "icons", "icon-192.png"), size: 192 },
	{ out: path.join(ROOT, "apps", "inno-agent", "web", "public", "icons", "icon-512.png"), size: 512 },
];

const TRAY_TARGETS = [
	{ out: path.join(ROOT, "electron", "assets", "trayTemplate.png"), size: 18 },
	{ out: path.join(ROOT, "electron", "assets", "trayTemplate@2x.png"), size: 36 },
];

const ICNS_OUT = path.join(ROOT, "build", "icon.icns");
const ICONSET_SIZES = [
	{ name: "icon_16x16.png", size: 16 },
	{ name: "icon_16x16@2x.png", size: 32 },
	{ name: "icon_32x32.png", size: 32 },
	{ name: "icon_32x32@2x.png", size: 64 },
	{ name: "icon_128x128.png", size: 128 },
	{ name: "icon_128x128@2x.png", size: 256 },
	{ name: "icon_256x256.png", size: 256 },
	{ name: "icon_256x256@2x.png", size: 512 },
	{ name: "icon_512x512.png", size: 512 },
	{ name: "icon_512x512@2x.png", size: 1024 },
];

function hasCommand(cmd) {
	try {
		execFileSync("which", [cmd], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

async function loadSharp() {
	try {
		const mod = await import("sharp");
		return mod.default ?? mod;
	} catch {
		return null;
	}
}

async function detectRasterizer() {
	const sharp = await loadSharp();
	if (sharp) return { kind: "sharp", sharp };
	if (hasCommand("rsvg-convert")) return { kind: "rsvg-convert" };
	if (hasCommand("magick")) return { kind: "magick" };
	throw new Error("No transparent-capable SVG rasterizer found (need sharp, rsvg-convert, or magick).");
}

async function rasterizeSvg(rasterizer, svgPath, outPng, size) {
	fs.mkdirSync(path.dirname(outPng), { recursive: true });
	if (rasterizer.kind === "sharp") {
		const svgBuffer = fs.readFileSync(svgPath);
		await rasterizer.sharp(svgBuffer, { density: 384 })
			.resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
			.png()
			.toFile(outPng);
		return;
	}
	if (rasterizer.kind === "rsvg-convert") {
		execFileSync("rsvg-convert", ["-w", String(size), "-h", String(size), "-o", outPng, svgPath]);
		return;
	}
	execFileSync("magick", ["-background", "none", "-density", "384", svgPath, "-resize", `${size}x${size}`, outPng]);
}

async function main() {
	if (!fs.existsSync(ICON_SVG)) {
		throw new Error(`Missing brand source SVG: ${ICON_SVG}`);
	}
	const rasterizer = await detectRasterizer();
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inno-icons-"));
	try {
		for (const target of PNG_TARGETS) {
			await rasterizeSvg(rasterizer, ICON_SVG, target.out, target.size);
			console.log(`generated ${path.relative(ROOT, target.out)} (${target.size}x${target.size})`);
		}

		if (fs.existsSync(TRAY_SVG)) {
			for (const target of TRAY_TARGETS) {
				await rasterizeSvg(rasterizer, TRAY_SVG, target.out, target.size);
				console.log(`generated ${path.relative(ROOT, target.out)} (${target.size}x${target.size})`);
			}
		}

		if (process.platform === "darwin" && hasCommand("iconutil")) {
			const iconsetDir = path.join(tmpDir, "icon.iconset");
			fs.mkdirSync(iconsetDir, { recursive: true });
			for (const entry of ICONSET_SIZES) {
				await rasterizeSvg(rasterizer, ICON_SVG, path.join(iconsetDir, entry.name), entry.size);
			}
			execFileSync("iconutil", ["-c", "icns", iconsetDir, "-o", ICNS_OUT]);
			console.log(`generated ${path.relative(ROOT, ICNS_OUT)}`);
		} else {
			console.log("skipped build/icon.icns (iconutil is macOS-only)");
		}
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

await main();
