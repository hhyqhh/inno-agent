import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "../../stores/settings-store.js";
import { useMcpStore } from "../../stores/mcp-store.js";
import type { InnoSettings } from "../../types/settings.js";
import type { McpServerEntry, McpServerView, McpServerRuntimeStatus } from "../../types/mcp.js";
import { Button, IconButton, Input, SegmentedControl, Select, SelectContent, SelectOption, SelectTrigger, SelectValue, Switch, Textarea, Tooltip } from "../ui/index.js";
import { SettingsSection, SettingsGroup, SettingsCard, SettingsRow, SettingsFieldTile } from "./primitives.js";

/* ---------- Master switch ---------- */

function McpMasterCard({ settings }: { settings: InnoSettings }) {
	const { t } = useTranslation();
	const isSavingMcp = useSettingsStore((s) => s.isSavingMcp);
	const adapterLoaded = useMcpStore((s) => s.overview?.adapterLoaded ?? false);
	const enabled = settings.mcp?.enabled === true;
	const isWorkerPool = settings.executionMode === "worker-pool";
	// Config and runtime disagree → the toggle is either waiting for Master
	// McpHub/worker hot-reload (`worker-pool`) or restart (`in-process`).
	const reloadPending = enabled !== adapterLoaded;

	return (
		<SettingsCard>
			<SettingsRow
				label={t("settings.mcp.masterTitle")}
				description={
					enabled
						? t("settings.mcp.masterOnDesc")
						: t(isWorkerPool ? "settings.mcp.masterOffSessionReloadDesc" : "settings.mcp.masterOffDesc")
				}
				hint={
					reloadPending
						? t(isWorkerPool ? "settings.mcp.sessionReloadHint" : "settings.mcp.restartHint")
						: undefined
				}
				hintTone={isWorkerPool ? "muted" : "warning"}
				control={<Switch checked={enabled} onChange={(v) => void useSettingsStore.getState().saveMcp(v)} disabled={isSavingMcp} />}
			/>
		</SettingsCard>
	);
}

/* ---------- Server add/edit form ---------- */

type Transport = "stdio" | "http";

interface FormState {
	name: string;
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
	"command", "args", "env", "url", "headers", "lifecycle", "directTools", "disabled",
]);

