import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { motion } from "motion/react";
import type { PendingPermission, PermissionDecisionKind } from "../types/chat.js";
import { useChatStore } from "../stores/chat-store.js";
import { AssetIcon, Button, hasOpenModalDialog, IconButton } from "./ui/index.js";
import { useUITransition } from "./ui/motion.js";

export type PermissionVisualKind = "terminal" | "computer" | "read" | "skill" | "overwrite" | "danger";

const HIGH_RISK_COMMAND_RE = /\b(rm\s+-[^\n]*r[^\n]*f|rm\s+-[^\n]*f[^\n]*r|git\s+reset\s+--hard|git\s+push\s+[^\n]*--force|mkfs\.|dd\s+if=|drop\s+table|truncate\s+table|chmod\s+-R\s+777)\b/i;
const DELETE_TOOL_RE = /(^|[_-])(delete|remove|unlink|rm)($|[_-])/i;
const WRITE_TOOL_RE = /(^|[_-])(write|edit|overwrite|replace|patch|save)($|[_-])/i;
const READ_TOOL_RE = /(^|[_-])(read|view|inspect|cat)($|[_-])/i;
const COMPUTER_USE_TOOLS = new Set(["act_ui", "launch_browser", "navigate_browser", "evaluate_browser"]);

const baseUrl = import.meta.env.BASE_URL ?? "/";
const iconPrefix = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
const PERMISSION_ICON_DIR = `${iconPrefix}permission-icons`;

/** Bundled multi-tone shield SVG paths under `public/permission-icons/` (DESIGN.md local exception). */
export const PERMISSION_ICONS: Record<PermissionVisualKind, string> = {
	read: `${PERMISSION_ICON_DIR}/read.svg`,
	terminal: `${PERMISSION_ICON_DIR}/terminal.svg`,
	computer: `${PERMISSION_ICON_DIR}/computer.svg`,
	skill: `${PERMISSION_ICON_DIR}/skill.svg`,
	overwrite: `${PERMISSION_ICON_DIR}/overwrite.svg`,
	danger: `${PERMISSION_ICON_DIR}/danger.svg`,
};

export function classifyPermission(pending: PendingPermission): PermissionVisualKind {
	const commandOrValue = pending.command ?? pending.value ?? "";
	const surface = (pending.surface ?? "").trim().toLowerCase();
	const tool = (pending.toolName ?? "").trim().toLowerCase();
	const source = (pending.source ?? "").trim().toLowerCase();

	if ((commandOrValue && HIGH_RISK_COMMAND_RE.test(commandOrValue)) || DELETE_TOOL_RE.test(tool) || DELETE_TOOL_RE.test(surface)) {
		return "danger";
	}
	if (COMPUTER_USE_TOOLS.has(tool) || COMPUTER_USE_TOOLS.has(surface)) {
		return "computer";
	}
	if (surface === "path_write" || WRITE_TOOL_RE.test(tool) || WRITE_TOOL_RE.test(surface)) {
		return "overwrite";
	}
	if (source === "skill_input" || source === "skill_read" || surface === "skill" || tool === "skill") {
		return "skill";
	}
	if (Boolean(pending.command) || surface === "bash" || tool === "bash") {
		return "terminal";
	}
	if (Boolean(pending.path) || surface === "path" || READ_TOOL_RE.test(tool)) {
		return "read";
	}
	return "skill";
}

function splitHighlightedValue(
	value: string,
	kind: PermissionVisualKind,
	hasCommand: boolean,
	hasPath: boolean,
): { prefix: string; rest: string } | null {
	if (!value || value.includes("\n")) return null;
	if (hasCommand || kind === "terminal" || (kind === "danger" && !hasPath)) {
		const match = /^(\S+)(\s+[\s\S]*)$/.exec(value);
		if (match) return { prefix: match[1]!, rest: match[2]! };
		return null;
	}
	if (hasPath || kind === "read" || kind === "overwrite" || value.includes("/") || value.includes("\\")) {
		const lastSep = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
		if (lastSep >= 0 && lastSep < value.length - 1) {
			return { prefix: value.slice(0, lastSep + 1), rest: value.slice(lastSep + 1) };
		}
	}
	return null;
}

