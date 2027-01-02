import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { findExistingAncestor, isWithin } from "../utils/path-safety.js";

export interface WorkspacePathCheck {
	allowed: boolean;
	resolvedPath?: string;
	/** Normalized POSIX path relative to the workspace root when `allowed` is true. */
	relativePath?: string;
	reason?: "invalid_path" | "outside_workspace" | "workspace_unavailable" | "git_metadata";
}

export interface DangerousWorkspacePathMatch {
	dangerous: boolean;
	reason?: string;
}

/**
 * Workspace-contained files whose modification can trigger host code execution,
 * hijack agent instructions, or alter credentials (aligned with minimax-code's
 * `fs-permission.ts` DANGEROUS_FILES). Lowercase, matched case-insensitively.
 */
const DANGEROUS_WORKSPACE_FILES: ReadonlySet<string> = new Set([
	".mcp.json",
	".gitconfig",
	".gitmodules",
	".bashrc",
	".bash_profile",
	".zshrc",
	".zprofile",
	".profile",
	".ripgreprc",
	".env",
	".netrc",
	".pypirc",
	".git-credentials",
	".pgpass",
	".dockercfg",
	"agent.md",
	"agents.md",
	"claude.md",
]);

/**
 * Workspace-contained directories where agent writes must require explicit user
 * approval (e.g. git hooks/config, IDE tasks, PI/MCP config, private skills).
 */
const DANGEROUS_WORKSPACE_DIRECTORIES: ReadonlySet<string> = new Set([
	".git",
	".pi",
	".vscode",
	".idea",
	".skills",
	".ssh",
	".aws",
	".azure",
	".gcloud",
	".kube",
	".gnupg",
]);

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
// Reject standard and mixed-slash Windows UNC prefixes (`\\`, `//`, `/\`, `\/`).
const UNC_PATH_RE = /^[/\\]{2}/;
const GIT_METADATA_NAMES = new Set([".git", ".gitmodules", ".gitattributes"]);

/** Strip Windows NTFS trailing dots/spaces so `.mcp.json.` or `.git.` cannot bypass checks. */
function normalizeSegmentName(segment: string): string {
	const lower = segment.toLowerCase();
	if (lower === "." || lower === "..") return lower;
	return lower.replace(/[. ]+$/, "");
}

/**
 * Git executes repository-controlled commands through config, hooks, external
 * diff drivers and related metadata. Check both lexical and canonical paths:
 * the former catches a `.git` symlink, the latter catches an alias into `.git`.
 * Case folding and trailing dot/space stripping also protect macOS/Windows.
 */
function isGitMetadataPath(root: string, target: string): boolean {
	const rel = relative(root, target);
	if (!rel || rel === ".." || rel.startsWith(`..${sep}`)) return false;
	return rel.split(sep).some((segment) => GIT_METADATA_NAMES.has(normalizeSegmentName(segment)));
}

/** Match the normalization performed by PI's built-in file tools. */
function normalizeToolPath(input: string): string {
	let normalized = input.replace(UNICODE_SPACES, " ");
	if (normalized.startsWith("@")) normalized = normalized.slice(1);
	if (normalized === "~") return homedir();
	if (normalized.startsWith("~/") || (process.platform === "win32" && normalized.startsWith("~\\"))) {
		return join(homedir(), normalized.slice(2));
	}
	if (/^file:\/\//.test(normalized)) return fileURLToPath(normalized);
	return normalized;
}

/**
 * Classify whether a workspace-relative path targets a sensitive file or
 * directory (`.mcp.json`, `.pi/**`, `.git/**`, `.vscode/**`, `.skills/**`,
 * `agent.md`, etc.) that should require explicit user approval before writing.
 */
export function classifyDangerousWorkspacePath(relativePath: string): DangerousWorkspacePathMatch {
	const normalized = relativePath.replaceAll("\\", "/").replace(/^\/+/, "");
	if (!normalized) return { dangerous: false };
	const segments = normalized.split("/").filter(Boolean);
	if (segments.length === 0) return { dangerous: false };

	for (const seg of segments) {
		const lower = normalizeSegmentName(seg);
		if (DANGEROUS_WORKSPACE_DIRECTORIES.has(lower)) {
			return { dangerous: true, reason: `sensitive directory "${seg}"` };
		}
	}

	const fileName = normalizeSegmentName(segments[segments.length - 1]!);
	if (DANGEROUS_WORKSPACE_FILES.has(fileName) || fileName.startsWith(".env.")) {
		return { dangerous: true, reason: `sensitive file "${segments[segments.length - 1]}"` };
	}

	return { dangerous: false };
}

/**
 * Check where a write/edit path will land after resolving existing symlinks.
 * Non-existent suffixes are projected from the closest existing ancestor.
 * Rejects NUL bytes and UNC/network paths fail-closed.
 */
export function checkWorkspaceMutationPath(workspaceDir: string, requestedPath: string): WorkspacePathCheck {
	if (!requestedPath.trim() || requestedPath.includes("\0") || UNC_PATH_RE.test(requestedPath.trim())) {
		return { allowed: false, reason: "invalid_path" };
	}

	try {
		const normalizedInput = normalizeToolPath(requestedPath);
		if (normalizedInput.includes("\0") || UNC_PATH_RE.test(normalizedInput)) {
			return { allowed: false, reason: "invalid_path" };
		}
		const workspaceRoot = realpathSync(workspaceDir);
		const resolvedPath = resolve(workspaceDir, normalizedInput);
		const existingAncestor = findExistingAncestor(resolvedPath);
		if (!existingAncestor) {
			return { allowed: false, resolvedPath, reason: "invalid_path" };
		}

		const canonicalAncestor = realpathSync(existingAncestor);
		const unresolvedSuffix = relative(existingAncestor, resolvedPath);
		const canonicalTarget = resolve(canonicalAncestor, unresolvedSuffix);
		if (!isWithin(workspaceRoot, canonicalTarget)) {
			return { allowed: false, resolvedPath, reason: "outside_workspace" };
		}
		if (isGitMetadataPath(resolve(workspaceDir), resolvedPath) || isGitMetadataPath(workspaceRoot, canonicalTarget)) {
			return { allowed: false, resolvedPath, reason: "git_metadata" };
		}

		const relativePath = relative(workspaceRoot, canonicalTarget).replaceAll("\\", "/");
		return { allowed: true, resolvedPath, relativePath };
	} catch {
		return {
			allowed: false,
			reason: existsSync(workspaceDir) ? "invalid_path" : "workspace_unavailable",
		};
	}
}
