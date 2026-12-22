import { describe, expect, it } from "vitest";
import {
	computeSkillContentHash,
	evaluateSkillUpdateStatus,
	normalizeSkillVersion,
} from "./skill-update.js";

describe("skill-update detection", () => {
	it("normalizes CRLF/LF consistently when hashing SKILL.md content", () => {
		expect(computeSkillContentHash("a\r\nb\r\n")).toBe(computeSkillContentHash("a\nb\n"));
		expect(normalizeSkillVersion("v1.2.0")).toBe("1.2.0");
		expect(normalizeSkillVersion(" 1.2.0 ")).toBe("1.2.0");
	});

	it("detects upstream version bump without flagging clean local copy as modified", () => {
		const v1Hash = computeSkillContentHash("---\nversion: 1.0.0\n---\nold");
		const v2Hash = computeSkillContentHash("---\nversion: 1.1.0\n---\nnew");
		const status = evaluateSkillUpdateStatus({
			remoteVersion: "1.1.0",
			remoteHash: v2Hash,
			localVersion: "1.0.0",
			localHash: v1Hash,
			sourceMeta: {
				remoteVersion: "1.0.0",
				remoteHash: v1Hash,
				installedHash: v1Hash,
			},
		});
		expect(status).toEqual({ hasUpdate: true, localModified: false });
	});

	it("detects upstream content change even when version did not change", () => {
		const v1Hash = computeSkillContentHash("---\nversion: 1.0.0\n---\nold");
		const v1EditedUpstream = computeSkillContentHash("---\nversion: 1.0.0\n---\nfixed typo");
		const status = evaluateSkillUpdateStatus({
			remoteVersion: "1.0.0",
			remoteHash: v1EditedUpstream,
			localVersion: "1.0.0",
			localHash: v1Hash,
			sourceMeta: {
				remoteVersion: "1.0.0",
				remoteHash: v1Hash,
				installedHash: v1Hash,
			},
		});
		expect(status).toEqual({ hasUpdate: true, localModified: false });
	});

	it("does not report false update when only the local copy was edited", () => {
		const upstreamHash = computeSkillContentHash("---\nversion: 1.0.0\n---\nupstream");
		const localEditedHash = computeSkillContentHash("---\nversion: 1.0.0\n---\nmy custom note");
		const status = evaluateSkillUpdateStatus({
			remoteVersion: "1.0.0",
			remoteHash: upstreamHash,
			localVersion: "1.0.0",
			localHash: localEditedHash,
			sourceMeta: {
				remoteVersion: "1.0.0",
				remoteHash: upstreamHash,
				installedHash: upstreamHash,
			},
		});
		expect(status).toEqual({ hasUpdate: false, localModified: true });
	});

	it("flags both hasUpdate and localModified when upstream updated AND local copy was edited", () => {
		const originalHash = computeSkillContentHash("---\nversion: 1.0.0\n---\nv1");
		const upstreamNewHash = computeSkillContentHash("---\nversion: 1.1.0\n---\nv2");
		const localEditedHash = computeSkillContentHash("---\nversion: 1.0.0\n---\nv1 custom");
		const status = evaluateSkillUpdateStatus({
			remoteVersion: "1.1.0",
			remoteHash: upstreamNewHash,
			localVersion: "1.0.0",
			localHash: localEditedHash,
			sourceMeta: {
				remoteVersion: "1.0.0",
				remoteHash: originalHash,
				installedHash: originalHash,
			},
		});
		expect(status).toEqual({ hasUpdate: true, localModified: true });
	});

	it("handles legacy installs without sourceMeta conservatively", () => {
		const localHash = computeSkillContentHash("---\nversion: 1.0.0\n---\nold");
		const remoteHash = computeSkillContentHash("---\nversion: 1.1.0\n---\nnew");
		const status = evaluateSkillUpdateStatus({
			remoteVersion: "1.1.0",
			remoteHash,
			localVersion: "1.0.0",
			localHash,
			sourceMeta: null,
		});
		expect(status).toEqual({ hasUpdate: true, localModified: true });

		// Even when remoteHash is absent on legacy installs, a version mismatch
		// must conservatively flag localModified so the user confirms overwrite.
		const versionOnlyStatus = evaluateSkillUpdateStatus({
			remoteVersion: "1.1.0",
			localVersion: "1.0.0",
			localHash,
			sourceMeta: null,
		});
		expect(versionOnlyStatus).toEqual({ hasUpdate: true, localModified: true });
	});
});
