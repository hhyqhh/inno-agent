import { useTranslation } from "react-i18next";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { motion, useIsPresent, useReducedMotionConfig } from "motion/react";
import { ChevronDown, ChevronRight, MessageCircle, PencilLine } from "lucide-react";
import type { AnsweredQuestionnaire } from "../../utils/questionnaire.js";
import type { QuestionAnswer, QuestionData } from "../../types/chat.js";
import { normalizeMarkdownMath } from "../../utils/markdown-math.js";
import { MarkdownArtifact } from "../MarkdownArtifact.js";
import { Button, Checkbox, cn, Radio, Tooltip } from "../ui/index.js";
import { QuestionCard } from "./QuestionCard.js";
import {
	DrawnCheck, EXPANDED_HEADER_CLASS, MOTION_EASE, MOTION_SHEET_EASE,
	consumeBadgeFlight, optionLetter, OptionLetterBadge, QuestionMeter, resolveQuestionHeader,
} from "./QuestionPrimitives.js";
export { CancelledQuestionCard } from "./CancelledQuestionCard.js";

// Pure, props-driven questionnaire rendering. This module must NOT import
// stores or the api/ layer — apps/showcase reuses it (via chat/MessageBubble)
// to replay recorded sessions, so everything here renders from props alone.

export function OptionRow({
	label,
	description,
	selected,
	multi,
	groupName,
	letterIndex,
	externalSelectedBg = false,
	onSelect,
	onFocus,
	readOnly = false,
	compact = false,
}: {
	label: string;
	description: string;
	selected: boolean;
	multi: boolean;
	groupName?: string;
	/** Zero-based option index; renders the A–Z 3D letter badge and places the indicator on the right. */
	letterIndex?: number;
	/** Suppress the row's own selected wash when a shared `z-0` backdrop glides behind all options. */
	externalSelectedBg?: boolean;
	onSelect?: () => void;
	onFocus?: () => void;
	readOnly?: boolean;
	/** Tighter sizing matching prototype `.details .opt` inside expanded records. */
	compact?: boolean;
}) {
	const reduced = useReducedMotionConfig();
	const isPresent = useIsPresent();
	const prevSelectedRef = useRef(selected);
	const justSelected = !prevSelectedRef.current && selected && !readOnly && isPresent;
	const justDeselected = prevSelectedRef.current && !selected && !readOnly && isPresent;
	useEffect(() => {
		prevSelectedRef.current = selected;
	}, [selected]);
	const hasLetter = letterIndex !== undefined;
	const shortcutKey = hasLetter && !readOnly && letterIndex < 26 ? optionLetter(letterIndex) : undefined;
	const indicator = (
		<motion.span
			aria-hidden="true"
			initial={false}
			animate={
				reduced
					? undefined
					: justSelected
						? { scale: [0.65, 1.12, 1], opacity: 1 }
						: justDeselected
							? { scale: [0.82, 1], opacity: [0.45, 1] }
							: { scale: 1, opacity: 1 }
			}
			transition={reduced ? { duration: 0 } : { duration: justSelected ? 0.34 : 0.175, ease: MOTION_EASE }}
			className={cn(
				"inno-question-indicator flex h-[17px] w-[17px] shrink-0 items-center justify-center transition-[box-shadow,background-color]",
				hasLetter ? "self-center" : "mt-[2px]",
				multi ? "rounded-[5px]" : "rounded-full",
				selected
					? "bg-[var(--inno-accent)] bg-[linear-gradient(145deg,#6096ff,#396af8)] text-white shadow-[0_2px_5px_rgba(51,90,255,0.18)]"
					: cn(
						"shadow-[inset_0_0_0_1.3px_color-mix(in_srgb,var(--q-muted,var(--inno-text-muted))_38%,transparent)]",
						!readOnly && "group-hover/q-opt:shadow-[inset_0_0_0_1.5px_var(--q-accent,var(--inno-accent))]",
						hasLetter && readOnly && "invisible",
					),
			)}
		>
			{selected ? (
				multi || readOnly || hasLetter
					? <DrawnCheck size={12} strokeWidth={3} duration={justSelected ? 0.28 : 0} />
					: <span className="h-[5px] w-[5px] rounded-full bg-white" />
			) : null}
		</motion.span>
	);
	return (
		<label
			className={cn(
				"inno-question-option group/q-opt relative isolate flex w-full min-w-0 items-start gap-[13px] rounded-[13px] text-left has-[input:focus-visible]:shadow-inno-ring",
				compact ? "p-[9px]" : "px-[11px] py-[11px]",
				readOnly ? "cursor-default transition-colors duration-150" : "cursor-pointer transition-[background-color,color,transform,scale] duration-[170ms] ease-[cubic-bezier(0.2,0.78,0.19,1)] motion-safe:active:scale-[0.985] motion-reduce:transition-none",
				selected
					? externalSelectedBg
						? "is-selected text-[var(--q-dark,var(--inno-text))]"
						: "is-selected [background:linear-gradient(108deg,var(--q-sel,var(--inno-accent-soft)),color-mix(in_srgb,var(--q-fill,var(--inno-accent-soft))_76%,var(--q-paper,var(--inno-surface))))] text-[var(--q-dark,var(--inno-text))]"
					: cn(
						"text-[var(--q-dark,var(--inno-text))]",
						readOnly
							? "is-readonly-unselected opacity-[0.78]"
							: "hover:bg-[var(--q-hover,var(--inno-surface-muted))]",
					),
			)}
			onMouseEnter={onFocus}
		>
			{multi ? (
				<Checkbox
					className="sr-only"
					checked={selected}
					disabled={readOnly}
					aria-label={label}
					aria-keyshortcuts={shortcutKey}
					onChange={onSelect}
					onFocus={onFocus}
				/>
			) : (
				<Radio
					className="sr-only"
					name={groupName}
					checked={selected}
					disabled={readOnly}
					aria-label={label}
					aria-keyshortcuts={shortcutKey}
					onChange={onSelect}
					onFocus={onFocus}
					onClick={selected ? onSelect : undefined}
				/>
			)}
			{hasLetter ? (
				// Keep CSS hover nudge on an inner wrapper so it never fights Motion's inline transform.
				<motion.span
					initial={false}
					animate={justSelected && !reduced ? { y: [0, -1, 0], scale: [0.96, 1.085, 1], rotate: [0, -3, 0] } : { y: 0, scale: 1, rotate: 0 }}
					transition={reduced ? { duration: 0 } : { duration: justSelected ? 0.33 : 0, times: [0, 0.55, 1], ease: MOTION_EASE }}
					className="shrink-0 self-center"
				>
					<span
						className={cn(
							"inline-flex transition-transform duration-200 ease-inno-out",
							!readOnly && !selected && "group-hover/q-opt:-translate-y-px group-hover/q-opt:-rotate-2",
						)}
					>
						<OptionLetterBadge
							index={letterIndex}
							selected={selected}
							size="md"
							className={compact ? (letterIndex < 26 ? "h-[27px] w-[27px]" : "h-[27px] min-w-[27px]") : undefined}
							data-option-badge={selected ? label : undefined}
						/>
					</span>
				</motion.span>
			) : indicator}
			<motion.span
				initial={false}
				animate={justSelected && !reduced ? { x: [-1, 1, 0] } : { x: 0 }}
				transition={reduced ? { duration: 0 } : { duration: justSelected ? 0.305 : 0, ease: MOTION_EASE }}
				className="min-w-0 flex-1 self-center"
			>
				<MarkdownArtifact
					compact
					plainCode
					className={cn(
						"inno-question-option-label transition-colors duration-150",
						compact && "text-[13.5px]! leading-[1.45]!",
						selected ? "font-semibold! text-[var(--q-accent,var(--inno-accent))]!" : "text-[var(--q-dark,var(--inno-text))]!",
					)}
					content={normalizeMarkdownMath(label)}
				/>
				{description ? <MarkdownArtifact compact plainCode className="inno-question-option-desc mt-0.5 text-[12.5px]! leading-[1.52]! text-[var(--q-second,var(--inno-text-muted))]!" content={normalizeMarkdownMath(description)} /> : null}
			</motion.span>
			{hasLetter ? indicator : null}
		</label>
	);
}

