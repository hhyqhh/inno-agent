import { createHash } from "node:crypto";

/** Hidden metadata written inside an installed skill directory when imported from the remote library. */
export const SKILL_SOURCE_META_FILE = ".inno-source.json";

export interface SkillSourceMeta {
	source: "library";
	skillName: string;
	remoteVersion?: string;
	/** SHA-256 of the normalized remote SKILL.md at install time. */
	remoteHash: string;
	/** SHA-256 of the normalized local SKILL.md written to disk at install time. */
	installedHash: string;
	installedAt: string;
}

/** Normalize line endings and hash SKILL.md content for cross-platform update detection. */
export function computeSkillContentHash(content: string): string {
	const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
	return createHash("sha256").update(normalized, "utf-8").digest("hex");
}

/** Normalize version strings like `v1.2.0` and `1.2.0` for comparison. */
export function normalizeSkillVersion(version?: string): string {
	if (!version) return "";
	return version.trim().replace(/^v/i, "");
}

/**
 * Evaluate whether an installed skill has an upstream update and whether its
 * local SKILL.md was edited after installation.
 *
 * Rules:
 * - Version-first: if both remote and local versions exist and differ, `hasUpdate` is true
 *   (unless `sourceMeta.remoteVersion` already matches `remoteVersion`, meaning only the local copy changed).
 * - Content-hash fallback: if `remoteHash` is available:
 *   - With `sourceMeta`: upstream changed iff `remoteHash !== sourceMeta.remoteHash`.
 *   - Without `sourceMeta` (legacy install): if `remoteHash !== localHash`, treat as `hasUpdate`
 *     and mark `localModified: true` so the user gets a confirmation prompt before overwriting.
 */
export function evaluateSkillUpdateStatus(input: {
	remoteVersion?: string;
	remoteHash?: string;
	localVersion?: string;
	localHash?: string;
	sourceMeta?: Partial<SkillSourceMeta> | null;
}): { hasUpdate: boolean; localModified: boolean } {
	const remoteVer = normalizeSkillVersion(input.remoteVersion);
	const localVer = normalizeSkillVersion(input.localVersion);
	const sourceRemoteVer = normalizeSkillVersion(input.sourceMeta?.remoteVersion);
	const sourceRemoteHash = typeof input.sourceMeta?.remoteHash === "string" ? input.sourceMeta.remoteHash : "";
	const sourceInstalledHash = typeof input.sourceMeta?.installedHash === "string" ? input.sourceMeta.installedHash : "";

	const hasSourceMeta = Boolean(sourceRemoteHash || sourceInstalledHash || sourceRemoteVer);

	let hasUpdate = false;
	if (hasSourceMeta) {
		if (remoteVer && sourceRemoteVer && remoteVer !== sourceRemoteVer) {
			hasUpdate = true;
		} else if (input.remoteHash && sourceRemoteHash && input.remoteHash !== sourceRemoteHash) {
			hasUpdate = true;
		} else if (remoteVer && !sourceRemoteVer && localVer && remoteVer !== localVer) {
			hasUpdate = true;
		}
	} else {
		if (remoteVer && localVer && remoteVer !== localVer) {
			hasUpdate = true;
		} else if (input.remoteHash && input.localHash && input.remoteHash !== input.localHash) {
			hasUpdate = true;
		}
	}

	// For legacy installs without .inno-source.json, conservatively mark
	// localModified whenever an update is detected (even if remoteHash is absent)
	// so the UI prompts before overwriting a potentially customized skill.
	const localModified = hasSourceMeta
		? Boolean(sourceInstalledHash && input.localHash && input.localHash !== sourceInstalledHash)
		: hasUpdate;

	return { hasUpdate, localModified };
}
