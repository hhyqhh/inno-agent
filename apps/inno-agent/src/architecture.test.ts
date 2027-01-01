import { parseSync } from "vite";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_DIR = resolve(import.meta.dirname);

function collectTsFiles(dir: string): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const st = statSync(full);
		if (st.isDirectory()) {
			files.push(...collectTsFiles(full));
		} else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
			files.push(full);
		}
	}
	return files;
}

function extractRelativeImports(filePath: string, source = readFileSync(filePath, "utf-8")): string[] {
	const { program, errors } = parseSync(filePath, source);
	if (errors.length) throw new Error(`Could not parse ${filePath}: ${errors[0].message}`);
	const imports = new Set<string>();
	function visit(node: unknown): void {
		if (!node || typeof node !== "object") return;
		const { type, source: target } = node as { type?: string; source?: { value?: unknown; type?: string; quasis?: { value: { cooked?: string } }[] } };
		if (type && ["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression", "TSImportType"].includes(type)) {
			const spec = target?.type === "TemplateLiteral" && target.quasis?.length === 1
				? target.quasis[0].value.cooked : target?.value;
			if (typeof spec === "string" && /^\.{1,2}\//.test(spec)) {
				const resolved = resolve(dirname(filePath), spec).replace(/\.js$/, ".ts");
				imports.add(relative(SRC_DIR, resolved).replaceAll("\\", "/"));
			}
		}
		for (const child of Object.values(node)) visit(child);
	}
	visit(program);
	return [...imports];
}

interface ArchitectureRule {
	id: string;
	description: string;
	from: (relPath: string) => boolean;
	forbidTarget?: (targetRelPath: string) => boolean;
	allowOnlyTarget?: (targetRelPath: string) => boolean;
	allowedExceptions?: ReadonlySet<string>;
}

const DOMAIN_LAYER_RE = /^(?:memory|agent|channels|scheduler|checkins|office|terminal|workspace|presets|content-source|mcp|skill-generator)\//;
const SERVER_LAYER_RE = /^server\/|^server(?:-app)?\.ts$/;

const BACKEND_ARCHITECTURE_POLICY: readonly ArchitectureRule[] = [
	{
		id: "storage-leaf",
		description: "keeps storage/ leaf-level with zero sibling or parent module dependencies",
		from: (rel) => rel.startsWith("storage/"),
		forbidTarget: (target) => !target.startsWith("storage/"),
	},
	{
		id: "telemetry-leaf",
		description: "keeps telemetry/ leaf-level (only logger.ts and sibling telemetry files allowed)",
		from: (rel) => rel.startsWith("telemetry/"),
		allowOnlyTarget: (target) => target.startsWith("telemetry/") || target === "logger.ts",
	},
	{
		id: "shared-foundation",
		description: "keeps shared/ restricted to shared/, storage/, telemetry/, and logger.ts",
		from: (rel) => rel.startsWith("shared/"),
		allowOnlyTarget: (target) =>
			target.startsWith("shared/")
			|| target.startsWith("storage/")
			|| target.startsWith("telemetry/")
			|| target === "logger.ts",
	},
	{
		id: "utils-foundation",
		description: "forbids utils/ from importing higher-level domain or server modules",
		from: (rel) => rel.startsWith("utils/"),
		forbidTarget: (target) => DOMAIN_LAYER_RE.test(target) || SERVER_LAYER_RE.test(target),
	},
	{
		id: "domain-never-imports-server",
		description: "forbids domain modules from importing server/, server-app.ts, or server.ts",
		from: (rel) => DOMAIN_LAYER_RE.test(rel),
		forbidTarget: (target) => SERVER_LAYER_RE.test(target),
	},
	{
		id: "config-never-imports-scheduler",
		description: "forbids config modules from importing scheduler/",
		from: (rel) => rel === "config.ts" || rel.startsWith("config-"),
		forbidTarget: (target) => target.startsWith("scheduler/"),
	},
	{
		id: "runtime-never-imports-office",
		description: "forbids runtime.ts from importing office/",
		from: (rel) => rel === "runtime.ts",
		forbidTarget: (target) => target.startsWith("office/"),
	},
	{
		id: "agent-scheduler-acyclic",
		description: "forbids agent/ from importing scheduler/",
		from: (rel) => rel.startsWith("agent/"),
		forbidTarget: (target) => target.startsWith("scheduler/"),
	},
	{
		id: "scheduler-checkins-acyclic",
		description: "forbids scheduler/ from importing checkins/",
		from: (rel) => rel.startsWith("scheduler/"),
		forbidTarget: (target) => target.startsWith("checkins/"),
	},
	{
		id: "content-source-presets-acyclic",
		description: "forbids content-source/ from importing presets/",
		from: (rel) => rel.startsWith("content-source/"),
		forbidTarget: (target) => target.startsWith("presets/"),
	},
];

describe("backend declarative architecture policy", () => {
	const files = collectTsFiles(SRC_DIR).map((file) => ({ file, imports: extractRelativeImports(file) }));

	it("captures literal dynamic imports, type imports and side effects without matching comments", () => {
		const source = [
			'// import "./ignored.js"',
			'import "./effect.js";',
			'export { run } from "./reexport.js";',
			'const mod = import("../server/app.js");',
			'type Settings = import("../config.js").InnoConfig;',
		].join("\n");
		expect(extractRelativeImports(join(SRC_DIR, "agent", "sample.ts"), source)).toEqual([
			"agent/effect.ts", "agent/reexport.ts", "server/app.ts", "config.ts",
		]);
	});

	function violationsFor(rule: ArchitectureRule): string[] {
		const violations: string[] = [];
		for (const { file, imports } of files) {
			const rel = relative(SRC_DIR, file).replaceAll("\\", "/");
			if (!rule.from(rel)) continue;
			for (const target of imports) {
				const edge = `${rel} -> ${target}`;
				if (rule.allowedExceptions?.has(edge)) continue;
				const violated = rule.allowOnlyTarget
					? !rule.allowOnlyTarget(target)
					: Boolean(rule.forbidTarget?.(target));
				if (violated) {
					violations.push(edge);
				}
			}
		}
		return violations;
	}

	it("defines unique policy rule ids", () => {
		const ids = BACKEND_ARCHITECTURE_POLICY.map((rule) => rule.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it.each(BACKEND_ARCHITECTURE_POLICY)("$id: $description", (rule) => {
		expect(violationsFor(rule)).toEqual([]);
	});
});
