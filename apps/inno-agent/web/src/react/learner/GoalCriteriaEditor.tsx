import { useEffect, useRef, useState } from "react";
import { Plus, Sparkles, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { suggestGoalCriteria } from "../../api/learner.js";
import type { GoalType } from "../../types/learner.js";
import { Button, IconButton, Spinner, Textarea } from "../ui/index.js";

export function GoalCriteriaEditor({
	title,
	type,
	value,
	onChange,
	disabled,
}: {
	title: string;
	type: GoalType;
	value: string;
	onChange: (text: string) => void;
	disabled: boolean;
}) {
	const { t } = useTranslation();
	const fields = useRef<Array<HTMLTextAreaElement | null>>([]);
	const suggestionPanel = useRef<HTMLDivElement>(null);
	const [generating, setGenerating] = useState(false);
	const [suggestions, setSuggestions] = useState<string[] | null>(null);
	const [error, setError] = useState("");
	const request = useRef(0);
	const rows = value.split("\n");
	const existing = new Set(rows.map((s) => s.trim()).filter(Boolean));
	const available = suggestions?.filter((s) => !existing.has(s)) ?? [];

	// A slow response for a previous title or goal type must not appear in the new draft.
	useEffect(() => {
		request.current++;
		setError("");
		setSuggestions(null);
		setGenerating(false);
	}, [title, type]);

	useEffect(() => {
		if (suggestions) suggestionPanel.current?.scrollIntoView({ block: "nearest" });
	}, [suggestions]);

	async function generate() {
		const id = ++request.current;
		setError("");
		setSuggestions(null);
		setGenerating(true);
		try {
			const result = await suggestGoalCriteria(title.trim(), type);
			if (id !== request.current) return;
			setSuggestions([...new Set(result.flatMap((s) => s.split("\n")).map((s) => s.trim()).filter(Boolean))]);
		} catch (err) {
			if (id === request.current) setError(err instanceof Error ? err.message : String(err));
		} finally {
			if (id === request.current) setGenerating(false);
		}
	}

	function focusRow(index: number, caret?: number) {
		requestAnimationFrame(() => {
			const field = fields.current[index];
			if (!field) return;
			field.focus();
			const pos = caret ?? field.value.length;
			field.setSelectionRange(pos, pos);
		});
	}

	function remove(index: number) {
		onChange(rows.filter((_, i) => i !== index).join("\n"));
		focusRow(Math.max(0, index - 1));
	}

	function accept(items: string[]) {
		onChange([...rows.filter((s) => s.trim()), ...items].join("\n"));
		if (items.length === available.length) setSuggestions(null);
	}

	return (
		<section className="space-y-2.5" aria-label={t("profile.goals.successCriteria")}>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h4 className="flex items-baseline gap-2 text-sm font-semibold">
					{t("profile.goals.successCriteria")}
					<span className="text-xs font-normal text-inno-text-subtle">{t("profile.goals.successCriteriaHint")}</span>
				</h4>
				<Button
					variant="ghost"
					size="xs"
					shape="pill"
					disabled={generating || disabled || !title.trim()}
					title={!title.trim() ? t("profile.goals.fillTitleFirst") : undefined}
					onClick={() => void generate()}
					className="gap-1.5 bg-inno-accent-soft px-3 text-inno-accent enabled:hover:bg-inno-accent-soft enabled:hover:text-inno-accent"
				>
					{generating ? <Spinner size={13} /> : <Sparkles size={14} aria-hidden="true" />}
					{t(generating ? "profile.goals.generating" : "profile.goals.aiAssist")}
				</Button>
			</div>
			<div className="divide-y divide-inno-border rounded-xl border border-transparent bg-inno-surface-muted px-3 focus-within:border-inno-border-strong">
				{rows.map((line, index) => (
					<div key={index} className="group flex items-start gap-2.5 py-2">
						<span aria-hidden="true" className="flex h-7 min-w-5 shrink-0 items-center justify-center text-xs font-medium tabular-nums text-inno-text-subtle group-focus-within:text-inno-text">
							{String(index + 1).padStart(2, "0")}
						</span>
						<Textarea
							ref={(node) => { fields.current[index] = node; }}
							aria-label={t("profile.goals.criterion", { index: index + 1 })}
							variant="bare"
							rows={1}
							disabled={disabled}
							placeholder={t("profile.goals.successCriteriaPlaceholder")}
							value={line}
							className="inno-stable-scroll max-h-40 min-h-7 flex-1 resize-none overflow-y-auto py-1 leading-5 [field-sizing:content]"
							onChange={(e) => {
								// Preserve the API's one-criterion-per-line format on Enter and multiline paste.
								const field = e.currentTarget;
								const lines = field.value.split("\n");
								onChange([...rows.slice(0, index), ...lines, ...rows.slice(index + 1)].join("\n"));
								if (lines.length > 1) {
									const prefix = field.value.slice(0, field.selectionStart).split("\n");
									focusRow(index + prefix.length - 1, prefix.at(-1)?.length);
								}
							}}
							onKeyDown={(e) => {
								if (e.key === "Backspace" && !e.nativeEvent.isComposing && !line && index > 0) {
									e.preventDefault();
									remove(index);
								}
							}}
						/>
						{rows.length > 1 || line ? (
							<IconButton
								size="xs"
								aria-label={t("profile.goals.removeCriterion", { index: index + 1 })}
								disabled={disabled}
								onClick={() => remove(index)}
								className="text-inno-text-subtle enabled:hover:text-inno-danger"
							>
								<X size={14} />
							</IconButton>
						) : null}
					</div>
				))}
			</div>
			<Button
				variant="ghost"
				size="xs"
				disabled={disabled}
				onClick={() => {
					const empty = rows.findIndex((s) => !s.trim());
					if (empty < 0) onChange(value + "\n");
					focusRow(empty < 0 ? rows.length : empty);
				}}
			>
				<Plus size={14} aria-hidden="true" />
				{t("profile.goals.addCriterion")}
			</Button>
			{error ? <p role="alert" className="text-xs text-inno-danger">{error}</p> : null}
			{suggestions && (
				<div ref={suggestionPanel} className="scroll-my-3 space-y-1 rounded-xl bg-inno-accent-soft p-3" aria-live="polite">
					<div className="flex items-center gap-2">
						<span className="flex-1 text-inno-caption font-medium">
							{t(available.length ? "profile.goals.suggested" : "profile.goals.noSuggestions")}
						</span>
						{available.length > 1 && (
							<Button variant="ghost" size="xs" disabled={disabled} onClick={() => accept(available)}>
								{t("profile.goals.acceptAll")}
							</Button>
						)}
						<IconButton size="xs" aria-label={t("common.close")} onClick={() => setSuggestions(null)}>
							<X size={14} />
						</IconButton>
					</div>
					{available.map((item) => (
						<Button key={item} variant="ghost" size="sm" disabled={disabled} onClick={() => accept([item])}
							className="w-full justify-start gap-2 whitespace-normal break-words px-1 py-2 text-left enabled:hover:bg-inno-surface">
							<Plus size={15} className="shrink-0 text-inno-accent" aria-hidden="true" />
							{item}
						</Button>
					))}
				</div>
			)}
		</section>
	);
}
