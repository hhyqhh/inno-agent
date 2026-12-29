import { useEffect, useState, useRef, useCallback, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { QrCode as QrCodeIcon, CheckCircle, Wifi, WifiOff } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useSettingsStore } from "../../stores/settings-store.js";
import { feishuQrRegister, feishuQrStatus, wechatQrLogin, wechatQrStatus, wechatStatus } from "../../api/settings.js";
import type { InnoSettings, ChannelsSettingsPayload, PersonalBridgeChannelConfig } from "../../types/settings.js";
import { Button, Checkbox, Input, Switch, Textarea } from "../ui/index.js";
import { SettingsSection, SettingsCard, SettingsStatusBadge, SettingsFieldTile } from "./primitives.js";

const checkCls = "flex items-center gap-1.5 text-xs text-[var(--inno-text-muted)]";

/* ---------- Channel brand icons ---------- */

/** Official Feishu (Lark) brand mark; explicit viewBox preserves scaling from the 48×48 source art. */
function FeishuIcon({ size = 24 }: { size?: number }) {
	return (
		<svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
			<path d="M10 8c0 1 7 3.5 14.745 16.744 0 0 4.184-4.363 6.255-5.744 1.5-1 2.712-1.332 2.712-1.332C33.712 15.156 29.5 8 28 8z" fill="#00d6b9" />
			<path d="M43.5 18.5c-1-.667-3.65-1.771-6.5-1.5a15 15 0 0 0-3.288.668S32.5 18 31 19c-2.07 1.38-6.255 5.744-6.255 5.744-1.428 1.397-3.05 2.732-5.245 3.756 0 0 7 3 11.5 3 5.063 0 7-3.5 7-3.5 1.5-3.305 3.5-7 5.5-9.5" fill="#163c9a" />
			<path d="M4 17.5v17c0 1 6 5.5 15 5.5 10 0 17.05-7.705 19-12 0 0-1.937 3.5-7 3.5-4.5 0-11.5-3-11.5-3-5.117-2.239-10.03-6.577-12.906-9.117C4.974 17.953 4 17.093 4 17.5" fill="#3370ff" />
		</svg>
	);
}

/** WeChat brand mark from theSVG (`default` #07C160 variant), sized to visually balance Feishu in the 40×40 tile. */
function WechatIcon({ size = 20 }: { size?: number }) {
	return (
		<svg width={size} height={size} viewBox="0 0 24 24" fill="#07C160" aria-hidden="true">
			<path d="M8.691 2.188C3.891 2.188 0 5.476 0 9.53c0 2.212 1.17 4.203 3.002 5.55a.59.59 0 0 1 .213.665l-.39 1.48c-.019.07-.048.141-.048.213 0 .163.13.295.29.295a.326.326 0 0 0 .167-.054l1.903-1.114a.864.864 0 0 1 .717-.098 10.16 10.16 0 0 0 2.837.403c.276 0 .543-.027.811-.05-.857-2.578.157-4.972 1.932-6.446 1.703-1.415 3.882-1.98 5.853-1.838-.576-3.583-4.196-6.348-8.596-6.348zM5.785 5.991c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178A1.17 1.17 0 0 1 4.623 7.17c0-.651.52-1.18 1.162-1.18zm5.813 0c.642 0 1.162.529 1.162 1.18a1.17 1.17 0 0 1-1.162 1.178 1.17 1.17 0 0 1-1.162-1.178c0-.651.52-1.18 1.162-1.18zm5.34 2.867c-1.797-.052-3.746.512-5.28 1.786-1.72 1.428-2.687 3.72-1.78 6.22.942 2.453 3.666 4.229 6.884 4.229.826 0 1.622-.12 2.361-.336a.722.722 0 0 1 .598.082l1.584.926a.272.272 0 0 0 .14.047c.134 0 .24-.111.24-.247 0-.06-.023-.12-.038-.177l-.327-1.233a.582.582 0 0 1-.023-.156.49.49 0 0 1 .201-.398C23.024 18.48 24 16.82 24 14.98c0-3.21-2.931-5.837-6.656-6.088V8.89c-.135-.01-.27-.027-.407-.03zm-2.53 3.274c.535 0 .969.44.969.982a.976.976 0 0 1-.969.983.976.976 0 0 1-.969-.983c0-.542.434-.982.97-.982zm4.844 0c.535 0 .969.44.969.982a.976.976 0 0 1-.969.983.976.976 0 0 1-.969-.983c0-.542.434-.982.969-.982z" />
		</svg>
	);
}

