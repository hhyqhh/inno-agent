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
import {
	Button,
	Collapsible,
	Input,
	Select,
	SelectContent,
	SelectOption,
	SelectTrigger,
	SelectValue,
	Switch,
} from "../ui/index.js";
import {
	SettingsCollapsibleCard,
	SettingsFieldTile,
	SettingsRow,
	SettingsStatusBadge,
} from "./primitives.js";

const FOLLOW_CURRENT_VALUE = "__follow_current__";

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
	return provider && model ? JSON.stringify([provider, model]) : FOLLOW_CURRENT_VALUE;
}

function parseSelection(value: string): { provider: string; model: string } {
	if (!value || value === FOLLOW_CURRENT_VALUE) return { provider: "", model: "" };
	const [provider, model] = JSON.parse(value) as [string, string];
	return { provider, model };
}

export function LiteratureReviewSettingsCard({ settings }: { settings: InnoSettings }) {
	const { t } = useTranslation();
	const saved = settings.literatureReview ?? EMPTY_SETTINGS;
	const isWorkerPool = settings.executionMode === "worker-pool";
	const [open, setOpen] = useState(false);
	const [advancedOpen, setAdvancedOpen] = useState(false);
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
	const currentSelection = selectionValue(chatProvider, chatModel);
	const hasCurrentModelOption = !chatProvider
		|| !chatModel
		|| models.some((model) => model.provider === chatProvider && model.id === chatModel);
	const statusTone = !data.enabled
		? "neutral"
		: data.embedding.configured
			? "success"
			: "warning";
	const statusLabel = data.enabled
		? t("common.enabled")
		: t("settings.literatureReview.disabled");
	const summaryText = data.enabled
		? t(data.embedding.configured ? "settings.literatureReview.ready" : "settings.literatureReview.searchOnly")
		: undefined;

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
		<SettingsCollapsibleCard
			icon={<BookOpen size={15} />}
			title={t("settings.literatureReview.title")}
			description={t("settings.literatureReview.desc")}
			summary={summaryText}
			badge={
				<SettingsStatusBadge tone={statusTone} dot={data.enabled}>
					{statusLabel}
				</SettingsStatusBadge>
			}
			open={open}
			onToggle={() => setOpen((value) => !value)}
		>
			<div className="grid gap-4">
				<SettingsRow
					label={t("settings.literatureReview.enable")}
					description={t(
						isWorkerPool
							? "settings.literatureReview.enableSessionReloadDesc"
							: "settings.literatureReview.enableDesc",
					)}
					hint={!saved.runtimeSupported ? t("settings.literatureReview.unsupported") : undefined}
					hintTone="danger"
					control={
						<Switch
							checked={enabled}
							aria-label={t("settings.literatureReview.enable")}
							onChange={(value) => { setEnabled(value); changed(); }}
						/>
					}
				/>

				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="min-w-0">
						<div className="text-xs font-medium text-[var(--inno-text)]">
							{t("settings.literatureReview.chatModel")}
						</div>
					</div>
					<Select
						value={currentSelection}
						onValueChange={changeSelection}
					>
						<SelectTrigger
							className="min-w-48 max-w-full text-xs"
							aria-label={t("settings.literatureReview.chatModel")}
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent align="end">
							<SelectOption value={FOLLOW_CURRENT_VALUE} label={t("settings.literatureReview.followCurrent")} />
							{!hasCurrentModelOption ? (
								<SelectOption value={currentSelection} label={`${chatModel} · ${chatProvider}`} />
							) : null}
							{models.map((model) => (
								<SelectOption
									key={`${model.provider}\0${model.id}`}
									value={selectionValue(model.provider, model.id)}
									label={`${model.name} · ${model.provider}`}
								/>
							))}
						</SelectContent>
					</Select>
				</div>

				<div className="grid gap-2.5 border-t border-[var(--inno-settings-divider)] pt-3.5">
					<div>
						<div className="text-xs font-medium text-[var(--inno-text)]">
							{t("settings.literatureReview.embeddingTitle")}
						</div>
						<p className="mt-0.5 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
							{t("settings.literatureReview.embeddingDesc")}
						</p>
					</div>

					<SettingsFieldTile
						label={t("settings.literatureReview.embeddingBaseUrl")}
						dot={data.embedding.configured ? "success" : "neutral"}
					>
						<Input
							size="sm"
							variant="bare"
							className="w-full font-mono text-xs"
							aria-label={t("settings.literatureReview.embeddingBaseUrl")}
							value={embeddingBaseUrl}
							onChange={(event) => { setEmbeddingBaseUrl(event.target.value); changed(); }}
							placeholder="https://api.example.com/v1"
							autoComplete="off"
						/>
					</SettingsFieldTile>

					<div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
						<SettingsFieldTile label={t("settings.literatureReview.embeddingModel")}>
							<Input
								size="sm"
								variant="bare"
								className="w-full text-xs"
								aria-label={t("settings.literatureReview.embeddingModel")}
								value={embeddingModel}
								onChange={(event) => { setEmbeddingModel(event.target.value); changed(); }}
								placeholder={t("settings.literatureReview.embeddingModelPlaceholder") ?? ""}
								autoComplete="off"
							/>
						</SettingsFieldTile>
						<SettingsFieldTile label={t("settings.literatureReview.embeddingApiKey")}>
							<Input
								size="sm"
								variant="bare"
								className="w-full text-xs"
								aria-label={t("settings.literatureReview.embeddingApiKey")}
								type="password"
								value={embeddingApiKey}
								onChange={(event) => { setEmbeddingApiKey(event.target.value); changed(); }}
								placeholder={t("settings.literatureReview.apiKeyOptional") ?? ""}
								autoComplete="off"
							/>
						</SettingsFieldTile>
					</div>
				</div>

				<div className="grid gap-2.5">
					<div>
						<Button
							variant="ghost"
							size="xs"
							shape="pill"
							aria-expanded={advancedOpen}
							onClick={() => setAdvancedOpen((value) => !value)}
						>
							<ChevronDown size={13} className={`transition-transform duration-150 ${advancedOpen ? "rotate-180" : ""}`} />
							{t("settings.literatureReview.advanced")}
						</Button>
					</div>
					<Collapsible open={advancedOpen} duration="ui">
						<div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
							<SettingsFieldTile label={t("settings.literatureReview.semanticScholarApiKey")}>
								<Input
									size="sm"
									variant="bare"
									className="w-full text-xs"
									aria-label={t("settings.literatureReview.semanticScholarApiKey")}
									type="password"
									value={semanticScholarApiKey}
									onChange={(event) => { setSemanticScholarApiKey(event.target.value); changed(); }}
									placeholder={t("settings.literatureReview.semanticScholarApiKey") ?? ""}
									autoComplete="off"
								/>
							</SettingsFieldTile>
							<SettingsFieldTile label={t("settings.literatureReview.mailto")}>
								<Input
									size="sm"
									variant="bare"
									className="w-full text-xs"
									aria-label={t("settings.literatureReview.mailto")}
									value={mailto}
									onChange={(event) => { setMailto(event.target.value); changed(); }}
									placeholder={t("settings.literatureReview.mailtoPlaceholder") ?? ""}
									autoComplete="off"
								/>
							</SettingsFieldTile>
						</div>
					</Collapsible>
				</div>

				{error ? (
					<p role="alert" className="break-words text-xs text-[var(--inno-danger)]">
						{error}
					</p>
				) : null}

				{probe ? (
					<div
						className="grid gap-1.5 rounded-xl bg-[var(--inno-settings-control-bg)] px-3.5 py-2.5 text-xs shadow-[var(--inno-settings-control-shadow)]"
						aria-live="polite"
					>
						{(["chat", "embedding"] as const).map((key) => (
							<div
								key={key}
								className={`flex items-start gap-2 ${probe[key].ok ? "text-[var(--inno-success)]" : "text-[var(--inno-danger)]"}`}
							>
								<span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
								<span className="min-w-0 break-words">
									{t(`settings.literatureReview.probe.${key}`)}: {probe[key].message}
								</span>
							</div>
						))}
					</div>
				) : null}

				<div className="flex flex-wrap items-center justify-between gap-3 pt-1">
					<div className="grid min-w-0 flex-1 gap-0.5">
						<p className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">
							{t("settings.literatureReview.privacy")}
						</p>
						{savedVisible ? (
							<p className="text-xs text-[var(--inno-text-muted)]">
								{t(
									isWorkerPool
										? "settings.literatureReview.sessionReloadHint"
										: "settings.literatureReview.restartHint",
								)}
							</p>
						) : null}
					</div>
					<div className="flex shrink-0 flex-wrap items-center gap-2">
						<Button
							variant="secondary"
							size="xs"
							shape="pill"
							disabled={saving || testing}
							onClick={() => void handleProbe()}
							className="shrink-0"
						>
							{testing ? t("settings.literatureReview.testing") : t("settings.literatureReview.test")}
						</Button>
						<Button
							variant="primary"
							size="xs"
							shape="pill"
							disabled={saving || testing || !dirty}
							onClick={() => void handleSave()}
							className="shrink-0"
						>
							{saving ? t("common.loading") : savedVisible && !dirty ? t("settings.literatureReview.saved") : t("common.save")}
						</Button>
					</div>
				</div>
			</div>
		</SettingsCollapsibleCard>
	);
}
