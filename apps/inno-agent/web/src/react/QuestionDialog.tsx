import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { motion, useReducedMotion } from "motion/react";
import { Check, ChevronRight, Code2, MessageCircle, PencilLine } from "lucide-react";
import type { PendingQuestion, QuestionAnswer, QuestionData, QuestionnaireResult } from "../types/chat.js";
import { useChatStore } from "../stores/chat-store.js";
import { normalizeMarkdownMath } from "../utils/markdown-math.js";
import { MarkdownArtifact } from "./MarkdownArtifact.js";
import { OptionRow } from "./chat/AnsweredQuestionCard.js";
import {
	buildNextBlankIndex,
	captureBadgeFlight,
	captureQuestionDismissExit,
	clearPendingQuestionDismiss,
	markPendingQuestionDismiss,
	MOTION_EASE,
	MOTION_WASH_EASE,
	OptionLetterBadge,
	resolveQuestionHeader,
} from "./chat/QuestionPrimitives.js";
import { Button, cn, Collapsible, hasOpenModalDialog, Textarea } from "./ui/index.js";
import { QuestionCard } from "./chat/QuestionCard.js";

// Re-exported so existing import sites keep working; the component itself
// lives in the pure chat/ module (no store/api imports allowed there).

function toggleOptionAnswer(
	q: QuestionData,
	questionIndex: number,
	answer: QuestionAnswer | undefined,
	customDraft: string,
	label: string,
): QuestionAnswer {
	const isMulti = q.multiSelect === true;
	const selectedLabels = new Set(answer?.selected ?? (answer?.kind === "option" && answer.answer ? [answer.answer] : []));
	const customAnswer = customDraft.trim();
	if (isMulti) {
		const next = new Set(selectedLabels);
		if (next.has(label)) next.delete(label);
		else next.add(label);
		if (next.size === 0) {
			return customAnswer
				? { questionIndex, question: q.question, kind: "custom", answer: customAnswer }
				: { questionIndex, question: q.question, kind: "multi", answer: null, selected: [] };
		}
		return {
			questionIndex,
			question: q.question,
			kind: "multi",
			answer: null,
			selected: Array.from(next),
		};
	}
	if (selectedLabels.has(label)) {
		return customAnswer
			? { questionIndex, question: q.question, kind: "custom", answer: customAnswer }
			: { questionIndex, question: q.question, kind: "option", answer: null };
	}
	return {
		questionIndex,
		question: q.question,
		kind: "option",
		answer: label,
		preview: q.options.find((o) => o.label === label)?.preview,
	};
}

function highlightPreviewCode(code: string) {
	const parts = code.split(/(\b(?:int|print|input|str)\b)/g);
	return parts.map((part, idx) => (
		/^(?:int|print|input|str)$/.test(part)
			? <span key={idx} className="text-[var(--inno-accent)]">{part}</span>
			: <span key={idx}>{part}</span>
	));
}

