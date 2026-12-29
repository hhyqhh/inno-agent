import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Info } from "lucide-react";
import { getWebAccessSettings, saveWebAccessSettings } from "../../api/settings.js";
import type { InnoSettings, WebAccessSettings } from "../../types/settings.js";
import {
	Select,
	SelectContent,
	SelectOption,
	SelectTrigger,
	SelectValue,
	Tooltip,
} from "../ui/index.js";
import { SettingsSection } from "./primitives.js";
import { LiteratureReviewPanel } from "./LiteratureReviewSettings.js";
import { ContentHubPanel, OcrPanel, TavilyPanel } from "./ServiceConfigPanels.js";
import {
	ServiceStatusDot,
	WebResearchProviderPanel,
	WebResearchSourcesPanel,
} from "./WebResearchPanels.js";
import { settingsIconUrl } from "./shared.js";

const SOURCE_DISPLAY_NAMES: Record<string, string> = {
	auto: "Auto",
	duckduckgo: "DuckDuckGo",
	tavily: "Tavily",
	exa: "Exa",
	brave: "Brave",
	perplexity: "Perplexity",
	kagi: "Kagi",
	jina: "Jina",
	serper: "Serper",
	searxng: "SearXNG",
};

function formatSourceShortName(id: string): string {
	return SOURCE_DISPLAY_NAMES[id.toLowerCase()] ?? (id ? `${id[0].toUpperCase()}${id.slice(1)}` : id);
}

type ServicePage =
	| null
	| { type: "sources" }
	| { type: "provider"; id: string }
	| { type: "tavily" }
	| { type: "papers" }
	| { type: "ocr" }
	| { type: "hub" };

/* ---------- Integrations overview page ---------- */

