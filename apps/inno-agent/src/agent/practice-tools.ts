import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { resolveContainedPathAsync } from "../utils/path-safety.js";
import type { WorkspaceRegistry } from "../workspace/workspace-registry.js";

export interface PracticeToolDeps {
	registry?: WorkspaceRegistry;
	getCurrentSessionId?: () => string;
	/** Direct active workspace resolver (used in worker-pool mode via TurnWorkspaceSnapshot). */
	resolveActiveWorkspace?: () => { workspaceId: string; workspaceRoot: string } | null;
}

const FileSchema = Type.Object({
	path: Type.String({ description: "Relative path inside the workspace, e.g. 'main.py' or 'data/sample.csv'." }),
	content: Type.String({ description: "Full UTF-8 file content." }),
});

const CreatePracticeLabSchema = Type.Object({
	title: Type.Optional(Type.String({ description: "Human-readable lab title." })),
	files: Type.Array(FileSchema, {
		description: "Files to write. Paths must stay inside the current workspace.",
		minItems: 1,
	}),
	mainFile: Type.Optional(Type.String({ description: "Which file the user should look at first." })),
	suggestedCommand: Type.Optional(Type.String({ description: "Shell command the user can click Run to execute, e.g. 'python main.py'." })),
});

export function createPracticeTools(deps: PracticeToolDeps): ToolDefinition[] {
	const createPracticeLab = defineTool({
		name: "create_practice_lab",
		label: "Create Practice Lab",
		description:
			"在当前会话绑定的工作区里创建一组学习实践文件(代码、数据、说明)。返回的结构化结果包含 mainFile 与 suggestedCommand,前端会自动打开 mainFile 并显示 Run 按钮。用户点 Run 才会真正运行,不要自己跑 bash。",
		parameters: CreatePracticeLabSchema,
		async execute(_toolCallId, params) {
			const typed = params as {
				title?: string;
				files: Array<{ path: string; content: string }>;
				mainFile?: string;
				suggestedCommand?: string;
			};
			const resolved = deps.resolveActiveWorkspace?.();
			let workspaceId: string;
			let workspaceRoot: string | null;
			if (resolved) {
				workspaceId = resolved.workspaceId;
				workspaceRoot = resolved.workspaceRoot;
			} else if (deps.registry && deps.getCurrentSessionId) {
				const sessionId = deps.getCurrentSessionId();
				workspaceId = deps.registry.getSessionWorkspaceId(sessionId);
				workspaceRoot = deps.registry.resolveWorkspaceDir(workspaceId);
			} else {
				workspaceId = "unknown";
				workspaceRoot = null;
			}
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

			for (const file of typed.files) {
				const rel = file.path.trim().replace(/^\/+/, "");
				const abs = rel && rel !== "." ? await resolveContainedPathAsync(workspaceRoot, rel) : null;
				if (!abs || abs === resolve(workspaceRoot)) {
					errors.push(`Path escapes workspace: ${file.path}`);
					continue;
				}
				try {
					await mkdir(dirname(abs), { recursive: true });
					// Re-verify after parent creation in case an intermediate symlink was raced.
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

			const mainFile = typed.mainFile && written.some((f) => f.path === typed.mainFile)
				? typed.mainFile
				: (written[0]?.path ?? undefined);

			const lines: string[] = [];
			if (typed.title) lines.push(`Lab: ${typed.title}`);
			lines.push(`Workspace: ${workspaceId}`);
			lines.push(`Files written (${written.length}):`);
			for (const f of written) lines.push(`  - ${f.path}`);
			if (mainFile) lines.push(`Main file: ${mainFile}`);
			if (typed.suggestedCommand) lines.push(`Suggested command: ${typed.suggestedCommand}`);
			if (errors.length > 0) lines.push(`Errors: ${errors.join("; ")}`);

			return {
				content: [{ type: "text" as const, text: lines.join("\n") }],
				details: {
					ok: (errors.length === 0) as boolean,
					error: (errors.length > 0 ? errors.join("; ") : undefined) as string | undefined,
					title: typed.title,
					workspaceId,
					workspaceRoot,
					files: written,
					mainFile,
					suggestedCommand: typed.suggestedCommand,
				},
			};
		},
	});

	return [createPracticeLab];
}