function selectedOptionIndexes(question: QuestionData, answer: QuestionAnswer | undefined): number[] {
	if (!answer) return [];
	const labels = new Set(answer.selected ?? (answer.kind === "option" && answer.answer ? [answer.answer] : []));
	return question.options.flatMap((option, index) => (labels.has(option.label) ? [index] : []));
}

function answerTextSummary(answer: QuestionAnswer | undefined, viaChatLabel: string): string {
	if (!answer) return "";
	if (answer.kind === "chat") return answer.answer?.trim() || viaChatLabel;
	if (answer.selected?.length) return answer.selected.join("、");
	return answer.answer?.trim() ?? "";
}

function AnswerInlineChips({
	question,
	answer,
	viaChatLabel,
	unansweredLabel,
	flightBadgeRef,
	compact = false,
}: {
	question: QuestionData;
	answer: QuestionAnswer | undefined;
	viaChatLabel: string;
	unansweredLabel: string;
	flightBadgeRef?: React.RefObject<HTMLSpanElement | null>;
	compact?: boolean;
}) {
	if (!answer) return <span className="text-xs text-[var(--inno-text-muted)]">{unansweredLabel}</span>;
	if (answer.kind === "custom" && answer.answer?.trim()) {
		return (
			<span className="inline-flex min-w-0 items-start gap-1.5 text-left text-[var(--inno-text)]">
				<PencilLine size={13} className="mt-[2px] shrink-0 text-[var(--inno-accent)]" aria-hidden="true" />
				<span className={cn("min-w-0 break-words", compact ? "line-clamp-2 text-xs" : "text-inno-caption font-medium")}>{answer.answer.trim()}</span>
			</span>
		);
	}
	if (answer.kind === "chat") {
		return (
			<span className="inline-flex min-w-0 items-center gap-1.5 text-[var(--inno-text-muted)]">
				<MessageCircle size={13} className="shrink-0 text-[var(--inno-accent)]" aria-hidden="true" />
				<span className={cn("min-w-0 truncate", compact ? "text-xs" : "text-inno-caption font-medium")}>{answer.answer?.trim() || viaChatLabel}</span>
			</span>
		);
	}
	const indexes = selectedOptionIndexes(question, answer);
	if (!indexes.length) {
		const fallback = answerTextSummary(answer, viaChatLabel);
		return fallback ? <span className="min-w-0 truncate text-inno-caption font-medium text-[var(--inno-text)]">{fallback}</span> : null;
	}
	const attachFlight = indexes.length === 1 && flightBadgeRef;
	return (
		<span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
			{indexes.map((optIndex) => {
				const opt = question.options[optIndex]!;
				return (
					<span key={opt.label} className="inline-flex min-w-0 items-center gap-1.5 text-[var(--inno-text)]">
						<span ref={attachFlight ? flightBadgeRef : undefined} className="inline-flex shrink-0 items-center">
							<OptionLetterBadge index={optIndex} selected size="sm" />
						</span>
						<span className={cn("min-w-0 break-words", compact ? "truncate text-xs" : "text-inno-caption font-medium")}>{opt.label}</span>
					</span>
				);
			})}
		</span>
	);
}

