import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { arr, opt, str } from "@earendil-works/pi-schema";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { defineInnoTool, toolObj } from "../shared/define-inno-tool.js";
import { resolveContainedPathAsync } from "../utils/path-safety.js";
import type { WorkspaceRegistry } from "../workspace/workspace-registry.js";
import { checkWorkspaceMutationPath, classifyDangerousWorkspacePath } from "./workspace-path-guard.js";

export interface PracticeToolDeps {
	registry?: WorkspaceRegistry;
	getCurrentSessionId?: () => string;
	/** Direct active workspace resolver (used in worker-pool mode via TurnWorkspaceSnapshot). */
	resolveActiveWorkspace?: () => { workspaceId: string; workspaceRoot: string } | null;
	/**
	 * Set true only when an upstream `tool_call` guard (`workspace-guard.ts`)
	 * has already routed dangerous workspace paths through user approval.
	 * Git metadata remains hard-blocked unconditionally.
	 */
	dangerousPathsGuarded?: boolean;
}

const FileSchema = toolObj({
	path: str({ description: "Relative path inside the workspace, e.g. 'main.py' or 'data/sample.csv'." }),
	content: str({ description: "Full UTF-8 file content." }),
});

const CreatePracticeLabSchema = toolObj({
	title: opt(str({ description: "Human-readable lab title." })),
	files: arr(FileSchema, {
		description: "Files to write. Paths must stay inside the current workspace.",
		minItems: 1,
	}),
	mainFile: opt(str({ description: "Which file the user should look at first." })),
	suggestedCommand: opt(str({ description: "Shell command the user can click Run to execute, e.g. 'python main.py'." })),
});

export interface CreatePracticeLabParams {
	title?: string;
	files: Array<{ path: string; content: string }>;
	mainFile?: string;
	suggestedCommand?: string;
}

export interface CreatePracticeLabDeps {
	workspaceId: string;
	workspaceRoot: string | null;
	/** True when an upstream approval guard already vetted sensitive paths. */
	allowDangerousPaths?: boolean;
}

/** Pure async domain kernel for `create_practice_lab`, decoupled from workspace registry closures. */
export async function executeCreatePracticeLab(
	params: CreatePracticeLabParams,
	deps: CreatePracticeLabDeps,
) {
	const { workspaceId, workspaceRoot } = deps;
	if (!workspaceRoot) {
		return {
			content: [{ type: "text" as const, text: `Workspace not found: ${workspaceId}` }],
			details: {
				ok: false as boolean,
				error: "workspace_not_found" as string | undefined,
				workspaceId,
				workspaceRoot: "" as string,
				files: [] as Array<{ path: string }>,
				mainFile: undefined as string | undefined,
				suggestedCommand: undefined as string | undefined,
				title: undefined as string | undefined,
			},
		};
	}

	const written: Array<{ path: string }> = [];
	const errors: string[] = [];

	for (const file of params.files) {
		const rel = file.path.trim().replace(/^\/+/, "");
		const mutationCheck = checkWorkspaceMutationPath(workspaceRoot, rel);
		if (!mutationCheck.allowed) {
			errors.push(
				mutationCheck.reason === "git_metadata"
					? `Blocked Git metadata write: ${file.path}`
					: `Path escapes workspace: ${file.path}`,
			);
			continue;
		}
		if (!deps.allowDangerousPaths) {
			const danger = classifyDangerousWorkspacePath(mutationCheck.relativePath ?? rel);
			if (danger.dangerous) {
				errors.push(`Blocked sensitive workspace path (${danger.reason ?? "sensitive"}): ${file.path}`);
				continue;
			}
		}
		const abs = rel && rel !== "." ? await resolveContainedPathAsync(workspaceRoot, rel) : null;
		if (!abs || abs === resolve(workspaceRoot)) {
			errors.push(`Path escapes workspace: ${file.path}`);
			continue;
		}
		try {
			await mkdir(dirname(abs), { recursive: true });
			const verified = await resolveContainedPathAsync(workspaceRoot, rel);
			if (!verified) {
				errors.push(`Path escapes workspace: ${file.path}`);
				continue;
			}
			await writeFile(verified, file.content, "utf-8");
			written.push({ path: rel });
		} catch (err) {
			errors.push(`Failed to write ${file.path}: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	const mainFile = params.mainFile && written.some((f) => f.path === params.mainFile)
		? params.mainFile
		: (written[0]?.path ?? undefined);

	const lines: string[] = [];
	if (params.title) lines.push(`Lab: ${params.title}`);
	lines.push(`Workspace: ${workspaceId}`);
	lines.push(`Files written (${written.length}):`);
	for (const f of written) lines.push(`  - ${f.path}`);
	if (mainFile) lines.push(`Main file: ${mainFile}`);
	if (params.suggestedCommand) lines.push(`Suggested command: ${params.suggestedCommand}`);
	if (errors.length > 0) lines.push(`Errors: ${errors.join("; ")}`);

	return {
		content: [{ type: "text" as const, text: lines.join("\n") }],
		details: {
			ok: (errors.length === 0) as boolean,
			error: (errors.length > 0 ? errors.join("; ") : undefined) as string | undefined,
			title: params.title,
			workspaceId,
			workspaceRoot,
			files: written,
			mainFile,
			suggestedCommand: params.suggestedCommand,
		},
	};
}

export function createPracticeTools(deps: PracticeToolDeps): ToolDefinition[] {
	const createPracticeLab = defineInnoTool({
		name: "create_practice_lab",
		label: "Create Practice Lab",
		exposure: "deferred",
		namespace: { name: "practice", description: "Create interactive practice lab files and code exercises in the workspace" },
		annotations: { readOnly: false, idempotent: true, destructive: true },
		description:
			"在当前会话绑定的工作区里创建一组学习实践文件(代码、数据、说明)。返回的结构化结果包含 mainFile 与 suggestedCommand,前端会自动打开 mainFile 并显示 Run 按钮。用户点 Run 才会真正运行,不要自己跑 bash。",
		parameters: CreatePracticeLabSchema,
		async execute(_toolCallId, params) {
			const resolved = deps.resolveActiveWorkspace?.();
			let workspaceId: string;
			let workspaceRoot: string | null;
			if (resolved) {
				workspaceId = resolved.workspaceId;
				workspaceRoot = resolved.workspaceRoot;
			} else if (deps.registry && deps.getCurrentSessionId) {
				const sessionId = deps.getCurrentSessionId();
				workspaceId = await deps.registry.getSessionWorkspaceIdAsync(sessionId);
				workspaceRoot = await deps.registry.resolveWorkspaceDirByIdAsync(workspaceId);
			} else {
				workspaceId = "unknown";
				workspaceRoot = null;
			}
			return executeCreatePracticeLab(params, {
				workspaceId,
				workspaceRoot,
				allowDangerousPaths: deps.dangerousPathsGuarded,
			});
		},
	});

	return [createPracticeLab];
}
