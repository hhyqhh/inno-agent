import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import {
	AlertTriangle,
	LockKeyhole,
	Trash2,
	X,
} from "lucide-react";
import type { PrivateSkillIconId, WorkspacePrivateSkill } from "../../types/workspace.js";
import { resolveSkillDisplayLabel } from "../../i18n/skill-descriptions.js";
import { useSkillsStore } from "../../stores/skills-store.js";
import {
	Button,
	ConfirmCard,
	Dialog,
	IconButton,
	Input,
	Textarea,
} from "../ui/index.js";
import {
	PRIVATE_SKILL_ICON_PRESETS,
	resolvePrivateSkillIcon,
	suggestPrivateSkillIcon,
} from "./private-skill-icons.js";
import { PrivateSkillDetailModal, PrivateSkillIconGrid } from "./PrivateSkillDetailModal.js";

export type PrivateSkillDialogState =
	| { mode: "info"; skill: WorkspacePrivateSkill }
	| { mode: "icons"; skill: WorkspacePrivateSkill }
	| { mode: "create" }
	| { mode: "edit"; skill: WorkspacePrivateSkill }
	| { mode: "delete"; skill: WorkspacePrivateSkill };

const SKILL_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export function PrivateSkillDialogHost({
	dialog,
	workspaceId,
	workspaceName,
	allSkills,
	busy,
	onClose,
	onChangeMode,
	onUseInChat,
	onOpenInPreview,
	onCreate,
	onUpdate,
	onDelete,
	onContentSaved,
}: {
	dialog: PrivateSkillDialogState;
	workspaceId: string | null;
	workspaceName: string;
	allSkills: WorkspacePrivateSkill[];
	busy: boolean;
	onClose: () => void;
	onChangeMode: (next: PrivateSkillDialogState) => void;
	onUseInChat: (skill: WorkspacePrivateSkill) => void;
	onOpenInPreview?: (path: string) => void;
	onCreate: (input: {
		key: string;
		displayName: string;
		description?: string;
		icon?: PrivateSkillIconId;
	}) => Promise<unknown>;
	onUpdate: (
		currentKey: string,
		input: {
			key?: string;
			displayName?: string;
			description?: string;
			icon?: PrivateSkillIconId | null;
		},
	) => Promise<unknown>;
	onDelete: (key: string) => Promise<unknown>;
	onContentSaved?: () => Promise<void> | void;
}) {
	const { t, i18n } = useTranslation();
	const displayCopies = useSkillsStore((s) => s.displayCopies);
	const lang = i18n?.language ?? "zh-CN";

	if (dialog.mode === "delete") {
		const displayLabel = resolveSkillDisplayLabel(dialog.skill.key, dialog.skill.displayName, lang, displayCopies[dialog.skill.key]);
		return (
			<Dialog
				label={t("files.privateSkills.deleteTitle", "删除私有技能")}
				className="inno-prompt-dialog"
				onClose={() => { if (!busy) onClose(); }}
			>
				<ConfirmCard
					className="w-[min(420px,88vw)]"
					icon={<AlertTriangle size={20} className="shrink-0 text-[var(--inno-danger)]" />}
					title={t("files.privateSkills.deleteTitle", "删除私有技能？")}
					description={t("files.privateSkills.deleteDesc", {
						name: displayLabel,
						key: dialog.skill.key,
						defaultValue: `将删除「${displayLabel}」（/skill:${dialog.skill.key}）及其目录文件，此操作无法撤销。`,
					})}
					actions={
						<>
							<Button variant="secondary" shape="pill" disabled={busy} onClick={onClose}>
								{t("common.cancel", "取消")}
							</Button>
							<Button
								variant="danger"
								shape="pill"
								disabled={busy}
								onClick={() => {
									void onDelete(dialog.skill.key).then(onClose).catch(() => {});
								}}
							>
								<Trash2 size={14} />
								<span>{t("common.delete", "删除")}</span>
							</Button>
						</>
					}
				/>
			</Dialog>
		);
	}

	if (dialog.mode === "icons") {
		return (
			<PrivateSkillIconDialog
				skill={dialog.skill}
				workspaceName={workspaceName}
				busy={busy}
				onClose={onClose}
				onSave={(icon) => onUpdate(dialog.skill.key, { icon }).then(onClose).catch(() => {})}
			/>
		);
	}

	if (dialog.mode === "info" || dialog.mode === "edit") {
		return (
			<PrivateSkillDetailModal
				skill={dialog.skill}
				workspaceId={workspaceId}
				workspaceName={workspaceName}
				allSkills={allSkills}
				initialTab={dialog.mode === "edit" ? "meta" : "preview"}
				busy={busy}
				onClose={onClose}
				onOpenIconPicker={() => onChangeMode({ mode: "icons", skill: dialog.skill })}
				onOpenInPreview={onOpenInPreview}
				onRequestDelete={() => onChangeMode({ mode: "delete", skill: dialog.skill })}
				onUseInChat={() => onUseInChat(dialog.skill)}
				onUpdateMeta={onUpdate}
				onContentSaved={onContentSaved}
			/>
		);
	}

	return (
		<PrivateSkillCreateDialog
			workspaceName={workspaceName}
			allSkills={allSkills}
			busy={busy}
			onClose={onClose}
			onCreate={onCreate}
		/>
	);
}

