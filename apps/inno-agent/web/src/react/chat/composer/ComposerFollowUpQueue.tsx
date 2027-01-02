import { memo } from "react";
import { useChatStore } from "../../../stores/chat-store.js";
import { FollowUpQueueBar, type FollowUpQueueBarProps } from "../FollowUpQueueBar.js";

type Props = Omit<FollowUpQueueBarProps, "items" | "paused"> & { sessionId: string | null };

// Reordering should update only the queue. Conversely, editing the draft
// should not trigger layout measurements on the draggable rows.
export const ComposerFollowUpQueue = memo(function ComposerFollowUpQueue({ sessionId, ...props }: Props) {
	const items = useChatStore((s) => s.getFollowUps(sessionId));
	const paused = useChatStore((s) => s.isFollowUpPaused(sessionId));
	return <FollowUpQueueBar items={items} paused={paused} {...props} />;
});