function ArchivedQuestionDetails({
	question,
	answer,
	viaChatLabel,
}: {
	question: QuestionData;
	answer: QuestionAnswer | undefined;
	viaChatLabel: string;
}) {
	const reduced = useReducedMotionConfig();
	const indexes = selectedOptionIndexes(question, answer);
	const selectedSet = new Set(indexes);
	const previewText = answer?.preview
		?? (indexes.length === 1 ? question.options[indexes[0]!]?.preview : undefined);
	// Match prototype `.details`: show the full prompt and every option A–D with
	// selected rows highlighted and unselected rows dimmed at 0.78 opacity.
	// Slide downward from y: -4 so expanding inside the scrollable card never
	// inflates scrollHeight past clientHeight and flashes a scrollbar.
	return (
		<motion.div
			initial={reduced ? false : { opacity: 0, y: -5 }}
			animate={{ opacity: 1, y: 0 }}
			transition={reduced ? { duration: 0 } : { duration: 0.24, delay: 0.042, ease: MOTION_SHEET_EASE }}
			className="min-w-0 space-y-1"
		>
			<MarkdownArtifact
				compact
				plainCode
				className="inno-question-prompt px-2 py-2 text-sm! font-semibold! leading-[1.65]! text-[var(--q-dark)]!"
				content={normalizeMarkdownMath(question.question)}
			/>
			{answer?.kind === "custom" && answer.answer?.trim() ? (
				<div className="flex items-start gap-2 rounded-[11px] bg-[var(--q-fill)] px-3 py-[11px] text-[13px] leading-[1.55] text-[var(--q-dark)]">
					<PencilLine size={14} className="mt-[3px] shrink-0 text-[var(--q-accent)]" aria-hidden="true" />
					<span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{answer.answer.trim()}</span>
				</div>
			) : answer?.kind === "chat" ? (
				<div className="flex items-center gap-2 rounded-[11px] bg-[var(--q-fill)] px-3 py-[11px] text-[13px] text-[var(--q-second)]">
					<MessageCircle size={14} className="shrink-0 text-[var(--q-accent)]" aria-hidden="true" />
					<span>{answer.answer?.trim() || viaChatLabel}</span>
				</div>
			) : null}
			<div className="space-y-[3px]">
				{question.options.map((opt, optIndex) => (
					<OptionRow
						key={opt.label}
						label={opt.label}
						description={opt.description}
						selected={selectedSet.has(optIndex)}
						multi={question.multiSelect === true}
						letterIndex={optIndex}
						readOnly
						compact
					/>
				))}
			</div>
			{previewText ? (
				<div className="mx-1.5 mt-1 min-w-0 rounded-[14px] bg-[var(--q-wash)] px-4 py-[15px]">
					<pre className="whitespace-pre-wrap break-words font-mono text-xs leading-[1.8] text-[var(--q-dark)] [overflow-wrap:anywhere]">{previewText}</pre>
				</div>
			) : null}
		</motion.div>
	);
}

