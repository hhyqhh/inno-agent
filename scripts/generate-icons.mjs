#!/usr/bin/env node
/**
 * Generate raster/icns app icons from build/icon.svg (single source of truth)
 * and tray icons from electron/assets/trayTemplate.svg.
 *
 * Supported rasterizers (auto-detected):
 *   1. rsvg-convert (librsvg)
 *   2. magick (ImageMagick 7)
 *   3. macOS qlmanage + sips (built-in)
 * macOS .icns generation uses built-in iconutil when available.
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

function detectRasterizer() {
	if (hasCommand("rsvg-convert")) return "rsvg-convert";
	if (hasCommand("magick")) return "magick";
	if (process.platform === "darwin" && hasCommand("qlmanage") && hasCommand("sips")) return "macos";
	throw new Error("No supported SVG rasterizer found (need rsvg-convert, magick, or macOS qlmanage+sips).");
}

function rasterizeSvg(rasterizer, svgPath, outPng, size, tmpDir) {
	fs.mkdirSync(path.dirname(outPng), { recursive: true });
	if (rasterizer === "rsvg-convert") {
		execFileSync("rsvg-convert", ["-w", String(size), "-h", String(size), "-o", outPng, svgPath]);
		return;
	}
	if (rasterizer === "magick") {
		execFileSync("magick", ["-background", "none", "-density", "384", svgPath, "-resize", `${size}x${size}`, outPng]);
		return;
	}
	// macOS qlmanage renders <filename>.png in tmpDir, then sips resizes accurately.
	const renderSize = Math.max(size, 1024);
	execFileSync("qlmanage", ["-t", "-s", String(renderSize), "-o", tmpDir, svgPath], { stdio: "ignore" });
	const rendered = path.join(tmpDir, `${path.basename(svgPath)}.png`);
	if (!fs.existsSync(rendered)) {
		throw new Error(`qlmanage failed to render ${svgPath}`);
	}
	execFileSync("sips", ["-z", String(size), String(size), rendered, "--out", outPng], { stdio: "ignore" });
}

function main() {
	if (!fs.existsSync(ICON_SVG)) {
		throw new Error(`Missing brand source SVG: ${ICON_SVG}`);
	}
	const rasterizer = detectRasterizer();
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inno-icons-"));
	try {
		for (const target of PNG_TARGETS) {
			rasterizeSvg(rasterizer, ICON_SVG, target.out, target.size, tmpDir);
			console.log(`generated ${path.relative(ROOT, target.out)} (${target.size}x${target.size})`);
		}

		if (fs.existsSync(TRAY_SVG)) {
			for (const target of TRAY_TARGETS) {
				rasterizeSvg(rasterizer, TRAY_SVG, target.out, target.size, tmpDir);
				console.log(`generated ${path.relative(ROOT, target.out)} (${target.size}x${target.size})`);
			}
		}

		if (process.platform === "darwin" && hasCommand("iconutil")) {
			const iconsetDir = path.join(tmpDir, "icon.iconset");
			fs.mkdirSync(iconsetDir, { recursive: true });
			const masterPng = path.join(ROOT, "build", "icon.png");
			for (const entry of ICONSET_SIZES) {
				const dest = path.join(iconsetDir, entry.name);
				if (hasCommand("sips")) {
					execFileSync("sips", ["-z", String(entry.size), String(entry.size), masterPng, "--out", dest], { stdio: "ignore" });
				} else {
					rasterizeSvg(rasterizer, ICON_SVG, dest, entry.size, tmpDir);
				}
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

main();
