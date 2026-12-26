import { useAppStore } from "../../stores/app-store.js";
import { useChatStore } from "../../stores/chat-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import type { KnowledgeState, Misconception } from "../../types/learner.js";
import { formatDomainLabel } from "./profile-utils.js";

async function ensureChatSessionAndSend(prompt: string): Promise<void> {
	if (useChatStore.getState().isSending) return;
	const preselectedWorkspaceId = useSessionsStore.getState().preselectedWorkspaceId;
	const workspaceId = preselectedWorkspaceId === undefined ? useWorkspaceStore.getState().activeWorkspaceId : preselectedWorkspaceId;
	await useSessionsStore.getState().createSessionWith(workspaceId ? { workspaceId } : { newWorkspace: { isTemp: true } });
	if (!useSessionsStore.getState().currentSessionId) return;
	useAppStore.getState().setPage("chat");
	void useChatStore.getState().send(prompt);
}

/**
 * Launch a focused 1-on-1 review conversation in Chat for a specific concept.
 */
export async function startConceptReviewInChat(concept: KnowledgeState): Promise<void> {
	const pct = Math.round(concept.mastery * 100);
	const domainLabel = concept.domain ? formatDomainLabel(concept.domain) : "";
	const lines = [
		`请带我针对「${concept.concept_name}」做一次简短的巩固复习：`,
		domainLabel ? `- 所属领域：${domainLabel}` : null,
		`- 当前熟练度：${pct}%`,
		concept.diagnosis ? `- 现有诊断：${concept.diagnosis}` : null,
		concept.next_actions.length > 0 ? `- 建议方向：${concept.next_actions.slice(0, 2).join("；")}` : null,
		"请先用一两句话帮我快速定位核心要点，然后出一道针对性的小练习考考我。",
	].filter(Boolean);
	await ensureChatSessionAndSend(lines.join("\n"));
}

/**
 * Launch a targeted misconception repair conversation in Chat.
 */
export async function startMisconceptionRepairInChat(
	item: Misconception,
	conceptName?: string,
): Promise<void> {
	const targetConcept = conceptName || formatDomainLabel(item.concept_id);
	const lines = [
		`请帮我纠正这个易错点：「${item.description}」`,
		targetConcept ? `- 相关概念：${targetConcept}` : null,
		item.repair_strategy ? `- 修复思路：${item.repair_strategy}` : null,
		"请用直观的反例或对比帮我彻底弄懂，并给我一道辨析小练习验证是否真正掌握。",
	].filter(Boolean);
	await ensureChatSessionAndSend(lines.join("\n"));
}
