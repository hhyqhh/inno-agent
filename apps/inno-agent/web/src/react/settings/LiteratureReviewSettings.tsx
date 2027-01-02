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
	SettingsSubpageBack,
	SettingsSubpageFooter,
} from "./primitives.js";
import { settingsIconUrl } from "./shared.js";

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

function useLiteratureReviewForm(settings: InnoSettings) {
	const saved = settings.literatureReview ?? EMPTY_SETTINGS;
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

	async function handleSave(onSaved?: (next: LiteratureReviewSettings) => void) {
		setSaving(true);
		setError("");
		try {
			const next = await saveLiteratureReviewSettings(patch);
			setData(next);
			setSavedVisible(true);
			onSaved?.(next);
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

	return {
		saved,
		data,
		enabled,
		setEnabled,
		chatProvider,
		chatModel,
		changeSelection,
		embeddingBaseUrl,
		setEmbeddingBaseUrl,
		embeddingModel,
		setEmbeddingModel,
		embeddingApiKey,
		setEmbeddingApiKey,
		semanticScholarApiKey,
		setSemanticScholarApiKey,
		mailto,
		setMailto,
		saving,
		testing,
		savedVisible,
		error,
		probe,
		dirty,
		changed,
		handleSave,
		handleProbe,
	};
}

function LiteratureReviewFields({
	settings,
	form,
	advancedOpen,
	flat = false,
	onToggleAdvanced,
}: {
	settings: InnoSettings;
	form: ReturnType<typeof useLiteratureReviewForm>;
	advancedOpen: boolean;
	flat?: boolean;
	onToggleAdvanced: () => void;
}) {
	const { t } = useTranslation();
	const isWorkerPool = settings.executionMode === "worker-pool";
	const models = settings.configuredModels ?? settings.availableModels ?? [];
	const currentSelection = selectionValue(form.chatProvider, form.chatModel);
	const hasCurrentModelOption = !form.chatProvider
		|| !form.chatModel
		|| models.some((model) => model.provider === form.chatProvider && model.id === form.chatModel);

	return (
		<>
			<SettingsRow
				label={t("settings.literatureReview.enable")}
				description={t(
					isWorkerPool
						? "settings.literatureReview.enableSessionReloadDesc"
						: "settings.literatureReview.enableDesc",
				)}
				hint={!form.saved.runtimeSupported ? t("settings.literatureReview.unsupported") : undefined}
				hintTone="danger"
				control={
					<Switch
						checked={form.enabled}
						aria-label={t("settings.literatureReview.enable")}
						onChange={(value) => { form.setEnabled(value); form.changed(); }}
					/>
				}
			/>

			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="min-w-0">
					<div className="text-xs font-medium text-[var(--inno-text)]">
						{t("settings.literatureReview.chatModel")}
					</div>
				</div>
				<Select value={currentSelection} onValueChange={form.changeSelection}>
					<SelectTrigger
						className="min-w-48 max-w-full text-xs"
						aria-label={t("settings.literatureReview.chatModel")}
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent align="end">
						<SelectOption value={FOLLOW_CURRENT_VALUE} label={t("settings.literatureReview.followCurrent")} />
						{!hasCurrentModelOption ? (
							<SelectOption value={currentSelection} label={`${form.chatModel} · ${form.chatProvider}`} />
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

				{flat ? (
					<label className="grid gap-1.5">
						<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.literatureReview.embeddingBaseUrl")}</span>
						<Input
							size="md"
							className="font-mono text-xs"
							aria-label={t("settings.literatureReview.embeddingBaseUrl")}
							value={form.embeddingBaseUrl}
							onChange={(event) => { form.setEmbeddingBaseUrl(event.target.value); form.changed(); }}
							placeholder="https://api.example.com/v1"
							autoComplete="off"
						/>
					</label>
				) : (
					<SettingsFieldTile label={t("settings.literatureReview.embeddingBaseUrl")}>
						<Input
							size="sm"
							variant="bare"
							className="w-full font-mono text-xs"
							aria-label={t("settings.literatureReview.embeddingBaseUrl")}
							value={form.embeddingBaseUrl}
							onChange={(event) => { form.setEmbeddingBaseUrl(event.target.value); form.changed(); }}
							placeholder="https://api.example.com/v1"
							autoComplete="off"
						/>
					</SettingsFieldTile>
				)}

				<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
					{flat ? (
						<>
							<label className="grid gap-1.5">
								<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.literatureReview.embeddingModel")}</span>
								<Input
									size="md"
									className="text-xs"
									aria-label={t("settings.literatureReview.embeddingModel")}
									value={form.embeddingModel}
									onChange={(event) => { form.setEmbeddingModel(event.target.value); form.changed(); }}
									placeholder={t("settings.literatureReview.embeddingModelPlaceholder") ?? ""}
									autoComplete="off"
								/>
							</label>
							<label className="grid gap-1.5">
								<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.literatureReview.embeddingApiKey")}</span>
								<Input
									size="md"
									className="text-xs"
									aria-label={t("settings.literatureReview.embeddingApiKey")}
									type="password"
									value={form.embeddingApiKey}
									onChange={(event) => { form.setEmbeddingApiKey(event.target.value); form.changed(); }}
									placeholder={t("settings.literatureReview.apiKeyOptional") ?? ""}
									autoComplete="off"
								/>
							</label>
						</>
					) : (
						<>
							<SettingsFieldTile label={t("settings.literatureReview.embeddingModel")}>
								<Input
									size="sm"
									variant="bare"
									className="w-full text-xs"
									aria-label={t("settings.literatureReview.embeddingModel")}
									value={form.embeddingModel}
									onChange={(event) => { form.setEmbeddingModel(event.target.value); form.changed(); }}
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
									value={form.embeddingApiKey}
									onChange={(event) => { form.setEmbeddingApiKey(event.target.value); form.changed(); }}
									placeholder={t("settings.literatureReview.apiKeyOptional") ?? ""}
									autoComplete="off"
								/>
							</SettingsFieldTile>
						</>
					)}
				</div>
			</div>

			<div className="grid gap-2.5">
				<div>
					<Button
						variant="ghost"
						size="xs"
						shape="pill"
						aria-expanded={advancedOpen}
						onClick={onToggleAdvanced}
					>
						<ChevronDown size={13} className={`transition-transform duration-150 ${advancedOpen ? "rotate-180" : ""}`} />
						{t("settings.literatureReview.advanced")}
					</Button>
				</div>
				<Collapsible open={advancedOpen} keepMounted duration="modal">
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						{flat ? (
							<>
								<label className="grid gap-1.5">
									<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.literatureReview.semanticScholarApiKey")}</span>
									<Input
										size="md"
										className="text-xs"
										aria-label={t("settings.literatureReview.semanticScholarApiKey")}
										type="password"
										value={form.semanticScholarApiKey}
										onChange={(event) => { form.setSemanticScholarApiKey(event.target.value); form.changed(); }}
										placeholder={t("settings.literatureReview.semanticScholarApiKey") ?? ""}
										autoComplete="off"
									/>
								</label>
								<label className="grid gap-1.5">
									<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.literatureReview.mailto")}</span>
									<Input
										size="md"
										className="text-xs"
										aria-label={t("settings.literatureReview.mailto")}
										value={form.mailto}
										onChange={(event) => { form.setMailto(event.target.value); form.changed(); }}
										placeholder={t("settings.literatureReview.mailtoPlaceholder") ?? ""}
										autoComplete="off"
									/>
								</label>
							</>
						) : (
							<>
								<SettingsFieldTile label={t("settings.literatureReview.semanticScholarApiKey")}>
									<Input
										size="sm"
										variant="bare"
										className="w-full text-xs"
										aria-label={t("settings.literatureReview.semanticScholarApiKey")}
										type="password"
										value={form.semanticScholarApiKey}
										onChange={(event) => { form.setSemanticScholarApiKey(event.target.value); form.changed(); }}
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
										value={form.mailto}
										onChange={(event) => { form.setMailto(event.target.value); form.changed(); }}
										placeholder={t("settings.literatureReview.mailtoPlaceholder") ?? ""}
										autoComplete="off"
									/>
								</SettingsFieldTile>
							</>
						)}
					</div>
				</Collapsible>
			</div>

			{form.error ? (
				<p role="alert" className="break-words text-xs text-[var(--inno-danger)]">
					{form.error}
				</p>
			) : null}

			{form.probe ? (
				<div
					className="grid gap-1.5 rounded-xl bg-[var(--inno-settings-control-bg)] px-3.5 py-2.5 text-xs shadow-[var(--inno-settings-control-shadow)]"
					aria-live="polite"
				>
					{(["chat", "embedding"] as const).map((key) => (
						<div
							key={key}
							className={`flex items-start gap-2 ${form.probe![key].ok ? "text-[var(--inno-success)]" : "text-[var(--inno-danger)]"}`}
						>
							<span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
							<span className="min-w-0 break-words">
								{t(`settings.literatureReview.probe.${key}`)}: {form.probe![key].message}
							</span>
						</div>
					))}
				</div>
			) : null}
		</>
	);
}

/** Embedded in-place sub-page for Literature Review inside IntegrationsSettings. */
export function LiteratureReviewPanel({
	settings,
	footerHost,
	onBack,
}: {
	settings: InnoSettings;
	footerHost?: HTMLElement | null;
	onBack: () => void;
}) {
	const { t } = useTranslation();
	const isWorkerPool = settings.executionMode === "worker-pool";
	const [advancedOpen, setAdvancedOpen] = useState(false);
	const form = useLiteratureReviewForm(settings);

	return (
		<div className="grid gap-5 pb-6">
			<SettingsSubpageBack label={t("settings.tabs.integrations", "外部服务")} onClick={onBack} />

			<div className="flex items-center gap-3">
				<img src={settingsIconUrl("paper")} alt="" aria-hidden="true" draggable={false} className="h-9 w-9 shrink-0 select-none object-contain" />
				<div className="min-w-0">
					<h2 className="truncate text-xl font-semibold tracking-tight text-[var(--inno-text)]">
						{t("settings.literatureReview.title")}
					</h2>
					<p className="mt-0.5 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
						{t("settings.literatureReview.desc")}
					</p>
				</div>
			</div>

			<div className="border-t border-[var(--inno-settings-divider)] pt-4">
				<div className="grid gap-4">
					<LiteratureReviewFields
						settings={settings}
						form={form}
						flat
						advancedOpen={advancedOpen}
						onToggleAdvanced={() => setAdvancedOpen((v) => !v)}
					/>
					<p className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">
						{t("settings.literatureReview.privacy")}
					</p>
					{form.savedVisible ? (
						<p className="text-xs text-[var(--inno-text-muted)]">
							{t(isWorkerPool ? "settings.literatureReview.sessionReloadHint" : "settings.literatureReview.restartHint")}
						</p>
					) : null}
				</div>
			</div>

			<SettingsSubpageFooter footerHost={footerHost}>
				<Button
					variant="secondary"
					size="xs"
					shape="pill"
					disabled={form.saving || form.testing}
					onClick={() => void form.handleProbe()}
				>
					{form.testing ? t("settings.literatureReview.testing") : t("settings.literatureReview.test")}
				</Button>
				<div className="ml-auto flex items-center gap-2">
					<Button variant="secondary" size="xs" shape="pill" disabled={form.saving || form.testing} onClick={onBack}>
						{t("common.cancel", "取消")}
					</Button>
					<Button
						variant="primary"
						size="xs"
						shape="pill"
						disabled={form.saving || form.testing || !form.dirty}
						onClick={() => void form.handleSave()}
					>
						{form.saving ? t("common.loading") : form.savedVisible && !form.dirty ? t("settings.literatureReview.saved") : t("common.save")}
					</Button>
				</div>
			</SettingsSubpageFooter>
		</div>
	);
}

export function LiteratureReviewSettingsCard({ settings }: { settings: InnoSettings }) {
	const { t } = useTranslation();
	const isWorkerPool = settings.executionMode === "worker-pool";
	const [open, setOpen] = useState(false);
	const [advancedOpen, setAdvancedOpen] = useState(false);
	const form = useLiteratureReviewForm(settings);

	const statusTone = !form.data.enabled
		? "neutral"
		: form.data.embedding.configured
			? "success"
			: "warning";
	const statusLabel = form.data.enabled
		? t("common.enabled")
		: t("settings.literatureReview.disabled");
	const summaryText = form.data.enabled
		? t(form.data.embedding.configured ? "settings.literatureReview.ready" : "settings.literatureReview.searchOnly")
		: undefined;

	return (
		<SettingsCollapsibleCard
			icon={<BookOpen size={15} />}
			title={t("settings.literatureReview.title")}
			description={t("settings.literatureReview.desc")}
			summary={summaryText}
			badge={<SettingsStatusBadge tone={statusTone}>{statusLabel}</SettingsStatusBadge>}
			open={open}
			onToggle={() => setOpen((value) => !value)}
		>
			<div className="grid gap-4">
				<LiteratureReviewFields
					settings={settings}
					form={form}
					advancedOpen={advancedOpen}
					onToggleAdvanced={() => setAdvancedOpen((value) => !value)}
				/>

				<div className="flex flex-wrap items-center justify-between gap-3 pt-1">
					<div className="grid min-w-0 flex-1 gap-0.5">
						<p className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">
							{t("settings.literatureReview.privacy")}
						</p>
						{form.savedVisible ? (
							<p className="text-xs text-[var(--inno-text-muted)]">
								{t(isWorkerPool ? "settings.literatureReview.sessionReloadHint" : "settings.literatureReview.restartHint")}
							</p>
						) : null}
					</div>
					<div className="flex shrink-0 flex-wrap items-center gap-2">
						<Button
							variant="secondary"
							size="xs"
							shape="pill"
							disabled={form.saving || form.testing}
							onClick={() => void form.handleProbe()}
							className="shrink-0"
						>
							{form.testing ? t("settings.literatureReview.testing") : t("settings.literatureReview.test")}
						</Button>
						<Button
							variant="primary"
							size="xs"
							shape="pill"
							disabled={form.saving || form.testing || !form.dirty}
							onClick={() => void form.handleSave()}
							className="shrink-0"
						>
							{form.saving ? t("common.loading") : form.savedVisible && !form.dirty ? t("settings.literatureReview.saved") : t("common.save")}
						</Button>
					</div>
				</div>
			</div>
		</SettingsCollapsibleCard>
	);
}
