import { useTranslation } from "react-i18next";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { motion, useReducedMotionConfig } from "motion/react";
import { ChevronDown, ChevronRight, MessageCircle } from "lucide-react";
import { readQuestions } from "../../utils/questionnaire.js";
import type { CancelledQuestion, QuestionData } from "../../types/chat.js";
import { normalizeMarkdownMath } from "../../utils/markdown-math.js";
import { MarkdownArtifact } from "../MarkdownArtifact.js";
import { Button, Checkbox, cn, Radio } from "../ui/index.js";
import { QuestionCard } from "./QuestionCard.js";
import {
	consumeQuestionDismissExit,
	EXPANDED_HEADER_CLASS,
	MOTION_SHEET_EASE,
	OptionLetterBadge,
	resolveQuestionHeader,
} from "./QuestionPrimitives.js";

// Pure, props-driven cancelled questionnaire card (no store/api imports allowed).
const NOOP_TAB = () => {};

function CancelledQuestionOptions({
	question,
}: {
	question: QuestionData;
}) {
	const reduced = useReducedMotionConfig();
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
			<div className="space-y-[3px]">
				{question.options.map((option, optIndex) => (
					<div
						key={option.label}
						className="flex w-full min-w-0 items-start gap-[13px] rounded-[13px] p-[9px] text-left text-[var(--q-dark)] opacity-[0.78]"
					>
						{/* Preserve disabled selection semantics for assistive tech without leaving an empty right-side radio slot. */}
						{question.multiSelect === true
							? <Checkbox className="sr-only" checked={false} disabled readOnly aria-label={option.label} />
							: <Radio className="sr-only" checked={false} disabled readOnly aria-label={option.label} />}
						<OptionLetterBadge
							index={optIndex}
							size="md"
							className={optIndex < 26 ? "h-[27px] w-[27px] self-center" : "h-[27px] min-w-[27px] self-center"}
						/>
						<div className="min-w-0 flex-1 self-center">
							<MarkdownArtifact
								compact
								plainCode
								className="inno-question-option-label text-[13.5px]! font-medium! leading-[1.45]! text-[var(--q-dark)]!"
								content={normalizeMarkdownMath(option.label)}
							/>
							{option.description ? (
								<MarkdownArtifact
									compact
									plainCode
									className="inno-question-option-desc mt-0.5 text-[12.5px]! leading-[1.52]! text-[var(--q-second)]!"
									content={normalizeMarkdownMath(option.description)}
								/>
							) : null}
						</div>
					</div>
				))}
			</div>
		</motion.div>
	);
}

/** Read-only card for cancelled questionnaires, aligned with prototype `record()`:
 *  a 52px header matching the collapsed strip and vertical collapsible entries. */
export function CancelledQuestionCard({ question }: { question: CancelledQuestion }) {
	const { t, i18n } = useTranslation();
	const reduced = useReducedMotionConfig();
	const cardIdPrefix = useId();
	const cardRef = useRef<HTMLDivElement | null>(null);
	const [open, setOpen] = useState(false);
	const [expandedEntry, setExpandedEntry] = useState<number | null>(null);
	const questions = readQuestions(question.params);

	useLayoutEffect(() => {
		consumeQuestionDismissExit(question.questionId, cardRef.current, Boolean(reduced));
	}, [question.questionId, reduced]);

	if (!questions.length) return null;

	const headerOf = (index: number) => resolveQuestionHeader(
		questions[index]?.header ?? "",
		t("question.shortTab", { index: index + 1 }),
	);
	const summaryText = questions.map((_, idx) => headerOf(idx)).join(" · ");
	const askedAt = question.createdAt ? new Date(question.createdAt) : undefined;
	const askedTime = askedAt && Number.isFinite(askedAt.getTime())
		? new Intl.DateTimeFormat(i18n?.language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(askedAt)
		: undefined;
	const cancelledLabel = t("question.cancelled");
	const countLabel = questions.length > 1
		? t("question.questionCount", "{{count}} 题", { count: questions.length })
		: null;

	const handleOpenChange = (next: boolean) => {
		setOpen(next);
		if (!next) setExpandedEntry(null);
	};

	const handleContainerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.key === "Escape" && open) {
			event.preventDefault();
			event.stopPropagation();
			handleOpenChange(false);
			requestAnimationFrame(() => {
				const trigger = cardRef.current?.querySelector<HTMLButtonElement>("button[aria-expanded]");
				trigger?.focus();
			});
		}
	};

	const toggleEntry = (index: number) => {
		setExpandedEntry((prev) => (prev === index ? null : index));
	};

	const collapsedSummary = (
		<span className="flex min-w-0 flex-1 items-center gap-2.5 text-left text-inno-caption">
			<MessageCircle size={16} className="shrink-0 text-[var(--q-muted)]" aria-hidden="true" />
			<span className="min-w-0 flex-1 truncate font-medium text-[var(--q-dark)]" title={summaryText}>
				{summaryText}
			</span>
			<span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-normal text-[var(--q-muted)]">
				{askedTime ? <time dateTime={question.createdAt}>{askedTime}</time> : null}
				<span>{countLabel ? `${cancelledLabel} · ${countLabel}` : cancelledLabel}</span>
				<ChevronDown size={14} className="shrink-0 text-[var(--q-muted)]" aria-hidden="true" />
			</span>
		</span>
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
			<MessageCircle size={16} className="shrink-0 text-[var(--q-muted)]" aria-hidden="true" />
			<span className="text-inno-caption font-medium text-[var(--q-dark)]">{cancelledLabel}</span>
			{countLabel ? <span className="text-xs font-normal text-[var(--q-muted)]">{countLabel}</span> : null}
			<span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-normal text-[var(--q-muted)]">
				{askedTime ? <time dateTime={question.createdAt}>{askedTime}</time> : null}
				<span>{t("question.collapseShort", "收起")}</span>
				<ChevronDown size={14} className="shrink-0 rotate-180 text-[var(--q-muted)] transition-transform duration-[220ms] [transition-timing-function:cubic-bezier(0.19,0.78,0.2,1)] motion-reduce:transition-none" aria-hidden="true" />
			</span>
		</Button>
	);

	return (
		<QuestionCard
			cardRef={cardRef}
			onKeyDown={handleContainerKeyDown}
			questions={questions}
			activeTab={0}
			onTabChange={NOOP_TAB}
			isAnswered={() => false}
			cancelled
			createdAt={question.createdAt}
			open={open}
			onOpenChange={handleOpenChange}
			transitionKey={expandedEntry}
			collapsedSummary={collapsedSummary}
			expandedHeader={expandedHeader}
			bodyClassName="space-y-0 p-0"
		>
			{questions.length === 1 ? (
				<div className="px-[10px] pb-[12px] pt-[6px]">
					<CancelledQuestionOptions question={questions[0]!} />
				</div>
			) : (
				<div className="max-h-[min(65svh,530px)] space-y-0.5 overflow-y-auto overscroll-contain px-[10px] pb-[10px] pt-[6px]">
					{questions.map((item, idx) => {
						const entryOpen = expandedEntry === idx;
						const entryId = `${cardIdPrefix}-entry-${idx}`;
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
									<span className="shrink-0 text-[length:var(--inno-font-size-micro)] tabular-nums text-[var(--q-muted)]">
										{String(idx + 1).padStart(2, "0")}
									</span>
									<span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--q-dark)]">
										{headerOf(idx)}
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
										<CancelledQuestionOptions question={item} />
									</div>
								) : null}
							</motion.div>
						);
					})}
				</div>
			)}
		</QuestionCard>
	);
}