export function IntegrationsSettings({
	settings,
	footerHost,
}: {
	settings: InnoSettings;
	footerHost?: HTMLElement | null;
}) {
	const { t } = useTranslation();
	const [page, setPage] = useState<ServicePage>(null);
	const [webAccess, setWebAccess] = useState<WebAccessSettings | null>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const prevPageKeyRef = useRef("home");

	useEffect(() => {
		let cancelled = false;
		getWebAccessSettings()
			.then((d) => {
				if (!cancelled) setWebAccess(d);
			})
			.catch(() => {});
		return () => { cancelled = true; };
	}, []);

	const pageKey = page ? (page.type === "provider" ? `provider:${page.id}` : page.type) : "home";
	useEffect(() => {
		if (prevPageKeyRef.current === pageKey) return;
		prevPageKeyRef.current = pageKey;
		rootRef.current?.closest(".inno-centered-scroll")?.scrollTo({ top: 0 });
	}, [pageKey]);

	// Escape pops one sub-page level before SettingsOverlay dismisses the modal.
	useEffect(() => {
		if (!page) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			if (document.querySelector('[role="menu"][data-state="open"], [role="listbox"][data-state="open"]')) return;
			event.preventDefault();
			event.stopPropagation();
			setPage(page.type === "provider" ? { type: "sources" } : null);
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [page]);

	if (page?.type === "sources" && webAccess) {
		return (
			<div ref={rootRef}>
				<WebResearchSourcesPanel
					data={webAccess}
					onDataChange={setWebAccess}
					onBack={() => setPage(null)}
					onSelectProvider={(id) => setPage({ type: "provider", id })}
				/>
			</div>
		);
	}

	if (page?.type === "provider" && webAccess) {
		const target = webAccess.providers.find((p) => p.id === page.id);
		if (target) {
			return (
				<div ref={rootRef}>
					<WebResearchProviderPanel
						data={webAccess}
						provider={target}
						footerHost={footerHost}
						onDataChange={setWebAccess}
						onBack={() => setPage({ type: "sources" })}
					/>
				</div>
			);
		}
	}

	if (page?.type === "tavily") {
		return <div ref={rootRef}><TavilyPanel settings={settings} footerHost={footerHost} onBack={() => setPage(null)} /></div>;
	}
	if (page?.type === "papers") {
		return <div ref={rootRef}><LiteratureReviewPanel settings={settings} footerHost={footerHost} onBack={() => setPage(null)} /></div>;
	}
	if (page?.type === "ocr") {
		return <div ref={rootRef}><OcrPanel settings={settings} footerHost={footerHost} onBack={() => setPage(null)} /></div>;
	}
	if (page?.type === "hub") {
		return <div ref={rootRef}><ContentHubPanel settings={settings} footerHost={footerHost} onBack={() => setPage(null)} /></div>;
	}

	const tavilyOn = Boolean(settings.tavily?.apiKey);
	const papersOn = settings.literatureReview?.enabled === true;
	const ocrOn = Boolean(settings.ocrApi?.token);
	const hub = settings.contentHub;
	const hubOn = Boolean(hub && (hub.type === "bundle" ? hub.baseUrl : hub.owner && hub.repo));
	const services = [
		{
			key: "tavily" as const,
			icon: "tavily" as const,
			title: t("settings.integrationsUi.tavilyShortTitle", "联网搜索"),
			desc: t("settings.integrationsUi.tavilyShortDesc", "快速查找网页信息，获取相关链接和摘要。"),
			caption: tavilyOn ? `Tavily · ${settings.tavily?.apiKey}` : "Tavily",
			active: tavilyOn,
		},
		{
			key: "papers" as const,
			icon: "paper" as const,
			title: t("settings.integrationsUi.papersShortTitle", "文献检索与精读"),
			desc: t("settings.integrationsUi.papersShortDesc", "检索学术论文，按页码引用开放获取的原文。"),
			caption: papersOn
				? t(settings.literatureReview?.embedding.configured ? "settings.literatureReview.ready" : "settings.literatureReview.searchOnly")
				: "arXiv · Crossref · OpenAlex",
			active: papersOn,
		},
		{
			key: "ocr" as const,
			icon: "ocr" as const,
			title: t("settings.integrationsUi.ocrShortTitle", "图片文字识别"),
			desc: t("settings.integrationsUi.ocrShortDesc", "提取扫描件、截图和照片中的文字。"),
			caption: settings.ocrApi?.model || "PaddleOCR-VL",
			active: ocrOn,
		},
		{
			key: "hub" as const,
			icon: "hub" as const,
			title: t("settings.integrationsUi.hubShortTitle", "内容源"),
			desc: t("settings.integrationsUi.hubShortDesc", "获取技能库和预设工作区模板。"),
			caption: hub?.type === "bundle"
				? t("settings.contentHub.bundle", "自托管服务")
				: "GitHub",
			active: hubOn,
		},
	];

	const enabledCount = 1 + services.filter((s) => s.active).length;
	const totalCount = 1 + services.length;
	const missing = services.filter((s) => !s.active);
	const sourceCount = webAccess?.providers.length ?? 0;

	return (
		<div ref={rootRef} className="@container">
			<SettingsSection
				title={t("settings.tabs.integrations")}
				description={t("settings.sections.integrations.desc", "联网搜索、OCR 与内容源等外部服务")}
			>
				{/* Overview cover with count, segmented meter, quick links, and hero artwork */}
				<div className="relative flex min-h-[138px] flex-col justify-center overflow-hidden rounded-2xl bg-[linear-gradient(115deg,color-mix(in_srgb,var(--inno-accent-soft)_65%,var(--inno-settings-card-bg)),var(--inno-settings-card-bg)_72%)] px-6 py-5">
					<img
						src={settingsIconUrl("services-hero")}
						alt=""
						aria-hidden="true"
						draggable={false}
						className="pointer-events-none absolute inset-y-0 right-0 hidden h-full w-auto max-w-[44%] select-none object-contain object-right @[480px]:block"
					/>
					<div className="relative z-[1] grid gap-3.5 @[480px]:max-w-[60%]">
						<div className="flex items-center gap-2">
							<h3 className="flex items-baseline gap-2 text-sm font-medium text-[var(--inno-text)]">
								<span className="inline-flex items-baseline gap-1 font-semibold tabular-nums">
									<span className="text-2xl leading-none tracking-tight text-[var(--inno-text)]">{enabledCount}</span>
									<span className="text-sm font-normal text-[var(--inno-text-subtle)]">/ {totalCount}</span>
								</span>
								<span>{t("settings.integrationsUi.servicesEnabled", "项服务已启用")}</span>
							</h3>
							<Tooltip label={t("settings.integrationsUi.statsTooltip", "按当前设置统计，未检测实际连接。")}>
								<button
									type="button"
									aria-label={t("settings.integrationsUi.statsTooltip", "按当前设置统计，未检测实际连接。")}
									className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[var(--inno-text-subtle)] transition-colors hover:text-[var(--inno-text)]"
								>
									<Info size={14} aria-hidden="true" />
								</button>
							</Tooltip>
						</div>

						<div className="flex gap-1.5" aria-hidden="true">
							{Array.from({ length: totalCount }, (_, index) => (
								<span
									key={index}
									className={`h-1.5 flex-1 rounded-full ${
										index < enabledCount ? "bg-[var(--inno-accent)]" : "bg-[var(--inno-settings-divider)]"
									}`}
								/>
							))}
						</div>

						<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
							{missing.length > 0 ? (
								<button
									type="button"
									onClick={() => setPage({ type: missing[0].key })}
									className="inline-flex items-center gap-0.5 text-[var(--inno-text-muted)] transition-colors hover:text-[var(--inno-text)]"
								>
									<span>
										{missing.length === 1
											? t("settings.integrationsUi.singleMissing", { name: missing[0].title, defaultValue: "{{name}}未启用" })
											: t("settings.integrationsUi.configureNext", { count: missing.length, defaultValue: "配置下一项 · 还剩 {{count}} 项" })}
									</span>
									<ChevronRight size={13} aria-hidden="true" />
								</button>
							) : (
								<span className="font-medium text-[var(--inno-success)]">
									{t("settings.integrationsUi.allReady", "全部服务已启用")}
								</span>
							)}
							{webAccess ? (
								<>
									<span className="h-3 w-px bg-[var(--inno-settings-divider)]" aria-hidden="true" />
									<button
										type="button"
										onClick={() => setPage({ type: "sources" })}
										className="inline-flex items-center gap-0.5 text-[var(--inno-text-muted)] transition-colors hover:text-[var(--inno-text)]"
									>
										<span>{t("settings.integrationsUi.availableSources", { count: sourceCount, defaultValue: "{{count}} 个可选搜索源" })}</span>
										<ChevronRight size={13} aria-hidden="true" />
									</button>
								</>
							) : null}
						</div>
					</div>
				</div>

				{/* Connections 2-column grid */}
				<div className="grid gap-3">
					<h3 className="px-0.5 text-sm font-semibold text-[var(--inno-text)]">
						{t("settings.integrationsUi.sectionTitle", "服务连接")}
					</h3>

					<div className="grid grid-cols-1 gap-3.5 @[560px]:grid-cols-2">
						{/* Deep research card: whole card navigates to Manage sources via a stretched button so the inline Select never nests inside a button */}
						<div
							className={`group relative flex min-h-[136px] flex-col rounded-2xl bg-[var(--inno-settings-card-bg)] p-4 transition-colors ${
								webAccess ? "hover:bg-[var(--inno-settings-card-hover)]" : ""
							}`}
						>
							<button
								type="button"
								disabled={!webAccess}
								onClick={() => setPage({ type: "sources" })}
								aria-label={`${t("settings.integrationsUi.deepResearchTitle", "深度调研")} · ${t("settings.integrationsUi.manageSources", "管理搜索源")}`}
								className="absolute inset-0 rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--inno-accent)] disabled:cursor-default"
							/>
							<div className="pointer-events-none relative flex items-start gap-3">
								<img
									src={settingsIconUrl("scope")}
									alt=""
									aria-hidden="true"
									draggable={false}
									className="h-9 w-9 shrink-0 select-none object-contain"
								/>
								<div className="min-w-0 flex-1">
									<div className="flex items-center justify-between gap-2">
										<span className="truncate text-sm font-semibold text-[var(--inno-text)]">
											{t("settings.integrationsUi.deepResearchTitle", "深度调研")}
										</span>
										<ServiceStatusDot active label={t("settings.integrationsUi.enabled", "已启用")} />
									</div>
									<p className="mt-1 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
										{t("settings.integrationsUi.deepResearchShortDesc", "多源检索与交叉验证，核查信息出处。")}
									</p>
								</div>
							</div>

							<div className="mt-auto flex min-h-7 flex-nowrap items-center justify-between gap-2 pt-3">
								{webAccess ? (
									<div className="relative z-[1] min-w-0">
										<Select
											value={webAccess.defaultProvider}
											onValueChange={(next) => {
												void saveWebAccessSettings({ provider: next }).then(setWebAccess).catch(() => {});
											}}
										>
											<SelectTrigger
												className="-ml-1.5 h-7 min-h-0 max-w-[164px] gap-1 whitespace-nowrap rounded-lg border-transparent bg-transparent px-2 py-0 text-xs font-medium text-[var(--inno-text)] shadow-none enabled:hover:border-transparent enabled:hover:bg-[var(--inno-settings-control-bg)] data-[state=open]:border-transparent data-[state=open]:bg-[var(--inno-settings-control-bg)]"
												aria-label={t("settings.webResearch.defaultProvider", "默认搜索源")}
											>
												<span className="truncate">
													<SelectValue>{formatSourceShortName(webAccess.defaultProvider)}</SelectValue>
												</span>
											</SelectTrigger>
											<SelectContent align="start" className="min-w-[200px]">
												<SelectOption value="auto" label={t("settings.webResearch.autoOption", "auto（自动选择）")} />
												{webAccess.providers.map((p) => (
													<SelectOption
														key={p.id}
														value={p.id}
														label={
															p.configured
																? `${formatSourceShortName(p.id)} ✓`
																: p.kind === "none" || p.keyOptional
																	? t("settings.webResearch.providerKeylessOption", { label: formatSourceShortName(p.id), id: formatSourceShortName(p.id), defaultValue: "{{id}}（免配置）" })
																	: formatSourceShortName(p.id)
														}
													/>
												))}
											</SelectContent>
										</Select>
									</div>
								) : (
									<span />
								)}
								<ChevronRight
									size={14}
									className="pointer-events-none relative ml-auto shrink-0 text-[var(--inno-text-subtle)] transition-[color,transform] group-hover:translate-x-0.5 group-hover:text-[var(--inno-accent)]"
									aria-hidden="true"
								/>
							</div>
						</div>

						{services.map((svc) => (
							<button
								key={svc.key}
								type="button"
								onClick={() => setPage({ type: svc.key })}
								className="group flex min-h-[136px] flex-col rounded-2xl bg-[var(--inno-settings-card-bg)] p-4 text-left transition-colors hover:bg-[var(--inno-settings-card-hover)]"
							>
								<div className="flex w-full items-start gap-3">
									<img
										src={settingsIconUrl(svc.icon)}
										alt=""
										aria-hidden="true"
										draggable={false}
										className="h-9 w-9 shrink-0 select-none object-contain"
									/>
									<div className="min-w-0 flex-1">
										<div className="flex items-center justify-between gap-2">
											<span className="truncate text-sm font-semibold text-[var(--inno-text)]">{svc.title}</span>
											<ServiceStatusDot
												active={svc.active}
												label={svc.active ? t("settings.integrationsUi.enabled", "已启用") : t("settings.integrationsUi.notEnabled", "未启用")}
											/>
										</div>
										<p className="mt-1 text-xs leading-relaxed text-[var(--inno-text-subtle)]">{svc.desc}</p>
									</div>
								</div>

								<div className="mt-auto flex min-h-7 w-full items-center justify-between gap-2 pt-3 text-xs text-[var(--inno-text-subtle)] transition-colors group-hover:text-[var(--inno-accent)]">
									<span className="truncate">{svc.caption}</span>
									<ChevronRight size={14} className="shrink-0 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
								</div>
							</button>
						))}
					</div>
				</div>
			</SettingsSection>
		</div>
	);
}