/** Read-only counterpart to the pending questionnaire. While the turn is still
 *  running, 1- and 4-question submissions default to collapsed and 2–3-question
 *  submissions open their expandable per-question archive; once the turn
 *  finishes (`autoCollapse`), all cards collapse to a compact summary row. */
export function AnsweredQuestionCard({
	questionnaire,
	restored = false,
	createdAt,
	collapsible = false,
	autoCollapse = true,
	animateReceipt = false,
}: {
	questionnaire: AnsweredQuestionnaire;
	restored?: boolean;
	createdAt?: string;
	collapsible?: boolean;
	/** Automatically collapse into the compact summary once the turn finishes streaming. */
	autoCollapse?: boolean;
	/** Play the QuestionMeter icon pop/draw animation on live submission only; never replay on history load or session switch. */
	animateReceipt?: boolean;
}) {
	const { t, i18n } = useTranslation();
	const reduced = useReducedMotionConfig();
	const cardIdPrefix = useId();
	const questionCount = questionnaire.questions.length;
	const defaultExpandedWhileActive = questionCount === 2 || questionCount === 3;

	const [activeTab, setActiveTab] = useState(0);
	const [userOpenOverride, setUserOpenOverride] = useState<boolean | null>(null);
	const [expandedEntry, setExpandedEntry] = useState<number | null>(null);
	const containerRef = useRef<HTMLDivElement | null>(null);
	const flightBadgeRef = useRef<HTMLSpanElement | null>(null);
	const prevAutoCollapseRef = useRef(autoCollapse);
	// Play the receipt animation only once on live submission; never replay it
	// when loading history or toggling expand/collapse. Restrict the session-switch
	// guard to the QuestionMeter icon so summary text keeps its existing fade-in.
	const hasPlayedReceiptRef = useRef(restored);
	const shouldAnimateReceipt = !hasPlayedReceiptRef.current;
	const shouldAnimateMeter = shouldAnimateReceipt && animateReceipt;

	useEffect(() => {
		hasPlayedReceiptRef.current = true;
	}, []);

	useEffect(() => {
		if (!prevAutoCollapseRef.current && autoCollapse) {
			setUserOpenOverride(null);
			setExpandedEntry(null);
		}
		prevAutoCollapseRef.current = autoCollapse;
	}, [autoCollapse]);

	const effectiveOpen = collapsible
		? (userOpenOverride ?? (autoCollapse ? false : defaultExpandedWhileActive))
		: true;

	const singleAnswer = questionnaire.result.answers.find((item) => item.questionIndex === 0);
	const singleFlightLabel = questionCount === 1 && singleAnswer?.kind === "option" && singleAnswer.answer
		? singleAnswer.answer
		: undefined;

	useLayoutEffect(() => {
		if (collapsible && !effectiveOpen && singleFlightLabel) {
			const cardEl = containerRef.current?.querySelector<HTMLElement>(".inno-question-card") ?? null;
			consumeBadgeFlight(singleFlightLabel, flightBadgeRef.current, Boolean(reduced), cardEl);
		}
	}, [collapsible, effectiveOpen, singleFlightLabel, reduced]);

	const headerOf = (index: number) => resolveQuestionHeader(
		questionnaire.questions[index]?.header ?? "",
		t("question.shortTab", { index: index + 1 }),
	);
	const askedAt = createdAt ? new Date(createdAt) : undefined;
	const askedTime = askedAt && Number.isFinite(askedAt.getTime())
		? new Intl.DateTimeFormat(i18n?.language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(askedAt)
		: undefined;
	const statusLabel = t(restored ? "question.submitted" : "question.answered");

	const handleOpenChange = (next: boolean) => {
		setUserOpenOverride(next);
		if (!next) setExpandedEntry(null);
	};

	const handleContainerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.key === "Escape" && collapsible && effectiveOpen) {
			event.preventDefault();
			event.stopPropagation();
			handleOpenChange(false);
			requestAnimationFrame(() => {
				const trigger = containerRef.current?.querySelector<HTMLButtonElement>("button[aria-expanded]");
				trigger?.focus();
			});
		}
	};

	const toggleEntry = (index: number) => {
		setExpandedEntry((prev) => (prev === index ? null : index));
	};

	if (collapsible && !questionnaire.result.cancelled) {
		if (questionCount === 1) {
			const singleQuestion = questionnaire.questions[0]!;
			const label = headerOf(0);
			const summaryText = answerTextSummary(singleAnswer, t("question.answeredViaChat"));
			const collapsedSummary = (
				<motion.span
					initial={shouldAnimateReceipt && !reduced ? { opacity: 0 } : false}
					animate={{ opacity: 1 }}
					transition={shouldAnimateReceipt && !reduced ? { duration: 0.215, delay: 0.115, ease: MOTION_EASE } : { duration: 0 }}
					className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
				>
					<QuestionMeter count={1} total={1} animateReceipt={shouldAnimateMeter} />
					<Tooltip label={label} onlyWhenTruncated>
						<span className="max-w-[32%] shrink-0 truncate text-inno-caption font-medium text-[var(--q-second)]">{label}</span>
					</Tooltip>
					{summaryText ? <span className="sr-only">：</span> : null}
					<span className="relative flex min-w-0 flex-1 items-center pl-3 before:absolute before:left-0 before:h-[13px] before:w-px before:bg-[var(--q-line)] before:content-['']">
						<AnswerInlineChips
							question={singleQuestion}
							answer={singleAnswer}
							viaChatLabel={t("question.answeredViaChat")}
							unansweredLabel={t("question.unanswered")}
							flightBadgeRef={flightBadgeRef}
						/>
					</span>
					<span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-normal">
						{askedTime ? <time dateTime={createdAt} className="text-[var(--q-muted)]">{askedTime}</time> : null}
						<span className="sr-only">{statusLabel}</span>
						<ChevronDown size={14} className="shrink-0 text-[var(--q-muted)] transition-transform duration-200" aria-hidden="true" />
					</span>
				</motion.span>
			);
			const expandedHeader = (
				<Button
					variant="ghost"
					size="sm"
					className={cn(EXPANDED_HEADER_CLASS, "[background:linear-gradient(90deg,var(--q-wash),var(--q-paper))] enabled:hover:text-[var(--q-dark)]")}
					aria-expanded={true}
					aria-label={t("question.collapse", "收起问卷")}
					onClick={() => handleOpenChange(false)}
				>
					<QuestionMeter count={1} total={1} />
					<Tooltip label={label} onlyWhenTruncated>
						<span className="min-w-0 truncate text-inno-caption font-medium text-[var(--q-dark)]">{label}</span>
					</Tooltip>
					<span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-normal text-[var(--q-muted)]">
						{askedTime ? <time dateTime={createdAt} className="text-[var(--q-muted)]">{askedTime}</time> : null}
						<span>{statusLabel}</span>
						<ChevronDown size={14} className="shrink-0 rotate-180 text-[var(--q-accent)] transition-transform duration-200" aria-hidden="true" />
					</span>
				</Button>
			);
			return (
				<div ref={containerRef} onKeyDown={handleContainerKeyDown}>
					<QuestionCard
						questions={questionnaire.questions}
						activeTab={0}
						onTabChange={setActiveTab}
						isAnswered={() => Boolean(singleAnswer)}
						completed
						restored={restored}
						createdAt={createdAt}
						open={effectiveOpen}
						onOpenChange={handleOpenChange}
						collapsedSummary={collapsedSummary}
						expandedHeader={expandedHeader}
						bodyClassName="px-[10px] pb-[12px] pt-[6px]"
					>
						<ArchivedQuestionDetails
							question={singleQuestion}
							answer={singleAnswer}
							viaChatLabel={t("question.answeredViaChat")}
						/>
					</QuestionCard>
				</div>
			);
		}

		const multiSummaryText = questionnaire.questions
			.map((_, idx) => {
				const entry = questionnaire.result.answers.find((item) => item.questionIndex === idx);
				return answerTextSummary(entry, t("question.answeredViaChat")) || headerOf(idx);
			})
			.join(" · ");

		const summaryClass = "flex min-w-0 flex-1 items-center gap-2.5 text-left text-inno-caption";
		const summaryInner = (
			<>
				<QuestionMeter count={questionCount} total={questionCount} animateReceipt={shouldAnimateMeter} />
				<span className="min-w-0 flex-1 truncate font-medium text-[var(--q-dark)]" title={multiSummaryText}>{multiSummaryText}</span>
				<span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-normal text-[var(--q-muted)]">
					{askedTime ? <time dateTime={createdAt}>{askedTime}</time> : null}
					<span>{statusLabel} · {t("question.questionCount", "{{count}} 题", { count: questionCount })}</span>
					<ChevronDown size={14} className="shrink-0 text-[var(--q-muted)]" aria-hidden="true" />
				</span>
			</>
		);
		const collapsedSummary = shouldAnimateReceipt && !reduced
			? <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.215, delay: 0.115, ease: MOTION_EASE }} className={summaryClass}>{summaryInner}</motion.span>
			: <span className={summaryClass}>{summaryInner}</span>;

		const expandedHeader = (
			<Button
				variant="ghost"
				size="sm"
				className={cn(EXPANDED_HEADER_CLASS, "[background:linear-gradient(105deg,color-mix(in_srgb,var(--q-green-bg)_40%,var(--q-paper)),var(--q-paper))] enabled:hover:text-[var(--q-dark)]")}
				aria-expanded={true}
				aria-label={t("question.collapse", "收起问卷")}
				onClick={() => handleOpenChange(false)}
			>
				<QuestionMeter count={questionCount} total={questionCount} animateReceipt={shouldAnimateMeter} />
				<span className="text-inno-caption font-medium text-[var(--q-dark)]">{statusLabel}</span>
				<span className="text-xs font-normal text-[var(--q-muted)]">
					{t("question.questionCount", "{{count}} 题", { count: questionCount })}
				</span>
				<span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-normal text-[var(--q-muted)]">
					{askedTime ? <time dateTime={createdAt} className="text-[var(--q-muted)]">{askedTime}</time> : null}
					<span>{t("question.collapseShort", "收起")}</span>
					<ChevronDown size={14} className="shrink-0 rotate-180 text-[var(--q-muted)] transition-transform duration-[220ms] [transition-timing-function:cubic-bezier(0.19,0.78,0.2,1)] motion-reduce:transition-none" aria-hidden="true" />
				</span>
			</Button>
		);

		return (
			<div ref={containerRef} onKeyDown={handleContainerKeyDown}>
				<QuestionCard
					questions={questionnaire.questions}
					activeTab={activeTab}
					onTabChange={setActiveTab}
					isAnswered={(index) => questionnaire.result.answers.some((item) => item.questionIndex === index)}
					completed
					restored={restored}
					createdAt={createdAt}
					open={effectiveOpen}
					onOpenChange={handleOpenChange}
					transitionKey={expandedEntry}
					collapsedSummary={collapsedSummary}
					expandedHeader={expandedHeader}
					bodyClassName="space-y-0 p-0"
				>
					{/* Slide entries downward from y: -4 instead of upward from y: +8 so the last
					    row never inflates scrollHeight past clientHeight and flashes a scrollbar. */}
					<div className="max-h-[min(65svh,530px)] space-y-0.5 overflow-y-auto overscroll-contain px-[10px] pb-[10px] pt-[6px]">
						{questionnaire.questions.map((item, idx) => {
							const itemAnswer = questionnaire.result.answers.find((entry) => entry.questionIndex === idx);
							const entryOpen = expandedEntry === idx;
							const entryLabel = headerOf(idx);
							const entryId = `${cardIdPrefix}-entry-${idx}`;
							const pickedIndexes = selectedOptionIndexes(item, itemAnswer);
							const answerText = answerTextSummary(itemAnswer, t("question.answeredViaChat")) || t("question.unanswered");
							const leading = itemAnswer?.kind === "custom" && itemAnswer.answer?.trim()
								? <PencilLine size={15} className="shrink-0 text-[var(--q-muted)]" aria-hidden="true" />
								: itemAnswer?.kind === "chat"
									? <MessageCircle size={15} className="shrink-0 text-[var(--q-muted)]" aria-hidden="true" />
									: pickedIndexes.length > 0
										? (
											<span className="flex max-w-[36%] shrink-0 flex-wrap items-center gap-1">
												{pickedIndexes.map((optIndex) => (
													<OptionLetterBadge
														key={optIndex}
														index={optIndex}
														selected
														size="sm"
														className={optIndex < 26 ? "h-[21px] w-[21px]" : "h-[21px] min-w-[21px]"}
													/>
												))}
											</span>
										)
										: null;
							return (
								<motion.div
									key={idx}
									initial={reduced ? false : { opacity: 0, y: -5 }}
									animate={{ opacity: 1, y: 0 }}
									transition={reduced ? { duration: 0 } : { duration: 0.26, delay: 0.04 + Math.min(idx, 4) * 0.035, ease: MOTION_SHEET_EASE }}
								>
									<button
										type="button"
										aria-expanded={entryOpen}
										aria-controls={entryId}
										onClick={() => toggleEntry(idx)}
										className={cn(
											"group/q-entry flex min-h-[48px] w-full cursor-pointer items-center gap-[13px] rounded-[11px] px-[9px] py-3 text-left transition-[background-color,color,transform,scale] duration-[170ms] ease-[cubic-bezier(0.2,0.78,0.19,1)] active:bg-[color-mix(in_srgb,var(--q-dark)_6%,var(--q-paper))] motion-safe:active:scale-[0.985] motion-reduce:transition-none focus-visible:outline-none focus-visible:shadow-inno-ring",
											entryOpen ? "bg-[var(--q-hover)]" : "hover:bg-[var(--q-hover)]",
										)}
									>
										{leading}
										<Tooltip label={entryLabel} onlyWhenTruncated>
											<span className="max-w-[34%] shrink-0 truncate text-xs text-[var(--q-muted)]">{entryLabel}</span>
										</Tooltip>
										<span className={cn(
											"min-w-0 flex-1 whitespace-pre-wrap break-words text-sm",
											itemAnswer ? "font-medium text-[var(--q-dark)]" : "font-normal text-[var(--q-muted)]",
										)}>
											{answerText}
										</span>
										<ChevronRight
											size={14}
											className={cn(
												"ml-auto shrink-0 text-[var(--q-muted)] transition-transform duration-[220ms] [transition-timing-function:cubic-bezier(0.19,0.78,0.2,1)] motion-reduce:transition-none",
												entryOpen && "rotate-90",
											)}
											aria-hidden="true"
										/>
									</button>
									{entryOpen ? (
										<div id={entryId} className="mx-1 mb-3 mt-1.5">
											<ArchivedQuestionDetails
												question={item}
												answer={itemAnswer}
												viaChatLabel={t("question.answeredViaChat")}
											/>
										</div>
									) : null}
								</motion.div>
							);
						})}
					</div>
				</QuestionCard>
			</div>
		);
	}

	const question = questionnaire.questions[activeTab]!;
	const answer = questionnaire.result.answers.find((item) => item.questionIndex === activeTab);
	const selectedLabels = new Set(answer?.selected ?? (answer?.kind === "option" && answer.answer ? [answer.answer] : []));
	const cardBody = (
		<div className="min-w-0 space-y-2">
			<MarkdownArtifact compact plainCode className="inno-question-prompt text-[var(--inno-text)]" content={normalizeMarkdownMath(question.question)} />
			<div className="space-y-1.5">
				{question.options.map((option, optIndex) => (
					<OptionRow
						key={option.label}
						label={option.label}
						description={option.description}
						selected={selectedLabels.has(option.label)}
						multi={question.multiSelect === true}
						letterIndex={optIndex}
						readOnly
					/>
				))}
			</div>
			{answer?.kind === "custom" && answer.answer ? (
				<div className="flex items-start gap-2 rounded-xl border border-[color-mix(in_srgb,var(--inno-accent)_40%,var(--inno-border))] bg-[var(--inno-accent-soft)] px-3 py-2 text-xs text-[var(--inno-text)] whitespace-pre-wrap break-words">
					<PencilLine size={13} className="mt-[2px] shrink-0 text-[var(--inno-accent)]" aria-hidden="true" />
					<span className="min-w-0 flex-1">{answer.answer}</span>
				</div>
			) : null}
			{answer?.kind === "chat" ? (
				<div className="text-xs text-[var(--inno-text-muted)]">{answer.answer ?? t("question.answeredViaChat")}</div>
			) : null}
		</div>
	);
	return (
		<QuestionCard
			questions={questionnaire.questions}
			activeTab={activeTab}
			onTabChange={setActiveTab}
			isAnswered={(index) => questionnaire.result.answers.some((item) => item.questionIndex === index)}
			completed={!questionnaire.result.cancelled}
			cancelled={questionnaire.result.cancelled}
			embedded={questionnaire.result.cancelled}
			restored={restored}
			createdAt={createdAt}
		>
			{cardBody}
		</QuestionCard>
	);
}
