import { syncManagedAgentSettingsAsync } from "../agent/managed-agent-settings.js";
import { ensurePermissionSystemConfigAsync } from "../agent/permission-system-config.js";
import type { InnoConfig } from "../config.js";
import type { RuntimePaths } from "../runtime.js";

/** Only Master prepares plugin files. Workers see the new snapshot after preparation. */
export async function prepareMasterSettings(paths: RuntimePaths, next: InnoConfig, previous?: InnoConfig): Promise<void> {
	const policy = next.plugins?.permissionSystem;
	const prior = previous?.plugins?.permissionSystem;
	if (policy?.enabled !== false && (!previous || prior?.enabled === false || policy?.mode !== prior?.mode)) {
		await ensurePermissionSystemConfigAsync(paths.configDir, policy?.mode ?? "default");
	}
	await syncManagedAgentSettingsAsync(next, paths, previous);
}
