import { useTranslation } from "react-i18next";
import { Fragment, useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { readQuestions, type AnsweredQuestionnaire } from "../../utils/questionnaire.js";
import type { CancelledQuestion } from "../../types/chat.js";
import { normalizeMarkdownMath } from "../../utils/markdown-math.js";
import { MarkdownArtifact } from "../MarkdownArtifact.js";
import { Checkbox, Radio } from "../ui/index.js";
import { QuestionCard } from "./QuestionCard.js";

// Pure, props-driven questionnaire rendering. This module must NOT import
// stores or the api/ layer — apps/showcase reuses it (via chat/MessageBubble)
// to replay recorded sessions, so everything here renders from props alone.

export function OptionRow({
	label,
	description,
	selected,
	multi,
	groupName,
	onSelect,
	onFocus,
	readOnly = false,
}: {
	label: string;
	description: string;
	selected: boolean;
	multi: boolean;
	groupName?: string;
	onSelect?: () => void;
	onFocus?: () => void;
	readOnly?: boolean;
}) {
	return (
		<label
			className={`inno-question-option flex w-full min-w-0 items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-left text-xs transition-colors ${readOnly ? "cursor-default" : "cursor-pointer"} ${
				selected
					? "is-selected border-[color-mix(in_srgb,var(--inno-accent)_40%,var(--inno-border))] bg-[var(--inno-accent-soft)] text-[var(--inno-text)]"
					: `border-[var(--inno-border)] bg-[var(--inno-surface)] text-[var(--inno-text)] ${readOnly ? "is-readonly-unselected opacity-60" : "hover:border-[var(--inno-border-strong)] hover:bg-[var(--inno-surface-muted)]"}`
			}`}
			onMouseEnter={onFocus}
		>
			{multi ? <Checkbox className="sr-only" checked={selected} disabled={readOnly} aria-label={label} onChange={onSelect} onFocus={onFocus} />
				: <Radio className="sr-only" name={groupName} checked={selected} disabled={readOnly} aria-label={label} onChange={onSelect} onFocus={onFocus}
					onClick={selected ? onSelect : undefined} />}
			<span
				aria-hidden="true"
				className={`inno-question-indicator mt-[2px] flex h-[15px] w-[15px] shrink-0 items-center justify-center border transition-colors ${multi ? "rounded-[4px]" : "rounded-full"} ${
					selected
						? "border-[var(--inno-accent)] bg-[var(--inno-accent)] text-white"
						: "border-[var(--inno-border-strong)] bg-[var(--inno-surface)]"
				}`}
			>
				{selected ? (
					multi || readOnly
						? <Check size={10} strokeWidth={2.8} />
						: <span className="h-[5px] w-[5px] rounded-full bg-white" />
				) : null}
			</span>
			<span className="min-w-0 flex-1">
				<MarkdownArtifact compact plainCode className="inno-question-option-label font-medium text-[var(--inno-text)]" content={normalizeMarkdownMath(label)} />
				{description ? <MarkdownArtifact compact plainCode className="inno-question-option-desc mt-0.5 text-xs text-[var(--inno-text-muted)]" content={normalizeMarkdownMath(description)} /> : null}
			</span>
		</label>
	);
}

function singleQuestionSummary(questionnaire: AnsweredQuestionnaire, viaChatLabel: string): string {
	const question = questionnaire.questions[0]!;
	const answer = questionnaire.result.answers.find((item) => item.questionIndex === 0);
	const value = answer?.kind === "chat"
		? (answer.answer ?? viaChatLabel)
		: answer?.selected?.length
			? answer.selected.join("、")
			: answer?.answer?.trim() ?? "";
	return value ? `${question.header}：${value}` : question.header;
}

/** Read-only counterpart to the pending questionnaire. It deliberately keeps
 * the original options visible so the selected state remains part of the
 * conversation instead of disappearing into generic tool-call details. */
export function AnsweredQuestionCard({ questionnaire, restored = false, createdAt, collapsible = false, autoCollapse = true }: {
	questionnaire: AnsweredQuestionnaire;
	restored?: boolean;
	createdAt?: string;
	collapsible?: boolean;
	/** Automatically collapse into the compact summary once the turn finishes streaming. */
	autoCollapse?: boolean;
}) {
	const { t, i18n } = useTranslation();

	// Archived questions keep the same one-question-per-tab structure as the
	// pending card; expanding every question made completion change its size.
	const [activeTab, setActiveTab] = useState(0);
	const [userOpenOverride, setUserOpenOverride] = useState<boolean | null>(null);
	const prevAutoCollapseRef = useRef(autoCollapse);
	useEffect(() => {
		if (!prevAutoCollapseRef.current && autoCollapse) {
			setUserOpenOverride(null);
		}
		prevAutoCollapseRef.current = autoCollapse;
	}, [autoCollapse]);
	const open = userOpenOverride ?? !autoCollapse;
	const question = questionnaire.questions[activeTab];
	const answer = questionnaire.result.answers.find((item) => item.questionIndex === activeTab);
	const selectedLabels = new Set(answer?.selected ?? (answer?.kind === "option" && answer.answer ? [answer.answer] : []));
	const cardBody = (
		<div className="min-w-0 space-y-2">
			<MarkdownArtifact compact plainCode className="inno-question-prompt text-xs font-medium text-[var(--inno-text)]" content={normalizeMarkdownMath(question.question)} />
			<div className="space-y-1.5">
				{question.options.map((option) => (
					<OptionRow key={option.label} label={option.label} description={option.description}
						selected={selectedLabels.has(option.label)} multi={question.multiSelect === true} readOnly />
				))}
			</div>
			{answer?.kind === "custom" && answer.answer ? (
				<div className="rounded-xl border border-[color-mix(in_srgb,var(--inno-accent)_40%,var(--inno-border))] bg-[var(--inno-accent-soft)] px-3 py-2 text-xs text-[var(--inno-text)] whitespace-pre-wrap break-words">
					{answer.answer}
				</div>
			) : null}
			{answer?.kind === "chat" ? (
				<div className="text-xs text-[var(--inno-text-muted)]">{answer.answer ?? t("question.answeredViaChat")}</div>
			) : null}
		</div>
	);
	if (collapsible && !questionnaire.result.cancelled) {
		const askedAt = createdAt ? new Date(createdAt) : undefined;
		const askedTime = askedAt && Number.isFinite(askedAt.getTime())
			? new Intl.DateTimeFormat(i18n?.language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(askedAt)
			: undefined;
		const questionCount = questionnaire.questions.length;
		const collapsedSummary = (
			<>
				<span className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-left text-xs font-medium text-[var(--inno-text)]">
					{questionCount === 1 ? (
						<span className="min-w-0 truncate">{singleQuestionSummary(questionnaire, t("question.answeredViaChat"))}</span>
					) : (
						questionnaire.questions.map((item, idx) => (
							<Fragment key={idx}>
								{idx > 0 ? <span className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true">·</span> : null}
								<span className="min-w-0 truncate">{item.header}</span>
							</Fragment>
						))
					)}
				</span>
				<span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-normal">
					{questionCount > 1 ? (
						<span className="rounded-full bg-[var(--inno-surface-muted)] px-1.5 py-0.5 text-[length:var(--inno-font-size-micro)] font-medium leading-none text-[var(--inno-text-muted)]">
							{t("question.questionCount", "{{count}} 题", { count: questionCount })}
						</span>
					) : null}
					{askedTime ? <time dateTime={createdAt} className="text-[var(--inno-text-subtle)]">{askedTime}</time> : null}
					<span className="inline-flex items-center gap-1 rounded-full bg-[var(--inno-accent-soft)] px-2 py-0.5 text-[length:var(--inno-font-size-micro)] font-medium leading-none text-[var(--inno-accent)]">
						<Check size={11} strokeWidth={2.5} aria-hidden="true" />
						{t(restored ? "question.submitted" : "question.answered")}
					</span>
				</span>
			</>
		);
		return (
			<QuestionCard
				questions={questionnaire.questions}
				activeTab={activeTab}
				onTabChange={setActiveTab}
				isAnswered={(index) => questionnaire.result.answers.some((item) => item.questionIndex === index)}
				completed
				restored={restored}
				createdAt={createdAt}
				open={open}
				onOpenChange={setUserOpenOverride}
				collapsedSummary={collapsedSummary}
			>
				{cardBody}
			</QuestionCard>
		);
	}
	return (
		<QuestionCard questions={questionnaire.questions} activeTab={activeTab} onTabChange={setActiveTab}
			isAnswered={(index) => questionnaire.result.answers.some((item) => item.questionIndex === index)}
			completed={!questionnaire.result.cancelled} cancelled={questionnaire.result.cancelled} embedded={questionnaire.result.cancelled} restored={restored} createdAt={createdAt}>
			{cardBody}
		</QuestionCard>
	);
}

export function CancelledQuestionCard({ question }: { question: CancelledQuestion }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const [activeTab, setActiveTab] = useState(0);
	const questions = readQuestions(question.params);
	if (!questions.length) return null;
	const tabQuestion = questions[activeTab]!;
	const collapsedSummary = (
		<>
			<span className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-left text-xs font-medium text-[var(--inno-text)]">
				{questions.map((item, idx) => (
					<Fragment key={idx}>
						{idx > 0 ? <span className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true">·</span> : null}
						<span className="min-w-0 truncate">{item.header}</span>
					</Fragment>
				))}
			</span>
			<span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-normal">
				{questions.length > 1 ? (
					<span className="rounded-full bg-[var(--inno-surface-muted)] px-1.5 py-0.5 text-[length:var(--inno-font-size-micro)] font-medium leading-none text-[var(--inno-text-muted)]">
						{t("question.questionCount", "{{count}} 题", { count: questions.length })}
					</span>
				) : null}
				<span className="text-[var(--inno-text-muted)]">{t("question.cancelled")}</span>
			</span>
		</>
	);
	return (
		<QuestionCard
			questions={questions}
			activeTab={activeTab}
			onTabChange={setActiveTab}
			isAnswered={() => false}
			cancelled
			createdAt={question.createdAt}
			open={open}
			onOpenChange={setOpen}
			collapsedSummary={collapsedSummary}
		>
			<div className="min-w-0 space-y-2">
				<MarkdownArtifact compact plainCode className="inno-question-prompt text-xs font-medium text-[var(--inno-text)]" content={normalizeMarkdownMath(tabQuestion.question)} />
				<div className="space-y-1.5">
					{tabQuestion.options.map((option) => (
						<OptionRow key={option.label} label={option.label} description={option.description}
							selected={false} multi={tabQuestion.multiSelect === true} readOnly />
					))}
				</div>
			</div>
		</QuestionCard>
	);
}
