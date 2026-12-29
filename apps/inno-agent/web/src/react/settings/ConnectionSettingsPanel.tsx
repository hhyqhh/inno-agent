import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Check, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Button, IconButton, Input } from "../ui/index.js";
import { BrandIcon } from "./BrandIcon.js";
import { ModelFacetToggleRow } from "./ModelFacetRow.js";
import { MODEL_ICONS } from "./vendor-icons.js";
import { isValidHttpUrl } from "./shared.js";

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export const API_PROTOCOL_OPTIONS = [
	{ value: "openai-completions", label: "OpenAI Chat", route: "/chat/completions", icon: MODEL_ICONS.openai },
	{ value: "openai-responses", label: "OpenAI Responses", route: "/responses", icon: MODEL_ICONS.openai },
	{ value: "anthropic-messages", label: "Anthropic", route: "/messages", icon: MODEL_ICONS.claude },
] as const;

export interface HeaderRow {
	id: number;
	name: string;
	value: string;
}

export interface ConnectionDraft {
	providerId: string;
	baseUrl: string;
	apiKey: string;
	api: string;
	authHeader: boolean;
	bypassProxy: boolean;
	headersText: string;
	headersDirty: boolean;
}

export function headersRecordToRows(headers?: Record<string, string>): HeaderRow[] {
	if (!headers) return [];
	return Object.entries(headers).map(([name, value], index) => ({ id: index + 1, name, value }));
}

export function headersTextToRows(text: string): HeaderRow[] {
	const rows: HeaderRow[] = [];
	let id = 1;
	for (const rawLine of text.split("\n")) {
		const line = rawLine.trim();
		if (!line) continue;
		const colon = line.indexOf(":");
		if (colon < 0) {
			rows.push({ id: id++, name: line, value: "" });
			continue;
		}
		rows.push({
			id: id++,
			name: line.slice(0, colon).trim(),
			value: line.slice(colon + 1).trim(),
		});
	}
	return rows;
}

export function validateHeaderRows(
	rows: HeaderRow[],
): { headers: Record<string, string>; headersText: string; error?: "incomplete" | "invalidName" | "duplicate" } {
	const headers: Record<string, string> = {};
	const seen = new Set<string>();
	const lines: string[] = [];
	for (const row of rows) {
		const name = row.name.trim();
		const value = row.value.trim();
		if (!name && !value) continue;
		if (!name || !value) return { headers: {}, headersText: "", error: "incomplete" };
		if (!HEADER_NAME_RE.test(name)) return { headers: {}, headersText: "", error: "invalidName" };
		const lower = name.toLowerCase();
		if (seen.has(lower)) return { headers: {}, headersText: "", error: "duplicate" };
		seen.add(lower);
		headers[name] = value;
		lines.push(`${name}: ${value}`);
	}
	return { headers, headersText: lines.join("\n") };
}

/**
 * Reusable connection settings sub-panel (provider ID, base URL, protocol cards,
 * Bearer/proxy switches with 3D SVG facet icons, and key-value custom headers).
 */