function formFromServer(view: McpServerView): FormState {
	const def = view.definition;
	const needsJson = Object.keys(def).some((k) => !FORM_SUPPORTED_KEYS.has(k))
		|| Array.isArray(def.directTools);
	return {
		name: view.name,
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
	return entry;
}

function ServerForm({
	initial,
	onDone,
}: {
	initial: FormState;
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
			const parsed = JSON.parse(form.json) as McpServerEntry;
			return parsed;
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

	return (
		<div className="grid gap-3.5 p-5">
			<div className="flex items-center justify-between gap-2">
				<h5 className="text-sm font-semibold text-[var(--inno-text)]">
					{editing ? t("settings.mcp.editServer") : t("settings.mcp.addServer")}
				</h5>
				<Button variant="ghost" size="xs" shape="pill" onClick={toggleJsonMode}>
					{form.jsonMode ? t("settings.mcp.formMode") : t("settings.mcp.jsonMode")}
				</Button>
			</div>

			<SettingsFieldTile label={t("settings.mcp.nameLabel", "服务器名称")}>
				<Input
					size="sm"
					variant="bare"
					className="w-full text-xs"
					value={form.name}
					onChange={(e) => patch({ name: e.target.value })}
					placeholder={t("settings.mcp.namePlaceholder") ?? ""}
					disabled={editing}
					autoComplete="off"
				/>
			</SettingsFieldTile>

			{form.jsonMode ? (
				<SettingsFieldTile label={t("settings.mcp.jsonConfigLabel", "JSON 配置")}>
					<Textarea
						variant="bare"
						className="min-h-40 font-mono text-xs"
						value={form.json}
						onChange={(e) => patch({ json: e.target.value })}
						placeholder='{ "command": "npx", "args": ["-y", "some-mcp-server"] }'
						spellCheck={false}
					/>
				</SettingsFieldTile>
			) : (
				<>
					<div className="grid gap-1.5">
						<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.mcp.transportLabel", "连接方式")}</span>
						<div>
							<SegmentedControl
								value={form.transport}
								onValueChange={(tr) => patch({ transport: tr })}
								ariaLabel={t("settings.mcp.transportLabel", "连接方式")}
								items={[
									{ value: "stdio", label: t("settings.mcp.transportStdio") },
									{ value: "http", label: t("settings.mcp.transportHttp") },
								]}
							/>
						</div>
					</div>

					{form.transport === "stdio" ? (
						<>
							<SettingsFieldTile label={t("settings.mcp.commandLabel", "启动命令")}>
								<Input
									size="sm"
									variant="bare"
									className="w-full font-mono text-xs"
									value={form.command}
									onChange={(e) => patch({ command: e.target.value })}
									placeholder={t("settings.mcp.commandPlaceholder") ?? ""}
									autoComplete="off"
								/>
							</SettingsFieldTile>
							<SettingsFieldTile label={t("settings.mcp.argsLabel", "命令参数")} badge={t("common.optional", "可选")}>
								<Textarea
									variant="bare"
									className="min-h-14 font-mono text-xs"
									value={form.args}
									onChange={(e) => patch({ args: e.target.value })}
									placeholder={t("settings.mcp.argsPlaceholder") ?? ""}
									spellCheck={false}
								/>
							</SettingsFieldTile>
							<SettingsFieldTile label={t("settings.mcp.envLabel", "环境变量")} badge={t("common.optional", "可选")}>
								<Textarea
									variant="bare"
									className="min-h-14 font-mono text-xs"
									value={form.env}
									onChange={(e) => patch({ env: e.target.value })}
									placeholder={t("settings.mcp.envPlaceholder") ?? ""}
									spellCheck={false}
								/>
							</SettingsFieldTile>
						</>
					) : (
						<>
							<SettingsFieldTile label={t("settings.mcp.urlLabel", "服务 URL")}>
								<Input
									size="sm"
									variant="bare"
									className="w-full font-mono text-xs"
									value={form.url}
									onChange={(e) => patch({ url: e.target.value })}
									placeholder={t("settings.mcp.urlPlaceholder") ?? ""}
									autoComplete="off"
								/>
							</SettingsFieldTile>
							<SettingsFieldTile label={t("settings.mcp.headersLabel", "请求头")} badge={t("common.optional", "可选")}>
								<Textarea
									variant="bare"
									className="min-h-14 font-mono text-xs"
									value={form.headers}
									onChange={(e) => patch({ headers: e.target.value })}
									placeholder={t("settings.mcp.headersPlaceholder") ?? ""}
									spellCheck={false}
								/>
							</SettingsFieldTile>
						</>
					)}

					<div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] gap-3">
						<div className="grid gap-1">
							<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.mcp.lifecycleLabel", "生命周期")}</span>
							<Select
								value={form.lifecycle || "__default"}
								onValueChange={(value) => patch({ lifecycle: value === "__default" ? "" : value as FormState["lifecycle"] })}
							>
								<SelectTrigger className="w-full text-xs" aria-label={t("settings.mcp.lifecycleLabel", "生命周期")}><SelectValue /></SelectTrigger>
								<SelectContent>
									<SelectOption value="__default" label={t("settings.mcp.lifecycleDefault")} />
									<SelectOption value="eager" label={t("settings.mcp.lifecycleEager")} />
									<SelectOption value="keep-alive" label={t("settings.mcp.lifecycleKeepAlive")} />
									<SelectOption value="lazy-keep-alive" label={t("settings.mcp.lifecycleLazyKeepAlive")} />
								</SelectContent>
							</Select>
						</div>
						<div className="grid gap-1">
							<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.mcp.directToolsLabel", "工具暴露")}</span>
							<Select
								value={form.directTools || "__proxy"}
								onValueChange={(value) => patch({ directTools: value === "__proxy" ? "" : value as FormState["directTools"] })}
							>
								<SelectTrigger className="w-full text-xs" aria-label={t("settings.mcp.directToolsLabel", "工具暴露")}><SelectValue /></SelectTrigger>
								<SelectContent>
									<SelectOption value="__proxy" label={t("settings.mcp.directProxy")} />
									<SelectOption value="all" label={t("settings.mcp.directAll")} />
								</SelectContent>
							</Select>
						</div>
					</div>
				</>
			)}

			{error ? <p className="text-xs text-[var(--inno-danger)]">{error}</p> : null}

			<div className="flex min-w-0 flex-wrap items-center justify-end gap-2 pt-1">
				<Button
					variant="secondary"
					size="xs"
					shape="pill"
					disabled={saving}
					onClick={onDone}
					className="shrink-0"
				>
					{t("common.cancel")}
				</Button>
				<Button
					variant="primary"
					size="xs"
					shape="pill"
					disabled={saving || !canSave}
					onClick={() => void handleSave()}
					className="shrink-0"
				>
					{saving ? t("common.saving", "保存中…") : t("common.save")}
				</Button>
			</div>
		</div>
	);
}

/* ---------- Server list ---------- */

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

function ServerRow({ view, onEdit }: { view: McpServerView; onEdit: () => void }) {
	const { t } = useTranslation();
	const disabled = view.definition.disabled === true;
	const runtimeStatus = disabled ? "disabled" : view.status?.status;
	const [confirmDelete, setConfirmDelete] = useState(false);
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

	async function handleDelete() {
		setBusy(true);
		try {
			await useMcpStore.getState().deleteServer(view.name);
		} catch {
			// error surfaced via store
		} finally {
			setBusy(false);
			setConfirmDelete(false);
		}
	}

	return (
		<div className="group flex items-center justify-between gap-4">
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-2">
					{runtimeStatus ? (
						<Tooltip label={t(`settings.mcp.status.${runtimeStatus}`)}>
							<span
								className="inline-block h-2 w-2 shrink-0 rounded-full"
								style={{ backgroundColor: STATUS_COLORS[runtimeStatus] }}
							/>
						</Tooltip>
					) : null}
					<span className="text-sm font-medium text-[var(--inno-text)]">{view.name}</span>
					<span className="rounded-full bg-[var(--inno-settings-control-bg)] px-2 py-0.5 font-mono text-[length:var(--inno-font-size-micro)] font-medium uppercase tracking-wide text-[var(--inno-text-subtle)] shadow-[var(--inno-settings-control-shadow)]">
						{view.transport}
					</span>
					{runtimeStatus ? (
						<span className="text-xs text-[var(--inno-text-subtle)]">
							{t(`settings.mcp.status.${runtimeStatus}`)}
							{view.status && view.status.toolCount > 0 ? ` · ${t("settings.mcp.toolCount", { count: view.status.toolCount })}` : ""}
						</span>
					) : null}
				</div>
				<p className="mt-1 truncate font-mono text-xs text-[var(--inno-text-subtle)]">{serverSummary(view)}</p>
				{!view.source.editable ? (
					<p className="mt-0.5 break-all text-xs text-[var(--inno-text-subtle)]">
						{t("settings.mcp.externalSource")}: {view.source.path}
					</p>
				) : null}
				{confirmDelete ? (
					<div className="mt-2.5 flex flex-wrap items-center gap-2">
						<span className="text-xs text-[var(--inno-danger)]">{t("settings.mcp.deleteConfirm", { name: view.name })}</span>
						<Button
							variant="danger"
							size="xs"
							shape="pill"
							disabled={busy}
							onClick={() => void handleDelete()}
						>
							{t("common.delete")}
						</Button>
						<Button
							variant="secondary"
							size="xs"
							shape="pill"
							disabled={busy}
							onClick={() => setConfirmDelete(false)}
						>
							{t("common.cancel")}
						</Button>
					</div>
				) : null}
			</div>
			<div className="flex shrink-0 items-center gap-1.5">
				{view.source.editable ? (
					<>
						<IconButton
							size="xs"
							shape="pill"
							className="text-[var(--inno-text-subtle)] opacity-70 transition-opacity hover:opacity-100 group-hover:opacity-100"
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
							className="opacity-70 transition-opacity hover:opacity-100 group-hover:opacity-100"
							aria-label={t("common.delete")}
							title={t("common.delete")}
							onClick={() => setConfirmDelete(true)}
						>
							<Trash2 size={13} />
						</IconButton>
						<Switch checked={!disabled} onChange={(v) => void handleToggle(v)} disabled={busy} aria-label={view.name} />
					</>
				) : null}
			</div>
		</div>
	);
}

function McpServersCard() {
	const { t } = useTranslation();
	const { overview, isLoading, error } = useMcpStore(
		useShallow((s) => ({
			overview: s.overview,
			isLoading: s.isLoading,
			error: s.error,
		})),
	);
	const [formOpen, setFormOpen] = useState<null | FormState>(null);

	useEffect(() => {
		void useMcpStore.getState().load();
	}, []);

	const servers = overview?.servers ?? [];

	return (
		<SettingsGroup
			title={t("settings.mcp.serversTitle")}
			description={t("settings.mcp.serversDesc")}
			action={
				<Button
					variant="primary"
					size="xs"
					shape="pill"
					onClick={() => setFormOpen({ ...EMPTY_FORM })}
				>
					<Plus size={13} />
					{t("settings.mcp.addServer")}
				</Button>
			}
		>
			{overview?.configError ? (
				<div className="rounded-xl bg-[var(--inno-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--inno-danger)]">
					{t("settings.mcp.configError", { error: overview.configError })}
				</div>
			) : null}
			{error ? (
				<div className="rounded-xl bg-[var(--inno-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--inno-danger)]">
					{error}
				</div>
			) : null}

			{formOpen && !formOpen.name ? (
				<SettingsCard padded={false}>
					<ServerForm initial={formOpen} onDone={() => setFormOpen(null)} />
				</SettingsCard>
			) : null}

			{servers.length > 0 ? (
				<SettingsCard divided>
					{servers.map((view) =>
						formOpen?.name === view.name ? (
							<div key={view.name} className="!p-0">
								<ServerForm initial={formOpen} onDone={() => setFormOpen(null)} />
							</div>
						) : (
							<ServerRow key={`${view.source.kind}:${view.name}`} view={view} onEdit={() => setFormOpen(formFromServer(view))} />
						),
					)}
				</SettingsCard>
			) : !isLoading && !formOpen ? (
				<SettingsCard className="py-8 text-center">
					<p className="text-xs text-[var(--inno-text-subtle)]">{t("settings.mcp.empty")}</p>
				</SettingsCard>
			) : null}

			<div className="grid gap-1.5 rounded-2xl bg-[var(--inno-settings-card-bg)]/60 px-5 py-3.5 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
				{overview?.configPath ? (
					<div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
						<span className="shrink-0 font-medium text-[var(--inno-text-muted)]">{t("settings.mcp.configFile", "配置文件")}</span>
						<span className="min-w-0 break-all font-mono">{overview.configPath}</span>
					</div>
				) : null}
				<p>{t("settings.mcp.footerHint")}</p>
			</div>
		</SettingsGroup>
	);
}

/* ---------- MCP category page ---------- */

export function McpSettings({ settings }: { settings: InnoSettings }) {
	const { t } = useTranslation();
	return (
		<SettingsSection title={t("settings.tabs.mcp")} description={t("settings.sections.mcp.desc")}>
			<McpMasterCard settings={settings} />
			{settings.mcp?.enabled === true ? <McpServersCard /> : null}
		</SettingsSection>
	);
}