// Memoized so typing in the custom answer textarea never re-renders A–D options
// or restarts any Framer Motion animations on them.
const QuestionOptionsList = memo(function QuestionOptionsList({
	q,
	optionGroupId,
	selectedKey,
	direction,
	isFirstMount,
	reduced,
	onToggleLabel,
	onFocusOption,
}: {
	q: QuestionData;
	optionGroupId: string;
	selectedKey: string;
	direction: number;
	isFirstMount: boolean;
	reduced: boolean;
	onToggleLabel: (label: string) => void;
	onFocusOption: (index: number) => void;
}) {
	const { t } = useTranslation();
	const isMulti = q.multiSelect === true;
	const selectedLabels = new Set(selectedKey ? selectedKey.split("\u0000") : []);
	const selectedIndex = isMulti ? -1 : q.options.findIndex((opt) => selectedLabels.has(opt.label));
	const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
	const prevSelectedIndexRef = useRef<number | null>(null);
	const [wash, setWash] = useState<{
		top: number;
		height: number;
		visible: boolean;
		instant: boolean;
		fadeIn: boolean;
		mounted: boolean;
	}>({
		top: 0,
		height: 0,
		visible: false,
		instant: true,
		fadeIn: false,
		mounted: false,
	});

	// Keep the single-select highlight wash as a z-0 sibling behind the z-10 options
	// list; placing layoutId inside each option <label> let a downward slide paint
	// over earlier sibling options whenever Framer Motion / :active created a stacking context.
	useLayoutEffect(() => {
		if (isMulti) {
			prevSelectedIndexRef.current = null;
			return;
		}
		const prevIdx = prevSelectedIndexRef.current;
		prevSelectedIndexRef.current = selectedIndex;
		const rowEl = selectedIndex >= 0 ? rowRefs.current[selectedIndex] : null;
		if (!rowEl) {
			setWash((cur) => (cur.visible ? { ...cur, visible: false, instant: false, fadeIn: false } : cur));
			return;
		}
		const measure = (instant: boolean, fadeIn: boolean) => {
			const top = rowEl.offsetTop;
			const height = rowEl.offsetHeight;
			setWash((cur) => (
				cur.mounted && cur.visible && cur.top === top && cur.height === height && cur.instant === instant && cur.fadeIn === fadeIn
					? cur
					: { top, height, visible: true, instant, fadeIn, mounted: true }
			));
		};
		// Snap directly when mounting with a selection; fade in from unselected; glide on A -> B switches.
		const fromMount = prevIdx === null;
		const fromUnselected = prevIdx !== null && prevIdx < 0;
		measure(fromMount || fromUnselected || prevIdx === selectedIndex, fromUnselected);
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(() => measure(true, false));
		observer.observe(rowEl);
		return () => observer.disconnect();
	}, [isMulti, selectedIndex, q.options]);

	const useSharedWash = !isMulti;
	return (
		<div className="relative isolate min-w-0">
			{useSharedWash && wash.mounted ? (
				<motion.span
					data-option-wash="true"
					aria-hidden="true"
					initial={{ y: wash.top, height: wash.height, opacity: wash.fadeIn || !wash.visible ? 0 : 1 }}
					animate={{ y: wash.top, height: wash.height, opacity: wash.visible ? 1 : 0 }}
					transition={
						reduced
							? { duration: 0 }
							: wash.instant
								? { y: { duration: 0 }, height: { duration: 0 }, opacity: { duration: 0.16, ease: MOTION_EASE } }
								: {
									y: { duration: 0.31, ease: MOTION_WASH_EASE },
									height: { duration: 0.31, ease: MOTION_WASH_EASE },
									opacity: { duration: 0.16, ease: MOTION_EASE },
								}
					}
					className="pointer-events-none absolute inset-x-0 top-0 z-0 rounded-[13px] [background:linear-gradient(108deg,var(--q-sel,var(--inno-accent-soft)),color-mix(in_srgb,var(--q-fill,var(--inno-accent-soft))_76%,var(--q-paper,var(--inno-surface))))]"
				/>
			) : null}
			<div
				className="relative z-10 min-w-0 space-y-[3px]"
				role="group"
				aria-label={t(isMulti ? "question.multiSelect" : "question.singleSelect")}
			>
				{q.options.map((opt, i) => (
					<motion.div
						key={opt.label}
						ref={(node) => { rowRefs.current[i] = node; }}
						initial={
							reduced
								? false
								: isFirstMount
									? { opacity: 0, y: 6 }
									: { opacity: 0.15, x: direction * 12 }
						}
						animate={{ opacity: 1, x: 0, y: 0 }}
						transition={
							reduced
								? { duration: 0 }
								: isFirstMount
									? { duration: 0.31, delay: 0.052 + i * 0.036, ease: MOTION_EASE }
									: { duration: 0.238, delay: 0.016 + Math.min(i, 4) * 0.023, ease: MOTION_EASE }
						}
					>
						<OptionRow
							label={opt.label}
							description={opt.description}
							selected={selectedLabels.has(opt.label)}
							multi={isMulti}
							groupName={optionGroupId}
							letterIndex={i}
							externalSelectedBg={useSharedWash}
							onSelect={() => onToggleLabel(opt.label)}
							onFocus={() => onFocusOption(i)}
						/>
					</motion.div>
				))}
			</div>
		</div>
	);
});

