import { useAppStore } from "../../stores/app-store.js";
import { useChatStore } from "../../stores/chat-store.js";
import { useJobsStore } from "../../stores/jobs-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import { useWorkspacesStore } from "../../stores/workspaces-store.js";
import { pushNotice } from "../ui/index.js";
import type { TFunction } from "i18next";
import { getCheckInStatus } from "../../api/checkins.js";
import type { ScheduledJob } from "../../types/jobs.js";

type Translate = TFunction | ((key: string, vars?: Record<string, unknown>) => string);

/** True when today's plan already settled this slot (success or skipped). */
async function isSlotSettled(jobId: string, occurrenceId: string): Promise<boolean> {
	try {
		const status = await getCheckInStatus();
		const occurrence = status.jobs
			.find((job) => job.jobId === jobId)
			?.occurrences.find((candidate) => candidate.occurrenceId === occurrenceId);
		return !occurrence || occurrence.status === "success" || occurrence.status === "skipped";
	} catch {
		return false; // status unavailable — let the run proceed and rely on the server guard
	}
}

/** Resolve a job's full definition (prompt included), loading the list once if needed. */
export async function findJobById(jobId: string): Promise<ScheduledJob | undefined> {
	const known = useJobsStore.getState().jobs.find((candidate) => candidate.id === jobId);
	if (known) return known;
	await useJobsStore.getState().load();
	return useJobsStore.getState().jobs.find((candidate) => candidate.id === jobId);
}

/**
 * Shared "run now" flow for every manual scheduled-task run (jobs panel and
 * check-in card): each run creates its own conversation, launches a standard
 * `StreamRegistry`-tracked turn through `ChatStore`, and stays observable,
 * steerable, cancellable, and reconnectable across session switches.
 */
export async function runJobInConversation(job: ScheduledJob, t: Translate, occurrenceId?: string): Promise<void> {
	let targetSessionId: string | null = null;
	let trackingRunningJob = false;
	try {
		// Validate explicit workspace binding BEFORE creating any session or
		// switching pages so a deleted workspace surfaces a clear error toast.
		const configuredWorkspaceId = typeof job.workspaceId === "string" ? job.workspaceId.trim() : "";
		if (configuredWorkspaceId) {
			if (!useWorkspacesStore.getState().hasLoaded) {
				await useWorkspacesStore.getState().load();
			}
			if (!useWorkspacesStore.getState().getById(configuredWorkspaceId)) {
				pushNotice({
					id: `job-missing-workspace:${job.id}`,
					tone: "danger",
					title: `无法执行「${job.name}」`,
					description: "该任务指定的工作区已不存在，请在编辑任务中重新选择工作区。",
					duration: 5000,
				});
				return;
			}
		}

		// Slot-bound run: if today's plan already settled this slot, do nothing
		// at all — no conversation, no bubble, no result message.
		if (occurrenceId) {
			const settled = await isSlotSettled(job.id, occurrenceId);
			if (settled) return;
		}
		const preselectedWorkspaceId = useSessionsStore.getState().preselectedWorkspaceId;
		const fallbackWorkspaceId = preselectedWorkspaceId === undefined ? useWorkspaceStore.getState().activeWorkspaceId : preselectedWorkspaceId;
		const workspaceId = configuredWorkspaceId || fallbackWorkspaceId;
		await useSessionsStore.getState().createSessionWith(workspaceId ? { workspaceId } : { newWorkspace: { isTemp: true } });
		targetSessionId = useSessionsStore.getState().currentSessionId;
		if (!targetSessionId) throw new Error(t("jobs.errors.sessionCreateFailed"));
		const sessionId = targetSessionId;
		// The jobs page is a separate app route. Selecting the new session is
		// not enough to render its conversation, so return to ChatCenter before
		// starting the stream.
		useAppStore.getState().setPage("chat");
		// createSessionWith clears the chat but does not load an empty history,
		// so bind the new session before starting the tracked stream.
		useChatStore.getState().loadHistory([], sessionId);
		useSessionsStore.getState().showPendingSession(sessionId, job.prompt);
		useJobsStore.getState().setRunningJob(job.id, sessionId);
		trackingRunningJob = true;

		let sessionTagRefreshed = false;
		await useChatStore.getState().runJobStream({
			jobId: job.id,
			prompt: job.prompt,
			sessionId,
			occurrenceId,
			onEventEnvelope: (envelope) => {
				if (!sessionTagRefreshed && envelope.event.type !== "stream_state") {
					sessionTagRefreshed = true;
					void useSessionsStore.getState().refresh().then(() => {
						const entry = useSessionsStore.getState().sessions.find((session) => session.id === sessionId);
						const fallbackName = sessionId.replace(/\.jsonl$/, "");
						if (!entry || (!entry.hasTopic && entry.messageCount === 0 && (entry.name.trim() === entry.id || entry.name.trim() === fallbackName))) {
							useSessionsStore.getState().showPendingSession(sessionId, job.prompt);
						}
					});
				}
			},
		});
		void useJobsStore.getState().load();
		void useSessionsStore.getState().refreshUntilTopic(sessionId);
	} catch (err) {
		const raw = err instanceof Error ? err.message : String(err);
		// Lost the race or workspace deleted server-side: delete the empty orphan
		// session so it doesn't pollute the sidebar.
		if (/no longer pending|no longer available|already being handled|auto-execution already started/i.test(raw)) {
			if (targetSessionId) {
				await useSessionsStore.getState().deleteSession(targetSessionId).catch(() => {});
			}
			void useSessionsStore.getState().refresh();
			return;
		}
		if (/工作区已不存在/.test(raw)) {
			if (targetSessionId) {
				await useSessionsStore.getState().deleteSession(targetSessionId).catch(() => {});
			}
			pushNotice({
				id: `job-missing-workspace:${job.id}`,
				tone: "danger",
				title: `无法执行「${job.name}」`,
				description: raw,
				duration: 5000,
			});
			void useSessionsStore.getState().refresh();
			return;
		}
		useChatStore.getState().showError(t("jobs.chat.failed", { name: job.name, error: raw }));
		void useSessionsStore.getState().refresh();
	} finally {
		if (trackingRunningJob) {
			useJobsStore.getState().setRunningJob(null);
		}
	}
}
