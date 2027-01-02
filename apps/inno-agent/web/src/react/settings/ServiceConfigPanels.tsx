import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSettingsStore } from "../../stores/settings-store.js";
import type { InnoSettings } from "../../types/settings.js";
import { Button, Input, SegmentedControl } from "../ui/index.js";
import { SettingsSubpageBack, SettingsSubpageFooter } from "./primitives.js";
import { SecretInput } from "./WebResearchPanels.js";
import { settingsIconUrl } from "./shared.js";

/* ---------- Sub-pages preserving all real fields ---------- */

export function ContentHubPanel({
	settings,
	footerHost,
	onBack,
}: {
	settings: InnoSettings;
	footerHost?: HTMLElement | null;
	onBack: () => void;
}) {
	const { t } = useTranslation();
	const hub = settings.contentHub;
	const [type, setType] = useState<"github" | "bundle">(hub?.type ?? "github");
	const [owner, setOwner] = useState(hub?.owner ?? "");
	const [repo, setRepo] = useState(hub?.repo ?? "");
	const [ref, setRef] = useState(hub?.ref ?? "");
	const [skillsPath, setSkillsPath] = useState(hub?.skillsPath ?? "");
	const [presetsPath, setPresetsPath] = useState(hub?.presetsPath ?? "");
	const [baseUrl, setBaseUrl] = useState(hub?.baseUrl ?? "");
	const [token, setToken] = useState(hub?.token ?? "");
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		setType(hub?.type ?? "github");
		setOwner(hub?.owner ?? "");
		setRepo(hub?.repo ?? "");
		setRef(hub?.ref ?? "");
		setSkillsPath(hub?.skillsPath ?? "");
		setPresetsPath(hub?.presetsPath ?? "");
		setBaseUrl(hub?.baseUrl ?? "");
		setToken(hub?.token ?? "");
		setSaved(false);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [hub?.type, hub?.owner, hub?.repo, hub?.ref, hub?.skillsPath, hub?.presetsPath, hub?.baseUrl, hub?.token]);

	async function handleSave() {
		setSaving(true);
		setSaved(false);
		setError(null);
		try {
			await useSettingsStore.getState().saveContentHub({
				type,
				owner: owner.trim(),
				repo: repo.trim(),
				ref: ref.trim(),
				skillsPath: skillsPath.trim(),
				presetsPath: presetsPath.trim(),
				baseUrl: baseUrl.trim(),
				token: token.trim(),
			});
			setSaved(true);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}

	return (
		<div className="grid gap-5 pb-6">
			<SettingsSubpageBack label={t("settings.tabs.integrations", "外部服务")} onClick={onBack} />

			<div className="flex items-center gap-3">
				<img src={settingsIconUrl("hub")} alt="" aria-hidden="true" draggable={false} className="h-9 w-9 shrink-0 select-none object-contain" />
				<div className="min-w-0">
					<h2 className="truncate text-xl font-semibold tracking-tight text-[var(--inno-text)]">
						{t("settings.contentHub.title", "内容源(技能库 + 预设)")}
					</h2>
					<p className="mt-0.5 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
						{t("settings.contentHub.desc", "技能库和预设工作区从这里拉取。默认公共仓库,可改为私有 GitHub 仓库或自托管服务。")}
					</p>
				</div>
			</div>

			<div className="divide-y divide-[var(--inno-settings-divider)] border-t border-[var(--inno-settings-divider)]">
				<div className="flex flex-wrap items-center justify-between gap-3 py-4">
					<span className="text-sm font-medium text-[var(--inno-text)]">
						{t("settings.contentHub.sourceType", "来源类型")}
					</span>
					<SegmentedControl
						value={type}
						onValueChange={(next) => { setType(next as "github" | "bundle"); setSaved(false); }}
						ariaLabel={t("settings.contentHub.title", "内容源(技能库 + 预设)")}
						items={[
							{ value: "github", label: "GitHub" },
							{ value: "bundle", label: t("settings.contentHub.bundle", "自托管服务") },
						]}
					/>
				</div>

				<div className="grid gap-3.5 py-4">
					{type === "github" ? (
						<>
							<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
								<label className="grid gap-1.5">
									<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.contentHub.owner", "所有者（Owner）")}</span>
									<Input size="md" value={owner} onChange={(e) => { setOwner(e.target.value); setSaved(false); }} placeholder="owner" autoComplete="off" />
								</label>
								<label className="grid gap-1.5">
									<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.contentHub.repo", "仓库名（Repo）")}</span>
									<Input size="md" value={repo} onChange={(e) => { setRepo(e.target.value); setSaved(false); }} placeholder="repo" autoComplete="off" />
								</label>
								<label className="grid gap-1.5">
									<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.contentHub.ref", "分支 / Ref")}</span>
									<Input size="md" value={ref} onChange={(e) => { setRef(e.target.value); setSaved(false); }} placeholder="main" autoComplete="off" />
								</label>
							</div>
							<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
								<label className="grid gap-1.5">
									<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.contentHub.skillsPath", "技能库路径")}</span>
									<Input size="md" className="font-mono text-xs" value={skillsPath} onChange={(e) => { setSkillsPath(e.target.value); setSaved(false); }} placeholder="skill-library" autoComplete="off" />
								</label>
								<label className="grid gap-1.5">
									<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.contentHub.presetsPath", "预设工作区路径")}</span>
									<Input size="md" className="font-mono text-xs" value={presetsPath} onChange={(e) => { setPresetsPath(e.target.value); setSaved(false); }} placeholder="workspace-templates" autoComplete="off" />
								</label>
							</div>
						</>
					) : (
						<label className="grid gap-1.5">
							<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.contentHub.baseUrl", "接口地址（Base URL）")}</span>
							<Input size="md" className="font-mono text-xs" value={baseUrl} onChange={(e) => { setBaseUrl(e.target.value); setSaved(false); }} placeholder="https://hub.example.com" autoComplete="off" />
						</label>
					)}

					<div className="grid gap-1.5">
						<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.contentHub.tokenLabel", "访问令牌（可选）")}</span>
						<SecretInput
							ariaLabel={t("settings.contentHub.tokenLabel", "访问令牌（可选）")}
							value={token}
							onChange={(next) => { setToken(next); setSaved(false); }}
							placeholder={t("settings.contentHub.tokenPlaceholder", "私有仓库或提高 GitHub API 速率限制") ?? ""}
						/>
					</div>
				</div>
			</div>

			<SettingsSubpageFooter footerHost={footerHost}>
				{error ? (
					<div role="alert" className="w-full rounded-xl bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
						{error}
					</div>
				) : null}
				<div className="ml-auto flex items-center gap-2">
					<Button variant="secondary" size="xs" shape="pill" disabled={saving} onClick={onBack}>
						{t("common.cancel", "取消")}
					</Button>
					<Button variant="primary" size="xs" shape="pill" disabled={saving} onClick={() => void handleSave()}>
						{saving ? t("common.saving", "保存中…") : saved ? t("settings.github.saved", "已保存") : t("common.save")}
					</Button>
				</div>
			</SettingsSubpageFooter>
		</div>
	);
}

