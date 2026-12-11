import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { findExistingAncestor, isWithin } from "../utils/path-safety.js";

export interface WorkspacePathCheck {
	allowed: boolean;
	resolvedPath?: string;
	reason?: "invalid_path" | "outside_workspace" | "workspace_unavailable" | "git_metadata";
}

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
const GIT_METADATA_NAMES = new Set([".git", ".gitmodules", ".gitattributes"]);

/**
 * Git executes repository-controlled commands through config, hooks, external
 * diff drivers and related metadata. Check both lexical and canonical paths:
 * the former catches a `.git` symlink, the latter catches an alias into `.git`.
 * Case folding also protects case-insensitive filesystems (macOS/Windows).
 */
function isGitMetadataPath(root: string, target: string): boolean {
	const rel = relative(root, target);
	if (!rel || rel === ".." || rel.startsWith(`..${sep}`)) return false;
	return rel.split(sep).some((segment) => GIT_METADATA_NAMES.has(segment.toLowerCase()));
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
 * Check where a write/edit path will land after resolving existing symlinks.
 * Non-existent suffixes are projected from the closest existing ancestor.
 */
export function checkWorkspaceMutationPath(workspaceDir: string, requestedPath: string): WorkspacePathCheck {
	if (!requestedPath.trim()) return { allowed: false, reason: "invalid_path" };

	try {
		const workspaceRoot = realpathSync(workspaceDir);
		const resolvedPath = resolve(workspaceDir, normalizeToolPath(requestedPath));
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

		return { allowed: true, resolvedPath };
	} catch {
		return {
			allowed: false,
			reason: existsSync(workspaceDir) ? "invalid_path" : "workspace_unavailable",
		};
	}
}
