import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, Info, Pencil, Plus, Trash2 } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "../../stores/settings-store.js";
import { useMcpStore } from "../../stores/mcp-store.js";
import type { InnoSettings } from "../../types/settings.js";
import type { McpServerEntry, McpServerRuntimeStatus, McpServerView } from "../../types/mcp.js";
import {
	hasOpenModalDialog,
	Button,
	IconButton,
	Input,
	McpSettingsSkeleton,
	PAGE_BANNER,
	SegmentedControl,
	Select,
	SelectContent,
	SelectOption,
	SelectTrigger,
	SelectValue,
	Switch,
	Textarea,
	Tooltip,
} from "../ui/index.js";
import { SettingsCard, SettingsSubpageBack, SettingsSubpageFooter, useSettingsPageScroll } from "./primitives.js";
import {
	isMcpIconName,
	MCP_ICON_OPTIONS,
	type McpIconName,
	resolveMcpIcon,
	settingsIconUrl,
} from "./shared.js";

/* ---------- Server add/edit form helpers ---------- */

type Transport = "stdio" | "http";

interface FormState {
	name: string;
	icon: "" | McpIconName;
	transport: Transport;
	command: string;
	args: string; // one per line
	env: string; // KEY=VALUE per line
	url: string;
	headers: string; // KEY=VALUE per line
	lifecycle: "" | NonNullable<McpServerEntry["lifecycle"]>;
	directTools: "" | "all";
	jsonMode: boolean;
	json: string;
}

const EMPTY_FORM: FormState = {
	name: "",
	icon: "",
	transport: "stdio",
	command: "",
	args: "",
	env: "",
	url: "",
	headers: "",
	lifecycle: "",
	directTools: "",
	jsonMode: false,
	json: "",
};

function linesToRecord(text: string): Record<string, string> | undefined {
	const record: Record<string, string> = {};
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const eq = trimmed.indexOf("=");
		if (eq <= 0) continue;
		record[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1);
	}
	return Object.keys(record).length > 0 ? record : undefined;
}

function recordToLines(record: Record<string, string> | undefined): string {
	return record ? Object.entries(record).map(([k, v]) => `${k}=${v}`).join("\n") : "";
}

function linesToArray(text: string): string[] | undefined {
	const items = text.split("\n").map((l) => l.trim()).filter(Boolean);
	return items.length > 0 ? items : undefined;
}

/** Fields the structured form can't represent — editing those servers defaults to JSON mode. */
const FORM_SUPPORTED_KEYS = new Set([
	"command", "args", "env", "url", "headers", "lifecycle", "directTools", "disabled", "icon",
]);

function formFromServer(view: McpServerView): FormState {
	const def = view.definition;
	const needsJson = Object.keys(def).some((k) => !FORM_SUPPORTED_KEYS.has(k))
		|| Array.isArray(def.directTools);
	return {
		name: view.name,
		icon: isMcpIconName(def.icon) ? def.icon : "",
		transport: def.url ? "http" : "stdio",
		command: def.command ?? "",
		args: (def.args ?? []).join("\n"),
		env: recordToLines(def.env),
		url: def.url ?? "",
		headers: recordToLines(def.headers),
		lifecycle: def.lifecycle ?? "",
		directTools: def.directTools === true ? "all" : "",
		jsonMode: needsJson,
		json: JSON.stringify(def, null, 2),
	};
}

function entryFromForm(form: FormState): McpServerEntry {
	const entry: McpServerEntry = {};
	if (form.transport === "stdio") {
		entry.command = form.command.trim();
		const args = linesToArray(form.args);
		if (args) entry.args = args;
		const env = linesToRecord(form.env);
		if (env) entry.env = env;
	} else {
		entry.url = form.url.trim();
		const headers = linesToRecord(form.headers);
		if (headers) entry.headers = headers;
	}
	if (form.lifecycle) entry.lifecycle = form.lifecycle;
	if (form.directTools === "all") entry.directTools = true;
	if (form.icon) entry.icon = form.icon;
	return entry;
}

