import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import type { QuestionData } from "../../types/chat.js";
import { Tabs, TabPanel } from "../ui/index.js";

/** Pending and archived questionnaires share one width, header and panel layout. */
export function QuestionCard({ questions, activeTab, onTabChange, isAnswered, completed = false, children, footer }: {
	questions: QuestionData[];
	activeTab: number;
	onTabChange: (index: number) => void;
	isAnswered: (index: number) => boolean;
	completed?: boolean;
	children: ReactNode;
	footer?: ReactNode;
}) {
	const { t } = useTranslation();
	const tabsId = useId();
	return (
		<div className="inno-question-card @container w-full min-w-0 max-w-[28rem] rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)]">
			<div className="inno-question-card-header flex min-w-0 items-center gap-2 border-b border-[var(--inno-border)] px-3 py-2">
				{questions.length > 1 ? (
					<Tabs id={tabsId} value={String(activeTab)} onValueChange={(value) => onTabChange(Number(value))}
						ariaLabel={t("question.questions")} className="min-w-0 flex-1"
						items={questions.map((question, index) => ({
							value: String(index), ariaLabel: question.header,
							label: <>{question.header}{isAnswered(index) ? <Check size={13} aria-hidden="true" /> : null}</>,
						}))} />
				) : <span className="min-w-0 truncate text-xs font-medium text-[var(--inno-text-muted)]">{questions[activeTab].header}</span>}
				<div className="ml-auto flex shrink-0 items-center gap-1.5 text-xs">
					{completed ? (
						<span className="inline-flex items-center gap-1 rounded-full bg-[var(--inno-accent-soft)] px-2 py-0.5 text-[11px] font-medium leading-none text-[var(--inno-accent)]">
							<Check size={11} strokeWidth={2.5} aria-hidden="true" />
							{t("question.answered")}
						</span>
					) : null}
					{questions.length > 1 ? (
						<span className="tabular-nums text-[var(--inno-text-subtle)]">{activeTab + 1} / {questions.length}</span>
					) : null}
				</div>
			</div>
			<div className="space-y-2.5 p-3">
				<TabPanel id={`${tabsId}-panel`} labelledBy={questions.length > 1 ? `${tabsId}-tab-${activeTab}` : undefined}
					aria-label={questions.length === 1 ? questions[activeTab].header : undefined} className="min-w-0">
					{children}
				</TabPanel>
				{footer}
			</div>
		</div>
	);
}