/* ---------- Shared channel building blocks ---------- */

/** Card shell shared by every channel: lifted icon + title + status badge + description, enable Switch on the right. */
function ChannelCard({ icon, title, desc, badge, enabled, onEnabledChange, children }: {
	icon: ReactNode;
	title: string;
	desc: string;
	badge?: ReactNode;
	enabled: boolean;
	onEnabledChange: (next: boolean) => void;
	children: ReactNode;
}) {
	return (
		<SettingsCard divided className="overflow-hidden">
			<div className="flex items-center justify-between gap-4">
				<div className="flex min-w-0 items-center gap-3.5">
					<span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-settings-control-bg)] text-[var(--inno-text)] shadow-[var(--inno-settings-control-shadow)]">
						{icon}
					</span>
					<div className="min-w-0">
						<div className="flex flex-wrap items-center gap-2">
							<h4 className="text-sm font-semibold text-[var(--inno-text)]">{title}</h4>
							{badge}
						</div>
						<p className="mt-0.5 text-xs leading-relaxed text-[var(--inno-text-subtle)]">{desc}</p>
					</div>
				</div>
				<Switch checked={enabled} aria-label={title} onChange={onEnabledChange} />
			</div>
			{children}
		</SettingsCard>
	);
}

/** Compact connection & QR action bar — replaces stacked status + dashed empty box with one airy row that expands a clean white QR card only when scanning. */
function ChannelConnectRow({
	connected,
	detail,
	emptyHint,
	action,
	qrContent,
	error,
}: {
	connected: boolean;
	detail?: string | null;
	emptyHint: string;
	action?: ReactNode;
	qrContent?: ReactNode;
	error?: string | null;
}) {
	return (
		<div className="grid gap-3.5">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex min-w-0 items-center gap-2 text-xs">
					{connected ? (
						<>
							<Wifi size={14} className="shrink-0 text-[var(--inno-success)]" />
							<span className="truncate font-mono text-[var(--inno-text-muted)]">{detail || emptyHint}</span>
						</>
					) : (
						<>
							<WifiOff size={14} className="shrink-0 text-[var(--inno-text-subtle)]" />
							<span className="text-[var(--inno-text-subtle)]">{emptyHint}</span>
						</>
					)}
				</div>
				{action ? <div className="shrink-0">{action}</div> : null}
			</div>
			{qrContent ? (
				<div className="flex flex-col items-center gap-2.5 rounded-2xl bg-[var(--inno-settings-control-bg)] p-5 shadow-[var(--inno-settings-control-shadow)]">
					{qrContent}
				</div>
			) : null}
			{error ? (
				<div className="rounded-xl bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">{error}</div>
			) : null}
		</div>
	);
}

function QrActionButton({ label, primary = true, onClick }: { label: string; primary?: boolean; onClick: () => void }) {
	return (
		<Button
			variant={primary ? "primary" : "secondary"}
			size="xs"
			shape="pill"
			onClick={onClick}
		>
			<QrCodeIcon size={13} />
			{label}
		</Button>
	);
}

/** Access control fields shared by channel cards. `personalOnly` is optional:
 * only channels whose backend enforces it (Feishu) should pass it — WeChat
 * iLink never read the knob and its backend field was removed. */