function PrivateSkillIconDialog({
	skill,
	workspaceName,
	busy,
	onClose,
	onSave,
}: {
	skill: WorkspacePrivateSkill;
	workspaceName: string;
	busy: boolean;
	onClose: () => void;
	onSave: (icon: PrivateSkillIconId) => void;
}) {
	const { t, i18n } = useTranslation();
	const displayCopies = useSkillsStore((s) => s.displayCopies);
	const displayLabel = resolveSkillDisplayLabel(skill.key, skill.displayName, i18n?.language ?? "zh-CN", displayCopies[skill.key]);
	const initial = resolvePrivateSkillIcon(skill.icon, skill.key).id;
	const [selected, setSelected] = useState<PrivateSkillIconId>(initial);
	const preset = PRIVATE_SKILL_ICON_PRESETS[selected];

	return (
		<Dialog
			label={t("files.privateSkills.changeIcon", "更换图标")}
			className="w-[min(420px,92vw)] rounded-2xl border border-inno-border bg-inno-surface p-5 text-inno-text shadow-inno-panel"
			onClose={() => { if (!busy) onClose(); }}
		>
			<div className="mb-4 flex items-center gap-1.5 text-xs text-inno-text-subtle">
				<LockKeyhole size={14} aria-hidden="true" />
				<span className="min-w-0 flex-1 truncate">
					{t("files.privateSkills.dialogHeader", { name: workspaceName, defaultValue: `私有技能 · ${workspaceName}` })}
				</span>
				<IconButton size="xs" shape="pill" aria-label={t("common.close", "关闭")} onClick={onClose}>
					<X size={14} />
				</IconButton>
			</div>

			<div className="flex items-center gap-3.5">
				<img src={preset.src} alt="" className="h-12 w-12 shrink-0" />
				<div className="min-w-0 flex-1">
					<h2 className="truncate text-base font-semibold text-inno-text">{displayLabel}</h2>
					<span className="mt-0.5 block text-xs text-inno-text-subtle">
						{t("files.privateSkills.chooseIconHint", "选择技能图标")}
					</span>
				</div>
			</div>

			<PrivateSkillIconGrid selected={selected} large onSelect={setSelected} />

			<div className="mt-4 flex justify-end gap-2">
				<Button variant="secondary" size="sm" shape="pill" disabled={busy} onClick={onClose}>
					{t("common.cancel", "取消")}
				</Button>
				<Button variant="primary" size="sm" shape="pill" disabled={busy} onClick={() => onSave(selected)}>
					{t("files.privateSkills.applyIcon", "应用图标")}
				</Button>
			</div>
		</Dialog>
	);
}