function ServerFormPanel({
	initial,
	footerHost,
	onDone,
}: {
	initial: FormState;
	footerHost?: HTMLElement | null;
	onDone: () => void;
}) {
	const { t } = useTranslation();
	const [form, setForm] = useState<FormState>(initial);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const editing = Boolean(initial.name);

	function patch(partial: Partial<FormState>) {
		setForm((f) => ({ ...f, ...partial }));
		setError(null);
	}

	function toggleJsonMode() {
		if (form.jsonMode) {
			patch({ jsonMode: false });
		} else {
			// Serialize the current form state so nothing entered is lost.
			patch({ jsonMode: true, json: JSON.stringify(entryFromForm(form), null, 2) });
		}
	}

	function buildEntry(): McpServerEntry {
		if (form.jsonMode) {
			return JSON.parse(form.json) as McpServerEntry;
		}
		return entryFromForm(form);
	}

	async function handleSave() {
		setSaving(true);
		setError(null);
		try {
			const entry = buildEntry();
			await useMcpStore.getState().upsertServer(form.name.trim(), entry);
			onDone();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}

	const canSave = form.jsonMode
		? form.name.trim().length > 0 && form.json.trim().length > 0
		: form.name.trim().length > 0 && (form.transport === "stdio" ? form.command.trim().length > 0 : form.url.trim().length > 0);

	const resolvedIcon = resolveMcpIcon({
		icon: form.icon || undefined,
		name: form.name,
		command: form.command,
		args: linesToArray(form.args),
		url: form.url,
	});

	return (
		<div className="grid gap-4 pb-4">
			<SettingsSubpageBack label={t("settings.tabs.mcp", "MCP")} onClick={onDone} />

			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex min-w-0 items-center gap-3">
					<img
						src={settingsIconUrl(resolvedIcon)}
						alt=""
						aria-hidden="true"
						draggable={false}
						className="h-9 w-9 shrink-0 select-none object-contain"
					/>
					<h2 className="truncate text-xl font-semibold tracking-tight text-[var(--inno-text)]">
						{editing ? t("settings.mcp.editServer") : t("settings.mcp.addServer")}
					</h2>
				</div>
				<Button variant="ghost" size="xs" shape="pill" onClick={toggleJsonMode}>
					{form.jsonMode ? t("settings.mcp.formMode") : t("settings.mcp.jsonMode")}
				</Button>
			</div>

			<div className="divide-y divide-[var(--inno-settings-divider)] border-t border-[var(--inno-settings-divider)]">
				<label className="grid gap-1.5 py-3.5">
					<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.mcp.nameLabel", "服务器名称")}</span>
					<Input
						size="md"
						className="text-sm"
						value={form.name}
						onChange={(e) => patch({ name: e.target.value })}
						placeholder={t("settings.mcp.namePlaceholder") ?? ""}
						disabled={editing}
						autoComplete="off"
					/>
				</label>

				{!form.jsonMode ? (
					<div className="grid gap-2 py-3.5">
						<div className="flex items-center justify-between gap-2">
							<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.mcp.iconLabel", "图标")}</span>
							<Button
								variant="ghost"
								size="xs"
								shape="pill"
								onClick={() => patch({ icon: "" })}
								className={`h-auto min-h-0 px-2 py-0.5 text-[length:var(--inno-font-size-micro)] font-normal ${
									form.icon === ""
										? "bg-[var(--inno-accent-soft)] font-medium text-[var(--inno-accent)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]"
										: "text-[var(--inno-text-subtle)] enabled:hover:text-[var(--inno-text)]"
								}`}
							>
								{t("settings.mcp.iconAuto", "自动推荐")}
							</Button>
						</div>
						<div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={t("settings.mcp.iconLabel", "图标")}>
							{MCP_ICON_OPTIONS.map((iconName) => {
								const selected = form.icon === iconName;
								const autoActive = form.icon === "" && resolvedIcon === iconName;
								return (
									<IconButton
										key={iconName}
										variant="ghost"
										role="radio"
										aria-checked={selected}
										aria-label={iconName}
										onClick={() => patch({ icon: iconName })}
										className={`h-9 w-9 rounded-xl border transition-all ${
											selected
												? "border-[var(--inno-accent)] bg-[var(--inno-accent-soft)] ring-1 ring-[var(--inno-accent)] enabled:hover:bg-[var(--inno-accent-soft)]"
												: autoActive
													? "border-[var(--inno-accent)]/50 bg-[var(--inno-bg-subtle)]"
													: "border-transparent bg-[var(--inno-bg-subtle)] opacity-75 hover:opacity-100"
										}`}
									>
										<img src={settingsIconUrl(iconName)} alt="" aria-hidden="true" draggable={false} className="h-6 w-6 select-none object-contain" />
									</IconButton>
								);
							})}
						</div>
					</div>
				) : null}

				{form.jsonMode ? (
					<label className="grid gap-1.5 py-3.5">
						<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.mcp.jsonConfigLabel", "JSON 配置")}</span>
						<Textarea
							className="min-h-48 font-mono text-xs"
							value={form.json}
							onChange={(e) => patch({ json: e.target.value })}
							placeholder='{ "command": "npx", "args": ["-y", "some-mcp-server"] }'
							spellCheck={false}
						/>
					</label>
				) : (
					<>
						<div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
							<span className="text-sm font-medium text-[var(--inno-text)]">{t("settings.mcp.transportLabel", "连接方式")}</span>
							<SegmentedControl
								value={form.transport}
								onValueChange={(tr) => patch({ transport: tr as Transport })}
								ariaLabel={t("settings.mcp.transportLabel", "连接方式")}
								items={[
									{ value: "stdio", label: t("settings.mcp.transportStdio") },
									{ value: "http", label: t("settings.mcp.transportHttp") },
								]}
							/>
						</div>

						<div className="grid gap-3 py-3.5">
							{form.transport === "stdio" ? (
								<>
									<label className="grid gap-1.5">
										<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.mcp.commandLabel", "启动命令")}</span>
										<Input
											size="md"
											className="font-mono text-xs"
											value={form.command}
											onChange={(e) => patch({ command: e.target.value })}
											placeholder={t("settings.mcp.commandPlaceholder") ?? ""}
											autoComplete="off"
										/>
									</label>
									<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
										<label className="grid gap-1.5">
											<span className="flex items-baseline gap-2">
												<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.mcp.argsLabel", "命令参数")}</span>
												<span className="text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">{t("common.optional", "可选")}</span>
											</span>
											<Textarea
												className="min-h-[60px] font-mono text-xs"
												value={form.args}
												onChange={(e) => patch({ args: e.target.value })}
												placeholder={t("settings.mcp.argsPlaceholder") ?? ""}
												spellCheck={false}
											/>
										</label>
										<label className="grid gap-1.5">
											<span className="flex items-baseline gap-2">
												<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.mcp.envLabel", "环境变量")}</span>
												<span className="text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">{t("common.optional", "可选")}</span>
											</span>
											<Textarea
												className="min-h-[60px] font-mono text-xs"
												value={form.env}
												onChange={(e) => patch({ env: e.target.value })}
												placeholder={t("settings.mcp.envPlaceholder") ?? ""}
												spellCheck={false}
											/>
										</label>
									</div>
								</>
							) : (
								<>
									<label className="grid gap-1.5">
										<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.mcp.urlLabel", "服务 URL")}</span>
										<Input
											size="md"
											className="font-mono text-xs"
											value={form.url}
											onChange={(e) => patch({ url: e.target.value })}
											placeholder={t("settings.mcp.urlPlaceholder") ?? ""}
											autoComplete="off"
										/>
									</label>
									<label className="grid gap-1.5">
										<span className="flex items-baseline gap-2">
											<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.mcp.headersLabel", "请求头")}</span>
											<span className="text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">{t("common.optional", "可选")}</span>
										</span>
										<Textarea
											className="min-h-[60px] font-mono text-xs"
											value={form.headers}
											onChange={(e) => patch({ headers: e.target.value })}
											placeholder={t("settings.mcp.headersPlaceholder") ?? ""}
											spellCheck={false}
										/>
									</label>
								</>
							)}
						</div>

						<div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
							<span className="text-sm font-medium text-[var(--inno-text)]">{t("settings.mcp.lifecycleLabel", "生命周期")}</span>
							<Select
								value={form.lifecycle || "__default"}
								onValueChange={(value) => patch({ lifecycle: value === "__default" ? "" : value as FormState["lifecycle"] })}
							>
								<SelectTrigger className="min-w-[220px] max-w-full text-xs" aria-label={t("settings.mcp.lifecycleLabel", "生命周期")}><SelectValue /></SelectTrigger>
								<SelectContent align="end">
									<SelectOption value="__default" label={t("settings.mcp.lifecycleDefault")} />
									<SelectOption value="eager" label={t("settings.mcp.lifecycleEager")} />
									<SelectOption value="keep-alive" label={t("settings.mcp.lifecycleKeepAlive")} />
									<SelectOption value="lazy-keep-alive" label={t("settings.mcp.lifecycleLazyKeepAlive")} />
								</SelectContent>
							</Select>
						</div>

						<div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
							<span className="text-sm font-medium text-[var(--inno-text)]">{t("settings.mcp.directToolsLabel", "工具暴露方式")}</span>
							<Select
								value={form.directTools || "__proxy"}
								onValueChange={(value) => patch({ directTools: value === "__proxy" ? "" : value as FormState["directTools"] })}
							>
								<SelectTrigger className="min-w-[220px] max-w-full text-xs" aria-label={t("settings.mcp.directToolsLabel", "工具暴露")}><SelectValue /></SelectTrigger>
								<SelectContent align="end">
									<SelectOption value="__proxy" label={t("settings.mcp.directProxy")} />
									<SelectOption value="all" label={t("settings.mcp.directAll")} />
								</SelectContent>
							</Select>
						</div>
					</>
				)}
			</div>

			<SettingsSubpageFooter footerHost={footerHost}>
				{error ? (
					<div role="alert" className="w-full rounded-xl bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
						{error}
					</div>
				) : null}
				<div className="ml-auto flex items-center gap-2">
					<Button variant="secondary" size="xs" shape="pill" disabled={saving} onClick={onDone}>
						{t("common.cancel", "取消")}
					</Button>
					<Button variant="primary" size="xs" shape="pill" disabled={saving || !canSave} onClick={() => void handleSave()}>
						{saving
							? t("common.saving", "保存中…")
							: editing
								? t("common.save", "保存")
								: t("settings.mcp.addServer", "添加服务器")}
					</Button>
				</div>
			</SettingsSubpageFooter>
		</div>
	);
}

/* ---------- Server list row ---------- */

const STATUS_COLORS: Record<McpServerRuntimeStatus, string> = {
	connected: "var(--inno-success)",
	cached: "var(--inno-accent)",
	failed: "var(--inno-danger)",
	"needs-auth": "var(--inno-warning)",
	"not-connected": "var(--inno-text-subtle)",
	disabled: "var(--inno-text-subtle)",
};

function serverSummary(view: McpServerView): string {
	const def = view.definition;
	if (def.url) return def.url;
	if (def.socket) return def.socket;
	return [def.command, ...(def.args ?? [])].filter(Boolean).join(" ");
}

function ServerRow({
	view,
	mcpEnabled,
	onEdit,
	onRequestDelete,
}: {
	view: McpServerView;
	mcpEnabled: boolean;
	onEdit: () => void;
	onRequestDelete: () => void;
}) {
	const { t } = useTranslation();
	const disabled = view.definition.disabled === true;
	const runtimeStatus = !mcpEnabled || disabled ? "disabled" : view.status?.status;
	const [busy, setBusy] = useState(false);

	async function handleToggle(next: boolean) {
		setBusy(true);
		try {
			await useMcpStore.getState().setDisabled(view.name, !next);
		} catch {
			// error surfaced via store
		} finally {
			setBusy(false);
		}
	}

	const switchNode = (
		<Switch
			checked={mcpEnabled && !disabled}
			onChange={(v) => void handleToggle(v)}
			disabled={busy || !mcpEnabled}
			aria-label={view.name}
		/>
	);

	return (
		<div className="group flex items-center gap-3">
			<img
				src={settingsIconUrl(resolveMcpIcon({
					icon: view.definition.icon,
					name: view.name,
					command: view.definition.command,
					args: view.definition.args,
					url: view.definition.url,
				}))}
				alt=""
				aria-hidden="true"
				draggable={false}
				className="h-8 w-8 shrink-0 select-none object-contain"
			/>
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
					<span className="truncate text-sm font-medium text-[var(--inno-text)]">{view.name}</span>
					<span className="font-mono text-[length:var(--inno-font-size-micro)] font-medium uppercase tracking-wide text-[var(--inno-text-subtle)]">
						{view.transport}
					</span>
					{runtimeStatus ? (
						<span className="inline-flex items-center gap-1 text-xs text-[var(--inno-text-subtle)]">
							<span
								className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
								style={{ backgroundColor: STATUS_COLORS[runtimeStatus] }}
								aria-hidden="true"
							/>
							<span>
								{t(`settings.mcp.status.${runtimeStatus}`)}
								{mcpEnabled && view.status && view.status.toolCount > 0
									? ` · ${t("settings.mcp.toolCount", { count: view.status.toolCount })}`
									: ""}
							</span>
						</span>
					) : null}
				</div>
				<p className="mt-0.5 truncate font-mono text-xs text-[var(--inno-text-subtle)]">{serverSummary(view)}</p>
				{!view.source.editable ? (
					<p className="mt-0.5 break-all text-xs text-[var(--inno-text-subtle)]">
						{t("settings.mcp.externalSource")}: {view.source.path}
					</p>
				) : null}
			</div>

			{view.source.editable ? (
				<div className="flex shrink-0 items-center gap-1.5">
					<IconButton
						size="xs"
						shape="pill"
						className="text-[var(--inno-text-subtle)] opacity-75 transition-opacity hover:opacity-100 group-hover:opacity-100"
						aria-label={t("common.edit")}
						title={t("common.edit")}
						onClick={onEdit}
					>
						<Pencil size={13} />
					</IconButton>
					<IconButton
						variant="danger"
						size="xs"
						shape="pill"
						className="opacity-75 transition-opacity hover:opacity-100 group-hover:opacity-100"
						aria-label={t("common.delete")}
						title={t("common.delete")}
						onClick={onRequestDelete}
					>
						<Trash2 size={13} />
					</IconButton>
					<div className="ml-1">
						{!mcpEnabled ? (
							<Tooltip label={t("settings.mcp.lockedByMaster", "请先开启上方 MCP 总开关")}>
								<span>{switchNode}</span>
							</Tooltip>
						) : (
							switchNode
						)}
					</div>
				</div>
			) : null}
		</div>
	);
}

/* ---------- MCP category page ---------- */

export function McpSettings({
	settings,
	footerHost,
}: {
	settings: InnoSettings;
	footerHost?: HTMLElement | null;
}) {
	const { t } = useTranslation();
	const isSavingMcp = useSettingsStore((s) => s.isSavingMcp);
	const { overview, isLoading, error } = useMcpStore(
		useShallow((s) => ({
			overview: s.overview,
			isLoading: s.isLoading,
			error: s.error,
		})),
	);
	const [formOpen, setFormOpen] = useState<null | FormState>(null);
	const [pendingDelete, setPendingDelete] = useState<McpServerView | null>(null);
	const [deleting, setDeleting] = useState(false);
	const rootRef = useRef<HTMLDivElement>(null);

	const enabled = settings.mcp?.enabled === true;
	const adapterLoaded = overview?.adapterLoaded ?? false;
	const isWorkerPool = settings.executionMode === "worker-pool";
	const reloadPending = enabled !== adapterLoaded;
	const servers = overview?.servers ?? [];

	useEffect(() => {
		void useMcpStore.getState().load();
	}, []);

	useSettingsPageScroll(rootRef, formOpen ? "form" : "home", formOpen ? 1 : 0);

	useEffect(() => {
		if (!formOpen && !pendingDelete) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
			if (hasOpenModalDialog(rootRef.current?.closest('[data-inno-dialog="true"]'))) return;
			if (document.querySelector('[role="menu"][data-state="open"], [role="listbox"][data-state="open"]')) return;
			event.preventDefault();
			event.stopPropagation();
			if (formOpen) setFormOpen(null);
			else setPendingDelete(null);
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [formOpen, pendingDelete]);

	async function confirmDeleteServer() {
		if (!pendingDelete) return;
		setDeleting(true);
		try {
			await useMcpStore.getState().deleteServer(pendingDelete.name);
			setPendingDelete(null);
		} catch {
			// surfaced via store
		} finally {
			setDeleting(false);
		}
	}

	if (formOpen) {
		return (
			<div ref={rootRef}>
				<ServerFormPanel initial={formOpen} footerHost={footerHost} onDone={() => setFormOpen(null)} />
			</div>
		);
	}

	return (
		<div ref={rootRef} className="grid gap-6 pb-6 @container">
			<div className="grid gap-1">
				<h2 className="text-xl font-semibold tracking-tight text-[var(--inno-text)]">{t("settings.tabs.mcp")}</h2>
				<p className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">{t("settings.sections.mcp.desc")}</p>
			</div>

			{/* Cover card with master switch & static SVG illustration */}
			<div className={PAGE_BANNER.settings}>
				<div className="pointer-events-none absolute inset-y-0 right-0 hidden w-[36%] items-center justify-center @[480px]:flex" aria-hidden="true">
					<span className="h-28 w-28 rounded-full border border-[var(--inno-settings-divider)]" />
					<img
						src={settingsIconUrl("mcp")}
						alt=""
						draggable={false}
						className="absolute h-20 w-20 select-none object-contain"
					/>
				</div>

				<div className="relative z-[1] grid gap-3 @[480px]:max-w-[65%]">
					<div className="grid gap-1">
						<h3 className="text-base font-semibold tracking-tight text-[var(--inno-text)]">
							{t("settings.mcp.masterTitle")}
						</h3>
						<p className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">
							{enabled
								? t("settings.mcp.masterOnDesc")
								: t(isWorkerPool ? "settings.mcp.masterOffSessionReloadDesc" : "settings.mcp.masterOffDesc")}
						</p>
					</div>

					<div className="flex flex-wrap items-center gap-2.5">
						<Switch
							checked={enabled}
							aria-label={t("settings.mcp.masterTitle")}
							onChange={(v) => void useSettingsStore.getState().saveMcp(v)}
							disabled={isSavingMcp}
						/>
						<span className={`text-xs font-medium ${enabled ? "text-[var(--inno-success)]" : "text-[var(--inno-text-subtle)]"}`}>
							{enabled ? t("settings.mcp.masterActive", "已启用") : t("settings.mcp.masterPaused", "已停用")}
						</span>
						{reloadPending ? (
							<span className={`text-xs ${isWorkerPool ? "text-[var(--inno-text-muted)]" : "text-[var(--inno-warning)]"}`}>
								· {t(isWorkerPool ? "settings.mcp.sessionReloadHint" : "settings.mcp.restartHint")}
							</span>
						) : null}
					</div>
				</div>
			</div>

			{/* Server list — stays visible (with locked switches) even when the master switch is off */}
			<section className="grid gap-3">
				<div className="flex flex-wrap items-center justify-between gap-3 px-0.5">
					<div className="flex items-baseline gap-2">
						<h3 className="text-sm font-semibold text-[var(--inno-text)]">
							{t("settings.mcp.serversCountLabel", "服务器")}
						</h3>
						<span className="text-xs tabular-nums text-[var(--inno-text-subtle)]">{servers.length}</span>
					</div>
					<Button
						variant="primary"
						size="xs"
						shape="pill"
						onClick={() => {
							setPendingDelete(null);
							setFormOpen({ ...EMPTY_FORM });
						}}
					>
						<Plus size={13} />
						{t("settings.mcp.addServer")}
					</Button>
				</div>

				{overview?.configError ? (
					<div role="alert" className="rounded-xl bg-[var(--inno-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--inno-danger)]">
						{t("settings.mcp.configError", { error: overview.configError })}
					</div>
				) : null}
				{error ? (
					<div role="alert" className="rounded-xl bg-[var(--inno-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--inno-danger)]">
						{error}
					</div>
				) : null}

				{servers.length > 0 ? (
					<SettingsCard divided>
						{servers.map((view) => (
							<ServerRow
								key={`${view.source.kind}:${view.name}`}
								view={view}
								mcpEnabled={enabled}
								onEdit={() => {
									setPendingDelete(null);
									setFormOpen(formFromServer(view));
								}}
								onRequestDelete={() => setPendingDelete(view)}
							/>
						))}
					</SettingsCard>
				) : !isLoading ? (
					<SettingsCard className="py-10 text-center">
						<p className="text-xs text-[var(--inno-text-subtle)]">{t("settings.mcp.empty")}</p>
					</SettingsCard>
				) : (
					<McpSettingsSkeleton />
				)}

				{pendingDelete ? (
					<div
						role="alertdialog"
						aria-label={t("settings.mcp.deleteConfirm", { name: pendingDelete.name })}
						className="flex flex-wrap items-center gap-2.5 rounded-xl bg-[var(--inno-danger-bg)] px-4 py-3 text-xs"
					>
						<span className="mr-auto text-[var(--inno-danger)]">
							{t("settings.mcp.deleteConfirm", { name: pendingDelete.name })}
						</span>
						<Button variant="secondary" size="xs" shape="pill" disabled={deleting} onClick={() => setPendingDelete(null)}>
							{t("common.cancel", "取消")}
						</Button>
						<Button variant="danger" size="xs" shape="pill" disabled={deleting} onClick={() => void confirmDeleteServer()}>
							{t("settings.mcp.remove", "移除")}
						</Button>
					</div>
				) : null}

				<details className="group pt-1 text-xs text-[var(--inno-text-subtle)]">
					<summary className="flex cursor-pointer list-none items-center gap-1.5 py-1.5 font-medium text-[var(--inno-text-muted)] transition-colors hover:text-[var(--inno-text)] [&::-webkit-details-marker]:hidden">
						<Info size={14} aria-hidden="true" />
						<span>{t("settings.mcp.detailsTitle", "配置与连接说明")}</span>
						<ChevronDown size={13} className="ml-auto transition-transform duration-150 group-open:rotate-180" aria-hidden="true" />
					</summary>
					<div className="mt-2 grid gap-1.5 pl-5 leading-relaxed">
						{overview?.configPath ? (
							<div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
								<span className="shrink-0 font-medium text-[var(--inno-text-muted)]">{t("settings.mcp.configFile", "配置文件")}</span>
								<code className="min-w-0 break-all font-mono">{overview.configPath}</code>
							</div>
						) : null}
						<p>{t("settings.mcp.footerHint")}</p>
					</div>
				</details>
			</section>
		</div>
	);
}