function AccessControl({ personalOnly, onPersonalOnlyChange, userIds, onUserIdsChange }: {
	personalOnly?: boolean;
	onPersonalOnlyChange?: (next: boolean) => void;
	userIds: string;
	onUserIdsChange: (next: string) => void;
}) {
	const { t } = useTranslation();
	return (
		<div className="grid gap-2">
			{personalOnly !== undefined && (
				<label className={checkCls}>
					<Checkbox checked={personalOnly} onChange={(e) => onPersonalOnlyChange?.(e.target.checked)} />
					{t("settings.channels.personalOnly")}
				</label>
			)}
			<SettingsFieldTile label={t("settings.channels.allowedUserIds")}>
				<Textarea
					variant="bare"
					className="h-14 resize-y text-xs"
					placeholder={t("settings.channels.allowedUserIdsHint") ?? ""}
					value={userIds}
					onChange={(e) => onUserIdsChange(e.target.value)}
				/>
			</SettingsFieldTile>
		</div>
	);
}

/* ---------- Feishu channel ---------- */

function FeishuChannel({ settings, state, onStateChange }: {
	settings: InnoSettings;
	state: {
		enabled: boolean;
		appId: string;
		appSecret: string;
		personalOnly: boolean;
		allowedUsers: string;
	};
	onStateChange: (patch: Partial<{ enabled: boolean; appId: string; appSecret: string; personalOnly: boolean; allowedUsers: string }>) => void;
}) {
	const { t } = useTranslation();

	// QR registration state
	const [qrUrl, setQrUrl] = useState<string | null>(null);
	const [qrState, setQrState] = useState<string | null>(null); // scanning | waitingScan | confirmed | expired | denied
	const [qrError, setQrError] = useState<string | null>(null);
	const qrPollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const pollGenRef = useRef(0);
	const mountedRef = useRef(true);

	const stopQrPoll = useCallback(() => {
		pollGenRef.current += 1;
		if (qrPollRef.current !== null) {
			clearTimeout(qrPollRef.current);
			qrPollRef.current = null;
		}
	}, []);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			stopQrPoll();
		};
	}, [stopQrPoll]);

	const startQrRegister = useCallback(async () => {
		stopQrPoll();
		const gen = pollGenRef.current;
		setQrState("scanning");
		setQrUrl(null);
		setQrError(null);
		try {
			const { deviceCode, qrUrl: url, interval } = await feishuQrRegister();
			if (!mountedRef.current || pollGenRef.current !== gen) return;
			setQrUrl(url);
			setQrState("waitingScan");
			const delayMs = Math.max(1, interval || 5) * 1000;
			const pollOnce = async () => {
				if (!mountedRef.current || pollGenRef.current !== gen) return;
				try {
					const res = await feishuQrStatus(deviceCode);
					if (!mountedRef.current || pollGenRef.current !== gen) return;
					if (res.status === "confirmed") {
						setQrState("confirmed");
						onStateChange({ enabled: true });
						// Refresh settings to get new appId
						void useSettingsStore.getState().load();
						return;
					}
					if (res.status === "expired") {
						setQrState("expired");
						return;
					}
					if (res.status === "denied") {
						setQrState("denied");
						return;
					}
				} catch {
					// ignore transient poll errors
				}
				if (!mountedRef.current || pollGenRef.current !== gen) return;
				qrPollRef.current = setTimeout(() => { void pollOnce(); }, delayMs);
			};
			qrPollRef.current = setTimeout(() => { void pollOnce(); }, delayMs);
		} catch (err) {
			if (!mountedRef.current || pollGenRef.current !== gen) return;
			setQrState(null);
			setQrError(err instanceof Error ? err.message : t("settings.channels.feishu.qrRegisterFailed", "扫码绑定发起失败"));
		}
	}, [onStateChange, stopQrPoll, t]);

	const configured = Boolean(settings.feishu?.appId) || qrState === "confirmed";

	const feishuQrActive = Boolean(qrState);

	return (
		<ChannelCard
			icon={<FeishuIcon />}
			title={t("settings.channels.feishu.title")}
			desc={t("settings.channels.feishu.desc")}
			badge={
				<SettingsStatusBadge tone={configured ? "success" : "neutral"}>
					{configured ? t("settings.channels.feishu.configured", "已配置") : t("settings.channels.feishu.notConfigured", "未配置")}
				</SettingsStatusBadge>
			}
			enabled={state.enabled}
			onEnabledChange={(v) => onStateChange({ enabled: v })}
		>
			<ChannelConnectRow
				connected={configured}
				detail={settings.feishu?.appId ? `App ID: ${settings.feishu.appId}` : t("settings.channels.feishu.configured", "已配置")}
				emptyHint={t("settings.channels.feishu.bindHint", "使用飞书扫码快速完成机器人绑定")}
				action={
					(!qrState || qrState === "confirmed" || qrState === "expired" || qrState === "denied") ? (
						<QrActionButton label={t("settings.feishu.qrRegister")} primary={!configured} onClick={startQrRegister} />
					) : null
				}
				qrContent={
					feishuQrActive ? (
						qrState === "waitingScan" && qrUrl ? (
							<>
								<div className="text-xs font-medium text-[var(--inno-text)]">{t("settings.feishu.qrTitle")}</div>
								<div className="rounded-xl bg-white p-3">
									<QRCodeSVG value={qrUrl} size={176} />
								</div>
								<div className="text-xs text-[var(--inno-text-subtle)]">{t("settings.feishu.qrSubtitle")}</div>
								<div className="text-xs text-[var(--inno-accent)]">{t("settings.feishu.qrWaiting")}</div>
							</>
						) : qrState === "confirmed" ? (
							<div className="flex items-center gap-1.5 text-xs font-medium text-[var(--inno-success)]">
								<CheckCircle size={14} />
								{t("settings.feishu.qrConfirmed")}
							</div>
						) : qrState === "expired" ? (
							<div className="text-xs text-[var(--inno-warning)]">{t("settings.feishu.qrExpired")}</div>
						) : qrState === "denied" ? (
							<div className="text-xs text-[var(--inno-danger)]">{t("settings.feishu.qrDenied")}</div>
						) : qrState === "scanning" ? (
							<div className="text-xs text-[var(--inno-text-subtle)]">{t("settings.feishu.qrWaiting")}</div>
						) : null
					) : null
				}
				error={qrError}
			/>

			{state.enabled ? (
				<div className="grid gap-3">
					<div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
						<SettingsFieldTile label={t("settings.channels.feishu.appId")}>
							<Input size="sm" variant="bare" className="w-full text-xs" value={state.appId} onChange={(e) => onStateChange({ appId: e.target.value })} />
						</SettingsFieldTile>
						<SettingsFieldTile
							label={t("settings.channels.feishu.appSecret")}
							badge={settings.feishu?.appSecret ? "(••••)" : undefined}
						>
							<Input size="sm" variant="bare" className="w-full text-xs" type="password" placeholder={t("settings.channels.feishu.appSecretHint") ?? ""} value={state.appSecret} onChange={(e) => onStateChange({ appSecret: e.target.value })} />
						</SettingsFieldTile>
					</div>
					<AccessControl
						personalOnly={state.personalOnly}
						onPersonalOnlyChange={(v) => onStateChange({ personalOnly: v })}
						userIds={state.allowedUsers}
						onUserIdsChange={(v) => onStateChange({ allowedUsers: v })}
					/>
				</div>
			) : null}
		</ChannelCard>
	);
}

