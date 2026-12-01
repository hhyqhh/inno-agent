import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { BookOpen, ChevronDown } from "lucide-react";
import type {
	InnoSettings,
	LiteratureReviewProbeResult,
	LiteratureReviewSettings,
	LiteratureReviewSettingsPatch,
} from "../../types/settings.js";
import { probeLiteratureReviewSettings, saveLiteratureReviewSettings } from "../../api/settings.js";
import { Button, Input, Switch } from "../ui/index.js";

const EMPTY_SETTINGS: LiteratureReviewSettings = {
	enabled: false,
	runtimeSupported: true,
	chatProvider: "",
	chatModel: "",
	embedding: { baseUrl: "", model: "", apiKey: "", configured: false },
	semanticScholarApiKey: "",
	mailto: "",
};

function selectionValue(provider: string, model: string): string {
	return provider && model ? JSON.stringify([provider, model]) : "";
}

function parseSelection(value: string): { provider: string; model: string } {
	if (!value) return { provider: "", model: "" };
	const [provider, model] = JSON.parse(value) as [string, string];
	return { provider, model };
}

export function LiteratureReviewSettingsCard({ settings }: { settings: InnoSettings }) {
	const { t } = useTranslation();
	const saved = settings.literatureReview ?? EMPTY_SETTINGS;
	const [open, setOpen] = useState(false);
	const [data, setData] = useState<LiteratureReviewSettings>(saved);
	const [enabled, setEnabled] = useState(saved.enabled);
	const [chatProvider, setChatProvider] = useState(saved.chatProvider);
	const [chatModel, setChatModel] = useState(saved.chatModel);
	const [embeddingBaseUrl, setEmbeddingBaseUrl] = useState(saved.embedding.baseUrl);
	const [embeddingModel, setEmbeddingModel] = useState(saved.embedding.model);
	const [embeddingApiKey, setEmbeddingApiKey] = useState(saved.embedding.apiKey);
	const [semanticScholarApiKey, setSemanticScholarApiKey] = useState(saved.semanticScholarApiKey);
	const [mailto, setMailto] = useState(saved.mailto);
	const [saving, setSaving] = useState(false);
	const [testing, setTesting] = useState(false);
	const [savedVisible, setSavedVisible] = useState(false);
	const [error, setError] = useState("");
	const [probe, setProbe] = useState<LiteratureReviewProbeResult | null>(null);

	useEffect(() => {
		setData(saved);
		setEnabled(saved.enabled);
		setChatProvider(saved.chatProvider);
		setChatModel(saved.chatModel);
		setEmbeddingBaseUrl(saved.embedding.baseUrl);
		setEmbeddingModel(saved.embedding.model);
		setEmbeddingApiKey(saved.embedding.apiKey);
		setSemanticScholarApiKey(saved.semanticScholarApiKey);
		setMailto(saved.mailto);
		setSavedVisible(false);
		setProbe(null);
		setError("");
		// The settings overlay revalidates the complete object on each open.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [settings.literatureReview]);

	const patch = useMemo<LiteratureReviewSettingsPatch>(() => ({
		enabled,
		chatProvider,
		chatModel,
		embedding: {
			baseUrl: embeddingBaseUrl.trim(),
			model: embeddingModel.trim(),
			apiKey: embeddingApiKey.trim(),
		},
		semanticScholarApiKey: semanticScholarApiKey.trim(),
		mailto: mailto.trim(),
	}), [enabled, chatProvider, chatModel, embeddingBaseUrl, embeddingModel, embeddingApiKey, semanticScholarApiKey, mailto]);

	const savedPatch = useMemo<LiteratureReviewSettingsPatch>(() => ({
		enabled: data.enabled,
		chatProvider: data.chatProvider,
		chatModel: data.chatModel,
		embedding: {
			baseUrl: data.embedding.baseUrl,
			model: data.embedding.model,
			apiKey: data.embedding.apiKey,
		},
		semanticScholarApiKey: data.semanticScholarApiKey,
		mailto: data.mailto,
	}), [data]);
	const dirty = JSON.stringify(patch) !== JSON.stringify(savedPatch);
	const models = settings.configuredModels ?? settings.availableModels ?? [];

	function changed() {
		setSavedVisible(false);
		setProbe(null);
		setError("");
	}

	function changeSelection(value: string) {
		const selection = parseSelection(value);
		setChatProvider(selection.provider);
		setChatModel(selection.model);
		changed();
	}

	async function handleSave() {
		setSaving(true);
		setError("");
		try {
			const next = await saveLiteratureReviewSettings(patch);
			setData(next);
			setSavedVisible(true);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}

	async function handleProbe() {
		setTesting(true);
		setError("");
		setProbe(null);
		try {
			setProbe(await probeLiteratureReviewSettings(patch));
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setTesting(false);
		}
	}

	return (
		<div className="min-w-0 rounded-lg bg-[var(--inno-surface)] p-4">
			<button className="inno-settings-card-toggle flex w-full min-w-0 items-start gap-2 text-left" onClick={() => setOpen((value) => !value)}>
				<BookOpen size={16} className="mt-0.5 shrink-0 text-[var(--inno-text)]" />
				<div className="min-w-0 flex-1">
					<h4 className="break-words text-sm font-medium text-[var(--inno-text)]">{t("settings.literatureReview.title")}</h4>
					<p className="mt-1 max-w-full break-words text-xs leading-relaxed text-[var(--inno-text-muted)]">{t("settings.literatureReview.desc")}</p>
					{!open && (
						<p className="mt-1 break-all text-xs leading-relaxed text-[var(--inno-text-subtle)]">
							{t(data.enabled ? (data.embedding.configured ? "settings.literatureReview.ready" : "settings.literatureReview.searchOnly") : "settings.literatureReview.disabled")}
						</p>
					)}
				</div>
				<ChevronDown size={14} className={`mt-1 shrink-0 text-[var(--inno-text-subtle)] transition-transform ${open ? "rotate-180" : ""}`} />
			</button>

			{open ? (
				<div className="mt-4 grid gap-3">
					<div className="flex items-center justify-between gap-3">
						<div>
							<div className="text-xs font-medium text-[var(--inno-text)]">{t("settings.literatureReview.enable")}</div>
							<div className="mt-0.5 text-xs text-[var(--inno-text-muted)]">{t("settings.literatureReview.enableDesc")}</div>
						</div>
						<Switch checked={enabled} aria-label={t("settings.literatureReview.enable")} onChange={(value) => { setEnabled(value); changed(); }} />
					</div>

					{!saved.runtimeSupported && <p className="text-xs text-[var(--inno-danger,var(--inno-accent))]">{t("settings.literatureReview.unsupported")}</p>}

					<label className="grid gap-1 text-xs text-[var(--inno-text-muted)]">
						{t("settings.literatureReview.chatModel")}
						<select
							aria-label={t("settings.literatureReview.chatModel")}
							className="h-9 rounded-md border border-[var(--inno-border)] bg-[var(--inno-card-bg)] px-2.5 text-sm text-[var(--inno-text)]"
							value={selectionValue(chatProvider, chatModel)}
							onChange={(event) => changeSelection(event.target.value)}
						>
							<option value="">{t("settings.literatureReview.followCurrent")}</option>
							{models.map((model) => (
								<option key={`${model.provider}\0${model.id}`} value={selectionValue(model.provider, model.id)}>{model.name} · {model.provider}</option>
							))}
						</select>
					</label>

					<div className="border-t border-[var(--inno-border)] pt-3 text-xs font-medium text-[var(--inno-text)]">{t("settings.literatureReview.embeddingTitle")}</div>
					<p className="-mt-2 text-xs leading-relaxed text-[var(--inno-text-muted)]">{t("settings.literatureReview.embeddingDesc")}</p>
					<Input size="sm" aria-label={t("settings.literatureReview.embeddingBaseUrl")} value={embeddingBaseUrl} onChange={(event) => { setEmbeddingBaseUrl(event.target.value); changed(); }} placeholder="https://api.example.com/v1" autoComplete="off" />
					<div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] gap-2">
						<Input size="sm" aria-label={t("settings.literatureReview.embeddingModel")} value={embeddingModel} onChange={(event) => { setEmbeddingModel(event.target.value); changed(); }} placeholder={t("settings.literatureReview.embeddingModelPlaceholder") ?? ""} autoComplete="off" />
						<Input size="sm" aria-label={t("settings.literatureReview.embeddingApiKey")} type="password" value={embeddingApiKey} onChange={(event) => { setEmbeddingApiKey(event.target.value); changed(); }} placeholder={t("settings.literatureReview.apiKeyOptional") ?? ""} autoComplete="off" />
					</div>

					<details className="rounded-md border border-[var(--inno-border)] px-3 py-2">
						<summary className="cursor-pointer text-xs text-[var(--inno-text-muted)]">{t("settings.literatureReview.advanced")}</summary>
						<div className="mt-3 grid gap-2">
							<Input size="sm" aria-label={t("settings.literatureReview.semanticScholarApiKey")} type="password" value={semanticScholarApiKey} onChange={(event) => { setSemanticScholarApiKey(event.target.value); changed(); }} placeholder={t("settings.literatureReview.semanticScholarApiKey") ?? ""} autoComplete="off" />
							<Input size="sm" aria-label={t("settings.literatureReview.mailto")} value={mailto} onChange={(event) => { setMailto(event.target.value); changed(); }} placeholder={t("settings.literatureReview.mailtoPlaceholder") ?? ""} autoComplete="off" />
						</div>
					</details>

					<p className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">{t("settings.literatureReview.privacy")}</p>
					{error && <p role="alert" className="break-words text-xs text-[var(--inno-danger,var(--inno-accent))]">{error}</p>}
					{probe && (
						<div className="grid gap-1 rounded-md border border-[var(--inno-border)] p-3 text-xs" aria-live="polite">
							{(["chat", "embedding"] as const).map((key) => (
								<div key={key} className={probe[key].ok ? "text-[var(--inno-success,var(--inno-accent))]" : "text-[var(--inno-danger,var(--inno-accent))]"}>
									{t(`settings.literatureReview.probe.${key}`)}: {probe[key].message}
								</div>
							))}
						</div>
					)}
					<div className="flex flex-wrap items-center gap-2">
						<Button variant="primary" disabled={saving || testing || !dirty} onClick={() => void handleSave()}>
							{saving ? t("common.loading") : savedVisible && !dirty ? t("settings.literatureReview.saved") : t("common.save")}
						</Button>
						<Button variant="secondary" disabled={saving || testing} onClick={() => void handleProbe()}>
							{testing ? t("settings.literatureReview.testing") : t("settings.literatureReview.test")}
						</Button>
						{savedVisible && <span className="text-[11px] text-[var(--inno-text-muted)]">{t("settings.literatureReview.restartHint")}</span>}
					</div>
				</div>
			) : null}
		</div>
	);
}
