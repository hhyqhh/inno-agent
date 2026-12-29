import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import {
	Check,
	FileText,
	Folder,
	FolderCode,
	MessageSquarePlus,
	PencilLine,
	Save,
	Trash2,
	X,
} from "lucide-react";
import {
	getWorkspacePrivateSkillContent,
	saveWorkspacePrivateSkillContent,
} from "../../api/workspace.js";
import type {
	PrivateSkillIconId,
	WorkspacePrivateSkill,
	WorkspaceTreeNode,
} from "../../types/workspace.js";
import { resolveSkillDisplayLabel } from "../../i18n/skill-descriptions.js";
import { useSkillsStore } from "../../stores/skills-store.js";
import { extractSkillVersion, stripSkillFrontmatter } from "../../utils/skill-markdown.js";
import { LazyMarkdownEditor } from "../LazyMarkdownEditor.js";
import { MarkdownArtifact } from "../MarkdownArtifact.js";
import {
	Button,
	Dialog,
	IconButton,
	Input,
	Textarea,
	WorkingLogo,
} from "../ui/index.js";
import {
	PRIVATE_SKILL_ICON_ORDER,
	PRIVATE_SKILL_ICON_PRESETS,
	resolvePrivateSkillIcon,
} from "./private-skill-icons.js";

const SKILL_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

type DetailTab = "preview" | "content" | "meta";

function collectCompanionFiles(nodes: WorkspaceTreeNode[], acc: WorkspaceTreeNode[] = []): WorkspaceTreeNode[] {
	for (const node of nodes) {
		if (node.type === "file") acc.push(node);
		else if (node.children?.length) collectCompanionFiles(node.children, acc);
	}
	return acc;
}

/** Shared square icon picker grid used across private skill create, icon, and edit dialogs. */
export function PrivateSkillIconGrid({
	selected,
	large = false,
	onSelect,
}: {
	selected: PrivateSkillIconId;
	large?: boolean;
	onSelect: (id: PrivateSkillIconId) => void;
}) {
	const { t } = useTranslation();
	return (
		<div
			role="group"
			aria-label={t("files.privateSkills.iconGroupLabel", "私有技能图标")}
			className={large ? "mt-4 mb-3 grid grid-cols-4 gap-2" : "flex flex-wrap gap-2"}
		>
			{PRIVATE_SKILL_ICON_ORDER.map((id) => {
				const item = PRIVATE_SKILL_ICON_PRESETS[id];
				const active = selected === id;
				const label = t(item.labelKey, item.zhLabel);
				return (
					<button
						key={id}
						type="button"
						aria-label={label}
						aria-pressed={active}
						title={label}
						onClick={() => onSelect(id)}
						className={`relative flex cursor-pointer flex-col items-center justify-center rounded-xl border transition-colors focus-visible:outline-none focus-visible:shadow-inno-ring ${
							large ? "h-[78px] gap-1.5 text-xs text-inno-text" : "h-11 w-11 shrink-0"
						} ${
							active
								? "border-[var(--inno-accent)] bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]"
								: "border-inno-border bg-inno-surface-muted hover:border-inno-border-strong"
						}`}
					>
						<img src={item.src} alt="" className={large ? "h-9 w-9" : "h-7 w-7"} />
						{large ? <span>{label}</span> : null}
						{active ? (
							<span
								className={`absolute grid h-3.5 w-3.5 place-items-center rounded-full bg-[var(--inno-accent)] text-inno-bg ${
									large ? "top-1.5 right-1.5" : "-top-1 -right-1"
								}`}
							>
								<Check size={9} strokeWidth={2.75} aria-hidden="true" />
							</span>
						) : null}
					</button>
				);
			})}
		</div>
	);
}

