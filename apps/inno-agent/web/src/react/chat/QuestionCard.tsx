import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronRight } from "lucide-react";
import type { QuestionData } from "../../types/chat.js";
import { Button, Collapsible, IconButton, Tabs, TabPanel } from "../ui/index.js";

/** Pending and archived questionnaires share one width, header and panel layout. */
export function QuestionCard({ questions, activeTab, onTabChange, isAnswered, completed = false, cancelled = false, restored = false, createdAt, embedded = false, wide = false, open, onOpenChange, collapsedSummary, children, footer }: {
	questions: QuestionData[];
	activeTab: number;
	onTabChange: (index: number) => void;
	isAnswered: (index: number) => boolean;
	completed?: boolean;
	cancelled?: boolean;
	restored?: boolean;
	createdAt?: string;
	embedded?: boolean;
	wide?: boolean;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	collapsedSummary?: ReactNode;
	children: ReactNode;
	footer?: ReactNode;
}) {
	const { t, i18n } = useTranslation();
	const tabsId = useId();
	const collapseId = useId();
	const isCollapsible = open !== undefined;
	const askedAt = createdAt ? new Date(createdAt) : undefined;
	const askedTime = askedAt && Number.isFinite(askedAt.getTime())
		? new Intl.DateTimeFormat(i18n?.language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(askedAt)
		: undefined;
	const body = (
		<div className="space-y-2.5 p-3">
			<TabPanel id={`${tabsId}-panel`} labelledBy={questions.length > 1 ? `${tabsId}-tab-${activeTab}` : undefined}
				aria-label={questions.length === 1 ? questions[activeTab].header : undefined} className="min-w-0">
				{children}
			</TabPanel>
			{footer}
		</div>
	);
	const showHeader = isCollapsible ? open : (!embedded || questions.length > 1);
	const statusMeta = (
		<>
			{askedTime ? (
				<time dateTime={createdAt} className="text-[var(--inno-text-subtle)]">
					{restored && !completed && !cancelled ? t("question.previouslyAskedAt", { time: askedTime }) : askedTime}
				</time>
			) : null}
			{completed ? (
				<span className="inline-flex items-center gap-1 text-[var(--inno-text-subtle)]">
					<Check size={12} strokeWidth={2} aria-hidden="true" />
					{t(restored ? "question.submitted" : "question.answered")}
				</span>
			) : cancelled ? (
				<span className="text-[var(--inno-text-muted)]">{t("question.cancelled")}</span>
			) : restored ? <span className="text-[var(--inno-text-muted)]">{t("question.waitingForAnswer")}</span> : null}
			{!isCollapsible && questions.length > 1 ? (
				<span className="tabular-nums text-[var(--inno-text-subtle)]">{activeTab + 1} / {questions.length}</span>
			) : null}
		</>
	);
	return (
		<div className={embedded ? undefined : `inno-question-card @container w-full min-w-0 ${wide ? "max-w-[44rem]" : "max-w-[28rem]"} overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-surface)]`}>
			{isCollapsible && !open ? (
				<Button
					variant="ghost"
					size="sm"
					className="w-full justify-start gap-2"
					aria-expanded={false}
					aria-controls={collapseId}
					onClick={() => onOpenChange?.(true)}
				>
					<ChevronRight size={14} className="shrink-0 transition-transform" aria-hidden="true" />
					{collapsedSummary}
				</Button>
			) : null}
			{showHeader ? (
				isCollapsible && questions.length === 1 && onOpenChange ? (
					<div className="inno-question-card-header inno-question-card-header--collapsible min-h-9 [html[data-ui-scale=compact]_&]:min-h-8 rounded-t-2xl border-b border-[var(--inno-border)]">
						<Button
							variant="ghost"
							size="sm"
							className="w-full min-h-9 [html[data-ui-scale=compact]_&]:min-h-8 justify-start gap-2 rounded-none rounded-t-2xl"
							aria-expanded={true}
							aria-controls={collapseId}
							aria-label={t("question.collapse", "收起问卷")}
							onClick={() => onOpenChange(false)}
						>
							<ChevronRight size={14} className="shrink-0 rotate-90 transition-transform" aria-hidden="true" />
							<span className="min-w-0 truncate text-xs font-medium text-[var(--inno-text-muted)]">{questions[activeTab].header}</span>
							<span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs font-normal">{statusMeta}</span>
						</Button>
					</div>
				) : isCollapsible && onOpenChange ? (
					<div
						className="inno-question-card-header inno-question-card-header--collapsible flex min-h-9 [html[data-ui-scale=compact]_&]:min-h-8 min-w-0 cursor-pointer items-center gap-2 rounded-t-2xl border-b border-[var(--inno-border)] px-4 py-1.5 transition-colors hover:bg-[var(--inno-surface-muted)]"
						onClick={(event) => {
							if (event.target instanceof Element && event.target.closest('[role="tab"]')) return;
							onOpenChange(false);
						}}
					>
						<IconButton
							size="compact"
							variant="ghost"
							shape="pill"
							className="inno-question-collapse-icon shrink-0 w-5 min-w-5 h-5 min-h-5 p-0 border-0 rounded-full bg-transparent text-inno-text-subtle shadow-none enabled:hover:bg-transparent enabled:hover:text-inno-text enabled:active:bg-transparent [&[aria-expanded=true]:not([aria-pressed=true])]:bg-transparent [&[aria-expanded=true]:not([aria-pressed=true])]:text-inno-text-subtle [&[aria-expanded=true]:not([aria-pressed=true])]:enabled:hover:text-inno-text"
							aria-expanded={true}
							aria-controls={collapseId}
							aria-label={t("question.collapse", "收起问卷")}
							onClick={(event) => {
								event.stopPropagation();
								onOpenChange(false);
							}}
						>
							<ChevronRight size={14} className="rotate-90 transition-transform" aria-hidden="true" />
						</IconButton>
						<span className="min-w-0 truncate text-xs font-medium text-[var(--inno-text-muted)]">{questions[activeTab].header}</span>
						<div className="ml-auto flex shrink-0 items-center gap-2 text-xs">
							{statusMeta}
							{questions.length > 1 ? (
								<Tabs
									id={tabsId}
									value={String(activeTab)}
									onValueChange={(value) => onTabChange(Number(value))}
									ariaLabel={t("question.questions")}
									variant="pill"
									size="compact"
									spacing="compact"
									className="inno-question-index-tabs shrink-0"
									items={questions.map((question, index) => ({
										value: String(index),
										ariaLabel: question.header,
										label: String(index + 1),
										// Steady font-medium avoids tab-width jitter when switching questions.
										className: "min-w-5 min-h-5 px-[5px] py-0 justify-center rounded-md bg-transparent text-inno-text-subtle text-xs font-medium leading-5 tabular-nums enabled:hover:bg-transparent enabled:hover:text-inno-text aria-[selected=true]:bg-inno-surface-muted aria-[selected=true]:text-inno-text aria-[selected=true]:font-medium aria-[selected=true]:enabled:hover:bg-inno-surface-muted aria-[selected=true]:enabled:hover:text-inno-text",
									}))}
								/>
							) : null}
						</div>
					</div>
				) : (
					<div className="inno-question-card-header flex min-h-9 [html[data-ui-scale=compact]_&]:min-h-8 min-w-0 flex-wrap items-center gap-2 border-b border-[var(--inno-border)] px-4 py-2">
						{questions.length > 1 ? (
							<Tabs id={tabsId} value={String(activeTab)} onValueChange={(value) => onTabChange(Number(value))}
								ariaLabel={t("question.questions")} variant="pill" size="compact" className="inno-question-header-tabs min-w-0 flex-1 gap-3.5"
								items={questions.map((question, index) => ({
									value: String(index),
									ariaLabel: question.header,
									className: "min-h-6 px-0 py-0.5 border-0 rounded-none bg-transparent text-inno-text-subtle text-inno-caption font-medium leading-[18px] after:hidden enabled:hover:bg-transparent enabled:hover:text-inno-text aria-[selected=true]:bg-transparent aria-[selected=true]:text-inno-text aria-[selected=true]:font-medium aria-[selected=true]:shadow-[inset_0_-1.5px_0_var(--inno-accent)] aria-[selected=true]:enabled:hover:bg-transparent aria-[selected=true]:enabled:hover:text-inno-text",
									label: (
										<>
											<span className="min-w-0 truncate">{question.header}</span>
											{isAnswered(index) ? <Check size={13} className="shrink-0" aria-hidden="true" /> : null}
										</>
									),
								}))} />
						) : <span className="min-w-0 truncate text-xs font-medium text-[var(--inno-text-muted)]">{questions[activeTab].header}</span>}
						<div className="ml-auto flex shrink-0 items-center gap-1.5 text-xs">{statusMeta}</div>
					</div>
				)
			) : null}
			{isCollapsible ? (
				<Collapsible id={collapseId} open={open}>
					{body}
				</Collapsible>
			) : body}
		</div>
	);
}
