/**
 * Pure projection helpers converting `pi-subagents@0.91.0` tool args/results
 * and live `asyncSnapshot` projections into bounded L1 card & L2 pill models.
 */
import { isActiveSubagent, isRealSubagentRunId, normalizeSubagentStatus, readCompletions, resolveRunStatus } from "./subagent-status.js";
export { isActiveSubagent, isRealSubagentRunId, normalizeSubagentStatus } from "./subagent-status.js";
import type { ChatMessage, ChatToolRecord } from "../types/chat.js";
import type {
	SubagentAsyncSnapshotRun,
	SubagentChildSummary,
	SubagentRunGroup,
	SubagentRunStatus,
	SubagentSessionOverview,
	SubagentTokens,
} from "../types/subagent.js";

const CARD_TOOL_NAMES = new Set(["subagent", "subagent_workflow", "subagent_resume"]);
const SUBAGENT_TOOL_PREFIX = "subagent";
const ASYNC_ID_TEXT_RE = /Async(?:\s+(?:parallel|chain|workflow|single))?:\s+(?:.+?\s+)?\[([0-9a-f-]{8,64})\]/i;
const ASYNC_HEADER_RE = /Async(?:\s+(?:parallel|chain|workflow|single))?:/i;
const LAUNCHER_NOISE_RE = /^(?:Run fan-out:|Detached non-interactive run:|Async(?:\s+(?:parallel|chain|workflow|single))?:|Mission:|Spawn budget:|Active async capacity:|Transcript target:|Transcript tail from|Artifacts:|Output:|Session:|Events:|Log:|Commands:|Run\s+[0-9a-f-]{8,}\s+is\b|No run matches\b|No active top-level async runs)/i;
export function isSubagentToolName(toolName: string | undefined): boolean {
	if (!toolName) return false;
	return toolName === SUBAGENT_TOOL_PREFIX || toolName.startsWith("subagent_");
}

