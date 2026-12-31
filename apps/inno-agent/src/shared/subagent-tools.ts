/**
 * Single source of truth for `pi-subagents@0.91.0` tool classification.
 *
 * `pi-subagents` 0.91 splits the legacy single `subagent` tool into nine
 * always-declared tools plus rarely-used deferred tools under namespace
 * `subagents`. Guards share these sets so new dispatch/mutation tools can
 * never bypass read-only linked-workspace checks or fail-closed fallbacks.
 */

/** Read-only inspection tools permitted even under linked read-only workspaces. */
export const SUBAGENT_READONLY_TOOLS: ReadonlySet<string> = new Set([
	"subagent_agents",
	"subagent_status",
]);

/** Primary delegation / control tools that start, mutate, or steer runs. */
const SUBAGENT_PRIMARY_GUARDED_TOOLS: ReadonlySet<string> = new Set([
	"subagent",
	"subagent_workflow",
	"subagent_resume",
	"subagent_steer",
	"subagent_stop",
	"subagent_wait",
	"subagent_reply",
]);

/** Rarely-used deferred tools (namespace `subagents`) that mutate state or spawn work. */
const SUBAGENT_DEFERRED_GUARDED_TOOLS: ReadonlySet<string> = new Set([
	"subagent_schedule",
	"subagent_mission",
	"subagent_lane",
	"subagent_worktree",
	"subagent_agent_edit",
	"subagent_refine",
	"subagent_watchdog",
	"subagent_inspector",
	"subagent_project",
	"subagent_spawn_budget",
	"subagent_child_command",
	"subagent_dismiss",
]);

/** All dispatch/mutation subagent tools blocked by linked read-only guards and fail-closed fallback. */
export const SUBAGENT_GUARDED_TOOLS: ReadonlySet<string> = new Set([
	...SUBAGENT_PRIMARY_GUARDED_TOOLS,
	...SUBAGENT_DEFERRED_GUARDED_TOOLS,
]);

/** True when `toolName` is any known `pi-subagents` dispatch/control tool requiring guard checks. */
export function isGuardedSubagentTool(toolName: string): boolean {
	return SUBAGENT_GUARDED_TOOLS.has(toolName);
}