export function ConnectionSettingsPanel({
	initial,
	providerName,
	backLabel,
	icon,
	canReset,
	padded = true,
	footerHost,
	applyHint,
	onReset,
	onCancel,
	onApply,
}: {
	initial: ConnectionDraft;
	providerName: string;
	backLabel: string;
	icon?: ReactNode;
	canReset: boolean;
	/** True inside standalone dialogs where the panel owns its horizontal padding and scroll container. */
	padded?: boolean;
	/** Optional footer container rendered outside the outer scroll pane. */
	footerHost?: HTMLElement | null;
	/** Overrides the default footer helper text when entered directly from the provider picker. */
	applyHint?: string;
	onReset?: () => { providerId?: string; baseUrl: string; api: string; authHeader: boolean; bypassProxy: boolean; headersText: string };
	onCancel: () => void;
	onApply: (patch: Pick<ConnectionDraft, "providerId" | "baseUrl" | "api" | "authHeader" | "bypassProxy" | "headersText" | "headersDirty">) => string | null;
}) {
	const { t } = useTranslation();
	const nextRowIdRef = useRef(1000);
	const [providerId, setProviderId] = useState(initial.providerId);
	const [baseUrl, setBaseUrl] = useState(initial.baseUrl);
	const [api, setApi] = useState(initial.api);
	const [authHeader, setAuthHeader] = useState(initial.authHeader);
	const [bypassProxy, setBypassProxy] = useState(initial.bypassProxy);
	const [rows, setRows] = useState<HeaderRow[]>(() => headersTextToRows(initial.headersText));
	const [headersDirty, setHeadersDirty] = useState(initial.headersDirty);
	const [error, setError] = useState<string | null>(null);

	const addRow = () => {
		nextRowIdRef.current += 1;
		setRows((prev) => [...prev, { id: nextRowIdRef.current, name: "", value: "" }]);
		setHeadersDirty(true);
		setError(null);
	};

	const updateRow = (id: number, patch: Partial<Pick<HeaderRow, "name" | "value">>) => {
		setRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
		setHeadersDirty(true);
		setError(null);
	};

	const removeRow = (id: number) => {
		setRows((prev) => prev.filter((row) => row.id !== id));
		setHeadersDirty(true);
		setError(null);
	};

	const handleReset = () => {
		if (!onReset) return;
		const next = onReset();
		if (next.providerId !== undefined) setProviderId(next.providerId);
		setBaseUrl(next.baseUrl);
		setApi(next.api);
		setAuthHeader(next.authHeader);
		setBypassProxy(next.bypassProxy);
		setRows(headersTextToRows(next.headersText));
		setHeadersDirty(next.headersText !== initial.headersText);
		setError(null);
	};

	const handleApply = () => {
		const nextId = providerId.trim();
		const nextUrl = baseUrl.trim();
		if (!nextId) {
			setError(t("settings.errors.providerRequired", "请填写提供方 ID"));
			return;
		}
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(nextId)) {
			setError(t("settings.errors.providerIdInvalid", "提供方 ID 仅支持字母、数字、点、下划线与短横线"));
			return;
		}
		if (!nextUrl || !isValidHttpUrl(nextUrl)) {
			setError(t("settings.errors.baseUrlInvalid", "请填写包含 http:// 或 https:// 的完整 Base URL"));
			return;
		}
		const validatedHeaders = validateHeaderRows(rows);
		if (validatedHeaders.error === "incomplete") {
			setError(t("settings.errors.headerIncomplete", "请补全自定义请求头的名称和值"));
			return;
		}
		if (validatedHeaders.error === "invalidName") {
			setError(t("settings.errors.headerInvalidName", "请求头名称只能包含合法的 HTTP Token 字符"));
			return;
		}
		if (validatedHeaders.error === "duplicate") {
			setError(t("settings.errors.headerDuplicate", "请合并同名自定义请求头"));
			return;
		}
		const externalError = onApply({
			providerId: nextId,
			baseUrl: nextUrl,
			api,
			authHeader,
			bypassProxy,
			headersText: validatedHeaders.headersText,
			headersDirty,
		});
		if (externalError) setError(externalError);
	};

	return (
		<div className={padded ? "flex min-h-0 flex-1 flex-col" : "flex flex-col"}>
			<div className={padded ? "inno-stable-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5" : "pb-6"}>
				<div className="grid gap-5">
					<button
						type="button"
						onClick={onCancel}
						className="inline-flex w-fit items-center gap-1.5 rounded-lg text-xs text-[var(--inno-text-subtle)] transition-colors hover:text-[var(--inno-text)]"
					>
						<ArrowLeft size={14} aria-hidden="true" />
						<span>{backLabel}</span>
					</button>

					<div className="flex items-center gap-3">
						{icon ? (
							<span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-settings-card-bg)]">
								{icon}
							</span>
						) : null}
						<div className="min-w-0 flex-1">
							<h3 className="truncate text-lg font-semibold tracking-tight text-[var(--inno-text)]">
								{t("settings.wizard.connectionSettings", "连接设置")}
							</h3>
							<p className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">
								{providerName}
							</p>
						</div>
						{canReset && onReset ? (
							<Button type="button" variant="ghost" size="compact" onClick={handleReset}>
								<RotateCcw size={13} />
								{t("settings.wizard.restorePreset", "恢复预置参数")}
							</Button>
						) : null}
					</div>

					<div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_1.6fr]">
						<label className="grid gap-1.5">
							<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.form.providerId", "提供方 ID")}</span>
							<Input
								size="sm"
								className="h-10 w-full rounded-xl font-mono text-xs"
								placeholder="my-provider"
								value={providerId}
								onChange={(e) => { setProviderId(e.target.value); setError(null); }}
							/>
						</label>
						<label className="grid gap-1.5">
							<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.form.baseUrl", "Base URL")}</span>
							<Input
								size="sm"
								type="url"
								className="h-10 w-full rounded-xl font-mono text-xs"
								placeholder="https://api.example.com/v1"
								value={baseUrl}
								onChange={(e) => { setBaseUrl(e.target.value); setError(null); }}
							/>
						</label>
					</div>

					<div className="grid gap-2.5" role="group" aria-label={t("settings.wizard.protocol", "接口协议")}>
						<div className="text-xs font-medium text-[var(--inno-text-muted)]">
							{t("settings.wizard.protocol", "接口协议")}
						</div>
						<div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
							{API_PROTOCOL_OPTIONS.map((option) => {
								const selected = api === option.value;
								return (
									<button
										key={option.value}
										type="button"
										aria-pressed={selected}
										onClick={() => { setApi(option.value); setError(null); }}
										className={`flex items-center gap-2.5 rounded-xl border px-3 py-3 text-left transition-colors ${
											selected
												? "border-[var(--inno-accent)] bg-[var(--inno-accent-soft)]"
												: "border-[var(--inno-settings-divider)] bg-[var(--inno-settings-card-bg)] hover:bg-[var(--inno-settings-card-hover)]"
										}`}
									>
										<span className="flex h-6 w-6 shrink-0 items-center justify-center" aria-hidden="true">
											<BrandIcon icon={option.icon} size={20} />
										</span>
										<span className="min-w-0 flex-1">
											<span className="block truncate text-xs font-medium text-[var(--inno-text)]">
												{option.label}
											</span>
											<span className="mt-0.5 block truncate font-mono text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">
												{option.route}
											</span>
										</span>
										<span
											className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
												selected
													? "border-transparent bg-[var(--inno-accent)] text-[var(--inno-surface)]"
													: "border-[var(--inno-border-strong)] bg-transparent"
											}`}
											aria-hidden="true"
										>
											{selected ? <Check size={10} strokeWidth={3} /> : null}
										</span>
									</button>
								);
							})}
						</div>
					</div>

					<div className="grid gap-1 border-t border-[var(--inno-settings-divider)] pt-4">
						<h4 className="mb-1 text-sm font-semibold text-[var(--inno-text)]">
							{t("settings.modelsUi.authAndNetwork", "鉴权与网络")}
						</h4>
						<ModelFacetToggleRow
							icon="shield-check"
							title={t("settings.form.authHeader", "使用 Bearer 鉴权")}
							description={t("settings.modelsUi.authHeaderDesc", "将密钥放在 Authorization 请求头中")}
							checked={authHeader}
							onChange={(next) => { setAuthHeader(next); setError(null); }}
						/>
						<div className="border-t border-[var(--inno-settings-divider)]" />
						<ModelFacetToggleRow
							icon="network"
							title={t("settings.form.bypassProxy", "绕过系统代理")}
							description={t("settings.modelsUi.bypassProxyDesc", "直接连接此提供方的服务地址")}
							checked={bypassProxy}
							onChange={(next) => { setBypassProxy(next); setError(null); }}
						/>
					</div>

					<div className="grid gap-2.5 border-t border-[var(--inno-settings-divider)] pt-4">
						<div className="flex items-center justify-between gap-2">
							<div className="flex items-baseline gap-2">
								<h4 className="text-sm font-semibold text-[var(--inno-text)]">
									{t("settings.form.headers", "自定义请求头")}
								</h4>
								<span className="text-xs text-[var(--inno-text-subtle)]">{t("common.optional", "可选")}</span>
							</div>
							<Button type="button" variant="ghost" size="compact" onClick={addRow}>
								<Plus size={13} />
								{t("settings.modelsUi.addHeader", "添加一行")}
							</Button>
						</div>

						{rows.length === 0 ? (
							<p className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">
								{t("settings.modelsUi.headersEmptyHint", "仅在提供方要求额外的请求头时添加；留空保存可清空全部请求头。")}
							</p>
						) : (
							<div className="grid gap-2">
								{rows.map((row, index) => (
									<div key={row.id} className="grid grid-cols-[1fr_1.35fr_auto] items-center gap-2 max-sm:grid-cols-[1fr_auto]">
										<Input
											size="sm"
											autoComplete="off"
											spellCheck={false}
											aria-label={t("settings.modelsUi.headerNameAria", { index: index + 1, defaultValue: "请求头名称 {{index}}" })}
											placeholder="Header-Name"
											className="font-mono text-xs"
											value={row.name}
											onChange={(e) => updateRow(row.id, { name: e.target.value })}
										/>
										<Input
											size="sm"
											autoComplete="off"
											spellCheck={false}
											aria-label={t("settings.modelsUi.headerValueAria", { index: index + 1, defaultValue: "请求头值 {{index}}" })}
											placeholder={t("settings.modelsUi.headerValuePlaceholder", "值") ?? ""}
											className="font-mono text-xs max-sm:col-span-1 max-sm:row-start-2"
											value={row.value}
											onChange={(e) => updateRow(row.id, { value: e.target.value })}
										/>
										<IconButton
											variant="danger"
											size="xs"
											shape="pill"
											aria-label={t("settings.modelsUi.removeHeader", "删除此请求头")}
											title={t("settings.modelsUi.removeHeader", "删除此请求头")}
											onClick={() => removeRow(row.id)}
										>
											<Trash2 size={13} />
										</IconButton>
									</div>
								))}
							</div>
						)}
					</div>
				</div>
			</div>

			{(() => {
				const footerInner = (
					<>
						{error ? (
							<div role="alert" className="w-full rounded-xl bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
								{error}
							</div>
						) : null}
						<span className="text-xs text-[var(--inno-text-subtle)]">
							{applyHint ?? t("settings.modelsUi.applyConnectionHint", "应用后返回提供方配置")}
						</span>
						<div className="ml-auto flex items-center gap-2">
							<Button type="button" variant="secondary" size="xs" shape="pill" onClick={onCancel}>
								{t("common.cancel", "取消")}
							</Button>
							<Button type="button" variant="primary" size="xs" shape="pill" onClick={handleApply}>
								{t("settings.modelsUi.applyConnection", "应用连接设置")}
							</Button>
						</div>
					</>
				);
				if (!padded && footerHost) {
					return createPortal(
						<footer className="border-t border-[var(--inno-settings-divider)] bg-[var(--inno-settings-bg)] px-[clamp(14px,3.5vw,32px)] py-3.5 max-[440px]:px-4 max-[440px]:pb-[calc(12px+env(safe-area-inset-bottom,0px))]">
							<div className="mx-auto flex w-full max-w-[680px] flex-wrap items-center justify-between gap-3">{footerInner}</div>
						</footer>,
						footerHost,
					);
				}
				return (
					<footer className={`flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--inno-settings-divider)] bg-[var(--inno-settings-bg)] ${padded ? "px-6 py-3.5" : "pt-4"}`}>
						{footerInner}
					</footer>
				);
			})()}
		</div>
	);
}