function shouldIgnoreShortcutTarget(target: EventTarget | null, key: string): boolean {
	if (!(target instanceof HTMLElement)) return false;
	if (target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], dialog')) {
		return true;
	}
	// Never hijack Enter when the user has focused an interactive button or link.
	if (key === "Enter" && target.closest("button, a[href]")) {
		return true;
	}
	return false;
}

function LineGlyph({ kind }: { kind: PermissionVisualKind }) {
	const common = {
		width: 15,
		height: 15,
		viewBox: "0 0 24 24",
		fill: "none",
		stroke: "currentColor",
		strokeWidth: 1.75,
		strokeLinecap: "round" as const,
		strokeLinejoin: "round" as const,
		"aria-hidden": true as const,
		className: "mt-0.5 shrink-0 text-[var(--inno-perm-ink)]",
	};
	if (kind === "terminal") {
		return <svg {...common}><path d="m4 5 7 7-7 7m9 0h7" /></svg>;
	}
	if (kind === "computer") {
		return <svg {...common}><path d="M5 3l12 7-5 1.8-2 5L5 3Zm7.5 9.5L17 17" /></svg>;
	}
	if (kind === "skill") {
		return <svg {...common}><path d="M12 2Q13 11 22 12Q13 13 12 22Q11 13 2 12Q11 11 12 2Z" /></svg>;
	}
	if (kind === "overwrite") {
		return <svg {...common}><path d="M14 5l5 5M4 16l-1 5 5-1L21 7l-4-4Z" /></svg>;
	}
	if (kind === "danger") {
		return <svg {...common}><path d="M12 9v4m0 4h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /></svg>;
	}
	return <svg {...common}><path d="M5 2h9l5 5v14H5ZM13 2v6h6M8 12h8M8 16h5" /></svg>;
}

function ShieldFallbackGlyph({ kind }: { kind: PermissionVisualKind }) {
	return (
		<span className="grid h-10 w-10 shrink-0 place-items-center inno-corner-md bg-[var(--inno-perm-badge-bg)] text-[var(--inno-perm-ink)] ring-1 ring-[var(--inno-perm-border)]">
			<LineGlyph kind={kind} />
		</span>
	);
}

function EnterGlyph() {
	return (
		<svg
			width="13"
			height="13"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeLinecap="round"
			strokeLinejoin="round"
			strokeWidth="1.6"
			aria-hidden="true"
			className="shrink-0 opacity-85 @max-[27rem]:hidden"
		>
			<path d="M13 3v5q0 1-1 1H3m3-3L3 9l3 3" />
		</svg>
	);
}

function CopyGlyph({ copied }: { copied: boolean }) {
	if (copied) {
		return (
			<svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
				<path d="m4.5 10.5 3.5 3.5 7.5-8" />
			</svg>
		);
	}
	return (
		<svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
			<rect x="6.5" y="6.5" width="10.5" height="10.5" rx="2.3" />
			<path d="M13.5 4.5Q13.5 2 11 2H4.5Q2 2 2 4.5V11q0 2.5 2.5 2.5" />
		</svg>
	);
}

/** Approval card for a parked pi-permission-system `ask`. Rendered as a trailing
 *  card inside `AgentTraceTimeline`; once decided, `permission_resolved` settles
 *  the corresponding trace row inside the timeline. */
