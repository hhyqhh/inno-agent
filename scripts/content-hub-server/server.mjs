#!/usr/bin/env node
/**
 * Inno Agent — local Content Hub bundle service.
 *
 * Serves the "bundle" content-source contract that inno-agent's RemoteContentSource
 * speaks, so you can host skills + workspace templates yourself (e.g. backed by a
 * private git repo) instead of pulling from GitHub:
 *
 *   GET /index.json
 *       → { "skills":  [{ name, description, ... }],
 *           "presets": [{ name, description, icon }] }
 *
 *   GET /skills/<name>.tar.gz      → gzipped tar of skill-library/<name>/
 *   GET /presets/<name>.tar.gz     → gzipped tar of workspace-templates/<name>/
 *
 * Point a content directory at it (default: ./content) laid out as:
 *
 *   content/
 *   ├── skill-library/<name>/SKILL.md
 *   └── workspace-templates/<name>/preset.json (+ agent.md, .skills/, …)
 *
 * The index is built by scanning those dirs; tarballs are produced on demand
 * with the system `tar` (strip-components is applied by the CLIENT on extract,
 * so we pack WITH the top <name>/ dir — the client strips it).
 *
 * Auth (optional): set HUB_TOKEN to require `Authorization: Bearer <token>`.
 *
 * Usage:
 *   node server.mjs                       # serve ./content on :8787
 *   CONTENT_DIR=/path PORT=9000 node server.mjs
 *   HUB_TOKEN=secret node server.mjs      # require bearer token
 *
 * No third-party dependencies — Node >=20 built-ins only.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";

const PORT = Number.parseInt(process.env.PORT ?? "8787", 10);
const HOST = (process.env.HOST ?? "127.0.0.1").trim() || "127.0.0.1";
const CONTENT_DIR = resolve(process.env.CONTENT_DIR ?? join(process.cwd(), "content"));
const HUB_TOKEN = (process.env.HUB_TOKEN ?? "").trim();

// Map a URL category segment → its on-disk directory + marker file.
const CATEGORY = {
	skills: { dir: "skill-library", marker: "SKILL.md" },
	presets: { dir: "workspace-templates", marker: "preset.json" },
};

const ITEM_NAME_RE = /^[a-zA-Z0-9._-]+$/;

function log(...args) {
	console.log(`[hub] ${new Date().toISOString()}`, ...args);
}

/** Single-segment, no traversal, no leading dash (tar option safety), not a skeleton/hidden dir. */
function isUsableItemDir(name) {
	return ITEM_NAME_RE.test(name) && name !== "." && name !== ".." && !name.startsWith("-") && !name.startsWith("_") && !name.startsWith(".") && name !== "__MACOSX";
}

