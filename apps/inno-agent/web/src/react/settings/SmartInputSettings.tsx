import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, Trash2 } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "../../stores/settings-store.js";
import { Button, Input, Switch, Tooltip } from "../ui/index.js";
import { Spinner } from "../ui/Spinner.js";
import { SettingsCard, SettingsRow, SettingsSection } from "./primitives.js";
import { kindFromRule } from "../chat/smart-input/kinds.js";
import { FileTypeIcon } from "../FileTypeIcon.js";
import type { SmartInputRule, SmartInputSettings } from "../../types/settings.js";

/**
 * Smart Input (便捷输入) settings: master switch + interaction toggles and a
 * keyword-rule manager. A rule can use a compact allow-list, accept every
 * format, and optionally carry a separate exclusion list.
 */

const KEYWORD_INPUT_CLASS =
	"inno-smart-set-keyword-input h-7 w-[min(150px,42vw)] border-b border-inno-border-strong px-1 text-xs font-semibold leading-5 focus:border-inno-text-muted focus:outline-none";

const EXT_PATTERN = /^\.[a-z0-9]+$/i;

function normalizeExt(raw: string): string | null {
	const trimmed = raw.trim().toLowerCase();
	if (!trimmed) return null;
	const withDot = trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
	return EXT_PATTERN.test(withDot) ? withDot : null;
}

type ExtensionListKind = "include" | "exclude";

interface RuleDraft {
	keyword: string;
	extensions: string[];
	allExtensions: boolean;
	excludeExtensions: string[];
	isPreset: boolean;
}

type FormatRule = Pick<SmartInputRule, "extensions" | "allExtensions" | "excludeExtensions" | "isPreset">;