export function PermissionDialog({ pending }: { pending: PendingPermission }) {
	const { t } = useTranslation();
	const transition = useUITransition("modal");
	const [submitting, setSubmitting] = useState<PermissionDecisionKind | null>(null);
	const [confirmingDanger, setConfirmingDanger] = useState(false);
	const [copied, setCopied] = useState(false);

	const mountedRef = useRef(true);
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const confirmBackRef = useRef<HTMLButtonElement | null>(null);
	const continueDangerRef = useRef<HTMLButtonElement | null>(null);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
		};
	}, []);

	// Reset transient local states whenever a new approval request arrives.
	useEffect(() => {
		setSubmitting(null);
		setConfirmingDanger(false);
		setCopied(false);
		if (copyTimerRef.current) {
			clearTimeout(copyTimerRef.current);
			copyTimerRef.current = null;
		}
	}, [pending.requestId]);

	// Keep the card from shrinking between decisions so the viewport does not
	// shift mid-interaction (same watermark mechanism as QuestionDialog).
	const heightWatermarkRef = useRef(0);
	const cardObserverRef = useRef<ResizeObserver | null>(null);
	const cardRef = useCallback((el: HTMLDivElement | null) => {
		cardObserverRef.current?.disconnect();
		cardObserverRef.current = null;
		if (!el) return;
		heightWatermarkRef.current = 0;
		el.style.minHeight = "";
		const observer = new ResizeObserver(() => {
			const height = el.offsetHeight;
			if (height > heightWatermarkRef.current) heightWatermarkRef.current = height;
			const minHeight = `${heightWatermarkRef.current}px`;
			if (el.style.minHeight !== minHeight) el.style.minHeight = minHeight;
		});
		observer.observe(el);
		cardObserverRef.current = observer;
	}, []);

	const kind = useMemo(() => classifyPermission(pending), [pending]);
	const isDanger = kind === "danger";

	const decide = useCallback(
		(decision: PermissionDecisionKind) => {
			if (submitting) return;
			setSubmitting(decision);
			void Promise.resolve(useChatStore.getState().submitPermissionResponse(pending.requestId, decision)).finally(() => {
				if (mountedRef.current) setSubmitting(null);
			});
		},
		[pending.requestId, submitting],
	);

	const exitDangerConfirm = useCallback(() => {
		setConfirmingDanger(false);
		queueMicrotask(() => continueDangerRef.current?.focus({ preventScroll: true }));
	}, []);

	useEffect(() => {
		if (confirmingDanger) {
			confirmBackRef.current?.focus({ preventScroll: true });
		}
	}, [confirmingDanger]);

	// Quick keyboard decisions: Esc always denies (or exits high-risk confirmation);
	// Enter allows once on non-high-risk cards only.
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (submitting !== null) return;
			if (event.defaultPrevented || event.repeat || event.isComposing) return;
			if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
			if (event.key !== "Escape" && event.key !== "Enter") return;
			if (hasOpenModalDialog()) return;
			if (shouldIgnoreShortcutTarget(event.target, event.key)) return;

			if (event.key === "Escape") {
				event.preventDefault();
				if (confirmingDanger) {
					exitDangerConfirm();
				} else {
					decide("deny");
				}
			} else if (event.key === "Enter" && !isDanger && !confirmingDanger) {
				event.preventDefault();
				decide("allow_once");
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [confirmingDanger, decide, exitDangerConfirm, isDanger, submitting]);

	const displayValue = pending.command ?? pending.path ?? pending.value ?? pending.toolName ?? "";
	const highlighted = useMemo(
		() => splitHighlightedValue(displayValue, kind, Boolean(pending.command), Boolean(pending.path)),
		[displayValue, kind, pending.command, pending.path],
	);

	const titleByKind: Record<PermissionVisualKind, string> = {
		terminal: t("permission.titleTerminal", "允许执行这条命令吗？"),
		computer: t("permission.titleComputer", "允许操作桌面或浏览器吗？"),
		read: t("permission.titleRead", "允许读取这个文件吗？"),
		skill: t("permission.titleSkill", "允许调用这项技能吗？"),
		overwrite: t("permission.titleOverwrite", "允许修改或覆盖这个文件吗？"),
		danger: t("permission.titleDanger", "允许执行这项高危操作吗？"),
	};

	const rawToolName = pending.command
		? "Bash"
		: (pending.toolName ?? pending.surface ?? pending.source);
	const toolLabelByKind: Record<PermissionVisualKind, string> = {
		terminal: rawToolName || t("permission.toolTerminal", "终端命令"),
		computer: rawToolName || t("permission.toolComputer", "桌面操控"),
		read: t("permission.toolRead", "文件读取"),
		skill: rawToolName || t("permission.toolSkill", "技能调用"),
		overwrite: t("permission.toolOverwrite", "文件写入"),
		danger: rawToolName || t("permission.toolDanger", "高危操作"),
	};

	const riskBadge = isDanger
		? t("permission.riskBadgeDanger", "可能无法恢复")
		: kind === "overwrite"
			? t("permission.riskBadgeOverwrite", "写入覆盖")
			: null;

	const descriptionText = isDanger
		? t("permission.hintDanger", "该操作具有破坏性且可能无法恢复，请先仔细核对完整命令或目标路径。")
		: kind === "overwrite"
			? t("permission.hintOverwrite", "新内容可能会覆盖现有文件，请先核对路径。")
			: kind === "computer"
				? t("permission.hintComputer", "将直接模拟点击、输入或执行页面操作，请先确认目标内容。")
				: pending.preview && pending.preview.trim() !== displayValue.trim()
					? pending.preview.trim()
					: null;

	const copyLabel = pending.command || kind === "terminal"
		? t("permission.copyCommand", "复制命令")
		: pending.path || kind === "read" || kind === "overwrite"
			? t("permission.copyPath", "复制路径")
			: t("permission.copyContent", "复制内容");

	const handleCopy = useCallback(async () => {
		if (!displayValue) return;
		try {
			await navigator.clipboard?.writeText(displayValue);
			setCopied(true);
			if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
			copyTimerRef.current = setTimeout(() => {
				if (mountedRef.current) setCopied(false);
			}, 1450);
		} catch {
			// Clipboard API unavailable in restricted contexts; ignore silently.
		}
	}, [displayValue]);

	return (
		<motion.div
			className="flex justify-start"
			initial={{ opacity: 0, y: 8 }}
			animate={{ opacity: 1, y: 0 }}
			transition={transition}
		>
			<article
				ref={cardRef}
				data-perm-kind={kind}
				data-risk={isDanger ? "true" : "false"}
				aria-label={t("permission.title", "权限请求")}
				className="inno-permission-card @container relative isolate w-full max-w-[36.5rem] overflow-hidden inno-corner-card border border-[var(--inno-perm-border)] bg-inno-surface shadow-inno-card"
			>
				<div
					aria-hidden="true"
					className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-24"
					style={{ background: "var(--inno-perm-glow)" }}
				/>

				<div className="px-5 pt-4 pb-4 @max-[27rem]:px-3.5 @max-[27rem]:pt-3.5 @max-[27rem]:pb-3">
					<div className="flex flex-wrap items-start gap-3 @max-[27rem]:gap-2.5">
						<div className="flex h-11 w-10 shrink-0 items-center justify-center">
							<AssetIcon
								src={PERMISSION_ICONS[kind]}
								size={40}
								fallback={<ShieldFallbackGlyph kind={kind} />}
							/>
						</div>
						<div className="min-w-0 flex-1">
							<h3 className="text-base font-semibold leading-snug text-inno-text @max-[27rem]:text-sm">
								{titleByKind[kind]}
							</h3>
							<div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-inno-text-muted">
								<span className="truncate">{toolLabelByKind[kind]}</span>
								{pending.forwardedFrom ? (
									<span className="rounded-full bg-inno-surface-muted px-2 py-0.5 text-inno-micro text-inno-text-muted">
										{t("permission.fromSubagent", { name: pending.forwardedFrom })}
									</span>
								) : null}
							</div>
						</div>
						{riskBadge ? (
							<span className="shrink-0 rounded-md bg-[var(--inno-perm-badge-bg)] px-2 py-1 text-inno-micro font-medium leading-none text-[var(--inno-perm-ink)]">
								{riskBadge}
							</span>
						) : null}
					</div>

					{displayValue ? (
						<div className="mt-4 flex items-start gap-2.5 inno-corner-md bg-[var(--inno-perm-soft-bg)] py-2.5 pr-2 pl-3.5 @max-[27rem]:mt-3 @max-[27rem]:gap-2 @max-[27rem]:pl-2.5">
							<LineGlyph kind={kind} />
							<pre className="inno-stable-scroll max-h-40 min-w-0 flex-1 overflow-auto whitespace-pre-wrap break-all font-mono text-xs leading-relaxed text-inno-text">
								{highlighted ? (
									<>
										<strong className="font-semibold text-[var(--inno-perm-ink)]">{highlighted.prefix}</strong>
										{highlighted.rest}
									</>
								) : (
									displayValue
								)}
							</pre>
							<IconButton
								variant="ghost"
								size="xs"
								shape="pill"
								aria-label={copied ? t("permission.copied", "已复制") : copyLabel}
								title={copied ? t("permission.copied", "已复制") : copyLabel}
								className="shrink-0 text-inno-text-subtle enabled:hover:bg-inno-surface enabled:hover:text-[var(--inno-perm-ink)]"
								onClick={() => void handleCopy()}
							>
								<CopyGlyph copied={copied} />
							</IconButton>
						</div>
					) : null}

					{descriptionText ? (
						<p
							className={`mt-2.5 text-xs leading-relaxed ${
								isDanger || kind === "overwrite" ? "text-[var(--inno-perm-ink)]" : "text-inno-text-muted"
							}`}
						>
							{descriptionText}
						</p>
					) : null}
				</div>

				{!confirmingDanger ? (
					<div className="flex flex-wrap items-center gap-2 border-t border-inno-border/80 px-5 py-3 @max-[27rem]:px-3.5 @max-[27rem]:py-2.5">
						<Button
							variant="ghost"
							size="sm"
							shape="pill"
							aria-keyshortcuts="Escape"
							disabled={submitting !== null}
							className={`mr-auto -ml-2 px-2.5 ${
								isDanger
									? "text-inno-text enabled:hover:bg-inno-danger-bg enabled:hover:text-inno-danger"
									: "text-inno-text-muted enabled:hover:bg-inno-danger-bg enabled:hover:text-inno-danger"
							}`}
							onClick={() => decide("deny")}
						>
							{t("permission.deny", "拒绝")}
						</Button>

						{!isDanger ? (
							<Button
								variant="secondary"
								size="sm"
								shape="pill"
								disabled={submitting !== null}
								title={t("permission.allowSessionTooltip", "仅在当前会话内自动允许相同操作")}
								onClick={() => decide("allow_session")}
							>
								{t("permission.allowSession", "本会话允许")}
							</Button>
						) : null}

						{isDanger ? (
							<Button
								ref={continueDangerRef}
								variant="danger"
								size="sm"
								shape="pill"
								disabled={submitting !== null}
								className="bg-[var(--inno-perm-danger-soft-bg)] text-[var(--inno-perm-ink)] shadow-none enabled:hover:bg-[var(--inno-perm-danger-soft-hover)] enabled:hover:text-[var(--inno-perm-ink)]"
								onClick={() => setConfirmingDanger(true)}
							>
								{t("permission.continueDanger", "继续执行")}
							</Button>
						) : (
							<Button
								variant="primary"
								size="sm"
								shape="pill"
								aria-keyshortcuts="Enter"
								disabled={submitting !== null}
								className="border-transparent bg-[var(--inno-perm-btn-bg)] text-white shadow-[0_3px_9px_-3px_var(--inno-perm-btn-shadow)] enabled:hover:bg-[var(--inno-perm-btn-hover)] enabled:hover:text-white"
								onClick={() => decide("allow_once")}
							>
								<span>{t("permission.allowOnce", "允许一次")}</span>
								<EnterGlyph />
							</Button>
						)}
					</div>
				) : (
					<div className="flex flex-wrap items-center gap-2 border-t border-inno-border/80 px-5 py-3 @max-[27rem]:px-3.5 @max-[27rem]:py-2.5">
						<div className="min-w-0 flex-1 basis-52">
							<div className="text-inno-caption font-semibold text-inno-text">
								{t("permission.confirmDangerTitle", "确认执行这项高危操作？")}
							</div>
							<p className="mt-0.5 text-xs text-[var(--inno-perm-ink)]">
								{t("permission.confirmDangerDetail", "本次授权仅对当前请求生效，不会记住到整个会话。")}
							</p>
						</div>
						<div className="flex items-center gap-2">
							<Button
								ref={confirmBackRef}
								variant="secondary"
								size="sm"
								shape="pill"
								disabled={submitting !== null}
								onClick={exitDangerConfirm}
							>
								{t("permission.confirmBack", "返回")}
							</Button>
							<Button
								variant="danger"
								size="sm"
								shape="pill"
								disabled={submitting !== null}
								className="border-transparent bg-[var(--inno-perm-btn-bg)] text-white shadow-[0_3px_9px_-3px_var(--inno-perm-btn-shadow)] enabled:hover:bg-[var(--inno-perm-btn-hover)] enabled:hover:text-white"
								onClick={() => decide("allow_once")}
							>
								{t("permission.confirmProceed", "确认执行")}
							</Button>
						</div>
					</div>
				)}
			</article>
		</motion.div>
	);
}