function QuestionTab({
	q,
	questionIndex,
	answer,
	onAnswer,
	focusedOption,
	onFocusOption,
	customDraft,
	onCustomDraftChange,
	direction,
	isFirstMount,
}: {
	q: QuestionData;
	questionIndex: number;
	answer: QuestionAnswer | undefined;
	onAnswer: (a: QuestionAnswer) => void;
	focusedOption: number;
	onFocusOption: (tab: number, optionIndex: number) => void;
	customDraft: string;
	onCustomDraftChange: (text: string) => void;
	direction: number;
	isFirstMount: boolean;
}) {
	const { t } = useTranslation();
	const reduced = Boolean(useReducedMotion());
	const customId = useId();
	const optionGroupId = useId();
	const isMulti = q.multiSelect === true;
	const defaultPreview = q.options.find((o) => o.preview)?.preview;
	const hasPreview = Boolean(defaultPreview);
	const selectedKey = (answer?.selected ?? (answer?.kind === "option" && answer.answer ? [answer.answer] : [])).join("\u0000");
	// 选项优先：当前题已选了选项/多选时，文字输入框不生效
	const hasOptionAnswer = answer?.kind === "option" || answer?.kind === "multi";

	const latestRef = useRef({ q, questionIndex, answer, customDraft, onAnswer });
	latestRef.current = { q, questionIndex, answer, customDraft, onAnswer };

	const handleToggleLabel = useCallback((label: string) => {
		const cur = latestRef.current;
		cur.onAnswer(toggleOptionAnswer(cur.q, cur.questionIndex, cur.answer, cur.customDraft, label));
	}, []);

	const handleFocusOption = useCallback((optionIndex: number) => {
		onFocusOption(questionIndex, optionIndex);
	}, [onFocusOption, questionIndex]);

	// 输入即作答：文字非空且未选选项时立刻同步为 custom 答案；清空则撤回。
	// 草稿始终写入父组件（跨 tab 持久），但只在无选项答案时才成为正式答案。
	const handleCustomChange = (text: string) => {
		onCustomDraftChange(text);
		if (hasOptionAnswer) return; // 选项优先，文字不生效
		const trimmed = text.trim();
		if (trimmed) {
			onAnswer({ questionIndex, question: q.question, kind: "custom", answer: trimmed });
		} else if (answer?.kind === "custom") {
			// 文字清空：撤回 custom 作答
			onAnswer({ questionIndex, question: q.question, kind: "custom", answer: null });
		}
	};

	// Keep the preview pane populated when hovering/selecting an option without
	// its own preview (common when the model puts shared code on option 0 only).
	const selectedPreview = answer?.kind === "option" && answer.answer
		? q.options.find((o) => o.label === answer.answer)?.preview
		: undefined;
	const preview = hasPreview ? (q.options[focusedOption]?.preview ?? selectedPreview ?? defaultPreview) : undefined;

	return (
		<div className="min-w-0 space-y-3">
			<motion.div
				initial={reduced ? false : isFirstMount ? { opacity: 0, y: 6 } : { opacity: 0.15, x: direction * 9 }}
				animate={{ opacity: 1, x: 0, y: 0 }}
				transition={reduced ? { duration: 0 } : { duration: 0.225, ease: MOTION_EASE }}
				className="flex items-start justify-between gap-3 px-[11px]"
			>
				<MarkdownArtifact
					compact
					plainCode
					className="inno-question-prompt min-w-0 flex-1 text-[17px]! font-semibold! leading-[1.52]! tracking-[0.01em] text-[var(--q-dark)]! [html[data-ui-scale=compact]_&]:text-[15.5px]!"
					content={normalizeMarkdownMath(q.question)}
				/>
				<span className="shrink-0 pt-1 text-xs text-[var(--q-muted)]">
					{t(isMulti ? "question.typeMulti" : "question.typeSingle")}
				</span>
			</motion.div>

			<div className={hasPreview ? "grid min-w-0 gap-2 @min-[520px]:grid-cols-2" : "min-w-0"}>
				<QuestionOptionsList
					q={q}
					optionGroupId={optionGroupId}
					selectedKey={selectedKey}
					direction={direction}
					isFirstMount={isFirstMount}
					reduced={reduced}
					onToggleLabel={handleToggleLabel}
					onFocusOption={handleFocusOption}
				/>

				{hasPreview && preview ? (
					<div className="min-w-0 rounded-[14px] bg-[var(--q-wash)] px-4 py-[15px]">
						<div className="mb-3 flex items-center gap-[7px] text-xs font-medium text-[var(--q-second)]">
							<Code2 size={14} className="shrink-0 text-[var(--q-accent)]" aria-hidden="true" />
							<span className="font-medium text-[var(--q-accent)]">{t("question.preview")}</span>
						</div>
						<motion.pre
							key={preview}
							initial={reduced ? false : { opacity: 0.4, y: 3 }}
							animate={{ opacity: 1, y: 0 }}
							transition={reduced ? { duration: 0 } : { duration: 0.17, ease: MOTION_EASE }}
							className="whitespace-pre-wrap break-words font-mono text-inno-caption leading-[1.8] text-[var(--q-dark)] [overflow-wrap:anywhere]"
						>
							{highlightPreviewCode(preview)}
						</motion.pre>
					</div>
				) : null}
			</div>

			<div className="space-y-1.5 px-[9px]">
				<label htmlFor={customId} className="sr-only">{t("question.customAnswer")}</label>
				<div
					className={cn(
						"flex items-start gap-[9px] rounded-[10px] bg-[var(--q-wash)] px-[11px] py-[10px] transition-colors",
						hasOptionAnswer
							? "opacity-75"
							: "focus-within:bg-[var(--q-paper)] focus-within:outline-[1.5px] focus-within:outline-[var(--q-accent)] focus-within:outline-offset-0",
					)}
				>
					<PencilLine size={15} className="mt-[4px] shrink-0 text-[var(--q-muted)]" aria-hidden="true" />
					{/* Pure CSS grid auto-grow avoids post-paint `style.height = "auto"` flashes
					    that shifted A–D options on every keystroke; cap the sizer so the textarea
					    handles overflow scrolling natively and keeps the caret in view. */}
					<div className="grid min-w-0 flex-1">
						<div
							aria-hidden="true"
							className="invisible col-start-1 row-start-1 max-h-[124px] min-h-[25px] overflow-hidden whitespace-pre-wrap break-words text-[13.5px] font-normal leading-[1.65]"
						>
							{customDraft ? `${customDraft}\u200b` : " "}
						</div>
						<Textarea
							id={customId}
							variant="bare"
							rows={1}
							className="col-start-1 row-start-1 block h-full max-h-[124px] min-h-[25px] w-full resize-none overflow-y-auto text-[13.5px] leading-[1.65] text-[var(--q-dark)] placeholder:text-[var(--q-muted)] disabled:opacity-100"
							placeholder={hasOptionAnswer ? t("question.optionSelectedHint") : t("question.typeSomething")}
							value={customDraft}
							disabled={hasOptionAnswer}
							onChange={(e) => handleCustomChange(e.target.value)}
						/>
					</div>
				</div>
			</div>
		</div>
	);
}