/** Read description + category from SKILL.md frontmatter in one pass. */
function readSkillMeta(skillDir) {
	const md = join(skillDir, "SKILL.md");
	if (!existsSync(md)) return { description: "", category: "", version: "", contentHash: "" };
	let text;
	try {
		text = readFileSync(md, "utf-8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	} catch (err) {
		log("readSkillMeta failed:", md, err instanceof Error ? err.message : String(err));
		return { description: "", category: "", version: "", contentHash: "" };
	}
	const contentHash = createHash("sha256").update(text, "utf-8").digest("hex");
	const fm = text.match(/^---\n([\s\S]*?)\n---/);
	if (!fm) return { description: "", category: "", version: "", contentHash };
	const lines = fm[1].split("\n");
	return {
		description: extractFrontmatterField(lines, "description"),
		category: extractFrontmatterField(lines, "category"),
		version: extractFrontmatterField(lines, "version"),
		contentHash,
	};
}

/**
 * Extract a single YAML frontmatter field by key. Supports inline values
 * (optionally quoted) and block scalars (>, |, >-, |- etc.). Mirrors the
 * backend's extractFrontmatterFields logic in server.ts exactly.
 */
function extractFrontmatterField(lines, key) {
	const re = new RegExp(`^${key}:\\s*(.*)$`);
	for (let i = 0; i < lines.length; i++) {
		const m = lines[i].match(re);
		if (!m) continue;
		const inline = m[1].trim();
		// Block scalar (>- , |, > , |- ...) → gather indented continuation lines.
		if (/^[>|][+-]?\s*$/.test(inline)) {
			const block = [];
			for (let j = i + 1; j < lines.length; j++) {
				if (/^\s+\S/.test(lines[j]) || lines[j].trim() === "") {
					block.push(lines[j].trim());
				} else {
					break;
				}
			}
			return block.join(" ").replace(/\s+/g, " ").trim();
		}
		return inline.replace(/^["']|["']$/g, "").trim();
	}
	return "";
}

/** Build the index.json payload by scanning the content dirs. */
function buildIndex() {
	const index = { skills: [], presets: [] };

	// Skills: each dir with a SKILL.md; description from frontmatter.
	const skillsRoot = join(CONTENT_DIR, CATEGORY.skills.dir);
	if (existsSync(skillsRoot)) {
		for (const entry of readdirSync(skillsRoot, { withFileTypes: true })) {
			if (!entry.isDirectory() || !isUsableItemDir(entry.name)) continue;
			const dir = join(skillsRoot, entry.name);
			if (!existsSync(join(dir, CATEGORY.skills.marker))) continue;
			const meta = readSkillMeta(dir);
			index.skills.push({
				id: entry.name,
				name: entry.name,
				description: meta.description,
				category: meta.category || undefined,
				version: meta.version || undefined,
				contentHash: meta.contentHash || undefined,
			});
		}
	}

	// Presets: each dir with a preset.json; metadata read straight from it.
	const presetsRoot = join(CONTENT_DIR, CATEGORY.presets.dir);
	if (existsSync(presetsRoot)) {
		for (const entry of readdirSync(presetsRoot, { withFileTypes: true })) {
			if (!entry.isDirectory() || !isUsableItemDir(entry.name)) continue;
			const metaPath = join(presetsRoot, entry.name, CATEGORY.presets.marker);
			if (!existsSync(metaPath)) continue;
			try {
				const meta = JSON.parse(readFileSync(metaPath, "utf-8"));
				if ((meta.id ?? "") !== entry.name || !(meta.name ?? "").trim()) continue;
				// id = directory name (routing/download); name = display name.
				index.presets.push({
					id: entry.name,
					name: meta.name.trim(),
					description: (meta.description ?? "").trim(),
					icon: meta.icon?.trim() || undefined,
					category: meta.category?.trim() || undefined,
				});
			} catch {
				// skip invalid preset.json
			}
		}
	}

	index.skills.sort((a, b) => a.id.localeCompare(b.id));
	index.presets.sort((a, b) => a.id.localeCompare(b.id));
	return index;
}

/** Stream a gzipped tar of <category>/<name>/ to the response. */
function streamTarball(res, categoryDir, name) {
	const categoryRoot = resolve(CONTENT_DIR, categoryDir);
	const itemDir = resolve(categoryRoot, name);
	let realRoot;
	let realItem;
	try {
		realRoot = realpathSync(categoryRoot);
		realItem = realpathSync(itemDir);
	} catch {
		res.writeHead(404, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ error: "not found" }));
		return;
	}
	if (!realItem.startsWith(realRoot + sep) || !statSync(realItem).isDirectory()) {
		res.writeHead(404, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ error: "not found" }));
		return;
	}
	res.writeHead(200, {
		"Content-Type": "application/gzip",
		"Content-Disposition": `attachment; filename="${name}.tar.gz"`,
	});
	// Pack from the parent dir so the archive contains <name>/… ; the client
	// extracts with --strip-components=1, dropping that top level.
	const tar = spawn("tar", ["-czf", "-", "-C", categoryRoot, name]);
	tar.stdout.pipe(res);
	tar.stderr.on("data", (d) => log("tar stderr:", d.toString().trim()));
	tar.on("error", (err) => {
		log("tar spawn error:", err.message);
		if (!res.headersSent) res.writeHead(500);
		res.end();
	});
	tar.on("exit", (code, signal) => {
		if (code && code !== 0) {
			log("tar exited non-zero:", { name, code, signal });
		}
	});
	res.on("close", () => {
		if (!res.writableEnded && tar.exitCode === null) tar.kill();
	});
}

function authorized(req) {
	if (!HUB_TOKEN) return true;
	const header = typeof req.headers["authorization"] === "string" ? req.headers["authorization"] : "";
	const actual = createHash("sha256").update(header).digest();
	const expected = createHash("sha256").update(`Bearer ${HUB_TOKEN}`).digest();
	return timingSafeEqual(actual, expected);
}

const server = createServer((req, res) => {
	let path;
	try {
		const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
		path = url.pathname;
	} catch {
		res.writeHead(400, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ error: "invalid url" }));
		return;
	}

	if (req.method !== "GET") {
		res.writeHead(405).end();
		return;
	}
	if (!authorized(req)) {
		res.writeHead(401, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ error: "unauthorized" }));
		return;
	}

	// Health check.
	if (path === "/" || path === "/health") {
		res.writeHead(200, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ ok: true, contentDir: CONTENT_DIR }));
		return;
	}

	// Catalog.
	if (path === "/index.json") {
		try {
			const body = JSON.stringify(buildIndex());
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(body);
		} catch (err) {
			log("index error:", err);
			res.writeHead(500, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ error: "failed to build index" }));
		}
		return;
	}

	// Item tarball: /skills/<name>.tar.gz or /presets/<name>.tar.gz
	const m = path.match(/^\/(skills|presets)\/([^/]+)\.tar\.gz$/);
	if (m) {
		const [, category, rawName] = m;
		let name;
		try {
			name = decodeURIComponent(rawName);
		} catch {
			res.writeHead(400, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ error: "invalid item name" }));
			return;
		}
		if (!isUsableItemDir(name)) {
			res.writeHead(400, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ error: "invalid item name" }));
			return;
		}
		streamTarball(res, CATEGORY[category].dir, name);
		return;
	}

	res.writeHead(404, { "Content-Type": "application/json" });
	res.end(JSON.stringify({ error: "not found" }));
});

server.listen(PORT, HOST, () => {
	log(`serving ${CONTENT_DIR}`);
	log(`listening on http://${HOST}:${PORT}`);
	if (!existsSync(CONTENT_DIR)) {
		log(`WARNING: content dir does not exist yet: ${CONTENT_DIR}`);
		log(`create it with: skill-library/<name>/SKILL.md and workspace-templates/<name>/preset.json`);
	}
	if (HUB_TOKEN) log("bearer token auth is ENABLED");
});