/* ---------- WeChat channel (iLink native) ---------- */

function WechatChannel({ state, onStateChange }: {
	state: {
		enabled: boolean;
		allowedUsers: string;
	};
	onStateChange: (patch: Partial<{ enabled: boolean; allowedUsers: string }>) => void;
}) {
	const { t } = useTranslation();

	// QR login state
	const [qrUrl, setQrUrl] = useState<string | null>(null);
	const [qrStatus, setQrStatus] = useState<string | null>(null); // scanning | waitingScan | scanned | confirmed | expired
	const [qrError, setQrError] = useState<string | null>(null);
	const [wxConnected, setWxConnected] = useState(false);
	const [wxBotId, setWxBotId] = useState<string | null>(null);
	const qrPollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const pollGenRef = useRef(0);
	const mountedRef = useRef(true);

	const stopQrPoll = useCallback(() => {
		pollGenRef.current += 1;
		if (qrPollRef.current !== null) {
			clearTimeout(qrPollRef.current);
			qrPollRef.current = null;
		}
	}, []);

	// Check WeChat connection status on mount
	useEffect(() => {
		mountedRef.current = true;
		let cancelled = false;
		if (state.enabled) {
			wechatStatus().then((s) => {
				if (cancelled || !mountedRef.current) return;
				setWxConnected(s.connected);
				if (s.botId) setWxBotId(s.botId);
			}).catch(() => {});
		}
		return () => {
			cancelled = true;
			mountedRef.current = false;
			stopQrPoll();
		};
	}, [state.enabled, stopQrPoll]);

	const startQrLogin = useCallback(async () => {
		stopQrPoll();
		const gen = pollGenRef.current;
		setQrStatus("scanning");
		setQrUrl(null);
		setQrError(null);
		try {
			const { qrId: id, qrUrl: url } = await wechatQrLogin();
			if (!mountedRef.current || pollGenRef.current !== gen) return;
			setQrUrl(url);
			setQrStatus("waitingScan");
			const pollOnce = async () => {
				if (!mountedRef.current || pollGenRef.current !== gen) return;
				try {
					const res = await wechatQrStatus(id);
					if (!mountedRef.current || pollGenRef.current !== gen) return;
					if (res.status === "scanned") {
						setQrStatus("scanned");
					} else if (res.status === "confirmed") {
						setQrStatus("confirmed");
						setWxConnected(true);
						if (res.botId) setWxBotId(res.botId);
						return;
					} else if (res.status === "expired") {
						setQrStatus("expired");
						return;
					}
				} catch {
					// ignore transient poll errors
				}
				if (!mountedRef.current || pollGenRef.current !== gen) return;
				qrPollRef.current = setTimeout(() => { void pollOnce(); }, 2000);
			};
			qrPollRef.current = setTimeout(() => { void pollOnce(); }, 2000);
		} catch (err) {
			if (!mountedRef.current || pollGenRef.current !== gen) return;
			setQrStatus(null);
			setQrError(err instanceof Error ? err.message : t("settings.channels.wechat.qrLoginFailed", "微信扫码登录发起失败"));
		}
	}, [stopQrPoll, t]);

	const connected = wxConnected || qrStatus === "confirmed";

	const wechatQrActive = Boolean(qrStatus);

	return (
		<ChannelCard
			icon={<WechatIcon />}
			title={t("settings.channels.wechat.title")}
			desc={t("settings.channels.wechat.desc")}
			badge={
				<SettingsStatusBadge tone={connected ? "success" : "neutral"}>
					{connected ? t("settings.channels.wechat.connected") : t("settings.channels.wechat.disconnected")}
				</SettingsStatusBadge>
			}
			enabled={state.enabled}
			onEnabledChange={(v) => onStateChange({ enabled: v })}
		>
			<ChannelConnectRow
				connected={connected}
				detail={connected && wxBotId ? `${t("settings.channels.wechat.botId")}: ${wxBotId}` : t("settings.channels.wechat.connected")}
				emptyHint={t("settings.channels.wechat.loginHint", "使用微信扫码登录后即可通过私聊对话")}
				action={
					(!qrStatus || qrStatus === "confirmed" || qrStatus === "expired") ? (
						<QrActionButton
							label={connected ? t("settings.channels.wechat.relogin") : t("settings.channels.wechat.scanLogin")}
							primary={!connected}
							onClick={() => void startQrLogin()}
						/>
					) : null
				}
				qrContent={
					wechatQrActive ? (
						<>
							{qrUrl && qrStatus !== "confirmed" && qrStatus !== "expired" ? (
								<div className="rounded-xl bg-white p-3">
									<QRCodeSVG value={qrUrl} size={176} level="M" />
								</div>
							) : null}
							{qrStatus === "confirmed" ? (
								<div className="flex items-center gap-1.5 text-xs font-medium text-[var(--inno-success)]">
									<CheckCircle size={14} />
									{t("settings.channels.wechat.confirmed")}
								</div>
							) : null}
							{qrStatus === "expired" ? (
								<div className="text-xs text-[var(--inno-warning)]">{t("settings.channels.wechat.expired")}</div>
							) : null}
							{qrStatus === "scanning" ? (
								<div className="text-xs text-[var(--inno-text-subtle)]">{t("settings.channels.wechat.scanning")}</div>
							) : null}
							{qrStatus === "waitingScan" ? (
								<div className="text-xs text-[var(--inno-text-muted)]">{t("settings.channels.wechat.waitingScan")}</div>
							) : null}
							{qrStatus === "scanned" ? (
								<div className="text-xs text-[var(--inno-accent)]">{t("settings.channels.wechat.scanned")}</div>
							) : null}
						</>
					) : null
				}
				error={qrError}
			/>

			{state.enabled ? (
				<AccessControl
					userIds={state.allowedUsers}
					onUserIdsChange={(v) => onStateChange({ allowedUsers: v })}
				/>
			) : null}
		</ChannelCard>
	);
}