export function SmartInputContent() {
	const { t } = useTranslation();
	const state = useSettingsStore(
		useShallow((s) => ({
			smartInput: s.settings?.smartInput,
			isSaving: s.isSavingSmartInput,
		})),
	);
	const smartInput = state.smartInput;

	const [draft, setDraft] = useState<SmartInputSettings | null>(smartInput ?? null);
	const [editingKeywordId, setEditingKeywordId] = useState<string | null>(null);
	const [keywordInput, setKeywordInput] = useState("");
	const [extInputTarget, setExtInputTarget] = useState<{ id: string; kind: ExtensionListKind } | null>(null);
	const [extInput, setExtInput] = useState("");
	const [newRule, setNewRule] = useState<RuleDraft | null>(null);
	const [error, setError] = useState("");
	const extInputRef = useRef<HTMLInputElement | null>(null);
	const keywordInputRef = useRef<HTMLInputElement | null>(null);
	const newKeywordRef = useRef<HTMLInputElement | null>(null);

	// Server responses are the source of truth once a save settles.
	useEffect(() => {
		if (!state.isSaving && smartInput) setDraft(smartInput);
	}, [smartInput, state.isSaving]);

	if (!draft) return null;

	const persist = (next: SmartInputSettings) => {
		setDraft(next);
		setError("");
		void useSettingsStore.getState().saveSmartInput(next).catch(() => {
			// Revert to the last server-known value on failure.
			setDraft(useSettingsStore.getState().settings?.smartInput ?? next);
			setError(t("settings.smartInput.saveFailed", "保存失败，已恢复上次配置"));
		});
	};

	const patchConfig = (patch: Partial<SmartInputSettings>) => persist({ ...draft, ...patch });

	const patchRule = (id: string, patch: Partial<SmartInputRule>) => {
		patchConfig({ rules: draft.rules.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)) });
	};

	const closeExtensionInput = () => {
		setExtInputTarget(null);
		setExtInput("");
	};

	const beginExtensionInput = (id: string, kind: ExtensionListKind) => {
		setExtInputTarget({ id, kind });
		setExtInput("");
		requestAnimationFrame(() => extInputRef.current?.focus());
	};

	const commitKeyword = (rule: SmartInputRule): void => {
		const keyword = keywordInput.trim();
		if (!keyword) {
			setError(t("settings.smartInput.keywordEmpty", "关键词不能为空"));
			return;
		}
		if (draft.rules.some((entry) => entry.id !== rule.id && entry.keyword === keyword)) {
			setError(t("settings.smartInput.keywordDuplicate", "关键词已存在"));
			return;
		}
		setError("");
		setEditingKeywordId(null);
		patchRule(rule.id, { keyword });
	};

	const extensionsFor = (rule: FormatRule, kind: ExtensionListKind): string[] =>
		kind === "include" ? rule.extensions : rule.excludeExtensions;

	const commitExtension = (rule: SmartInputRule, kind: ExtensionListKind): void => {
		const ext = normalizeExt(extInput);
		if (!ext) {
			setError(t("settings.smartInput.extInvalid", "后缀格式无效（例：pdf 或 .pdf）"));
			return;
		}
		const values = extensionsFor(rule, kind);
		if (values.includes(ext)) {
			setError(t("settings.smartInput.extDuplicate", "该后缀已存在"));
			return;
		}
		setError("");
		closeExtensionInput();
		patchRule(rule.id, kind === "include"
			? { extensions: [...values, ext] }
			: { excludeExtensions: [...values, ext] });
	};

	const commitNewExtension = (kind: ExtensionListKind): void => {
		if (!newRule) return;
		const ext = normalizeExt(extInput);
		if (!ext) {
			setError(t("settings.smartInput.extInvalid", "后缀格式无效（例：pdf 或 .pdf）"));
			return;
		}
		const values = extensionsFor(newRule, kind);
		if (values.includes(ext)) {
			setError(t("settings.smartInput.extDuplicate", "该后缀已存在"));
			return;
		}
		setError("");
		setExtInput("");
		setNewRule({
			...newRule,
			...(kind === "include"
				? { extensions: [...values, ext] }
				: { excludeExtensions: [...values, ext] }),
		});
		requestAnimationFrame(() => extInputRef.current?.focus());
	};

	const commitNewRule = (): void => {
		if (!newRule) return;
		const keyword = newRule.keyword.trim();
		if (!keyword) {
			setError(t("settings.smartInput.keywordEmpty", "关键词不能为空"));
			return;
		}
		if (draft.rules.some((rule) => rule.keyword === keyword)) {
			setError(t("settings.smartInput.keywordDuplicate", "关键词已存在"));
			return;
		}
		// A rule may be saved before formats are configured. It simply remains
		// inactive for file matching until the user adds an allow-list or turns
		// on all-formats mode.
		setError("");
		setNewRule(null);
		closeExtensionInput();
		patchConfig({
			rules: [
				{ id: `smart-rule-${Date.now().toString(36)}`, isPreset: false, keyword, extensions: newRule.extensions, allExtensions: newRule.allExtensions, excludeExtensions: newRule.excludeExtensions, enabled: true },
				...draft.rules,
			],
		});
	};

	const masterDisabled = !draft.enabled;

	const renderKeywordPill = (rule: SmartInputRule) => {
		const kind = kindFromRule(rule);
		const editing = editingKeywordId === rule.id;
		if (editing) {
			return (
				<Input
					size="sm"
					ref={keywordInputRef}
					variant="bare"
					aria-label={t("settings.smartInput.newKeywordPlaceholder", "关键词")}
					className={KEYWORD_INPUT_CLASS}
					value={keywordInput}
					spellCheck={false}
					onChange={(event) => setKeywordInput(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter") { event.preventDefault(); commitKeyword(rule); }
						if (event.key === "Escape") { setEditingKeywordId(null); setError(""); }
					}}
					onBlur={() => commitKeyword(rule)}
				/>
			);
		}
		return (
			<Tooltip label={t("settings.smartInput.renameKeyword", "点击重命名关键词")}>
				<button
					type="button"
					className={`inno-smart-set-pill box-border inline-flex h-7 min-w-[56px] max-w-[min(220px,45vw)] cursor-text items-center justify-center gap-[5px] overflow-hidden rounded-full border border-[color-mix(in_srgb,currentColor_24%,transparent)] bg-[color-mix(in_srgb,var(--inno-accent-soft)_78%,var(--inno-surface))] px-2.5 py-[3px] text-xs font-semibold leading-5 whitespace-nowrap text-ellipsis transition-all duration-[var(--inno-dur-fast)] ease-inno-out hover:border-[color-mix(in_srgb,var(--inno-accent)_45%,transparent)] ${rule.enabled ? "text-inno-text" : "is-off border-dashed text-inno-text-muted"}`}
					aria-label={`${t("settings.smartInput.renameKeyword", "点击重命名关键词")}：${rule.keyword}`}
					onClick={() => {
						setEditingKeywordId(rule.id);
						setKeywordInput(rule.keyword);
						requestAnimationFrame(() => keywordInputRef.current?.select());
					}}
				>
					<FileTypeIcon kind={kind} size={13} color={rule.enabled ? undefined : "var(--inno-text-subtle)"} />
					{rule.keyword}
				</button>
			</Tooltip>
		);
	};

	const renderExtensionList = (
		id: string,
		kind: ExtensionListKind,
		values: string[],
		emptyText: string,
		onRemove: (ext: string) => void,
		onCommit: () => void,
	) => {
		const editing = extInputTarget?.id === id && extInputTarget.kind === kind;
		return (
			<div className="inno-smart-set-exts inline-flex min-w-0 flex-1 flex-wrap items-center gap-1">
				{values.length === 0 && emptyText ? <span className="inno-smart-set-empty text-inno-micro leading-5 text-inno-text-subtle">{emptyText}</span> : null}
				{values.map((ext) => (
					<span key={ext} className="inno-smart-set-ext group/ext inline-flex items-center gap-0.5 rounded-md border border-transparent bg-inno-surface-muted py-px pr-1 pl-1.5 text-inno-micro leading-4 text-inno-text-muted [font-variant-ligatures:none] hover:border-inno-border">
						{ext}
						<Tooltip label={`${t("settings.smartInput.removeExt", "移除格式")} ${ext}`}>
							<button
								type="button"
								className="inno-smart-set-ext-x inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 text-xs leading-[14px] text-inno-text-subtle opacity-0 transition-all duration-[var(--inno-dur-fast)] ease-inno-out group-hover/ext:opacity-100 group-focus-within/ext:opacity-100 group-data-[new-row=true]/row:opacity-100 [@media(hover:none),(pointer:coarse)]:opacity-100 hover:text-inno-danger"
								aria-label={`${t("settings.smartInput.removeExt", "移除格式")} ${ext}`}
								onClick={() => onRemove(ext)}
							>
								×
							</button>
						</Tooltip>
					</span>
				))}
				{editing ? (
					<Input
						size="sm"
						ref={extInputRef}
						className="inno-smart-set-ext-input h-auto w-[76px] rounded-md border border-inno-border bg-inno-surface px-1.5 py-px text-inno-micro leading-4 outline-none"
						placeholder={t("settings.smartInput.extensionPlaceholder", "如 pdf")}
						aria-label={kind === "include"
							? t("settings.smartInput.allowFormats", "允许格式")
							: t("settings.smartInput.excludeFormats", "排除格式")}
						value={extInput}
						spellCheck={false}
						onChange={(event) => setExtInput(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter") { event.preventDefault(); onCommit(); }
							if (event.key === "Escape") { closeExtensionInput(); setError(""); }
						}}
						onBlur={() => { if (extInput.trim()) onCommit(); else closeExtensionInput(); }}
					/>
				) : (
					<Tooltip label={kind === "include"
						? t("settings.smartInput.addIncludeExt", "添加允许格式")
						: t("settings.smartInput.addExcludeExt", "添加排除格式")}>
						<button
							type="button"
							className="inno-smart-set-ext-add inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-md border border-dashed border-inno-border bg-transparent text-inno-text-subtle transition-all duration-[var(--inno-dur-fast)] ease-inno-out hover:border-solid hover:border-[color-mix(in_srgb,var(--inno-accent)_45%,transparent)] hover:bg-inno-accent-soft hover:text-inno-accent"
							aria-label={kind === "include"
								? t("settings.smartInput.addIncludeExt", "添加允许格式")
								: t("settings.smartInput.addExcludeExt", "添加排除格式")}
							disabled={state.isSaving}
							title={state.isSaving ? (kind === "include"
								? t("settings.smartInput.addIncludeExt", "添加允许格式")
								: t("settings.smartInput.addExcludeExt", "添加排除格式")) : undefined}
							onClick={() => beginExtensionInput(id, kind)}
						>
							<Plus size={11} />
						</button>
					</Tooltip>
				)}
			</div>
		);
	};

	const renderFormatSections = (
		id: string,
		rule: FormatRule,
		onToggleAll: () => void,
		onRemove: (kind: ExtensionListKind, ext: string) => void,
		onCommit: (kind: ExtensionListKind) => void,
	) => {
		// Every rule — presets included — exposes the all-formats switch; the
		// "文件" preset itself ships in all-formats mode.
		const canUseAllFormats = true;
		const allFormats = canUseAllFormats && rule.allExtensions;
		return (
			<div className="inno-smart-set-format-grid grid min-w-0 grid-cols-[minmax(0,1.35fr)_minmax(190px,0.85fr)] gap-2.5 border-t border-inno-settings-divider pt-2.5 max-[640px]:grid-cols-1">
				<div className="inno-smart-set-format-block min-w-0 rounded-lg border border-inno-settings-divider bg-inno-settings-card px-2.5 py-2">
					<div className="inno-smart-set-format-label mb-1.5 flex items-center justify-between gap-2 text-xs font-medium leading-4 text-inno-text-muted">
						<span>{t("settings.smartInput.allowFormats", "允许格式")}</span>
						<span className="inno-smart-set-format-head inline-flex min-w-0 items-center gap-2.5">
							<span className={`inno-smart-set-format-count flex-none text-inno-micro font-normal text-inno-text-subtle ${!allFormats && rule.extensions.length === 0 ? "is-empty" : ""}`}>
								{allFormats
									? t("settings.smartInput.allFormatsShort", "全部")
									: rule.extensions.length > 0
										? t("settings.smartInput.formatCount", "{{count}} 项", { count: rule.extensions.length })
										: t("settings.smartInput.noFormats", "尚未添加（暂不匹配文件）")}
							</span>
							{canUseAllFormats ? (
								<span className="inno-smart-set-all-row inline-flex min-h-[23px] items-center gap-2">
									<span className="inno-smart-set-all-text text-inno-micro text-inno-text-muted">{t("settings.smartInput.allFormats", "全部格式均可")}</span>
									<Switch checked={allFormats} disabled={state.isSaving} onChange={onToggleAll} aria-label={t("settings.smartInput.allFormats", "全部格式均可")} />
								</span>
							) : null}
						</span>
					</div>
					<div className="inno-smart-set-format-values flex min-h-[23px] min-w-0 flex-wrap items-center gap-1">
						{allFormats ? (
							rule.extensions.length > 0 ? (
								<span className="inno-smart-set-all-hint ml-2 inline-flex items-center text-inno-micro text-inno-text-subtle">
									{t("settings.smartInput.allFormatsSavedHint", "已保留 {{count}} 项具体格式，关闭后可继续编辑", { count: rule.extensions.length })}
								</span>
							) : null
						) : (
							renderExtensionList(
								id,
								"include",
								rule.extensions,
								"",
								(ext) => onRemove("include", ext),
								() => onCommit("include"),
							)
						)}
					</div>
				</div>
			<div className="inno-smart-set-format-block is-exclude min-w-0 rounded-lg border border-dashed border-inno-settings-divider bg-inno-settings-card px-2.5 py-2">
				<div className="inno-smart-set-format-label mb-1.5 flex items-center justify-between gap-2 text-xs font-medium leading-4 text-inno-text-muted">
					<span>{t("settings.smartInput.excludeFormats", "排除格式")}</span>
					<span className="inno-smart-set-format-count flex-none text-inno-micro font-normal text-inno-text-subtle">
						{rule.excludeExtensions.length > 0
							? t("settings.smartInput.formatCount", "{{count}} 项", { count: rule.excludeExtensions.length })
							: t("settings.smartInput.none", "无")}
					</span>
				</div>
				{renderExtensionList(
					id,
					"exclude",
					rule.excludeExtensions,
					t("settings.smartInput.noExclusions", "不排除任何格式"),
					(ext) => onRemove("exclude", ext),
					() => onCommit("exclude"),
				)}
			</div>
		</div>
		);
	};

	const renderRuleRow = (rule: SmartInputRule) => (
		<div key={rule.id} className={`inno-smart-set-row group/row grid min-w-0 gap-2.5 rounded-xl border border-inno-settings-divider bg-inno-settings-control px-3.5 py-3 shadow-inno-settings-control transition-[border-color,background] duration-[var(--inno-dur-fast)] ease-inno-out hover:border-inno-border-strong ${rule.enabled ? "" : "is-off opacity-[0.72]"}`}>
			<div className="inno-smart-set-row-head flex min-w-0 items-center justify-between gap-2.5 max-[640px]:flex-wrap max-[640px]:items-start">
				<div className="inno-smart-set-identity flex min-w-0 items-center gap-2">
					{renderKeywordPill(rule)}
					<span className="inno-smart-set-mode inline-flex max-w-[180px] overflow-hidden rounded-md bg-inno-settings-card px-2 py-0.5 text-xs leading-4 whitespace-nowrap text-ellipsis text-inno-text-subtle">
						{rule.allExtensions
							? t("settings.smartInput.allFormatsShort", "全部格式")
							: rule.extensions.length > 0
								? t("settings.smartInput.formatCount", "{{count}} 项", { count: rule.extensions.length })
								: t("settings.smartInput.notConfigured", "未配置")}
					</span>
				</div>
				<span className="flex shrink-0 items-center gap-2.5">
					<Switch
						checked={rule.enabled}
						disabled={state.isSaving}
						aria-label={t("settings.smartInput.toggleRule", "启用该关键词")}
						onChange={(value) => patchRule(rule.id, { enabled: value })}
					/>
					<Tooltip label={rule.isPreset
						? t("settings.smartInput.presetRuleHint", "系统预设关键词不可删除，只能关闭")
						: t("settings.smartInput.deleteRule", "删除规则")}>
						<button
							type="button"
							className="inno-smart-set-delete inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-inno-text-subtle transition-all duration-[var(--inno-dur-fast)] ease-inno-out hover:bg-inno-danger-bg hover:text-inno-danger disabled:cursor-not-allowed disabled:opacity-45"
							aria-label={t("settings.smartInput.deleteRule", "删除规则")}
							title={rule.isPreset ? t("settings.smartInput.presetRuleHint", "系统预设关键词不可删除，只能关闭") : undefined}
							disabled={state.isSaving || rule.isPreset}
							onClick={rule.isPreset ? undefined : () => patchConfig({ rules: draft.rules.filter((entry) => entry.id !== rule.id) })}
						>
							<Trash2 size={14} />
						</button>
					</Tooltip>
				</span>
			</div>
			{renderFormatSections(
				rule.id,
				rule,
				() => patchRule(rule.id, { allExtensions: !rule.allExtensions }),
				(kind, ext) => patchRule(rule.id, kind === "include"
					? { extensions: rule.extensions.filter((entry) => entry !== ext) }
					: { excludeExtensions: rule.excludeExtensions.filter((entry) => entry !== ext) }),
				(kind) => commitExtension(rule, kind),
			)}
		</div>
	);

	const renderNewRuleRow = () => newRule ? (
		<div data-new-row="true" className="inno-smart-set-row is-new group/row grid min-w-0 gap-2.5 rounded-xl bg-inno-settings-control px-3.5 py-3 shadow-inno-settings-control">
			<div className="inno-smart-set-row-head flex min-w-0 items-center justify-between gap-2.5 max-[640px]:flex-wrap max-[640px]:items-start">
				<Input
					size="sm"
					ref={newKeywordRef}
					variant="bare"
					aria-label={t("settings.smartInput.newKeywordPlaceholder", "关键词")}
					className={`${KEYWORD_INPUT_CLASS} is-primary flex-[0_1_150px]`}
					placeholder={t("settings.smartInput.newKeywordPlaceholder", "关键词")}
					value={newRule.keyword}
					spellCheck={false}
					onChange={(event) => setNewRule({ ...newRule, keyword: event.target.value })}
					onKeyDown={(event) => {
						if (event.key === "Enter") { event.preventDefault(); commitNewRule(); }
						if (event.key === "Escape") { setNewRule(null); closeExtensionInput(); setError(""); }
					}}
				/>
				<span className="inno-smart-set-new-hint min-w-0 flex-1 text-xs leading-[18px] text-inno-text-subtle max-[640px]:order-3 max-[640px]:basis-full">{t("settings.smartInput.newRuleHint", "格式可稍后配置")}</span>
				<span className="flex shrink-0 items-center gap-2">
					<Button variant="secondary" size="xs" shape="pill" onClick={() => { setNewRule(null); closeExtensionInput(); setError(""); }}>
						{t("common.cancel", "取消")}
					</Button>
					<Button variant="primary" size="xs" shape="pill" disabled={state.isSaving} onClick={commitNewRule}>
						{t("common.save", "保存")}
					</Button>
				</span>
			</div>
			{renderFormatSections(
				"__new__",
				newRule,
				() => setNewRule({ ...newRule, allExtensions: !newRule.allExtensions }),
				(kind, ext) => setNewRule({
					...newRule,
					...(kind === "include"
						? { extensions: newRule.extensions.filter((entry) => entry !== ext) }
						: { excludeExtensions: newRule.excludeExtensions.filter((entry) => entry !== ext) }),
				}),
				(kind) => commitNewExtension(kind),
			)}
		</div>
	) : null;

	return (
		<>
			<SettingsCard divided>
				<SettingsRow
					label={<span className="inline-flex items-center gap-1.5">{t("settings.smartInput.master", "便捷输入")} <span className="inno-smart-beta inno-smart-beta--settings ml-1.5 inline-flex select-none items-center rounded-full bg-[color-mix(in_srgb,var(--inno-accent)_9%,transparent)] px-[7px] py-0.5 align-[0.14em] text-inno-2xs font-semibold leading-none tracking-[0.04em] text-inno-accent uppercase -translate-y-[1.5px]">Beta</span></span>}
					description={t("settings.smartInput.masterDesc", "开启后输入 pdf / word 等关键词出现红色下划线，点击或拖入文件转为气泡")}
					control={<Switch checked={draft.enabled} disabled={state.isSaving} onChange={(value) => patchConfig({ enabled: value })} />}
				/>
				<SettingsRow
					label={t("settings.smartInput.allowDrag", "允许拖入填充")}
					description={t("settings.smartInput.allowDragDesc", "拖文件到气泡绑定；拖文件悬停关键词 1 秒自动转换")}
					control={<Switch checked={draft.allowDrag} disabled={masterDisabled || state.isSaving} onChange={(value) => patchConfig({ allowDrag: value })} />}
					disabled={masterDisabled}
				/>
				<SettingsRow
					label={t("settings.smartInput.allowRightClick", "允许右键附件转气泡")}
					description={t("settings.smartInput.allowRightClickDesc", "附件右键「插入为气泡」")}
					control={<Switch checked={draft.allowRightClick} disabled={masterDisabled || state.isSaving} onChange={(value) => patchConfig({ allowRightClick: value })} />}
					disabled={masterDisabled}
				/>
				<SettingsRow
					label={t("settings.smartInput.allowAgentCommands", "允许 Agent 命令转气泡")}
					description={t("settings.smartInput.allowAgentCommandsDesc", "输入“技能”或 skill 可选择技能；从 / Agent 命令中选择后生成命令气泡")}
					control={<Switch checked={draft.allowAgentCommands} disabled={masterDisabled || state.isSaving} onChange={(value) => patchConfig({ allowAgentCommands: value })} />}
					disabled={masterDisabled}
				/>
				<SettingsRow
					label={t("settings.smartInput.allowMcpKeywords", "允许 MCP（连接器）转气泡")}
					description={t("settings.smartInput.allowMcpKeywordsDesc", "输入 mcp 或“连接器”可选择 MCP 服务；通过 + 或 # 也可生成 MCP 气泡")}
					control={<Switch checked={draft.allowMcpKeywords !== false} disabled={masterDisabled || state.isSaving} onChange={(value) => patchConfig({ allowMcpKeywords: value })} />}
					disabled={masterDisabled}
				/>
			</SettingsCard>

			<SettingsCard className={`inno-smart-set-card p-5 ${masterDisabled ? "opacity-60" : ""}`}>
				<div className="inno-smart-set-card-head mb-3 flex items-center justify-between gap-3 max-[640px]:flex-wrap max-[640px]:items-start">
					<div className="flex min-w-0 items-center gap-2">
						<h4 className="text-sm font-medium text-[var(--inno-text)]">{t("settings.smartInput.rules", "关键词规则")}</h4>
						<span className="inno-smart-set-count inline-flex min-h-5 items-center rounded-full bg-inno-settings-control px-2 py-0.5 text-xs leading-4 text-inno-text-muted">{t("settings.smartInput.ruleCount", "共 {{count}} 条", { count: draft.rules.length })}</span>
						{state.isSaving ? <Spinner size={12} className="text-[var(--inno-text-subtle)]" /> : null}
					</div>
					<Button
						variant="secondary"
						size="xs"
						shape="pill"
						disabled={state.isSaving || Boolean(newRule)}
						onClick={() => {
							closeExtensionInput();
							setNewRule({ keyword: "", extensions: [], allExtensions: false, excludeExtensions: [], isPreset: false });
							requestAnimationFrame(() => newKeywordRef.current?.focus());
						}}
					>
						<Plus size={13} />
						{t("settings.smartInput.addRule", "新增关键词")}
					</Button>
				</div>
				{error ? <div className="inno-smart-set-error mx-0.5 mt-1 mb-2 text-inno-micro text-inno-danger [animation:inno-smart-shake_400ms_var(--inno-ease-out)] motion-reduce:animate-none">{error}</div> : null}
				<div className="inno-smart-set-list grid gap-2.5">
					{renderNewRuleRow()}
					{draft.rules.map((rule) => renderRuleRow(rule))}
					{draft.rules.length === 0 && !newRule ? (
						<div className="rounded-md border border-dashed border-[var(--inno-border)] px-3 py-4 text-center text-xs text-[var(--inno-text-subtle)]">
							{t("settings.smartInput.rulesEmpty", "暂无规则，点击「新增关键词」创建")}
						</div>
					) : null}
				</div>
				<p className="mt-3 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
					{t("settings.smartInput.rulesHint", "关键词按字面匹配；可限制允许格式，也可选择全部格式并设置排除项。后缀直接输入 pdf 即可，无需输入句点。设置仅影响后续输入。")}
				</p>
			</SettingsCard>
		</>
	);
}

export function SmartInputSettings() {
	const { t } = useTranslation();
	return (
		<SettingsSection
			title={<span className="inline-flex items-center gap-1.5">{t("settings.smartInput.title", "便捷输入")} <span className="inno-smart-beta inno-smart-beta--settings ml-1.5 inline-flex select-none items-center rounded-full bg-[color-mix(in_srgb,var(--inno-accent)_9%,transparent)] px-[7px] py-0.5 align-[0.14em] text-inno-2xs font-semibold leading-none tracking-[0.04em] text-inno-accent uppercase -translate-y-[1.5px]">Beta</span></span>}
			description={t("settings.smartInput.desc", "在输入框输入关键词即可转为文件气泡，把文件明确绑定到指代词")}
		>
			<SmartInputContent />
		</SettingsSection>
	);
}