export function PrivateSkillDetailModal({
	skill,
	workspaceId,
	workspaceName,
	allSkills,
	initialTab = "preview",
	busy,
	onClose,
	onOpenIconPicker,
	onOpenInPreview,
	onRequestDelete,
	onUseInChat,
	onUpdateMeta,
	onContentSaved,
}: {
	skill: WorkspacePrivateSkill;
	workspaceId: string | null;
	workspaceName: string;
	allSkills: WorkspacePrivateSkill[];
	initialTab?: DetailTab;
	busy: boolean;
	onClose: () => void;
	onOpenIconPicker: () => void;
	onOpenInPreview?: (path: string) => void;
	onRequestDelete: () => void;
	onUseInChat: () => void;
	onUpdateMeta: (
		currentKey: string,
		input: {
			key?: string;
			displayName?: string;
			description?: string;
			icon?: PrivateSkillIconId | null;
		},
	) => Promise<unknown>;
	onContentSaved?: () => Promise<void> | void;
}) {
	const { t, i18n } = useTranslation();
	const displayCopies = useSkillsStore((s) => s.displayCopies);
	const displayLabel = resolveSkillDisplayLabel(skill.key, skill.displayName, i18n?.language ?? "zh-CN", displayCopies[skill.key]);
	const [tab, setTab] = useState<DetailTab>(initialTab);
	const [rawMarkdown, setRawMarkdown] = useState("");
	const [editorBuffer, setEditorBuffer] = useState("");
	const [files, setFiles] = useState<WorkspaceTreeNode[]>([]);
	const [loading, setLoading] = useState(true);
	const [savingContent, setSavingContent] = useState(false);
	const [loadError, setLoadError] = useState("");
	const [retryToken, setRetryToken] = useState(0);

	// Meta form state
	const [metaIcon, setMetaIcon] = useState<PrivateSkillIconId>(() => resolvePrivateSkillIcon(skill.icon, skill.key).id);
	const [metaName, setMetaName] = useState(skill.displayName);
	const [metaKey, setMetaKey] = useState(skill.key);
	const [metaDesc, setMetaDesc] = useState(skill.description);
	const [metaError, setMetaError] = useState("");

	useEffect(() => {
		setMetaIcon(resolvePrivateSkillIcon(skill.icon, skill.key).id);
		setMetaName(skill.displayName);
		setMetaKey(skill.key);
		setMetaDesc(skill.description);
	}, [skill]);

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setLoadError("");
		void getWorkspacePrivateSkillContent(skill.key, workspaceId ?? undefined)
			.then((res) => {
				if (cancelled) return;
				const content = res.content ?? "";
				setRawMarkdown(content);
				setEditorBuffer(content);
				setFiles(Array.isArray(res.files) ? res.files : []);
			})
			.catch((err) => {
				if (cancelled) return;
				setLoadError(err instanceof Error ? err.message : t("skills.loadContentFailed", "加载失败，请重试"));
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [skill.key, workspaceId, retryToken, t]);

	const preset = resolvePrivateSkillIcon(skill.icon, skill.key);
	const cleanedMarkdown = useMemo(() => (rawMarkdown ? stripSkillFrontmatter(rawMarkdown) : ""), [rawMarkdown]);
	const version = useMemo(() => (rawMarkdown ? extractSkillVersion(rawMarkdown) : null), [rawMarkdown]);
	const companionFiles = useMemo(() => collectCompanionFiles(files), [files]);
	const updatedLabel = useMemo(() => {
		if (!skill.updatedAt) return null;
		const d = new Date(skill.updatedAt);
		return Number.isNaN(d.getTime())
			? null
			: d.toLocaleDateString(i18n.language, { year: "numeric", month: "2-digit", day: "2-digit" });
	}, [i18n.language, skill.updatedAt]);

	const metaItems: string[] = [t("files.privateSkills.title", "私有技能"), workspaceName];
	if (updatedLabel) {
		metaItems.push(t("skills.updatedAtLabel", { date: updatedLabel, defaultValue: `更新于 ${updatedLabel}` }));
	}
	if (version) metaItems.push(version.startsWith("v") ? version : `v${version}`);

	const handleSaveContent = async () => {
		if (savingContent) return;
		setSavingContent(true);
		setLoadError("");
		try {
			const saved = await saveWorkspacePrivateSkillContent(skill.key, editorBuffer, workspaceId ?? undefined);
			const next = saved.content ?? editorBuffer;
			setRawMarkdown(next);
			setEditorBuffer(next);
			await onContentSaved?.();
			setTab("preview");
		} catch (err) {
			setLoadError(err instanceof Error ? err.message : t("files.privateSkills.saveFailed", "保存失败，请重试。"));
		} finally {
			setSavingContent(false);
		}
	};

	const handleSaveMeta = async (event: FormEvent) => {
		event.preventDefault();
		const trimmedName = metaName.trim();
		const trimmedKey = metaKey.trim().replace(/^\/+/, "").replace(/^skill:/, "");
		if (!trimmedName) {
			setMetaError(t("files.privateSkills.nameRequired", "请填写技能名称。"));
			return;
		}
		if (!SKILL_KEY_PATTERN.test(trimmedKey)) {
			setMetaError(t("files.privateSkills.keyInvalid", "调用指令需以英文字母或数字开头，仅允许字母、数字、短横线或下划线。"));
			return;
		}
		if (allSkills.some((item) => item.key === trimmedKey && item.key !== skill.key)) {
			setMetaError(t("files.privateSkills.keyConflict", "当前工作区已存在该调用指令。"));
			return;
		}
		setMetaError("");
		try {
			await onUpdateMeta(skill.key, {
				key: trimmedKey,
				displayName: trimmedName,
				description: metaDesc.trim(),
				icon: metaIcon,
			});
			if (trimmedKey === skill.key) {
				setRetryToken((n) => n + 1);
				setTab("preview");
			} else {
				onClose();
			}
		} catch (err) {
			setMetaError(err instanceof Error ? err.message : t("files.privateSkills.saveFailed", "保存失败，请重试。"));
		}
	};

	const isRenamingKey = metaKey.trim().replace(/^\/+/, "").replace(/^skill:/, "") !== skill.key;
	const skillBaseDir = skill.format === "dir" ? `.skills/${skill.key}` : ".skills";
	const isContentTab = tab === "content";

	return (
		<Dialog
			label={displayLabel}
			onClose={() => { if (!busy && !savingContent) onClose(); }}
			className={`m-auto flex flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)] ${
				isContentTab ? "max-h-[min(86vh,100%)] w-[min(780px,calc(100vw-32px))]" : "max-h-[min(82vh,100%)] w-[min(600px,calc(100vw-32px))]"
			}`}
		>
			<div className="flex min-h-0 flex-1 flex-col">
				{/* Header aligned with SkillDetailModal */}
				<div className="flex items-start justify-between gap-3 px-6 pb-3.5 pt-5">
					<div className="flex min-w-0 items-center gap-3.5">
						<button
							type="button"
							title={t("files.privateSkills.changeIcon", "更换图标")}
							aria-label={t("files.privateSkills.changeIcon", "更换图标")}
							onClick={onOpenIconPicker}
							className="flex h-12 w-12 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-[var(--inno-private-skill-soft)] p-1 transition-transform hover:scale-105 focus-visible:outline-none focus-visible:shadow-inno-ring motion-reduce:transition-none"
						>
							<img src={preset.src} alt="" className="h-9 w-9" />
						</button>
						<div className="min-w-0">
							<h3 className="truncate text-base font-semibold leading-snug text-[var(--inno-text)]" title={skill.key}>
								{displayLabel}
							</h3>
							<div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[var(--inno-text-subtle)]">
								{metaItems.map((item, idx) => (
									<span key={`${idx}-${item}`} className="inline-flex items-center gap-1.5 whitespace-nowrap">
										{idx > 0 ? <span aria-hidden="true">·</span> : null}
										<span>{item}</span>
									</span>
								))}
								<span className="inline-flex items-center gap-1.5 whitespace-nowrap">
									<span aria-hidden="true">·</span>
									<code className="text-[var(--inno-private-skill-fg)]">/skill:{skill.key}</code>
								</span>
							</div>
						</div>
					</div>

					<IconButton
						size="xs"
						variant="ghost"
						shape="pill"
						className="mt-0.5 shrink-0"
						aria-label={t("common.close", "关闭")}
						title={t("common.close", "关闭")}
						onClick={onClose}
					>
						<X size={16} />
					</IconButton>
				</div>

				{/* Body */}
				<div className="inno-stable-scroll flex-1 space-y-3.5 overflow-y-auto px-6 pb-2">
					{tab === "preview" ? (
						<>
							<p className="text-sm leading-relaxed text-[var(--inno-text-muted)]">
								{skill.description || t("files.privateSkills.defaultDesc", "仅在当前工作区可用。")}
							</p>

							{companionFiles.length > 1 ? (
								<div className="flex flex-wrap items-center gap-1.5">
									<span className="inline-flex items-center gap-1 text-xs text-[var(--inno-text-subtle)]">
										<Folder size={13} aria-hidden="true" />
										<span>{t("skills.filesTitle", "技能文件")}</span>
									</span>
									{companionFiles.map((file) => {
										const fullRelPath = `${skillBaseDir}/${file.path}`;
										return (
											<button
												key={file.path}
												type="button"
												onClick={() => {
													onOpenInPreview?.(fullRelPath);
													onClose();
												}}
												className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-inno-border bg-inno-surface px-2.5 py-0.5 text-xs text-inno-text-muted transition-colors hover:border-inno-border-strong hover:bg-inno-surface-muted hover:text-inno-text"
											>
												<FileText size={11} aria-hidden="true" />
												<span className="max-w-[180px] truncate">{file.path}</span>
											</button>
										);
									})}
								</div>
							) : null}

							<div className="inno-stable-scroll max-h-[420px] overflow-y-auto rounded-xl bg-[var(--inno-surface-muted)] px-5 py-4">
								<div className="mb-2.5 flex items-center justify-between gap-2 text-xs text-[var(--inno-text-subtle)]">
									<span className="truncate">{t("skills.fromSkillMd", "以下内容来自技能 SKILL.md 原文")}</span>
									<div className="flex shrink-0 items-center gap-1">
										<Button
											variant="ghost"
											size="compact"
											shape="pill"
											onClick={() => setTab("content")}
										>
											<PencilLine size={13} />
											<span>{t("files.privateSkills.editContentTab", "编辑正文")}</span>
										</Button>
										{onOpenInPreview ? (
											<Button
												variant="ghost"
												size="compact"
												shape="pill"
												onClick={() => {
													onOpenInPreview(skill.path);
													onClose();
												}}
											>
												<FolderCode size={13} />
												<span>{t("skills.openFiles", "文件与源码")}</span>
											</Button>
										) : null}
									</div>
								</div>

								{loading ? (
									<div className="flex flex-col items-center justify-center gap-2.5 py-12 text-xs text-[var(--inno-text-subtle)]">
										<WorkingLogo />
										<span>{t("common.loading", "加载中…")}</span>
									</div>
								) : loadError ? (
									<div className="flex items-center justify-between gap-3 py-4 text-xs text-[var(--inno-danger)]">
										<span className="truncate">{loadError}</span>
										<Button variant="secondary" size="compact" shape="pill" onClick={() => setRetryToken((n) => n + 1)}>
											{t("common.retry", "重试")}
										</Button>
									</div>
								) : cleanedMarkdown ? (
									<div className="text-sm [&>*:first-child]:mt-0">
										<MarkdownArtifact content={cleanedMarkdown} compact />
									</div>
								) : (
									<div className="py-4 text-xs text-[var(--inno-text-subtle)]">
										{t("skills.noContent", "暂无更多说明内容")}
									</div>
								)}
							</div>
						</>
					) : tab === "content" ? (
						<div className="flex flex-col gap-2.5">
							<div className="flex items-center justify-between gap-2 text-xs text-[var(--inno-text-subtle)]">
								<code className="truncate">{skill.path}</code>
								<span>
									{skill.format === "file"
										? t("files.privateSkills.migrateFileHint", "保存后将自动整理为 .skills/<指令>/SKILL.md 目录结构。")
										: t("files.privateSkills.editMarkdownHint", "可直接编辑 frontmatter 与 Markdown 正文")}
								</span>
							</div>
							<div className="h-[min(440px,54vh)] overflow-hidden rounded-xl border border-inno-border bg-inno-surface">
								{loading ? (
									<div className="flex h-full items-center justify-center gap-2 text-xs text-inno-text-subtle">
										<WorkingLogo />
										<span>{t("common.loading", "加载中…")}</span>
									</div>
								) : (
									<LazyMarkdownEditor value={editorBuffer} onChange={setEditorBuffer} />
								)}
							</div>
							{loadError ? <p role="alert" className="text-xs text-[var(--inno-danger)]">{loadError}</p> : null}
						</div>
					) : (
						<form id="private-skill-meta-form" onSubmit={(e) => { void handleSaveMeta(e); }} className="space-y-4 pb-1 pt-0.5">
							<div>
								<div className="mb-2 text-xs font-medium text-inno-text-muted">
									{t("files.privateSkills.iconLabel", "技能图标")}
								</div>
								<PrivateSkillIconGrid selected={metaIcon} onSelect={setMetaIcon} />
							</div>

							<div className="grid grid-cols-2 items-start gap-3.5 max-[520px]:grid-cols-1">
								<label className="grid gap-1.5 text-xs font-medium text-inno-text-muted">
									<span>{t("files.privateSkills.nameLabel", "技能名称")}</span>
									<Input
										required
										maxLength={60}
										className="h-9 rounded-xl px-3 text-sm"
										value={metaName}
										placeholder={t("files.privateSkills.namePlaceholder", "例如：五年级备课助手")}
										onChange={(e) => { setMetaName(e.target.value); setMetaError(""); }}
									/>
								</label>

								<label className="grid gap-1.5 text-xs font-medium text-inno-text-muted">
									<span>{t("files.privateSkills.keyLabel", "调用指令（英文 / 数字 / - / _）")}</span>
									<Input
										required
										maxLength={64}
										className="h-9 rounded-xl px-3 text-sm"
										value={metaKey}
										placeholder="grade5-prep"
										onChange={(e) => { setMetaKey(e.target.value); setMetaError(""); }}
									/>
									<span className="text-[length:var(--inno-font-size-micro)] font-normal leading-normal text-inno-text-subtle">
										{isRenamingKey
											? t("files.privateSkills.renameKeyHint", "修改指令名会重命名技能目录，历史对话中的旧指令不会自动改写。")
											: skill.format === "file"
												? t("files.privateSkills.migrateFileHint", "保存后将自动整理为 .skills/<指令>/SKILL.md 目录结构。")
												: t("files.privateSkills.keyHint", "在对话中输入 /skill:指令 调用此技能。")}
									</span>
								</label>
							</div>

							<label className="grid gap-1.5 text-xs font-medium text-inno-text-muted">
								<span>{t("files.privateSkills.descLabel", "技能说明")}</span>
								<Textarea
									rows={4}
									maxLength={240}
									className="resize-none rounded-xl px-3 py-2 text-sm leading-relaxed"
									value={metaDesc}
									placeholder={t("files.privateSkills.descPlaceholder", "简述适用场景与输出要求")}
									onChange={(e) => { setMetaDesc(e.target.value); setMetaError(""); }}
								/>
							</label>

							{metaError ? <p role="alert" className="text-xs text-[var(--inno-danger)]">{metaError}</p> : null}
						</form>
					)}
				</div>

				{/* Footer (all pill buttons) */}
				<div className="flex items-center justify-between gap-2 px-6 pb-5 pt-3">
					<Button
						variant="ghost"
						size="sm"
						shape="pill"
						disabled={busy || savingContent}
						className="text-[var(--inno-danger)] enabled:hover:bg-[var(--inno-danger-bg)] enabled:hover:text-[var(--inno-danger)]"
						onClick={onRequestDelete}
					>
						<Trash2 size={14} />
						<span>{t("common.delete", "删除")}</span>
					</Button>

					<div className="flex items-center gap-2">
						{tab === "content" ? (
							<>
								<Button
									variant="secondary"
									size="sm"
									shape="pill"
									disabled={savingContent}
									onClick={() => {
										setEditorBuffer(rawMarkdown);
										setLoadError("");
										setTab("preview");
									}}
								>
									{t("common.cancel", "取消")}
								</Button>
								<Button
									variant="primary"
									size="sm"
									shape="pill"
									disabled={savingContent || loading}
									onClick={() => { void handleSaveContent(); }}
								>
									<Save size={14} />
									<span>{t("common.save", "保存")}</span>
								</Button>
							</>
						) : tab === "meta" ? (
							<>
								<Button
									variant="secondary"
									size="sm"
									shape="pill"
									disabled={busy}
									onClick={() => {
										setMetaIcon(resolvePrivateSkillIcon(skill.icon, skill.key).id);
										setMetaName(skill.displayName);
										setMetaKey(skill.key);
										setMetaDesc(skill.description);
										setMetaError("");
										setTab("preview");
									}}
								>
									{t("common.cancel", "取消")}
								</Button>
								<Button
									variant="primary"
									size="sm"
									shape="pill"
									type="submit"
									form="private-skill-meta-form"
									disabled={busy}
								>
									<Save size={14} />
									<span>{t("common.save", "保存")}</span>
								</Button>
							</>
						) : (
							<>
								<Button
									variant="secondary"
									size="sm"
									shape="pill"
									onClick={() => setTab("meta")}
								>
									<PencilLine size={14} />
									<span>{t("common.edit", "编辑")}</span>
								</Button>
								<Button
									variant="primary"
									size="sm"
									shape="pill"
									onClick={onUseInChat}
								>
									<MessageSquarePlus size={14} />
									<span>{t("skills.useSkill", "使用")}</span>
								</Button>
							</>
						)}
					</div>
				</div>
			</div>
		</Dialog>
	);
}