/* ---------- Channels category page ---------- */

export function ChannelsSettings({ settings }: { settings: InnoSettings }) {
	const { t } = useTranslation();
	const [saving, setSaving] = useState(false);
	const [saveMsg, setSaveMsg] = useState<string | null>(null);
	const [formError, setFormError] = useState<string | null>(null);

	// Feishu
	const [feishu, setFeishu] = useState({
		enabled: settings.channels?.feishu?.enabled ?? false,
		appId: settings.feishu?.appId ?? "",
		appSecret: "",
		personalOnly: settings.channels?.feishu?.personalOnly ?? true,
		allowedUsers: (settings.channels?.feishu?.allowedUserIds ?? []).join("\n"),
	});
	const patchFeishu = useCallback((patch: Partial<typeof feishu>) => setFeishu((s) => ({ ...s, ...patch })), []);

	// QQ
	const qqConfig = settings.channels?.qq as PersonalBridgeChannelConfig | undefined;
	const [qqEnabled, setQqEnabled] = useState(qqConfig?.enabled ?? false);
	const [qqSidecarUrl, setQqSidecarUrl] = useState(qqConfig?.sidecarBaseUrl ?? "http://127.0.0.1:4318");
	const [qqPersonalOnly, setQqPersonalOnly] = useState(qqConfig?.personalOnly ?? true);
	const [qqAllowedUsers, setQqAllowedUsers] = useState(
		(qqConfig?.allowedUserIds ?? []).join("\n"),
	);
	// QQ channel is not yet implemented; flip to true when ready to expose settings.
	const QQ_CHANNEL_READY = false;

	// WeChat
	const wechatConfig = settings.channels?.wechat;
	const [wechat, setWechat] = useState({
		enabled: wechatConfig?.enabled ?? false,
		allowedUsers: (wechatConfig?.allowedUserIds ?? []).join("\n"),
	});
	const patchWechat = useCallback((patch: Partial<typeof wechat>) => setWechat((s) => ({ ...s, ...patch })), []);

	// Bridge
	const [bridgeToken, setBridgeToken] = useState("");

	function parseUserIds(text: string): string[] {
		return text.split("\n").map((s) => s.trim()).filter(Boolean);
	}

	async function handleSave() {
		setFormError(null);
		setSaveMsg(null);
		setSaving(true);
		try {
			const payload: ChannelsSettingsPayload = {
				channels: {
					feishu: {
						enabled: feishu.enabled,
						personalOnly: feishu.personalOnly,
						allowedUserIds: parseUserIds(feishu.allowedUsers),
					},
					qq: {
						enabled: qqEnabled,
						mode: "bridge",
						personalOnly: qqPersonalOnly,
						allowedUserIds: parseUserIds(qqAllowedUsers),
						sidecarBaseUrl: qqSidecarUrl.trim(),
					},
					wechat: {
						enabled: wechat.enabled,
						mode: "ilink",
						allowedUserIds: parseUserIds(wechat.allowedUsers),
					},
				},
			};
			if (feishu.appId.trim()) {
				payload.feishu = {
					appId: feishu.appId.trim(),
					...(feishu.appSecret.trim() ? { appSecret: feishu.appSecret.trim() } : {}),
				};
			}
			if (bridgeToken.trim()) {
				payload.bridge = { token: bridgeToken.trim() };
			}
			await useSettingsStore.getState().saveChannels(payload);
			setSaveMsg(t("settings.channels.saved"));
			setTimeout(() => setSaveMsg(null), 3000);
		} catch (err) {
			setFormError(err instanceof Error ? err.message : t("common.saveFailed", "保存失败"));
		} finally {
			setSaving(false);
		}
	}

	return (
		<SettingsSection title={t("settings.tabs.channels")} description={t("settings.sections.channels.desc", "飞书、微信等消息渠道接入")}>
			<FeishuChannel settings={settings} state={feishu} onStateChange={patchFeishu} />

			{/* QQ (hidden: channel not yet implemented) */}
			{QQ_CHANNEL_READY && (
				<div className="rounded-lg bg-[var(--inno-surface)] p-4">
					<div className="mb-2 flex items-center justify-between">
						<div>
							<div className="text-xs font-medium text-[var(--inno-text)]">{t("settings.channels.qq.title")}</div>
							<div className="text-xs text-[var(--inno-text-subtle)]">{t("settings.channels.qq.desc")}</div>
						</div>
						<label className={checkCls}>
							<Checkbox checked={qqEnabled} onChange={(e) => setQqEnabled(e.target.checked)} />
							{t("settings.channels.enabled")}
						</label>
					</div>
					{qqEnabled && (
						<div className="grid grid-cols-2 gap-2">
							<div className="col-span-2">
								<SettingsFieldTile label={t("settings.channels.sidecarBaseUrl")}>
									<Input size="sm" variant="bare" className="w-full text-xs" value={qqSidecarUrl} onChange={(e) => setQqSidecarUrl(e.target.value)} />
								</SettingsFieldTile>
							</div>
							<div className="col-span-2">
								<AccessControl
									personalOnly={qqPersonalOnly}
									onPersonalOnlyChange={setQqPersonalOnly}
									userIds={qqAllowedUsers}
									onUserIdsChange={setQqAllowedUsers}
								/>
							</div>
						</div>
					)}
				</div>
			)}

			<WechatChannel state={wechat} onStateChange={patchWechat} />

			{/* Bridge Token (used by QQ sidecar) */}
			{QQ_CHANNEL_READY && qqEnabled && (
				<div className="rounded-lg bg-[var(--inno-surface)] p-4">
					<div className="text-xs font-medium text-[var(--inno-text)] mb-1">{t("settings.channels.bridgeToken")}</div>
					<div className="text-xs text-[var(--inno-text-subtle)] mb-2">{t("settings.channels.bridgeTokenHint")}</div>
					<Input
						size="sm"
						type="password"
						placeholder={settings.bridge?.token ? t("settings.channels.bridgeTokenPlaceholder") ?? "" : ""}
						value={bridgeToken}
						onChange={(e) => setBridgeToken(e.target.value)}
					/>
					{settings.bridge?.token && <div className="mt-1 text-xs text-[var(--inno-text-subtle)]">({settings.bridge.token})</div>}
				</div>
			)}

			<div className="flex flex-wrap items-center gap-3">
				<Button
					variant="primary"
					size="sm"
					shape="pill"
					disabled={saving}
					onClick={() => void handleSave()}
				>
					{saving ? t("settings.channels.saving") : t("settings.channels.save")}
				</Button>
				{saveMsg && <span className="rounded-full bg-[var(--inno-success-bg)] px-3 py-1 text-xs font-medium text-[var(--inno-success)]">{saveMsg}</span>}
				{formError && <span className="rounded-full bg-[var(--inno-danger-bg)] px-3 py-1 text-xs text-[var(--inno-danger)]">{formError}</span>}
			</div>
		</SettingsSection>
	);
}
