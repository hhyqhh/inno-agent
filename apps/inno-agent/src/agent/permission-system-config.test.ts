import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	buildPermissionPolicy,
	assertManagedPermissionModeAsync,
	ensurePermissionSystemConfigAsync,
	GIT_METADATA_PATTERNS,
	PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH,
	writePermissionPolicyConfigAsync,
} from "./permission-system-config.js";

describe("permission-system-config", () => {
	let configDir: string;

	beforeEach(() => {
		configDir = mkdtempSync(join(tmpdir(), "inno-perm-cfg-"));
	});

	afterEach(() => {
		rmSync(configDir, { recursive: true, force: true });
	});

	it("repairs interrupted managed mode changes on boot without replacing custom policies", async () => {
		const path = join(configDir, PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH);
		await ensurePermissionSystemConfigAsync(configDir, "auto");
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(buildPermissionPolicy("auto"));
		await expect(assertManagedPermissionModeAsync(configDir, "default")).rejects.toThrow(/differ/);
		await ensurePermissionSystemConfigAsync(configDir, "default");
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(buildPermissionPolicy("default"));
		const custom = { ...buildPermissionPolicy("default"), debugLog: true };
		writeFileSync(path, JSON.stringify(custom));
		await ensurePermissionSystemConfigAsync(configDir, "auto");
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(custom);
	});

	describe("buildPermissionPolicy", () => {
		it("never emits the retired yoloMode key in any mode", () => {
			for (const mode of ["default", "auto", "yolo"] as const) {
				const policy = buildPermissionPolicy(mode) as Record<string, unknown>;
				expect("yoloMode" in policy).toBe(false);
			}
		});

		it("default mode asks on unlisted bash and computer-use actions and keeps the deny floor", () => {
			const policy = buildPermissionPolicy("default");
			expect(policy.permission.bash["*"]).toBe("ask");
			expect(policy.permission.act_ui).toBe("ask");
			expect(policy.permission.launch_browser).toBe("ask");
			expect(policy.permission.navigate_browser).toBe("ask");
			expect(policy.permission.evaluate_browser).toBe("ask");
			expect(policy.permission.bash["sudo *"]).toBe("deny");
			expect(policy.permission.path["~/.ssh/*"]).toBe("deny");
			expect(policy.permission.path["**/web-search.json"]).toMatchObject({ action: "deny" });
			expect(policy.permission.path["**/pi-literature-review/config.json"]).toMatchObject({ action: "deny" });
			expect(policy.permission.path["**/models.json"]).toMatchObject({ action: "deny" });
		});

		it("does not auto-allow Git commands that can execute repository-controlled commands", () => {
			for (const mode of ["default", "auto", "yolo"] as const) {
				const policy = buildPermissionPolicy(mode);
				const gitRules = Object.entries(policy.permission.bash).filter(([pattern]) => /^git(?:\s|$)/.test(pattern));
				expect(gitRules).toEqual([]);
			}
		});

		it("hard-denies writes to Git metadata in every mode", () => {
			for (const mode of ["default", "auto", "yolo"] as const) {
				const policy = buildPermissionPolicy(mode);
				for (const pattern of GIT_METADATA_PATTERNS) {
					expect(policy.permission.path_write[pattern]).toMatchObject({ action: "deny" });
				}
			}
		});

		it("auto mode auto-approves bash while keeping computer-use asks and the deny floor", () => {
			const policy = buildPermissionPolicy("auto");
			expect(policy.permission.bash["*"]).toBe("allow");
			expect(policy.permission.act_ui).toBe("ask");
			expect(policy.permission.launch_browser).toBe("ask");
			expect(policy.permission.bash["sudo *"]).toBe("deny");
			expect(policy.permission.path["~/.ssh/*"]).toBe("deny");
			expect(policy.permission.path["*.pem"]).toBe("deny");
		});

		it("yolo mode auto-approves bash and computer-use surfaces without touching deny rules", () => {
			const policy = buildPermissionPolicy("yolo");
			expect(policy.permission.bash["*"]).toBe("allow");
			expect(policy.permission.act_ui).toBe("allow");
			expect(policy.permission.launch_browser).toBe("allow");
			expect(policy.permission.navigate_browser).toBe("allow");
			expect(policy.permission.evaluate_browser).toBe("allow");
			expect(policy.permission.bash["rm -rf ~/*"]).toMatchObject({ action: "deny" });
			expect(policy.permission.path["*.key"]).toBe("deny");
		});

		it("never mutates the shared default template", () => {
			buildPermissionPolicy("auto");
			buildPermissionPolicy("yolo");
			const fresh = buildPermissionPolicy("default");
			expect(fresh.permission.bash["*"]).toBe("ask");
			expect(fresh.permission.act_ui).toBe("ask");
		});
	});

	describe("ensurePermissionSystemConfigAsync", () => {
		it("writes the default policy when the file is absent", async () => {
			await ensurePermissionSystemConfigAsync(configDir);
			const written = JSON.parse(readFileSync(join(configDir, PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH), "utf-8"));
			expect("yoloMode" in written).toBe(false);
			expect(written.permission.bash["*"]).toBe("ask");
		});

		it("migrates legacy Git auto-allows and adds metadata denies without dropping custom rules", async () => {
			await writePermissionPolicyConfigAsync(configDir, "default");
			const configPath = join(configDir, PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH);
			const legacy = JSON.parse(readFileSync(configPath, "utf-8"));
			legacy.permission.bash["git status"] = "allow";
			legacy.permission.bash["git diff *"] = "allow";
			legacy.permission.bash["git *"] = { action: "allow" };
			legacy.permission.bash["git log *"] = "ask";
			legacy.permission.bash["npm *"] = "allow";
			legacy.permission.path["custom.txt"] = "deny";
			legacy.debugLog = true;
			delete legacy.permission.path_write;
			writeFileSync(configPath, JSON.stringify(legacy), "utf-8");

			await ensurePermissionSystemConfigAsync(configDir);

			const migrated = JSON.parse(readFileSync(configPath, "utf-8"));
			expect(migrated.permission.bash["git status"]).toBeUndefined();
			expect(migrated.permission.bash["git diff *"]).toBeUndefined();
			expect(migrated.permission.bash["git *"]).toBeUndefined();
			expect(migrated.permission.bash["git log *"]).toBe("ask");
			expect(migrated.permission.bash["npm *"]).toBe("allow");
			expect(migrated.permission.path["custom.txt"]).toBe("deny");
			expect(migrated.permission.path["**/web-search.json"]).toMatchObject({ action: "deny" });
			expect(migrated.permission.path["**/pi-literature-review/config.json"]).toMatchObject({ action: "deny" });
			expect(migrated.permission.path["**/models.json"]).toMatchObject({ action: "deny" });
			expect(migrated.debugLog).toBe(true);
			for (const pattern of GIT_METADATA_PATTERNS) {
				expect(migrated.permission.path_write[pattern]).toMatchObject({ action: "deny" });
			}
		});

		it("runs the Git hardening migration only once so later deliberate edits survive", async () => {
			await writePermissionPolicyConfigAsync(configDir, "default");
			const configPath = join(configDir, PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH);
			await ensurePermissionSystemConfigAsync(configDir);
			const edited = JSON.parse(readFileSync(configPath, "utf-8"));
			edited.permission.bash["git status"] = "allow";
			writeFileSync(configPath, JSON.stringify(edited), "utf-8");
			await ensurePermissionSystemConfigAsync(configDir);
			expect(JSON.parse(readFileSync(configPath, "utf-8")).permission.bash["git status"]).toBe("allow");
		});

		it("leaves an unparseable existing file untouched", async () => {
			await writePermissionPolicyConfigAsync(configDir, "default");
			const configPath = join(configDir, PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH);
			writeFileSync(configPath, "{ // hand-edited\n", "utf-8");
			await ensurePermissionSystemConfigAsync(configDir);
			expect(readFileSync(configPath, "utf-8")).toBe("{ // hand-edited\n");
		});

		it("never overwrites an existing file when no security migration is needed", async () => {
			const configPath = join(configDir, PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH);
			await writePermissionPolicyConfigAsync(configDir, "yolo");
			const before = readFileSync(configPath, "utf-8");
			await ensurePermissionSystemConfigAsync(configDir);
			expect(readFileSync(configPath, "utf-8")).toBe(before);
		});
	});

	describe("writePermissionPolicyConfigAsync", () => {
		it("overwrites the file with the policy for the requested mode", async () => {
			await writePermissionPolicyConfigAsync(configDir, "default");
			await writePermissionPolicyConfigAsync(configDir, "yolo");
			const written = JSON.parse(readFileSync(join(configDir, PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH), "utf-8"));
			expect("yoloMode" in written).toBe(false);
			expect(written.permission.bash["*"]).toBe("allow");
			expect(written.permission.act_ui).toBe("allow");
		});

		it("clobbers hand edits on an explicit mode switch", async () => {
			await writePermissionPolicyConfigAsync(configDir, "default");
			const configPath = join(configDir, PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH);
			const edited = JSON.parse(readFileSync(configPath, "utf-8"));
			edited.permission.bash["npm *"] = "allow";
			writeFileSync(configPath, JSON.stringify(edited), "utf-8");
			await writePermissionPolicyConfigAsync(configDir, "auto");
			const written = JSON.parse(readFileSync(configPath, "utf-8"));
			expect(written.permission.bash["npm *"]).toBeUndefined();
			expect(written.permission.bash["*"]).toBe("allow");
		});

		it("supports non-blocking atomic writes via writePermissionPolicyConfigAsync", async () => {
			await writePermissionPolicyConfigAsync(configDir, "yolo");
			const written = JSON.parse(readFileSync(join(configDir, PERMISSION_SYSTEM_CONFIG_RELATIVE_PATH), "utf-8"));
			expect(written.permission.bash["*"]).toBe("allow");
			expect(written.permission.act_ui).toBe("allow");
		});
	});
});
