import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "lucide-react";
import type { SkillDisplayCopy, SkillInfo } from "../../types/skills.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import { extractSkillScenarios } from "../../utils/skill-markdown.js";
import { Button, Dialog } from "../ui/index.js";

export function SkillScenarioModal({
	skill,
	displayCopy,
	onClose,
	onConfirm,
}: {
	skill: SkillInfo | null;
	displayCopy?: SkillDisplayCopy;
	onClose: () => void;
	onConfirm: (prompt: string | null) => void;
}) {
	const { t, i18n } = useTranslation();
	const isZh = i18n.language.toLowerCase().startsWith("zh");
	const [selectedIdx, setSelectedIdx] = useState(0);

	useEffect(() => {
		setSelectedIdx(0);
	}, [skill?.name]);

	const friendlyName = skill ? getFriendlySkillName(skill.name, i18n.language, displayCopy) : "";
	const friendlyDescription = skill ? getFriendlySkillDescription(skill.name, i18n.language, displayCopy) : "";

	const options = useMemo(() => {
		if (!skill) return [];
		const presets = extractSkillScenarios(skill.name, friendlyName, friendlyDescription, isZh);
		return [
			...presets,
			{
				title: t("skills.scenarioFreeInput", "无需预设场景"),
				desc: t("skills.scenarioFreeInputDesc", "我自己输入"),
				prompt: null as string | null,
			},
		];
	}, [skill, friendlyName, friendlyDescription, isZh, t]);

	if (!skill) return null;

	return (
		<Dialog
			label={t("skills.chooseScenarioTitle", { name: friendlyName, defaultValue: `选择 ${friendlyName} 的使用场景` })}
			onClose={onClose}
			className="m-auto max-h-[85vh] w-[min(520px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<div className="flex max-h-[85vh] flex-col">
				<div className="shrink-0 px-6 pb-2 pt-5">
					<h3 className="text-lg font-semibold tracking-tight text-[var(--inno-text)]">
						{t("skills.chooseScenarioTitle", { name: friendlyName, defaultValue: `选择 ${friendlyName} 的使用场景` })}
					</h3>
					<p className="mt-1 text-xs text-[var(--inno-text-subtle)]">
						{t("skills.chooseScenarioSubtitle", "请选择你想要执行的具体操作")}
					</p>
				</div>

				<div
					role="radiogroup"
					aria-label={t("skills.chooseScenarioTitle", { name: friendlyName, defaultValue: `选择 ${friendlyName} 的使用场景` })}
					className="inno-stable-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto px-6 py-4"
				>
				{options.map((opt, idx) => {
					const active = selectedIdx === idx;
					return (
						<button
							key={opt.title}
							type="button"
							role="radio"
							aria-checked={active}
							onClick={() => setSelectedIdx(idx)}
							className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left transition-colors ${
								active
									? "border-[var(--inno-border-strong)] bg-[var(--inno-surface-muted)]"
									: "border-[var(--inno-border)] bg-[var(--inno-surface)] hover:bg-[var(--inno-surface-muted)]/60"
							}`}
						>
							<div className="min-w-0 flex-1">
								<div className="text-sm font-medium text-[var(--inno-text)]">{opt.title}</div>
								<div className="mt-0.5 text-xs text-[var(--inno-text-subtle)]">{opt.desc}</div>
							</div>
							{active ? <Check size={15} className="shrink-0 text-[var(--inno-text)]" aria-hidden="true" /> : null}
						</button>
					);
				})}
			</div>

				<div className="flex shrink-0 items-center justify-end gap-2.5 px-6 pb-5 pt-3">
					<Button variant="secondary" size="sm" shape="pill" className="px-5" onClick={onClose}>
						{t("common.cancel", "取消")}
					</Button>
					<Button
						variant="primary"
						size="sm"
						shape="pill"
						className="px-5"
						onClick={() => onConfirm(options[selectedIdx]?.prompt ?? null)}
					>
						{t("common.confirm", "确定")}
					</Button>
				</div>
			</div>
		</Dialog>
	);
}