export function QuestionDialog({ pending }: { pending: PendingQuestion }) {
	const { t } = useTranslation();
	const reduceMotion = useReducedMotion();
	const { questionId, params } = pending;
	const questions = params.questions;
	const rootRef = useRef<HTMLDivElement | null>(null);
	const primaryBtnRef = useRef<HTMLButtonElement | null>(null);
	const mountedRef = useRef(true);
	const hasFlippedRef = useRef(false);
	const prevTabForBtnRef = useRef(0);
	const prevCanContinueRef = useRef(false);
	const [activeTab, setActiveTab] = useState(0);
	const [tabDirection, setTabDirection] = useState(1);
	const [answers, setAnswers] = useState<Map<number, QuestionAnswer>>(new Map());
	const [focusedOptions, setFocusedOptions] = useState<number[]>(questions.map(() => 0));
	// 每个 tab 的自定义文字草稿，提升到外层避免切换 tab 丢失
	const [customDrafts, setCustomDrafts] = useState<Map<number, string>>(new Map());
	const [isDismissing, setIsDismissing] = useState(false);

	useLayoutEffect(() => {
		mountedRef.current = true;
		setIsDismissing(false);
		const rootEl = rootRef.current;
		return () => {
			mountedRef.current = false;
			const cardEl = rootEl?.querySelector<HTMLElement>(".inno-question-card") ?? null;
			captureQuestionDismissExit(questionId, cardEl);
		};
	}, [questionId]);

	const handleAnswer = useCallback((a: QuestionAnswer) => {
		setAnswers((prev) => {
			const next = new Map(prev);
			// custom/option 答案被撤回（answer 为 null）视为未答，移出 Map。
			// 否则 allAnswered 会把空答案误判为已答。
			if ((a.kind === "custom" || a.kind === "option") && a.answer === null) {
				next.delete(a.questionIndex);
			} else if (a.kind === "multi" && (!a.selected || a.selected.length === 0)) {
				next.delete(a.questionIndex);
			} else {
				next.set(a.questionIndex, a);
			}
			return next;
		});
	}, []);

	const handleTabChange = useCallback((nextIndex: number) => {
		if (nextIndex === activeTab || nextIndex < 0 || nextIndex >= questions.length) return;
		hasFlippedRef.current = true;
		setTabDirection(nextIndex > activeTab ? 1 : -1);
		setActiveTab(nextIndex);
	}, [activeTab, questions.length]);

	const handleDismiss = useCallback(() => {
		if (isDismissing) return;
		markPendingQuestionDismiss(questionId);
		if (pending.restored) setIsDismissing(true);
		void Promise.resolve(useChatStore.getState().dismissQuestion(questionId)).finally(() => {
			window.setTimeout(() => {
				if (!mountedRef.current) return;
				const state = useChatStore.getState() as { pendingQuestion?: PendingQuestion | null };
				if ("pendingQuestion" in state && state.pendingQuestion?.questionId !== questionId) return;
				clearPendingQuestionDismiss(questionId);
				setIsDismissing(false);
			}, 0);
		});
	}, [isDismissing, pending.restored, questionId]);

	const currentAnswered = answers.has(activeTab);
	const nextBlank = buildNextBlankIndex(activeTab, questions.length, (i) => answers.has(i));
	const allAnswered = nextBlank === -1;
	const canContinue = currentAnswered;

	// Pulse the persistent primary button only when it transitions disabled -> enabled
	// on the same tab (never remounting it or flashing across tab switches).
	useEffect(() => {
		const sameTab = prevTabForBtnRef.current === activeTab;
		const justEnabled = sameTab && !prevCanContinueRef.current && canContinue;
		prevTabForBtnRef.current = activeTab;
		prevCanContinueRef.current = canContinue;
		if (justEnabled && !reduceMotion && typeof primaryBtnRef.current?.animate === "function") {
			primaryBtnRef.current.animate(
				[
					{ opacity: 0.55, transform: "translateY(2px)" },
					{ opacity: 1, transform: "translateY(0)" },
				],
				{ duration: 240, easing: "cubic-bezier(0.2, 0.78, 0.19, 1)" },
			);
		}
	}, [activeTab, canContinue, reduceMotion]);

	const handleClick = useCallback(() => {
		if (!canContinue) return;
		if (nextBlank !== -1) {
			handleTabChange(nextBlank);
			return;
		}
		if (questions.length === 1) {
			const single = answers.get(0);
			if (single?.kind === "option" && single.answer) {
				const badges = rootRef.current?.querySelectorAll("[data-option-badge]") ?? [];
				const source = Array.from(badges).find((node) => node.getAttribute("data-option-badge") === single.answer) ?? null;
				const cardEl = rootRef.current?.querySelector<HTMLElement>(".inno-question-card") ?? null;
				captureBadgeFlight(single.answer, source, cardEl);
			}
		}
		const result: QuestionnaireResult = {
			answers: Array.from(answers.values()),
			cancelled: false,
		};
		void useChatStore.getState().submitQuestionResponse(questionId, result);
	}, [questionId, answers, canContinue, nextBlank, questions.length, handleTabChange]);

	const setFocusedForTab = useCallback((tab: number, optionIdx: number) => {
		setFocusedOptions((prev) => {
			const next = [...prev];
			next[tab] = optionIdx;
			return next;
		});
	}, []);

	const setCustomDraftForTab = useCallback((tab: number, text: string) => {
		setCustomDrafts((prev) => {
			const next = new Map(prev);
			next.set(tab, text);
			return next;
		});
	}, []);

	// Keyboard shortcuts scoped to this active questionnaire; ignored while typing
	// in form fields, composing via IME, holding modifiers, or inside modals.
	useEffect(() => {
		if (isDismissing) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.isComposing || event.altKey || event.repeat || hasOpenModalDialog()) return;
			const target = event.target instanceof Element ? event.target : null;
			if (target?.tagName === "TEXTAREA" && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
				if (canContinue) {
					event.preventDefault();
					handleClick();
				}
				return;
			}
			if (event.metaKey || event.ctrlKey) return;
			if (target && (target.matches("input:not([type='radio']):not([type='checkbox']),textarea,select") || (target as HTMLElement).isContentEditable)) {
				return;
			}
			const q = questions[activeTab];
			if (!q) return;
			if (/^[a-z]$/i.test(event.key)) {
				const idx = event.key.toUpperCase().charCodeAt(0) - 65;
				if (idx < q.options.length) {
					event.preventDefault();
					setFocusedForTab(activeTab, idx);
					handleAnswer(toggleOptionAnswer(q, activeTab, answers.get(activeTab), customDrafts.get(activeTab) ?? "", q.options[idx]!.label));
				}
				return;
			}
			if (/^[1-9]$/.test(event.key)) {
				const idx = Number(event.key) - 1;
				if (idx < q.options.length) {
					event.preventDefault();
					setFocusedForTab(activeTab, idx);
					handleAnswer(toggleOptionAnswer(q, activeTab, answers.get(activeTab), customDrafts.get(activeTab) ?? "", q.options[idx]!.label));
				}
				return;
			}
			if (event.key === "Enter" && target?.tagName !== "BUTTON" && canContinue) {
				event.preventDefault();
				handleClick();
				return;
			}
			if (questions.length > 1 && (event.key === "ArrowLeft" || event.key === "ArrowRight") && target?.getAttribute("role") !== "tab") {
				const next = activeTab + (event.key === "ArrowRight" ? 1 : -1);
				if (next >= 0 && next < questions.length) {
					event.preventDefault();
					handleTabChange(next);
				}
			}
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [activeTab, answers, canContinue, customDrafts, handleAnswer, handleClick, handleTabChange, isDismissing, questions, setFocusedForTab]);

	const activeQuestion = questions[activeTab]!;
	const activeHasPreview = activeQuestion.options.some((o) => Boolean(o.preview));
	const primaryLabel = allAnswered
		? t("question.submit")
		: nextBlank < activeTab && currentAnswered
			? t("question.goBackToBlank")
			: t("question.submitNext");

	const overviewContent = questions.length > 1 ? (
		<div className="space-y-0.5">
			{questions.map((item, idx) => {
				const entryAnswer = answers.get(idx);
				const label = resolveQuestionHeader(item.header, t("question.shortTab", { index: idx + 1 }));
				const selectedIndexes = entryAnswer
					? item.options.flatMap((opt, optIdx) => (
						(entryAnswer.selected ?? (entryAnswer.kind === "option" && entryAnswer.answer ? [entryAnswer.answer] : [])).includes(opt.label)
							? [optIdx]
							: []
					))
					: [];
				return (
					<motion.button
						key={idx}
						type="button"
						data-overview-jump={idx}
						initial={reduceMotion ? false : { opacity: 0, y: -4 }}
						animate={{ opacity: 1, y: 0 }}
						transition={reduceMotion ? { duration: 0 } : { duration: 0.21, delay: idx * 0.028, ease: MOTION_EASE }}
						whileTap={reduceMotion ? undefined : { scale: 0.985 }}
						onClick={() => handleTabChange(idx)}
						className={cn(
							"grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_minmax(0,2.2fr)_14px] items-center gap-3 rounded-lg px-2 py-[11px] text-left text-inno-caption leading-[1.55] transition-colors hover:bg-[var(--q-hover)]",
							idx === activeTab && "bg-[color-mix(in_srgb,var(--q-fill)_55%,transparent)]",
						)}
					>
						<span className={cn("min-w-0 truncate font-medium", idx === activeTab ? "text-[var(--q-accent)]" : "text-[var(--q-second)]")}>
							{label}
						</span>
						<span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
							{!entryAnswer ? (
								<span className="text-xs text-[var(--q-muted)]">{t("question.unanswered")}</span>
							) : entryAnswer.kind === "custom" && entryAnswer.answer ? (
								<span className="inline-flex min-w-0 items-center gap-1.5 text-[var(--q-dark)]">
									<PencilLine size={13} className="shrink-0 text-[var(--q-accent)]" aria-hidden="true" />
									<span className="min-w-0 line-clamp-2 text-inno-caption">{entryAnswer.answer}</span>
								</span>
							) : (
								selectedIndexes.map((optIdx) => (
									<span key={optIdx} className="inline-flex min-w-0 items-center gap-1.5 text-[var(--q-dark)]">
										<OptionLetterBadge index={optIdx} selected size="sm" />
										<span className="min-w-0 truncate text-inno-caption">{item.options[optIdx]!.label}</span>
									</span>
								))
							)}
						</span>
						<ChevronRight size={13} className="shrink-0 text-[var(--q-muted)]" aria-hidden="true" />
					</motion.button>
				);
			})}
		</div>
	) : undefined;

	return (
		<motion.div
			ref={rootRef}
			className="min-w-0"
			data-pending-question={questionId}
			initial={reduceMotion ? false : { opacity: 0, y: 9 }}
			// Drive dismiss dimming through Motion so its inline opacity style is never
			// overridden by a CSS class during restored cancel requests.
			animate={{ opacity: isDismissing ? 0.7 : 1, y: 0 }}
			transition={reduceMotion ? { duration: 0 } : { duration: isDismissing ? 0.15 : 0.35, ease: MOTION_EASE }}
		>
			<Collapsible open animateOnMount={!pending.restored} duration="modal" className="inno-trace-collapsible">
				<QuestionCard
					questions={questions}
					activeTab={activeTab}
					onTabChange={handleTabChange}
					isAnswered={(index) => answers.has(index)}
					answeredCount={answers.size}
					wide={activeHasPreview}
					hasPreview={activeHasPreview}
					overviewContent={overviewContent}
					restored={pending.restored}
					createdAt={pending.restored ? pending.createdAt : undefined}
					bodyClassName="px-[11px] pb-0 pt-0"
					footer={
						<div className="mx-[7px] mt-[10px] flex flex-wrap items-center gap-2 border-t border-[var(--q-line)] pb-[15px] pt-[13px]">
							<Button
								variant="ghost"
								size="sm"
								shape="pill"
								disabled={isDismissing}
								onClick={handleDismiss}
								className="-ml-1.5 mr-auto h-[34px] gap-1.5 px-3 text-inno-caption font-medium text-[var(--q-second)] transition-[background-color,border-color,color,box-shadow,transform,translate] duration-[170ms] ease-[cubic-bezier(0.2,0.78,0.19,1)] enabled:hover:bg-[var(--q-wash)] enabled:hover:text-[var(--q-accent)] motion-safe:active:enabled:translate-y-px motion-reduce:transition-none"
							>
								<MessageCircle size={15} className="shrink-0" aria-hidden="true" />
								{t(pending.restored ? "common.questionPendingStop" : "question.chatAboutThis")}
							</Button>
							{activeTab > 0 ? (
								<Button
									variant="ghost"
									size="sm"
									shape="pill"
									disabled={isDismissing}
									onClick={() => handleTabChange(activeTab - 1)}
									className="h-[34px] px-3 text-inno-caption font-medium text-[var(--q-second)] transition-[background-color,border-color,color,box-shadow,transform,translate] duration-[170ms] ease-[cubic-bezier(0.2,0.78,0.19,1)] enabled:hover:bg-[var(--q-wash)] enabled:hover:text-[var(--q-accent)] motion-safe:active:enabled:translate-y-px motion-reduce:transition-none"
								>
									{t("question.previous")}
								</Button>
							) : null}
							<Button
								ref={primaryBtnRef}
								variant="primary"
								size="sm"
								shape="pill"
								disabled={!canContinue || isDismissing}
								onClick={handleClick}
								className="h-[34px] gap-2 px-4 text-inno-caption font-medium transition-[background-color,box-shadow,color,filter,transform,scale,translate] duration-[170ms] ease-[cubic-bezier(0.2,0.78,0.19,1)] enabled:text-white enabled:shadow-[0_3px_8px_rgba(53,100,232,0.2)] enabled:[background:linear-gradient(125deg,#447fff,#3e66f6)] enabled:hover:brightness-[1.06] enabled:hover:shadow-[0_4px_12px_rgba(52,89,243,0.28)] enabled:[&:hover_svg]:translate-x-0.5 motion-safe:active:enabled:translate-y-px motion-safe:active:enabled:scale-[0.97] active:enabled:shadow-[0_1px_3px_rgba(53,100,232,0.2)] motion-reduce:transition-none disabled:opacity-100 disabled:text-[var(--q-muted)] disabled:shadow-[inset_0_0_0_1px_var(--q-line)] disabled:[background:var(--q-wash)]"
							>
								{primaryLabel}
								{allAnswered
									? <Check size={15} className="shrink-0 transition-transform duration-200" aria-hidden="true" />
									: <ChevronRight size={15} className="shrink-0 transition-transform duration-200" aria-hidden="true" />}
							</Button>
						</div>
					}
				>
					<div className="relative overflow-x-clip">
						<QuestionTab
							key={activeTab}
							q={activeQuestion}
							questionIndex={activeTab}
							answer={answers.get(activeTab)}
							onAnswer={handleAnswer}
							focusedOption={focusedOptions[activeTab] ?? 0}
							onFocusOption={setFocusedForTab}
							customDraft={customDrafts.get(activeTab) ?? ""}
							onCustomDraftChange={(text) => setCustomDraftForTab(activeTab, text)}
							direction={tabDirection}
							isFirstMount={!hasFlippedRef.current}
						/>
					</div>
				</QuestionCard>
			</Collapsible>
		</motion.div>
	);
}