export function OcrPanel({
	settings,
	footerHost,
	onBack,
}: {
	settings: InnoSettings;
	footerHost?: HTMLElement | null;
	onBack: () => void;
}) {
	const { t } = useTranslation();
	const ocr = settings.ocrApi;
	const maskedToken = ocr?.token ?? "";
	const hasExistingToken = Boolean(maskedToken);
	const [token, setToken] = useState("");
	const [model, setModel] = useState(ocr?.model ?? "");
	const [baseUrl, setBaseUrl] = useState(ocr?.baseUrl ?? "");
	const [tokenDirty, setTokenDirty] = useState(false);
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		setModel(ocr?.model ?? "");
		setBaseUrl(ocr?.baseUrl ?? "");
		setToken("");
		setTokenDirty(false);
		setSaved(false);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [maskedToken, ocr?.model, ocr?.baseUrl]);

	const dirty = tokenDirty || model !== (ocr?.model ?? "") || baseUrl !== (ocr?.baseUrl ?? "");

	async function handleSave() {
		setSaving(true);
		setSaved(false);
		setError(null);
		try {
			await useSettingsStore.getState().saveOcr({
				token: tokenDirty ? token.trim() : maskedToken,
				model: model.trim() || undefined,
				baseUrl: baseUrl.trim() || undefined,
			});
			setSaved(true);
			setToken("");
			setTokenDirty(false);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}

	async function handleClear() {
		setSaving(true);
		setSaved(false);
		setError(null);
		try {
			await useSettingsStore.getState().saveOcr({ token: "" });
			setSaved(true);
			setToken("");
			setTokenDirty(false);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}

	return (
		<div className="grid gap-5 pb-6">
			<SettingsSubpageBack label={t("settings.tabs.integrations", "外部服务")} onClick={onBack} />

			<div className="flex items-center gap-3">
				<img src={settingsIconUrl("ocr")} alt="" aria-hidden="true" draggable={false} className="h-9 w-9 shrink-0 select-none object-contain" />
				<div className="min-w-0">
					<h2 className="truncate text-xl font-semibold tracking-tight text-[var(--inno-text)]">
						{t("settings.ocr.title", "OCR API (图片文字识别)")}
					</h2>
					<p className="mt-0.5 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
						{t("settings.ocr.desc", "当接入的模型不支持图片识别时，调用百度 vl-ocr API 提取图片文字。需在百度 AI Studio 获取 token。")}
					</p>
				</div>
			</div>

			<div className="border-t border-[var(--inno-settings-divider)] pt-4">
				<div className="grid gap-3.5">
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<div className="grid gap-1.5">
							<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.ocr.tokenLabel", "访问令牌")}</span>
							<SecretInput
								ariaLabel={t("settings.ocr.tokenLabel", "访问令牌")}
								value={token}
								onChange={(next) => { setToken(next); setTokenDirty(true); setSaved(false); }}
								placeholder={hasExistingToken ? maskedToken : (t("settings.ocr.tokenPlaceholder", "Bearer Token") ?? "")}
							/>
						</div>
						<label className="grid gap-1.5">
							<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.ocr.modelLabel", "识别模型")}</span>
							<Input
								size="md"
								value={model}
								onChange={(e) => { setModel(e.target.value); setSaved(false); }}
								placeholder={t("settings.ocr.modelPlaceholder", "PaddleOCR-VL-1.6") ?? ""}
								autoComplete="off"
							/>
						</label>
					</div>

					<label className="grid gap-1.5">
						<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.ocr.baseUrlLabel", "接口地址（Endpoint）")}</span>
						<Input
							size="md"
							className="font-mono text-xs"
							value={baseUrl}
							onChange={(e) => { setBaseUrl(e.target.value); setSaved(false); }}
							placeholder={t("settings.ocr.baseUrlPlaceholder", "https://paddleocr.aistudio-app.com/api/v2/ocr/jobs") ?? ""}
							autoComplete="off"
						/>
					</label>
				</div>
			</div>

			<SettingsSubpageFooter footerHost={footerHost}>
				{error ? (
					<div role="alert" className="w-full rounded-xl bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
						{error}
					</div>
				) : null}
				<div>
					{hasExistingToken ? (
						<Button variant="danger" size="xs" shape="pill" disabled={saving} onClick={() => void handleClear()}>
							{t("settings.ocr.clear", "清除")}
						</Button>
					) : null}
				</div>
				<div className="ml-auto flex items-center gap-2">
					<Button variant="secondary" size="xs" shape="pill" disabled={saving} onClick={onBack}>
						{t("common.cancel", "取消")}
					</Button>
					<Button variant="primary" size="xs" shape="pill" disabled={saving || !dirty} onClick={() => void handleSave()}>
						{saving ? t("common.saving", "保存中…") : saved ? t("settings.ocr.saved", "已保存") : t("common.save")}
					</Button>
				</div>
			</SettingsSubpageFooter>
		</div>
	);
}

export function TavilyPanel({
	settings,
	footerHost,
	onBack,
}: {
	settings: InnoSettings;
	footerHost?: HTMLElement | null;
	onBack: () => void;
}) {
	const { t } = useTranslation();
	const maskedKey = settings.tavily?.apiKey ?? "";
	const hasExistingKey = Boolean(maskedKey);
	const [apiKey, setApiKey] = useState("");
	const [keyDirty, setKeyDirty] = useState(false);
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		setApiKey("");
		setKeyDirty(false);
		setSaved(false);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [maskedKey]);

	async function handleSave() {
		setSaving(true);
		setSaved(false);
		setError(null);
		try {
			await useSettingsStore.getState().saveTavily(keyDirty ? apiKey.trim() : maskedKey);
			setSaved(true);
			setApiKey("");
			setKeyDirty(false);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}

	async function handleClear() {
		setSaving(true);
		setSaved(false);
		setError(null);
		try {
			await useSettingsStore.getState().saveTavily("");
			setSaved(true);
			setApiKey("");
			setKeyDirty(false);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}

	return (
		<div className="grid gap-5 pb-6">
			<SettingsSubpageBack label={t("settings.tabs.integrations", "外部服务")} onClick={onBack} />

			<div className="flex items-center gap-3">
				<img src={settingsIconUrl("tavily")} alt="" aria-hidden="true" draggable={false} className="h-9 w-9 shrink-0 select-none object-contain" />
				<div className="min-w-0">
					<h2 className="truncate text-xl font-semibold tracking-tight text-[var(--inno-text)]">
						{t("settings.tavily.title", "联网搜索 (Tavily)")}
					</h2>
					<p className="mt-0.5 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
						{t("settings.tavily.desc", "为 agent 提供联网检索能力。需在 tavily.com 获取 API Key。")}
					</p>
				</div>
			</div>

			<div className="border-t border-[var(--inno-settings-divider)] pt-4">
				<div className="grid gap-1.5">
					<span className="text-xs font-medium text-[var(--inno-text-muted)]">Tavily API Key</span>
					<SecretInput
						ariaLabel="Tavily API Key"
						value={apiKey}
						onChange={(next) => { setApiKey(next); setKeyDirty(true); setSaved(false); }}
						placeholder={hasExistingKey ? maskedKey : (t("settings.tavily.placeholder", "tvly-…") ?? "")}
					/>
				</div>
			</div>

			<SettingsSubpageFooter footerHost={footerHost}>
				{error ? (
					<div role="alert" className="w-full rounded-xl bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
						{error}
					</div>
				) : null}
				<div>
					{hasExistingKey ? (
						<Button variant="danger" size="xs" shape="pill" disabled={saving} onClick={() => void handleClear()}>
							{t("settings.tavily.clear", "清除")}
						</Button>
					) : null}
				</div>
				<div className="ml-auto flex items-center gap-2">
					<Button variant="secondary" size="xs" shape="pill" disabled={saving} onClick={onBack}>
						{t("common.cancel", "取消")}
					</Button>
					<Button variant="primary" size="xs" shape="pill" disabled={saving || !keyDirty} onClick={() => void handleSave()}>
						{saving ? t("common.saving", "保存中…") : saved ? t("settings.tavily.saved", "已保存") : t("common.save")}
					</Button>
				</div>
			</SettingsSubpageFooter>
		</div>
	);
}

