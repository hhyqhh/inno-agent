import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Check, ChevronDown, Clock3, Zap } from "lucide-react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import type { SendKeyBehavior } from "../../types/settings.js";
import type { SubagentTabView } from "../../types/subagent.js";
import { AiDisclaimer } from "../chat/AiDisclaimer.js";
import {
	Button, DropdownMenu, DropdownMenuChoiceItem, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuTrigger,
	IconButton, Spinner, Textarea, Tooltip, useUITransition,
} from "../ui/index.js";

type DeliveryMode = NonNullable<SubagentTabView["mode"]>;
export type SendGuidance = (message: string, mode: DeliveryMode) => Promise<boolean>;

export function SubagentComposer({ agent, view, onSteer, busy, disabled, defaultMode, sendKeyBehavior }: {
	agent: string;
	view: SubagentTabView;
	onSteer: SendGuidance;
	busy: boolean;
	disabled: boolean;
	defaultMode: DeliveryMode;
	sendKeyBehavior: SendKeyBehavior;
}) {
	const { t } = useTranslation();
	const transition = useUITransition();
	const [draft, setDraft] = useState(view.draft ?? "");
	const [mode, setMode] = useState<DeliveryMode>(view.mode ?? defaultMode);
	const [feedback, setFeedback] = useState<"sent" | "failed" | "sending" | null>(null);
	const input = useRef<HTMLTextAreaElement>(null);
	const pending = busy || feedback === "sending";
	const canSend = !pending && !disabled && Boolean(draft.trim());
	const sendLabel = t("subagent.pane.send", "发送");
	const steer = t("subagent.pane.modeSteer", "立即补充");
	const follow = t("subagent.pane.modeFollowUp", "下一轮");
	const recipient = t("subagent.pane.recipient", "发给 {{agent}}", { agent });

	useLayoutEffect(() => {
		Object.assign(view, { draft, mode });
	}, [view, draft, mode]);

	async function send() {
		if (!canSend) return;
		setFeedback("sending");
		const ok = await onSteer(draft.trim(), mode).catch(() => false);
		setFeedback(ok ? "sent" : "failed");
		if (ok) setDraft("");
	}

	return (
		<div className="mx-auto w-full max-w-[760px] px-3 pt-1 @min-[400px]/agent:px-5">
			<div className="rounded-2xl border border-inno-border bg-inno-surface p-2 shadow-[var(--inno-shadow-composer)] transition-colors duration-[var(--inno-dur-ui)] focus-within:border-inno-border-strong">
				<Textarea ref={input} variant="bare" rows={2} maxLength={2000} readOnly={pending} value={draft}
					aria-label={recipient}
					className="inno-stable-scroll block min-h-11 max-h-32 resize-none px-1.5 py-1 text-sm leading-relaxed [field-sizing:content]"
					placeholder={t("subagent.pane.steerPlaceholder", "给 {{agent}} 补充指令…", { agent })}
					onChange={(event) => { setFeedback(null); setDraft(event.target.value); }}
					onKeyDown={(event) => {
						if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229 || event.shiftKey) return;
						if (sendKeyBehavior === "mod-enter" && !event.metaKey && !event.ctrlKey) return;
						event.preventDefault();
						event.stopPropagation();
						if (!event.repeat) void send();
					}} />
				<div className="mt-1 flex items-center gap-2">
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button size="xs" shape="pill" variant="ghost" disabled={pending}
								className="shrink-0 gap-1.5 bg-inno-surface-muted px-2.5 text-xs font-normal">
								{mode === "steer" ? <Zap size={14} className="text-inno-accent" /> : <Clock3 size={14} />}
								{mode === "steer" ? steer : follow}<ChevronDown size={12} />
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent side="top" align="start" className="w-64" aria-label={t("subagent.pane.steerModeLabel", "发送时机")}>
							<DropdownMenuRadioGroup value={mode} onValueChange={(value) => {
								if (value === "steer" || value === "follow_up") setMode(value);
							}}>
								<DropdownMenuChoiceItem value="steer" icon={<Zap size={16} />} label={steer}
									description={t("subagent.pane.steerHint", "在当前任务进行时补充要求。")} />
								<DropdownMenuChoiceItem value="follow_up" icon={<Clock3 size={16} />} label={follow}
									description={t("subagent.pane.followHint", "等当前一轮结束后再处理。")} />
							</DropdownMenuRadioGroup>
						</DropdownMenuContent>
					</DropdownMenu>
					<span className="min-w-0 flex-1">
						{feedback === "sent" ? (
							<motion.span role="status" initial={{ opacity: 0, y: 2 }} animate={{ opacity: 1, y: 0 }} transition={transition}
								className="flex items-center gap-1 text-xs text-inno-success">
								<Check size={14} />{t("subagent.pane.steerSent", "已发送")}
							</motion.span>
						) : draft.length > 1800 ? (
							<span className="text-xs text-inno-text-subtle">{draft.length}/2000</span>
						) : (
							<Tooltip label={recipient} onlyWhenTruncated>
								<span className="block truncate text-xs text-inno-text-subtle">{recipient}</span>
							</Tooltip>
						)}
					</span>
					<IconButton variant="primary" size="sm" shape="pill" aria-label={sendLabel} title={sendLabel}
						disabled={!canSend} onClick={() => { input.current?.focus(); void send(); }}
						className="group/send border-0 bg-[var(--inno-send-bg)] text-[var(--inno-send-fg)] shadow-none enabled:hover:bg-[var(--inno-send-bg-hover)] disabled:bg-inno-surface-muted disabled:text-inno-text-muted disabled:shadow-none">
						{pending ? <Spinner size={15} /> : <ArrowUp size={18} strokeWidth={2.2} className="motion-safe:transition-transform duration-[var(--inno-dur-ui)] motion-safe:group-hover/send:-translate-y-0.5" />}
					</IconButton>
				</div>
				{feedback === "failed" && <p role="alert" className="px-1.5 pt-1 text-xs text-inno-danger">{t("subagent.pane.sendFailed", "发送失败，请重试。")}</p>}
			</div>
			<AiDisclaimer className="py-1.5" />
		</div>
	);
}