export function isSubagentCardToolName(toolName: string | undefined): boolean {
	return Boolean(toolName && CARD_TOOL_NAMES.has(toolName));
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/** Scrub absolute user/temp paths before showing task or output previews in the UI. */
export function scrubClientHostPaths(value: string): string {
	return value
		.replace(/\/private\/var\/folders\/[^\s"')]+/g, "<tmp>")
		.replace(/\/var\/folders\/[^\s"')]+/g, "<tmp>")
		.replace(/\/Users\/[^/\s"')]+/g, "~")
		.replace(/\/home\/[^/\s"')]+/g, "~")
		.replace(/[A-Za-z]:\\Users\\[^\\\s"')]+/g, "~");
}

function clipText(value: unknown, maxLen: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const cleaned = scrubClientHostPaths(value.trim().replace(/\s+/g, " "));
	if (!cleaned) return undefined;
	return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

function cleanOutputPreview(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const meaningful = raw
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !LAUNCHER_NOISE_RE.test(line))
		.join(" ");
	if (!meaningful || LAUNCHER_NOISE_RE.test(meaningful)) return undefined;
	return clipText(meaningful, 240);
}

function extractAsyncIdFromText(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const match = raw.match(ASYNC_ID_TEXT_RE);
	return match?.[1];
}

function asFiniteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function normalizeTokens(raw: unknown): SubagentTokens | undefined {
	const rec = asRecord(raw);
	if (!rec) return undefined;
	const input = asFiniteNumber(rec.input) ?? 0;
	const output = asFiniteNumber(rec.output) ?? 0;
	const total = Math.max(input + output, asFiniteNumber(rec.total) ?? 0);
	const window = asFiniteNumber(rec.window);
	const windowPeak = asFiniteNumber(rec.windowPeak);
	return {
		input,
		output,
		total,
		...(window !== undefined ? { window } : {}),
		...(windowPeak !== undefined ? { windowPeak } : {}),
	};
}

function compactChildRow(raw: unknown, fallbackIndex: number, fallbackStatus: SubagentRunStatus): Record<string, unknown> | null {
	const rec = asRecord(raw);
	if (!rec) return null;
	const out: Record<string, unknown> = {
		index: asFiniteNumber(rec.index) ?? fallbackIndex,
	};
	for (const key of ["runId", "asyncId", "id", "childId", "workflowKey", "agent", "label", "phase", "model", "thinking", "currentTool"]) {
		if (typeof rec[key] === "string" && rec[key]) out[key] = clipText(rec[key], 120);
	}
	const statusRaw = rec.status ?? rec.state;
	if (typeof statusRaw === "string") out.status = statusRaw;
	else if (typeof rec.success === "boolean") out.status = rec.success ? "completed" : "failed";
	else out.status = fallbackStatus;
	const task = clipText(rec.task ?? rec.goal, 220);
	if (task) out.task = task;
	const progressText = clipText(rec.progressText ?? rec.currentAction, 160);
	if (progressText) out.progressText = progressText;
	const error = clipText(rec.error, 240);
	if (error) out.error = error;
	const output = cleanOutputPreview(rec.output ?? rec.outputPreview ?? rec.preview);
	if (output) out.outputPreview = output;
	for (const numKey of ["durationMs", "turns", "toolCount"]) {
		const n = asFiniteNumber(rec[numKey]);
		if (n !== undefined) out[numKey] = n;
	}
	const tokens = normalizeTokens(rec.tokens ?? rec.usage);
	if (tokens) out.tokens = tokens;
	return out;
}

/**
 * Bounded compactor for `pi-subagents` tool args/partialResult/result payloads
 * stored in `ChatToolRecord`. Keeps `asyncId` for exact snapshot deduplication
 * while stripping absolute paths and launcher boilerplate text.
 */
export function compactSubagentToolPayload(payload: unknown): unknown {
	const rec = asRecord(payload);
	if (!rec) return undefined;

	if (rec.details === undefined && rec.content === undefined) {
		const out: Record<string, unknown> = {};
		for (const key of ["agent", "label", "id", "childId", "mode", "name"]) {
			const v = clipText(rec[key], 120);
			if (v) out[key] = v;
		}
		const task = clipText(rec.task ?? rec.message, 240);
		if (task) out.task = task;
		if (typeof rec.async === "boolean") out.async = rec.async;
		if (Array.isArray(rec.tasks)) {
			out.tasks = rec.tasks.slice(0, 16).map((item, idx) => {
				const t = asRecord(item);
				return {
					index: idx,
					...(clipText(t?.agent, 80) ? { agent: clipText(t?.agent, 80) } : {}),
					...(clipText(t?.label, 120) ? { label: clipText(t?.label, 120) } : {}),
					...(clipText(t?.task, 200) ? { task: clipText(t?.task, 200) } : {}),
				};
			});
		}
		return Object.keys(out).length > 0 ? out : undefined;
	}

	const textBlocks = Array.isArray(rec.content)
		? rec.content
			.filter((b): b is { type: string; text: string } => Boolean(b && typeof b === "object" && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string"))
			.map((b) => b.text)
			.join("\n")
		: "";
	const parsedAsyncId = extractAsyncIdFromText(textBlocks);

	const details = asRecord(rec.details);
	const slimDetails: Record<string, unknown> = {};
	if (details) {
		const completions = readCompletions(details.completions);
		if (completions.length) slimDetails.completions = completions;
		const workflowResource = clipText(asRecord(asRecord(details.workflow)?.resource)?.name ?? details.workflowResource, 64);
		if (workflowResource) slimDetails.workflowResource = workflowResource;
		for (const key of ["runId", "asyncId", "id", "mode", "state", "status", "agent", "label", "model"]) {
			const v = clipText(details[key], 120);
			if (v) slimDetails[key] = v;
		}
		for (const numKey of ["durationMs", "turns", "toolCount"]) {
			const n = asFiniteNumber(details[numKey]);
			if (n !== undefined) slimDetails[numKey] = n;
		}
		const tokens = normalizeTokens(details.totalTokens ?? details.totalChildUsage ?? details.tokens);
		if (tokens) slimDetails.totalTokens = tokens;
		if (typeof details.async === "boolean") slimDetails.async = details.async;
		if (Array.isArray(details.results)) {
			slimDetails.results = details.results
				.slice(0, 24)
				.map((row, idx) => compactChildRow(row, idx, "completed"))
				.filter((row): row is Record<string, unknown> => row !== null);
		}
		if (Array.isArray(details.progress)) {
			slimDetails.progress = details.progress
				.slice(0, 24)
				.map((row, idx) => compactChildRow(row, idx, "running"))
				.filter((row): row is Record<string, unknown> => row !== null);
		}
		if (Array.isArray(details.steps)) {
			slimDetails.steps = details.steps
				.slice(0, 24)
				.map((row, idx) => compactChildRow(row, idx, "running"))
				.filter((row): row is Record<string, unknown> => row !== null);
		}
	}
	if (!slimDetails.asyncId && !slimDetails.runId && parsedAsyncId) {
		slimDetails.asyncId = parsedAsyncId;
	}

	const preview = cleanOutputPreview(textBlocks);
	return {
		...(preview ? { content: [{ type: "text", text: preview }] } : {}),
		...(Object.keys(slimDetails).length > 0 ? { details: slimDetails } : {}),
	};
}

function deriveGroupStatus(children: readonly SubagentChildSummary[], fallback: SubagentRunStatus): SubagentRunStatus {
	if (children.length === 0) return fallback;
	if (children.some((c) => c.status === "waiting")) return "waiting";
	if (children.some((c) => c.status === "running")) return "running";
	if (children.some((c) => c.status === "queued")) return "queued";
	if (children.some((c) => c.status === "paused")) return "paused";
	if (children.every((c) => c.status === "completed")) return "completed";
	if (children.some((c) => c.status === "failed")) return "failed";
	if (children.some((c) => c.status === "stopped")) return "stopped";
	return fallback;
}

function toChildSummary(
	raw: Record<string, unknown>,
	idx: number,
	fallbackStatus: SubagentRunStatus,
	isAsync: boolean,
	parentRunId?: string,
): SubagentChildSummary {
	const index = asFiniteNumber(raw.index) ?? idx;
	const rawExplicitRunId = clipText(raw.runId ?? raw.asyncId, 128);
	const rawId = clipText(raw.id, 128);
	// Snapshot steps can use a workflow key as their id. Inspection still targets the parent run and step index.
	const isStep = raw.kind === "step" && isRealSubagentRunId(parentRunId);
	const candidateRunId = isStep ? parentRunId : rawExplicitRunId ?? rawId;
	const runId = isRealSubagentRunId(candidateRunId)
		? candidateRunId
		: isRealSubagentRunId(parentRunId)
			? parentRunId
			: undefined;
	const explicitChildId = clipText(raw.childId ?? raw.workflowKey, 128);
	const childId = explicitChildId
		?? (rawId && (isStep || !isRealSubagentRunId(rawId)) ? rawId : undefined);
	const activity = asRecord(raw.activity);
	const status = normalizeSubagentStatus(
		raw.status ?? raw.state ?? (typeof raw.success === "boolean" ? (raw.success ? "completed" : "failed") : undefined),
		fallbackStatus,
	);
	const toolCount = asFiniteNumber(raw.toolCount ?? activity?.toolCount);
	const turns = asFiniteNumber(raw.turns ?? activity?.turnCount);
	const currentTool = clipText(raw.currentTool ?? activity?.currentTool, 64);
	const outputPreview = cleanOutputPreview(raw.outputPreview ?? raw.output);
	const start = asFiniteNumber(raw.startedAt);
	const end = asFiniteNumber(raw.endedAt);
	const durationMs = asFiniteNumber(raw.durationMs) ?? (start !== undefined && end !== undefined && end >= start ? end - start : undefined);
	return {
		key: childId || (runId && rawExplicitRunId ? runId : undefined) || `child-${index}`,
		index,
		...(runId ? { runId } : {}),
		...(childId ? { childId } : {}),
		agent: clipText(raw.agent, 80) ?? "subagent",
		...(clipText(raw.label ?? raw.phase, 120) ? { label: clipText(raw.label ?? raw.phase, 120) } : {}),
		...(clipText(raw.model, 80) ? { model: clipText(raw.model, 80) } : {}),
		...(clipText(raw.thinking ?? raw.effort, 32) ? { effort: clipText(raw.thinking ?? raw.effort, 32) } : {}),
		status,
		...(clipText(raw.task ?? raw.goal, 220) ? { taskPreview: clipText(raw.task ?? raw.goal, 220) } : {}),
		...(currentTool ? { currentTool } : {}),
		...(clipText(raw.progressText, 160) ? { progressText: clipText(raw.progressText, 160) } : {}),
		...(outputPreview ? { outputPreview } : {}),
		...(clipText(raw.error, 240) ? { error: clipText(raw.error, 240) } : {}),
		...(durationMs !== undefined ? { durationMs } : {}),
		...(turns !== undefined ? { turns } : {}),
		...(toolCount !== undefined ? { toolCount } : {}),
		...(normalizeTokens(raw.tokens) ? { tokens: normalizeTokens(raw.tokens) } : {}),
		isAsync,
	};
}

/** Extract a display-ready `SubagentRunGroup` from a single `ChatToolRecord`. */
export function buildSubagentRunGroupFromTool(tool: ChatToolRecord, isActive: boolean): SubagentRunGroup | null {
	if (!isSubagentCardToolName(tool.toolName)) return null;
	const args = asRecord(tool.args);
	const resultRec = asRecord(tool.result) ?? asRecord(tool.partialResult);
	const details = asRecord(resultRec?.details);
	const rawText = typeof tool.result === "string" ? tool.result : Array.isArray(resultRec?.content)
		? resultRec.content
			.filter((b): b is { type: string; text: string } => Boolean(b && typeof b === "object" && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string"))
			.map((b) => b.text)
			.join("\n")
		: "";
	const rawRunId = clipText(details?.asyncId ?? details?.runId ?? details?.id ?? args?.id, 128)
		?? extractAsyncIdFromText(rawText);
	const runId = isRealSubagentRunId(rawRunId) ? rawRunId : undefined;
	const hasAsyncLaunch = Boolean(
		details?.asyncId
		|| details?.async === true
		|| extractAsyncIdFromText(rawText)
		|| ASYNC_HEADER_RE.test(rawText),
	);
	const isAsync = hasAsyncLaunch || (args?.async !== false && tool.toolName !== "subagent_workflow");

	const progressRows = Array.isArray(details?.progress) ? details.progress : [];
	const resultRows = Array.isArray(details?.results) ? details.results : [];
	const stepRows = Array.isArray(details?.steps) ? details.steps : [];
	const sourceRows = resultRows.length > 0 ? resultRows : progressRows.length > 0 ? progressRows : stepRows;

	// An async launch returns `results: []` immediately while the child runs in
	// the background; treat empty results with an async launch marker as running
	// until authoritative `asyncSnapshot` or `results` reports a terminal state.
	const defaultChildStatus: SubagentRunStatus = tool.isError
		? "failed"
		: isActive
			? "running"
			: hasAsyncLaunch && resultRows.length === 0 && details?.state === undefined && details?.status === undefined
				? "running"
				: "completed";

	let children: SubagentChildSummary[] = sourceRows
		.map((item, idx) => {
			const rec = asRecord(item);
			return rec ? toChildSummary(rec, idx, defaultChildStatus, isAsync, runId) : null;
		})
		.filter((c): c is SubagentChildSummary => c !== null);

	if (children.length === 0 && Array.isArray(args?.tasks)) {
		children = args.tasks.map((item, idx) => toChildSummary(asRecord(item) ?? {}, idx, defaultChildStatus, isAsync, runId));
	}
	if (children.length === 0) {
		const cleanFallback = cleanOutputPreview(rawText);
		children = [{
			key: runId || tool.toolCallId,
			index: 0,
			...(runId ? { runId } : {}),
			agent: clipText(details?.agent ?? args?.agent, 80) ?? (tool.toolName === "subagent_workflow" ? "workflow" : "subagent"),
			...(clipText(details?.label ?? args?.label, 120) ? { label: clipText(details?.label ?? args?.label, 120) } : {}),
			...(clipText(details?.model, 80) ? { model: clipText(details?.model, 80) } : {}),
			status: normalizeSubagentStatus(details?.state ?? details?.status, defaultChildStatus),
			...(clipText(args?.task, 220) ? { taskPreview: clipText(args?.task, 220) } : {}),
			...(cleanFallback ? { outputPreview: cleanFallback } : {}),
			...(asFiniteNumber(details?.durationMs) !== undefined ? { durationMs: asFiniteNumber(details?.durationMs) } : {}),
			...(asFiniteNumber(details?.turns) !== undefined ? { turns: asFiniteNumber(details?.turns) } : {}),
			...(asFiniteNumber(details?.toolCount) !== undefined ? { toolCount: asFiniteNumber(details?.toolCount) } : {}),
			...(normalizeTokens(details?.totalTokens) ? { tokens: normalizeTokens(details?.totalTokens) } : {}),
			isAsync,
		}];
	}

	const rawMode = clipText(details?.mode, 32)?.toLowerCase();
	const workflowRec = asRecord(details?.workflow);
	const workflowResource = clipText(asRecord(workflowRec?.resource)?.name ?? details?.workflowResource, 64)?.toLowerCase();
	const workflowPhases = Array.isArray(workflowRec?.phases) ? workflowRec.phases : [];
	const hasChainArg = Array.isArray(args?.chain) && args.chain.length > 0;
	const hasTasksArg = Array.isArray(args?.tasks) && args.tasks.length > 1;
	// `pi-subagents@0.91.0` reports `mode: "workflow"` for both parallel fan-outs and custom DAG scripts;
	// inspect `workflow.resource.name` and launch args so parallel tasks read as "parallel".
	const hasCustomWorkflow = tool.toolName === "subagent_workflow"
		|| (Boolean(args?.workflow) && args?.workflow !== "parallel" && args?.workflow !== "chain")
		|| workflowPhases.length > 1
		|| (Boolean(workflowResource) && workflowResource !== "parallel" && workflowResource !== "chain");
	const mode: SubagentRunGroup["mode"] =
		rawMode === "chain" || workflowResource === "chain" || hasChainArg
			? "chain"
			: rawMode === "parallel" || workflowResource === "parallel" || (hasTasksArg && !hasCustomWorkflow)
				? "parallel"
				: hasCustomWorkflow || (rawMode === "workflow" && children.length <= 1)
					? "workflow"
					: children.length > 1
						? "parallel"
						: "single";

	const status = tool.isError
		? "failed"
		: normalizeSubagentStatus(details?.state ?? details?.status, deriveGroupStatus(children, defaultChildStatus));
	const durationMs = (asFiniteNumber(details?.durationMs)
		?? children.reduce((acc, c) => acc + (c.durationMs ?? 0), 0))
		|| undefined;

	return {
		id: runId || tool.toolCallId,
		toolCallId: tool.toolCallId,
		...(runId ? { runId } : {}),
		mode,
		status,
		...(clipText(details?.label ?? args?.label, 120) ? { label: clipText(details?.label ?? args?.label, 120) } : {}),
		...(durationMs ? { durationMs } : {}),
		children,
		isAsync,
	};
}

/** Convert `pi-subagents@0.91.0` `asyncSnapshot.runs[]` (`kind`, `label`, `state`, `children`) to UI group. */
function groupFromAsyncSnapshotRun(raw: SubagentAsyncSnapshotRun, overview?: SubagentSessionOverview | null): SubagentRunGroup {
	const run = resolveRunStatus(raw, overview?.completions?.get(raw.id));
	const fallbackStatus = normalizeSubagentStatus(run.state ?? run.status, "running");
	const rawChildren = Array.isArray(run.children) && run.children.length > 0
		? run.children
		: Array.isArray(run.steps) && run.steps.length > 0
			? run.steps
			: [];
	const runDuration = asFiniteNumber(run.durationMs)
		?? (run.startedAt !== undefined && run.endedAt !== undefined && run.endedAt >= run.startedAt
			? run.endedAt - run.startedAt
			: undefined);
	const parentRunId = isRealSubagentRunId(run.id) ? run.id : undefined;
	const children: SubagentChildSummary[] = rawChildren.length > 0
		? rawChildren.map((child, idx) => toChildSummary(child as Record<string, unknown>, idx, fallbackStatus, true, parentRunId))
		: [{
			key: run.id,
			index: 0,
			...(parentRunId ? { runId: parentRunId } : {}),
			agent: run.agent || run.label || (run.kind === "workflow" || run.mode === "workflow" ? "workflow" : "subagent"),
			...(run.label && run.label !== run.agent ? { label: run.label } : {}),
			status: fallbackStatus,
			...(runDuration !== undefined ? { durationMs: runDuration } : {}),
			...(asFiniteNumber(run.turns ?? run.activity?.turnCount) !== undefined
				? { turns: asFiniteNumber(run.turns ?? run.activity?.turnCount) }
				: {}),
			...(asFiniteNumber(run.toolCount ?? run.activity?.toolCount) !== undefined
				? { toolCount: asFiniteNumber(run.toolCount ?? run.activity?.toolCount) }
				: {}),
			...(clipText(run.activity?.currentTool, 64) ? { currentTool: clipText(run.activity?.currentTool, 64) } : {}),
			...(run.totalTokens ? { tokens: run.totalTokens } : {}),
			...(run.error ? { error: run.error } : {}),
			isAsync: true,
		}];
	const mode: SubagentRunGroup["mode"] = run.mode === "chain"
		? "chain"
		: run.mode === "parallel" || children.length > 1
			? "parallel"
			: run.kind === "workflow" || run.mode === "workflow"
				? "workflow"
				: "single";
	return {
		id: run.id,
		runId: run.id,
		mode,
		status: normalizeSubagentStatus(run.state ?? run.status, deriveGroupStatus(children, fallbackStatus)),
		...(run.label ? { label: run.label } : {}),
		...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
		...(runDuration !== undefined ? { durationMs: runDuration } : {}),
		children,
		isAsync: true,
		...(run.error ? { error: run.error } : {}),
	};
}

/** Merge authoritative live `asyncSnapshot` state into a richer tool-derived group. */
function mergeToolAndSnapshotGroup(toolGroup: SubagentRunGroup, snapGroup: SubagentRunGroup): SubagentRunGroup {
	const resolvedRunId = isRealSubagentRunId(snapGroup.runId)
		? snapGroup.runId
		: isRealSubagentRunId(toolGroup.runId)
			? toolGroup.runId
			: undefined;
	// Match by step identity before combining live progress with the original task description.
	const mergedChildren = snapGroup.children.map((live) => {
		const original = (live.childId && toolGroup.children.find((child) => child.childId === live.childId))
			|| toolGroup.children.find((child) => child.index === live.index);
		if (!original) return live;
		return {
			...original,
			...live,
			agent: live.agent === "subagent" ? original.agent : live.agent,
			label: original.label || live.label,
			currentTool: live.currentTool,
			progressText: live.progressText,
		};
	});
	// The live snapshot caps the number of children. Keep explicit tool rows
	// beyond that window so the user can still return to their tabs.
	if (toolGroup.children.length > mergedChildren.length) {
		for (const child of toolGroup.children) {
			if (mergedChildren.some((item) => item.index === child.index)) continue;
			const status = isActiveSubagent(child.status) && !isActiveSubagent(snapGroup.status) ? snapGroup.status : child.status;
			mergedChildren.push({ ...child, status });
		}
	}
	mergedChildren.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
	const mergedStatus = snapGroup.status === "failed" && mergedChildren.every((c) => c.status !== "failed")
		? "failed"
		: deriveGroupStatus(mergedChildren, snapGroup.status);
	return {
		...toolGroup,
		...(resolvedRunId ? { runId: resolvedRunId } : {}),
		status: mergedStatus,
		mode: toolGroup.mode === "single" ? snapGroup.mode : toolGroup.mode,
		durationMs: snapGroup.durationMs ?? toolGroup.durationMs,
		children: mergedChildren,
		isAsync: true,
		...(snapGroup.error ? { error: snapGroup.error } : {}),
	};
}

/** Synchronize an L1 card group with the latest live overview snapshot so L1 and L2 always agree. */
export function applyLiveOverviewToGroup(
	group: SubagentRunGroup,
	overview: SubagentSessionOverview | null | undefined,
): SubagentRunGroup {
	if (!overview) return group;
	const runs = overview.ready ? overview.asyncSnapshot?.runs ?? [] : [];
	if (!group.runId) {
		// During launch the tool call can precede its real run id. Never redirect
		// historical cards or choose arbitrarily between identically named agents.
		if (!group.isAsync || !isActiveSubagent(group.status)) return group;
		const live = runs.flatMap((run) => groupFromAsyncSnapshotRun(run, overview).children);
		const children = group.children.map((child) => {
			const signature = childSignature(child);
			if (child.runId || !signature || group.children.filter((item) => childSignature(item) === signature).length !== 1) return child;
			const matches = live.filter((item) => isActiveSubagent(item.status) && childSignature(item) === signature);
			return matches.length === 1 ? { ...child, ...matches[0] } : child;
		});
		return { ...group, children, status: deriveGroupStatus(children, group.status) };
	}
	const match = runs.find((run) => run.id === group.runId);
	if (match) return mergeToolAndSnapshotGroup(group, groupFromAsyncSnapshotRun(match, overview));
	const completion = overview.completions?.get(group.runId);
	if (completion) {
		return {
			...group,
			status: completion.state,
			children: group.children.map((child, i) => ({
				...child,
				status: completion.results?.[child.index ?? i]?.state ?? (isActiveSubagent(child.status) ? completion.state : child.status),
			})),
		};
	}
	return group;
}

export interface SubagentPillSummary {
	running: number;
	waiting: number;
	completed: number;
	failed: number;
	paused: number;
	stopped: number;
	total: number;
	totalDurationMs: number;
	groups: SubagentRunGroup[];
}

function childSignature(child: SubagentChildSummary): string | null {
	const label = child.label?.trim().toLowerCase();
	if (!label) return null;
	return `${child.agent.trim().toLowerCase()}::${label}`;
}

/** Deduplicate snapshot runs against unlinked tool records using exact `(agent, label)` signatures. */
function collectNestedRunIds(runs: readonly SubagentAsyncSnapshotRun[]): Set<string> {
	const nested = new Set<string>();
	const visit = (children: readonly unknown[] | undefined) => {
		if (!children) return;
		for (const item of children) {
			const rec = asRecord(item);
			const id = typeof rec?.runId === "string" ? rec.runId : typeof rec?.id === "string" ? rec.id : undefined;
			if (rec?.kind !== "step" && isRealSubagentRunId(id)) nested.add(id);
			if (Array.isArray(rec?.children)) visit(rec.children);
		}
	};
	for (const run of runs) {
		visit(run.children);
		visit(run.steps);
	}
	return nested;
}

export function deriveSubagentPillSummary(params: {
	messages: readonly ChatMessage[];
	activeTools: readonly ChatToolRecord[];
	completedTools: readonly ChatToolRecord[];
	overview?: SubagentSessionOverview | null;
}): SubagentPillSummary {
	const byId = new Map<string, SubagentRunGroup>();
	const hasLiveTools = params.activeTools.some((tool) => isSubagentCardToolName(tool.toolName)) || params.completedTools.some((tool) => isSubagentCardToolName(tool.toolName));
	const sourceTools: Array<{ tool: ChatToolRecord; active: boolean }> = [];
	if (hasLiveTools) {
		for (const tool of params.completedTools) sourceTools.push({ tool, active: false });
		for (const tool of params.activeTools) sourceTools.push({ tool, active: true });
	} else {
		for (let i = params.messages.length - 1; i >= 0; i -= 1) {
			const msg = params.messages[i];
			if (msg.role === "user") break;
			if (msg.role !== "assistant") continue;
			const tools = msg.tools?.filter((tool) => isSubagentCardToolName(tool.toolName)) ?? [];
			for (const tool of tools) {
				// History may retain only display text on the tool record. Prefer the
				// same structured result that drives the timeline card.
				const step = msg.trace?.find((step) => step.kind === "tool" && step.toolCallId === tool.toolCallId);
				sourceTools.push({ tool: step?.result ? { ...tool, result: step.result } : tool, active: false });
			}
		}
		sourceTools.reverse();
	}

	for (const { tool, active } of sourceTools) {
		const group = buildSubagentRunGroupFromTool(tool, active);
		if (group) byId.set(group.runId ?? group.id, group);
	}

	const rawSnapRuns = params.overview?.ready ? params.overview.asyncSnapshot?.runs ?? [] : [];
	const nestedRunIds = collectNestedRunIds(rawSnapRuns);
	const topLevelSnapRuns = rawSnapRuns.filter((run) => !nestedRunIds.has(run.id) || rawSnapRuns.some((r) => r.id === run.id && (r.children?.length ?? 0) === 0 && !rawSnapRuns.some((other) => other.id !== run.id && other.children?.some((c) => c.runId === run.id || c.id === run.id))));
	const matchedSnapSigs = new Set<string>();

	for (const run of topLevelSnapRuns) {
		const snap = groupFromAsyncSnapshotRun(run, params.overview);
		for (const child of snap.children) {
			const sig = childSignature(child);
			if (sig) matchedSnapSigs.add(sig);
		}
		const existing = byId.get(run.id);
		if (existing) {
			byId.set(run.id, mergeToolAndSnapshotGroup(existing, snap));
			continue;
		}
		// Match an unlinked single-child tool stub with the exact same `(agent, label)`.
		let linkedKey: string | undefined;
		for (const [key, candidate] of byId.entries()) {
			if (candidate.runId || candidate.status === "failed" || candidate.children.length !== 1 || snap.children.length !== 1) continue;
			const cSig = childSignature(candidate.children[0]);
			const sSig = childSignature(snap.children[0]);
			if (cSig && sSig && cSig === sSig) {
				linkedKey = key;
				break;
			}
		}
		if (linkedKey) {
			const linked = byId.get(linkedKey)!;
			byId.delete(linkedKey);
			byId.set(run.id, mergeToolAndSnapshotGroup(linked, snap));
		} else {
			byId.set(run.id, snap);
		}
	}

	// Remove individual unlinked non-error tool children whose exact `(agent, label)`
	// already lives in an authoritative `asyncSnapshot` run, preventing double rows.
	const groups: SubagentRunGroup[] = [];
	for (const group of byId.values()) {
		if (!group.runId && group.status !== "failed" && matchedSnapSigs.size > 0) {
			const remainingChildren = group.children.filter((child) => {
				const sig = childSignature(child);
				return !sig || !matchedSnapSigs.has(sig);
			});
			if (remainingChildren.length === 0) continue;
			if (remainingChildren.length !== group.children.length) {
				groups.push({ ...group, children: remainingChildren });
				continue;
			}
		}
		groups.push(group.runId && !rawSnapRuns.some((run) => run.id === group.runId) ? applyLiveOverviewToGroup(group, params.overview) : group);
	}
	let running = 0;
	let waiting = 0;
	let completed = 0;
	let failed = 0;
	let paused = 0;
	let stopped = 0;
	let total = 0;
	let totalDurationMs = 0;

	for (const group of groups) {
		totalDurationMs += group.durationMs ?? 0;
		for (const child of group.children) {
			total += 1;
			if (child.status === "running" || child.status === "queued") running += 1;
			else if (child.status === "waiting") waiting += 1;
			else if (child.status === "completed") completed += 1;
			else if (child.status === "failed") failed += 1;
			else if (child.status === "paused") paused += 1;
			else if (child.status === "stopped") stopped += 1;
		}
	}

	return { running, waiting, completed, failed, paused, stopped, total, totalDurationMs, groups };
}

export function formatSubagentDuration(ms: number | undefined): string {
	if (!ms || !Number.isFinite(ms) || ms <= 0) return "";
	const sec = Math.max(1, Math.round(ms / 1000));
	if (sec < 60) return `${sec}s`;
	const min = Math.floor(sec / 60);
	const rem = sec % 60;
	return rem > 0 ? `${min}m ${rem}s` : `${min}m`;
}
