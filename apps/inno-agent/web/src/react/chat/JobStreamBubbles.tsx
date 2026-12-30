import { useRef } from "react";
import { motion } from "motion/react";
import { useShallow } from "zustand/react/shallow";
import { useChatStore } from "../../stores/chat-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { QuestionDialog } from "../QuestionDialog.js";
import { PermissionDialog } from "../PermissionDialog.js";
import { AgentTraceTimeline } from "./AgentTraceTimeline.js";

/** Live view of a manual job run. Deliberately renders with the exact same
 *  trace timeline as a normal chat turn, but is driven by
 *  the job-run SSE namespace so the composer never locks (isSending stays
 *  false) and an active chat stream is never disturbed. */
export function JobStreamBubbles({ holdCompleted = false }: { holdCompleted?: boolean }) {
	const taskProcessDisplay = useSettingsStore((s) => s.settings?.ui?.taskProcessDisplay ?? "summary");
	const stream = useChatStore(
		useShallow((s) => ({
			active: s.jobStreaming,
			belongsToCurrentSession: s.jobStreamInCurrentSession,
			text: s.jobStreamText,
			trace: s.jobStreamTrace,
			startedAt: s.jobStreamStartedAt,
			error: s.jobStreamError,
			pendingQuestion: s.pendingQuestion,
			pendingPermission: s.pendingPermission,
		})),
	);
	// The job store clears its live fields in the same update that appends the
	// canonical assistant message. Keep the last live snapshot for the parent's
	// deferred handoff so the timeline does not jump or briefly disappear.
	const heldRef = useRef<typeof stream | null>(null);
	if (stream.active && stream.belongsToCurrentSession) heldRef.current = stream;
	const effective = stream.active ? stream : (holdCompleted ? heldRef.current : null);
	if (!effective || !effective.belongsToCurrentSession) return null;
	const pendingQuestion = effective.pendingQuestion
		? {
			questionId: effective.pendingQuestion.questionId,
			card: <QuestionDialog pending={effective.pendingQuestion} />,
		}
		: undefined;
	const permissionCard = effective.pendingPermission
		? <PermissionDialog pending={effective.pendingPermission} />
		: undefined;
	return (
		<motion.div
			className="inno-trace-shell inno-trace-shell-live flex w-full min-w-0 mb-5 [@media(pointer:coarse)]:mb-7"
			initial={{ opacity: 0, y: 8 }}
			animate={{ opacity: 1, y: 0 }}
			transition={{ duration: 0.2, ease: "easeOut" }}
		>
			<div className="min-w-0 flex-1">
				<AgentTraceTimeline
					steps={effective.trace}
					isSending
					startedAt={effective.startedAt}
					finishedAt={null}
					error={effective.error}
					showText
					fallbackText={effective.text}
					pendingQuestion={pendingQuestion}
					trailingCard={permissionCard}
					taskProcessDisplay={taskProcessDisplay}
				/>
			</div>
		</motion.div>
	);
}