function PrivateSkillCreateDialog({
	workspaceName,
	allSkills,
	busy,
	onClose,
	onCreate,
}: {
	workspaceName: string;
	allSkills: WorkspacePrivateSkill[];
	busy: boolean;
	onClose: () => void;
	onCreate: (input: {
		key: string;
		displayName: string;
		description?: string;
		icon?: PrivateSkillIconId;
	}) => Promise<unknown>;
}) {
	const { t } = useTranslation();
	const defaultIcon = suggestPrivateSkillIcon(allSkills.map((item) => item.icon));
	const [icon, setIcon] = useState<PrivateSkillIconId>(defaultIcon);
	const [displayName, setDisplayName] = useState("");
	const [key, setKey] = useState("");
	const [description, setDescription] = useState("");
	const [error, setError] = useState("");

	const handleSubmit = async (event: FormEvent) => {
		event.preventDefault();
		const trimmedName = displayName.trim();
		const trimmedKey = key.trim().replace(/^\/+/, "").replace(/^skill:/, "");
		if (!trimmedName) {
			setError(t("files.privateSkills.nameRequired", "请填写技能名称。"));
			return;
		}
		if (!SKILL_KEY_PATTERN.test(trimmedKey)) {
			setError(t("files.privateSkills.keyInvalid", "调用指令需以英文字母或数字开头，仅允许字母、数字、短横线或下划线。"));
			return;
		}
		if (allSkills.some((item) => item.key === trimmedKey)) {
			setError(t("files.privateSkills.keyConflict", "当前工作区已存在该调用指令。"));
			return;
		}
		setError("");
		try {
			await onCreate({
				key: trimmedKey,
				displayName: trimmedName,
				description: description.trim(),
				icon,
			});
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : t("files.privateSkills.saveFailed", "保存失败，请重试。"));
		}
	};

	return (
		<Dialog
			label={t("files.privateSkills.createTitle", "新建私有技能")}
			className="w-[min(460px,92vw)] rounded-2xl border border-inno-border bg-inno-surface p-5 text-inno-text shadow-inno-panel"
			onClose={() => { if (!busy) onClose(); }}
		>
			<form onSubmit={(e) => { void handleSubmit(e); }} className="flex flex-col">
				<div className="mb-3 flex items-center gap-1.5 text-xs text-inno-text-subtle">
					<LockKeyhole size={14} aria-hidden="true" />
					<span className="min-w-0 flex-1 truncate">
						{t("files.privateSkills.dialogHeader", { name: workspaceName, defaultValue: `私有技能 · ${workspaceName}` })}
					</span>
					<IconButton size="xs" shape="pill" aria-label={t("common.close", "关闭")} onClick={onClose}>
						<X size={14} />
					</IconButton>
				</div>

				<h2 className="text-lg font-semibold text-inno-text">
					{t("files.privateSkills.createTitle", "新建私有技能")}
				</h2>

				<div className="mt-3 mb-1.5 text-xs font-medium text-inno-text-muted">
					{t("files.privateSkills.iconLabel", "技能图标")}
				</div>
				<PrivateSkillIconGrid selected={icon} onSelect={setIcon} />

				<label className="mt-3.5 grid gap-1.5 text-xs font-medium text-inno-text-muted">
					<span>{t("files.privateSkills.nameLabel", "技能名称")}</span>
					<Input
						required
						maxLength={60}
						className="h-9 rounded-xl px-3 text-sm"
						value={displayName}
						placeholder={t("files.privateSkills.namePlaceholder", "例如：五年级备课助手")}
						onChange={(e) => { setDisplayName(e.target.value); setError(""); }}
					/>
				</label>

				<label className="mt-3 grid gap-1.5 text-xs font-medium text-inno-text-muted">
					<span>{t("files.privateSkills.keyLabel", "调用指令（英文 / 数字 / - / _）")}</span>
					<Input
						required
						maxLength={64}
						className="h-9 rounded-xl px-3 text-sm"
						value={key}
						placeholder="grade5-prep"
						onChange={(e) => { setKey(e.target.value); setError(""); }}
					/>
					<span className="text-[length:var(--inno-font-size-micro)] font-normal leading-normal text-inno-text-subtle">
						{t("files.privateSkills.keyHint", "在对话中输入 /skill:指令 调用此技能。")}
					</span>
				</label>

				<label className="mt-3 grid gap-1.5 text-xs font-medium text-inno-text-muted">
					<span>{t("files.privateSkills.descLabel", "技能说明")}</span>
					<Textarea
						rows={3}
						maxLength={240}
						className="resize-none rounded-xl px-3 py-2 text-sm leading-relaxed"
						value={description}
						placeholder={t("files.privateSkills.descPlaceholder", "简述适用场景与输出要求")}
						onChange={(e) => { setDescription(e.target.value); setError(""); }}
					/>
				</label>

				{error ? (
					<p role="alert" className="mt-3 text-xs text-[var(--inno-danger)]">
						{error}
					</p>
				) : null}

				<div className="mt-5 flex justify-end gap-2">
					<Button variant="secondary" size="sm" shape="pill" disabled={busy} onClick={onClose}>
						{t("common.cancel", "取消")}
					</Button>
					<Button variant="primary" size="sm" shape="pill" type="submit" disabled={busy}>
						{t("files.privateSkills.createAction", "创建技能")}
					</Button>
				</div>
			</form>
		</Dialog>
	);
}
