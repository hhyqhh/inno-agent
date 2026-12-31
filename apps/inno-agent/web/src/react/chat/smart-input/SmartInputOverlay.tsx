import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Check, ListChecks, Plus, RotateCcw, X, Zap } from "lucide-react";
import type { EngineAttachmentItem, SmartInputEngine } from "./engine.js";
import type { SlashCommandItem } from "../../../api/commands.js";
import type { ComposerMcpItem } from "../composer-action-menu-utils.js";
import { SmartMcpPickerPanel } from "./SmartMcpPickerPanel.js";
import type { KwRange } from "./rules.js";
import { computeSmartPanelPlacement, type SmartPanelSide } from "./drag-utils.js";
import { KIND_LABEL_KEYS, kindFromName, kindFromRule, nameMatchesRule } from "./kinds.js";
import type { PendingUpload } from "../composer-utils.js";
import { FileName } from "../../FileName.js";
import { FileTypeIcon } from "../../FileTypeIcon.js";
import {
	Button,
	ContextMenu,
	type ContextMenuItem,
	IconButton,
	MenuOption,
	PopoverSurface,
	Tooltip,
} from "../../ui/index.js";
import { useTitleMarquee } from "../../hooks.js";
import { getFriendlySkillDescription, resolveSkillDisplayLabel } from "../../../i18n/skill-descriptions.js";
import { useSkillsStore } from "../../../stores/skills-store.js";
import { useWorkspaceStore } from "../../../stores/workspace-store.js";
import { getWorkspacePrivateSkillLabel } from "../../../stores/workspace-store-helpers.js";

/**
 * Floating panels for the smart-input composer: status panel (bound files,
 * live upload progress, retry), fill menu (workspace picker + batch
 * multi-select) and the bubble context menu. Portal-rendered and clamped to
 * the viewport; behavior ports the v76 prototype (hover 250ms open, 260ms
 * auto-close, pin-on-interact, >25px real move to unpin).
 */

export interface SmartPanelState {
	kind: "status" | "fill" | "menu" | "agent" | "mcp";
	slotId?: number;
	anchor: { left: number; bottom: number };
	/** Keyword range that opened an Agent/skill picker. */
	agentKeyword?: KwRange;
	/** Keyword range that opened an MCP server picker. */
	mcpKeyword?: KwRange;
	/** Context-menu coordinates (kind === "menu"). */
	x?: number;
	y?: number;
}

interface SmartInputOverlayProps {
	engine: SmartInputEngine | null;
	panel: SmartPanelState | null;
	onClose: () => void;
	onOpenPanel: (panel: SmartPanelState) => void;
	workspaceFiles: Array<{ name: string; path: string }>;
	workspaceFilesLoading: boolean;
	attachments: PendingUpload[];
	takeAttachment: (path: string) => EngineAttachmentItem | undefined;
	onWorkspaceHighlight: (paths: string[] | null) => void;
	/** Increments when bound files change without changing the slot count. */
	refreshKey: number;
	/** Preferred vertical placement (conversation composers prefer above; welcome prefers below). */
	preferredSide?: SmartPanelSide;
	onOpenFilePreview: (path: string) => void;
	agentCommands: SlashCommandItem[]; onSelectAgentCommand: (command: SlashCommandItem) => void; onOpenSkillPanel: (skillName: string) => void;
	mcpServers?: ComposerMcpItem[]; mcpEnabled?: boolean; mcpLoading?: boolean;
	onSelectMcpServer?: (serverName: string) => void; onOpenMcpSettings?: () => void;
}

const AUTO_CLOSE_MS = 260;
const UNPIN_MOVE_PX = 25;
const PANEL_EXIT_MS = 120;
type SkillTitleMarqueeState = ReturnType<typeof useTitleMarquee<HTMLSpanElement>>;

function SkillNameMarquee({ name, titleState }: { name: string; titleState: SkillTitleMarqueeState }) {
	const {
		titleViewportRef,
		titleMeasureRef,
		titleOverflowing,
		marqueeActive,
		marqueeShift,
		titleMarqueeDuration,
	} = titleState;

	return (
		<Tooltip label={name}>
		<span
			ref={titleViewportRef}
			className={`inno-smart-agent-skill-title relative min-w-0 flex-[1_1_52%] overflow-hidden${titleOverflowing ? (marqueeActive ? " inno-sidebar-title-fade--marquee" : " inno-sidebar-title-fade") : ""}`}
		>
			<span
				className={`${marqueeActive ? "inno-sidebar-title-marquee" : "block overflow-hidden whitespace-nowrap"} text-[length:var(--inno-font-size-caption)] leading-[18px] font-medium text-[var(--inno-text)]`}
				style={marqueeActive ? ({
					"--inno-title-shift": `-${marqueeShift}px`,
					"--inno-title-duration": `${titleMarqueeDuration}s`,
				} as CSSProperties) : undefined}
			>
				{name}
				{titleOverflowing ? <span aria-hidden="true" className="inno-sidebar-title-marquee-tail" /> : null}
			</span>
			<span ref={titleMeasureRef} aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 -z-10 w-max whitespace-nowrap text-[length:var(--inno-font-size-caption)] leading-[18px] font-medium">
				{name}
			</span>
		</span>
		</Tooltip>
	);
}

const PANEL_BASE_CLASS =
	"inno-smart-panel fixed z-[60] p-2 transition-[opacity,translate] duration-[var(--inno-dur-fast)] ease-inno-out motion-reduce:transition-none [&.is-closing]:pointer-events-none [&.is-closing]:translate-y-1 [&.is-closing]:opacity-0 [&[data-side=top].is-closing]:-translate-y-1";
const PANEL_HEAD_CLASS = "inno-smart-fill-head mb-[9px] flex items-center justify-between gap-2 px-0.5";
const PANEL_TITLE_CLASS = "inno-smart-panel-title p-0 text-xs font-semibold leading-[22px] text-inno-text";
const PANEL_PLUS_BTN_CLASS =
	"inno-smart-fill-plus h-[22px] w-[22px] min-h-[22px] [html[data-ui-scale=compact]_&]:min-h-[22px] rounded-md border-inno-border bg-inno-surface text-inno-text-muted enabled:hover:border-[color-mix(in_srgb,var(--inno-accent)_45%,transparent)] enabled:hover:bg-inno-accent-soft enabled:hover:text-inno-accent";
const PANEL_PICK_CLASS =
	"inno-smart-panel-row inno-smart-panel-pick box-border flex h-[30px] min-h-[30px] w-full min-w-0 items-center gap-1.5 overflow-hidden rounded-md border border-transparent bg-transparent px-1.5 py-1 text-left text-xs text-inno-text";

function AgentSkillOption({ command, onSelect }: { command: SlashCommandItem; onSelect: (command: SlashCommandItem) => void }) {
	const { i18n } = useTranslation();
	const [hovered, setHovered] = useState(false);
	const skillName = command.name.startsWith("skill:") ? command.name.slice("skill:".length) : command.name;
	const displayCopy = useSkillsStore((s) => s.displayCopies[skillName]);
	const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
	const lang = i18n?.language ?? "zh-CN";
	const displayName = resolveSkillDisplayLabel(skillName, getWorkspacePrivateSkillLabel(activeWorkspaceId, skillName), lang, displayCopy);
	const description = getFriendlySkillDescription(skillName, lang, displayCopy) || command.description || "";
	const titleState = useTitleMarquee<HTMLSpanElement>(displayName, hovered);

	return (
		<MenuOption
			className={PANEL_PICK_CLASS}
			onMouseEnter={() => setHovered(true)}
			onMouseLeave={() => setHovered(false)}
			onClick={() => onSelect(command)}
		>
			<Zap size={14} className="shrink-0 text-[var(--inno-accent)]" aria-hidden="true" />
			<SkillNameMarquee name={displayName} titleState={titleState} />
			{description ? <Tooltip label={description}><span className="inno-smart-agent-description min-w-0 flex-[0_1_48%] overflow-hidden text-ellipsis whitespace-nowrap text-inno-micro text-inno-text-subtle">{description}</span></Tooltip> : null}
		</MenuOption>
	);
}

function rectOf(el: HTMLElement): SmartPanelState["anchor"] {
	const rect = el.getBoundingClientRect();
	return { left: rect.left, bottom: rect.bottom };
}

function chipFor(slotId: number): HTMLElement | null {
	const chips = Array.from(document.querySelectorAll<HTMLElement>(`.inno-smart-chip[data-slot-id="${slotId}"]`));
	return chips.find((chip) => {
		const rect = chip.getBoundingClientRect();
		return rect.width > 0 && rect.height > 0;
	}) ?? null;
}

function agentKeywordFor(keyword: KwRange | undefined): HTMLElement | null {
	if (!keyword) return null;
	return document.querySelector<HTMLElement>(
		`.inno-smart-kw-hit[data-smart-kw-start="${keyword.start}"][data-smart-kw-end="${keyword.end}"]`,
	);
}

function panelAnchor(panel: SmartPanelState): HTMLElement | null {
	if (panel.kind === "agent") return panel.slotId !== undefined ? chipFor(panel.slotId) : agentKeywordFor(panel.agentKeyword);
	if (panel.kind === "mcp") return panel.slotId !== undefined ? chipFor(panel.slotId) : agentKeywordFor(panel.mcpKeyword);
	return panel.slotId !== undefined ? chipFor(panel.slotId) : null;
}

export function SmartInputOverlay({ engine, panel, onClose, onOpenPanel, workspaceFiles, workspaceFilesLoading, attachments, takeAttachment, onWorkspaceHighlight, refreshKey, preferredSide = "bottom", onOpenFilePreview, agentCommands, onSelectAgentCommand, onOpenSkillPanel, mcpServers = [], mcpEnabled = false, mcpLoading = false, onSelectMcpServer, onOpenMcpSettings }: SmartInputOverlayProps) {
	const { t } = useTranslation();
	const panelRef = useRef<HTMLDivElement | null>(null);
	const closeTimer = useRef<number | null>(null);
	const exitTimer = useRef<number | null>(null);
	const pinned = useRef(false);
	const pinPos = useRef({ x: 0, y: 0 });
	const lockedSideRef = useRef<SmartPanelSide | null>(null);
	const menuNextPanel = useRef<SmartPanelState | null>(null);
	const [multiSelect, setMultiSelect] = useState(false);
	const [picked, setPicked] = useState<Map<string, string>>(new Map());
	const [renderedPanel, setRenderedPanel] = useState<SmartPanelState | null>(panel);
	const [isClosing, setIsClosing] = useState(false);

	// Keep the last non-menu panel mounted briefly while playing its exit
	// animation so open/close transitions are symmetric.
	useEffect(() => {
		if (exitTimer.current !== null) {
			window.clearTimeout(exitTimer.current);
			exitTimer.current = null;
		}
		if (panel) {
			setRenderedPanel(panel);
			setIsClosing(false);
			return;
		}
		if (renderedPanel && renderedPanel.kind !== "menu") {
			setIsClosing(true);
			exitTimer.current = window.setTimeout(() => {
				exitTimer.current = null;
				setRenderedPanel(null);
				setIsClosing(false);
			}, PANEL_EXIT_MS);
			return;
		}
		setRenderedPanel(null);
		setIsClosing(false);
	}, [panel]); // eslint-disable-line react-hooks/exhaustive-deps

	useEffect(() => () => {
		if (exitTimer.current !== null) window.clearTimeout(exitTimer.current);
	}, []);

	const activePanel = panel ?? renderedPanel;
	const panelIdentity = activePanel
		? `${activePanel.kind}:${activePanel.slotId ?? ""}:${activePanel.agentKeyword?.start ?? activePanel.mcpKeyword?.start ?? ""}`
		: null;

	// Reset locked placement direction only when switching to a different panel
	// or closing completely — never when toggling multi-select or picking items.
	useEffect(() => {
		lockedSideRef.current = null;
	}, [panelIdentity]);

	useEffect(() => {
		if (activePanel?.kind === "agent" && !useSkillsStore.getState().hasLoaded) {
			void useSkillsStore.getState().load();
		}
	}, [activePanel?.kind]);

	const slot = activePanel && activePanel.kind !== "agent" && activePanel.kind !== "mcp" && activePanel.slotId !== undefined
		? engine?.slots.find((entry) => entry.id === activePanel.slotId) ?? null
		: null;
	const boundFileCount = slot?.files.length ?? 0;

	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;

	const cancelClose = useCallback(() => {
		if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
		closeTimer.current = null;
	}, []);

	const scheduleClose = useCallback(() => {
		cancelClose();
		if (pinned.current) return;
		closeTimer.current = window.setTimeout(() => {
			closeTimer.current = null;
			if (pinned.current) return;
			const el = panelRef.current;
			// Do not loop a 260ms timer while still hovered — onMouseLeave re-arms
			// scheduleClose once the pointer actually exits the panel or chip.
			if (el && (el.matches(":hover") || document.querySelector(".inno-smart-chip:hover"))) {
				return;
			}
			onCloseRef.current();
		}, AUTO_CLOSE_MS);
	}, [cancelClose]);

	const pin = useCallback((event: { clientX: number; clientY: number }) => {
		pinned.current = true;
		pinPos.current = { x: event.clientX, y: event.clientY };
	}, []);

	// Clamp after layout so measurements are real. Re-read the currently visible
	// chip instead of trusting a stale zero-sized anchor from a remounted input.
	// Placement side is locked for the lifetime of an open panel so toggling
	// multi-select or selecting items never makes the popover jump sides.
	const repositionPanel = useCallback(() => {
		if (!activePanel || activePanel.kind === "menu" || !panelRef.current) return;
		cancelClose();
		const el = panelRef.current;
		const anchor = panelAnchor(activePanel);
		const chipRect = anchor?.getBoundingClientRect();
		if (!chipRect) return;
		const placement = computeSmartPanelPlacement(
			chipRect,
			{ width: el.offsetWidth, height: el.offsetHeight },
			{ width: window.innerWidth, height: window.innerHeight },
			{ gap: 6, margin: 8, preferredSide, lockedSide: lockedSideRef.current },
		);
		lockedSideRef.current = placement.side;
		el.dataset.side = placement.side;
		el.style.left = `${placement.left}px`;
		el.style.top = `${placement.top}px`;
	}, [activePanel?.agentKeyword, activePanel?.mcpKeyword, activePanel?.kind, activePanel?.slotId, cancelClose, preferredSide]);

	// The attachment row can wrap to another line without changing the panel
	// state. Observe the actual composer and chip geometry so the portal follows
	// the bubble after that layout shift, not only after a file-count change.
	useLayoutEffect(() => {
		if (!activePanel || activePanel.kind === "menu" || !panelRef.current) return;
		repositionPanel();

		const chip = panelAnchor(activePanel);
		const composer = chip?.closest<HTMLElement>(".inno-composer")
			?? document.querySelector<HTMLElement>(".inno-composer");
		const attachments = composer?.querySelector<HTMLElement>(".inno-composer-attachments");
		const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(repositionPanel);
		const observed = new Set<Element>();
		for (const target of [panelRef.current, chip, composer, attachments]) {
			if (!target || observed.has(target)) continue;
			observed.add(target);
			resizeObserver?.observe(target);
		}
		window.addEventListener("resize", repositionPanel);
		return () => {
			resizeObserver?.disconnect();
			window.removeEventListener("resize", repositionPanel);
		};
	}, [activePanel, boundFileCount, engine, multiSelect, refreshKey, repositionPanel]);

	// Reset transient state when the panel closes.
	useEffect(() => {
		if (panel) return;
		pinned.current = false;
		setMultiSelect(false);
		setPicked(new Map());
		onWorkspaceHighlight(null);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [panel]);

	// Outside click / capture scroll / ESC close.
	useEffect(() => {
		if (!panel || panel.kind === "menu") return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as Node;
			if (target.isConnected === false) return;
			if (panelRef.current?.contains(target)) return;
			if ((target as HTMLElement).closest?.(".inno-smart-chip, .inno-smart-kw-hit")) return;
			onCloseRef.current();
		};
		const onScroll = (event: Event) => {
			// Scrolling the file list is an in-panel interaction. Only scrolling
			// the surrounding page should dismiss the floating panel.
			if (panelRef.current?.contains(event.target as Node)) return;
			onCloseRef.current();
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				onCloseRef.current();
				return;
			}
			if ((event.key === "ArrowDown" || event.key === "ArrowUp") && panelRef.current) {
				const options = Array.from(panelRef.current.querySelectorAll<HTMLElement>(".inno-smart-panel-pick:not(:disabled)"));
				if (options.length === 0) return;
				event.preventDefault();
				const currentIndex = options.findIndex((option) => option === document.activeElement);
				const delta = event.key === "ArrowDown" ? 1 : -1;
				const nextIndex = currentIndex === -1
					? (delta > 0 ? 0 : options.length - 1)
					: (currentIndex + delta + options.length) % options.length;
				options[nextIndex]?.focus();
			}
		};
		const onMouseMove = (event: MouseEvent) => {
			if (!pinned.current || !panelRef.current) return;
			if (Math.hypot(event.clientX - pinPos.current.x, event.clientY - pinPos.current.y) < UNPIN_MOVE_PX) return;
			const target = event.target as Node;
			if (panelRef.current.contains(target) || (target as HTMLElement).closest?.(".inno-smart-chip")) return;
			pinned.current = false;
			scheduleClose();
		};
		document.addEventListener("pointerdown", onPointerDown);
		document.addEventListener("scroll", onScroll, true);
		window.addEventListener("keydown", onKey);
		document.addEventListener("mousemove", onMouseMove);
		return () => {
			document.removeEventListener("pointerdown", onPointerDown);
			document.removeEventListener("scroll", onScroll, true);
			window.removeEventListener("keydown", onKey);
			document.removeEventListener("mousemove", onMouseMove);
		};
	}, [panel, scheduleClose]);

	useEffect(() => () => {
		if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
	}, []);

	if (!activePanel || !engine) return null;

	const closingClass = isClosing ? " is-closing" : "";

	const renderAgentPicker = () => {
		const skills = agentCommands.filter((command) => command.source === "skill");
		return (
			<PopoverSurface
				ref={panelRef}
				className={`${PANEL_BASE_CLASS} inno-smart-panel--agent box-border w-[min(440px,calc(100vw-32px))]${closingClass}`}
				onMouseEnter={cancelClose}
				onMouseLeave={scheduleClose}
			>
				<div className={PANEL_HEAD_CLASS}>
					<div className={PANEL_TITLE_CLASS}>
						{t(activePanel.slotId !== undefined ? "chat.smartInput.switchSkillTitle" : "chat.smartInput.chooseSkillTitle", activePanel.slotId !== undefined ? "切换技能" : "选择技能")}
					</div>
				</div>
				{skills.length === 0 ? (
					<div className="inno-smart-panel-empty px-2.5 py-2 text-xs text-inno-text-subtle">{t("chat.smartInput.chooseSkillEmpty", "暂无已加载的技能")}</div>
				) : (
					<div className="inno-smart-panel-list inno-smart-agent-list inno-stable-scroll grid max-h-[212px] gap-0.5 overflow-y-auto overscroll-contain">
						{skills.map((command) => (
							<AgentSkillOption
								key={command.name}
								command={command}
								onSelect={(selected) => {
									onSelectAgentCommand(selected);
									onClose();
								}}
							/>
						))}
					</div>
				)}
			</PopoverSurface>
		);
	};

	if (activePanel.kind === "agent") return createPortal(renderAgentPicker(), document.body);
	if (activePanel.kind === "mcp") {
		return createPortal(
			<SmartMcpPickerPanel panelRef={panelRef} className={`${PANEL_BASE_CLASS} inno-smart-panel--mcp box-border w-[min(360px,calc(100vw-32px))]${closingClass}`} headClassName={PANEL_HEAD_CLASS} titleClassName={PANEL_TITLE_CLASS} iconBtnClassName={PANEL_PLUS_BTN_CLASS} pickClassName={PANEL_PICK_CLASS} isSwitch={activePanel.slotId !== undefined} mcpServers={mcpServers} mcpEnabled={mcpEnabled} mcpLoading={mcpLoading} onMouseEnter={cancelClose} onMouseLeave={scheduleClose} onSelectServer={onSelectMcpServer} onOpenSettings={onOpenMcpSettings} onClose={onClose} />,
			document.body,
		);
	}
	if (!slot) return null;

	const primaryKind = kindFromRule(slot.rule);
	const kindLabel = t(KIND_LABEL_KEYS[primaryKind]);
	const pickFileTitle = primaryKind === "file"
		? t("chat.smartInput.pickGenericFileTitle", "选择「{{kind}}」文件（工作区）", { kind: kindLabel })
		: t("chat.smartInput.pickFileTitle", "选择{{kind}}文件（工作区）", { kind: kindLabel });
	const ruleAccepts = (name: string) => nameMatchesRule(name, slot.rule);
	const acceptedTypeLabel = (() => {
		const normalizeExtension = (value: string): string => {
			const normalized = value.trim().toLowerCase();
			if (!normalized) return "";
			return normalized.startsWith(".") ? normalized : `.${normalized}`;
		};
		const excluded = new Set((slot.rule.excludeExtensions ?? []).map(normalizeExtension).filter(Boolean));
		if (slot.rule.allExtensions) {
			const excludedLabel = Array.from(excluded).join("、");
			return excludedLabel
				? `${t("chat.smartInput.allFileTypes", "所有文件类型")}（${t("chat.smartInput.excludedFileTypes", "排除 {{types}}", { types: excludedLabel })}）`
				: t("chat.smartInput.allFileTypes", "所有文件类型");
		}
		const extensions = Array.from(new Set((slot.rule.extensions ?? []).map(normalizeExtension).filter(Boolean)))
			.filter((extension) => !excluded.has(extension));
		return extensions.length > 0
			? extensions.join("、")
			: t("chat.smartInput.noAcceptedFileTypes", "无");
	})();
	const statusColumnCount = Math.min(2, Math.max(1, slot.files.length));

	const panelFor = (kind: "status" | "fill"): SmartPanelState | null => {
		const chip = chipFor(slot.id);
		return chip ? { kind, slotId: slot.id, anchor: rectOf(chip) } : null;
	};
	const openStatus = () => {
		const next = panelFor("status");
		if (next) onOpenPanel(next);
	};
	const openFill = () => {
		const next = panelFor("fill");
		if (next) onOpenPanel(next);
	};
	const switchPanel = (kind: "status" | "fill") => {
		menuNextPanel.current = panelFor(kind);
	};

	const sourceLabel = (file: SmartInputEngine["slots"][number]["files"][number]) => {
		if (file.source === "workspace") return t("chat.smartInput.sourceWorkspace", "工作区");
		if (file.state === "failed") return t("chat.smartInput.uploadFailed", "失败");
		return t("chat.smartInput.sourceUpload", "本地");
	};

	const boundPaths = new Set(slot.files.map((file) => file.path));
	const attachedCandidates = attachments
		.filter((item) => ruleAccepts(item.fileName) && !boundPaths.has(item.path))
		.map((item) => ({ name: item.fileName, path: item.path, source: "attach" as const }));
	const attachedPaths = new Set(attachedCandidates.map((file) => file.path));
	const fillCandidates = [
		...workspaceFiles
			.filter((file) => ruleAccepts(file.name) && !boundPaths.has(file.path) && !attachedPaths.has(file.path))
			.map((file) => ({ name: file.name, path: file.path, source: "workspace" as const })),
		...attachedCandidates,
	];

	const bindCandidate = (candidate: { name: string; path: string; source: string }) => {
		if (candidate.source === "attach") {
			const item = takeAttachment(candidate.path);
			if (item) engine.bindFileToSlot(slot, item);
		} else {
			engine.bindWorkspaceFile(slot, candidate.path);
		}
	};

	const renderProgress = (file: SlotFile) => {
		if (file.state !== "failed") return null;
		return (
			<IconButton
				variant="danger"
				size="compact"
				title={t("chat.smartInput.retryUpload", "重试上传")}
				aria-label={t("chat.smartInput.retryUpload", "重试上传")}
				className="inno-smart-retry-btn h-5 rounded text-inno-danger"
				onClick={(event) => { pin(event); engine.retryUpload(file.uid); }}
			>
				<RotateCcw size={12} />
			</IconButton>
		);
	};

	const renderStatusPanel = () => (
		<PopoverSurface
			ref={panelRef}
			className={`${PANEL_BASE_CLASS} inno-smart-panel--status box-border ${statusColumnCount === 1 ? "is-single-column w-[min(280px,calc(100vw-16px))]" : "w-[min(360px,calc(100vw-16px))]"}${closingClass}`}
			onMouseEnter={cancelClose}
			onMouseLeave={scheduleClose}
		>
			<div className={PANEL_HEAD_CLASS}>
				<div className={PANEL_TITLE_CLASS}>
					{t("chat.smartInput.boundFilesTitle", "「{{word}}」绑定的文件（{{count}}）", { word: slot.word, count: slot.files.length })}
				</div>
				{fillCandidates.length > 0 && !workspaceFilesLoading ? (
					<IconButton
						variant="secondary"
						size="compact"
						className={PANEL_PLUS_BTN_CLASS}
						title={t("chat.smartInput.addBinding", "继续添加文件")}
						aria-label={t("chat.smartInput.addBinding", "继续添加文件")}
						onClick={(event) => {
							pin(event);
							openFill();
						}}
					>
						<Plus size={12} />
					</IconButton>
				) : null}
			</div>
			<div
				className="inno-smart-panel-list inno-stable-scroll grid max-h-[180px] gap-0.5 overflow-y-auto overscroll-contain"
				onMouseEnter={() => onWorkspaceHighlight(slot.files.map((file) => file.path))}
				onMouseLeave={() => onWorkspaceHighlight(null)}
				style={{ gridTemplateColumns: `repeat(${statusColumnCount}, minmax(0, 1fr))` }}
			>
				{slot.files.map((file) => (
						<div
							key={file.uid}
							className={`inno-smart-panel-row flex min-w-0 items-center gap-1.5 rounded-md bg-inno-surface-muted px-1.5 py-1 text-xs text-inno-text hover:bg-[color-mix(in_srgb,var(--inno-accent-soft)_60%,var(--inno-surface-muted))] ${file.state === "workspace" ? "cursor-pointer" : ""}`}
							onMouseEnter={() => onWorkspaceHighlight([file.path])}
							onClick={(event) => {
								if (file.state !== "workspace" || (event.target as HTMLElement).closest("button")) return;
								event.preventDefault();
								onOpenFilePreview(file.path);
							}}
						>
							<FileTypeIcon kind={kindFromName(file.name)} size={14} />
						<FileName name={file.name} className="inno-smart-panel-name min-w-0 flex-1 overflow-hidden whitespace-nowrap text-ellipsis" title={file.path} />
						<span className="inno-smart-src-tag shrink-0 rounded bg-[color-mix(in_srgb,var(--inno-text-subtle)_12%,transparent)] px-1 text-inno-micro text-inno-text-muted">{sourceLabel(file)}</span>
						{renderProgress(file)}
						<IconButton
							variant="danger"
							size="compact"
							className="inno-smart-panel-remove h-5 rounded text-inno-text-subtle"
							title={t("chat.smartInput.removeBinding", "移除绑定")}
							aria-label={t("chat.smartInput.removeBinding", "移除绑定")}
							onClick={(event) => {
								pin(event);
								const wasLast = slot.files.length <= 1;
								engine.removeBinding(slot, file.uid);
								if (wasLast) {
									onClose();
									openFill();
								}
							}}
						>
							<X size={12} />
						</IconButton>
					</div>
				))}
			</div>
			<div className="inno-smart-panel-caption mt-1.5 px-1 text-inno-micro leading-[1.45] text-inno-text-subtle [overflow-wrap:anywhere]">{t("chat.smartInput.kindLabel", "类型")}: {acceptedTypeLabel}</div>
		</PopoverSurface>
	);

	const fillSingleColumn = fillCandidates.length <= 3;

	const renderFillMenu = () => (
		<PopoverSurface
			ref={panelRef}
			className={`${PANEL_BASE_CLASS} inno-smart-panel--fill box-border ${fillCandidates.length === 0 ? "is-empty w-[min(320px,calc(100vw-32px))]" : fillSingleColumn ? "is-single-column w-[min(320px,calc(100vw-32px))]" : "w-[min(440px,calc(100vw-32px))]"}${closingClass}`}
			onMouseEnter={cancelClose}
			onMouseLeave={scheduleClose}
		>
			<div className={PANEL_HEAD_CLASS}>
				<div className="flex min-w-0 items-center gap-1.5">
					{slot.files.length > 0 ? (
						<IconButton
							variant="secondary"
							size="compact"
							className={PANEL_PLUS_BTN_CLASS}
							title={t("chat.smartInput.backToBound", "返回绑定列表")}
							aria-label={t("chat.smartInput.backToBound", "返回绑定列表")}
							onClick={(event) => {
								pin(event);
								openStatus();
							}}
						>
							<ArrowLeft size={14} aria-hidden="true" />
						</IconButton>
					) : null}
					<div className={PANEL_TITLE_CLASS}>
						{pickFileTitle}
					</div>
				</div>
				{fillCandidates.length > 0 ? (
					multiSelect ? (
						<div className="inno-smart-fill-actions inline-flex flex-none items-center gap-1">
							<Button
								type="button"
								variant="secondary"
								size="compact"
								className="inno-smart-fill-btn h-[22px] min-h-[22px] gap-[3px] rounded-md px-2 text-inno-micro text-inno-text enabled:hover:border-[color-mix(in_srgb,var(--inno-accent)_40%,transparent)]"
								onClick={() => {
									setMultiSelect(false);
									setPicked(new Map());
								}}
							>
								{t("common.cancel", "取消")}
							</Button>
							<Button
								type="button"
								variant="primary"
								size="compact"
								className="inno-smart-fill-btn is-primary h-[22px] min-h-[22px] min-w-[34px] gap-[3px] rounded-md px-2 text-inno-micro"
								disabled={picked.size === 0}
								onClick={() => {
									for (const [path, source] of picked) {
										bindCandidate({ name: path.split("/").pop() ?? path, path, source });
									}
									// Transition to the bound-files status panel instead of calling
									// `onClose()` unconditionally after `openStatus()`, which used
									// to dismiss the status panel immediately.
									const next = picked.size > 0 ? panelFor("status") : null;
									setMultiSelect(false);
									setPicked(new Map());
									if (next) onOpenPanel(next);
									else onClose();
								}}
							>
								<Check size={12} aria-hidden="true" />
								{picked.size}
							</Button>
						</div>
					) : (
						<IconButton
							variant="secondary"
							size="compact"
							className={PANEL_PLUS_BTN_CLASS}
							title={t("chat.smartInput.batchAdd", "批量添加")}
							aria-label={t("chat.smartInput.batchAdd", "批量添加")}
							onClick={() => {
								setMultiSelect(true);
								setPicked(new Map());
							}}
						>
							<ListChecks size={14} aria-hidden="true" />
						</IconButton>
					)
				) : null}
			</div>
			{workspaceFilesLoading ? (
				<div className="inno-smart-panel-empty is-loading px-2.5 py-2 text-xs text-inno-text-muted">{t("chat.smartInput.workspaceLoading", "正在加载工作区文件…")}</div>
			) : fillCandidates.length === 0 ? (
				<div className="inno-smart-panel-empty px-2.5 py-2 text-xs text-inno-text-subtle">{t("chat.smartInput.workspaceNoMatch", "工作区暂无匹配该规则的文件")}</div>
			) : (
				<div
					className={`inno-smart-panel-list inno-smart-panel-grid inno-stable-scroll grid max-h-[212px] gap-0.5 overflow-y-auto overscroll-contain ${fillSingleColumn ? "is-single-column grid-cols-1" : "grid-cols-2 max-[480px]:grid-cols-1"} ${multiSelect ? "is-multi" : ""}`}
					onMouseEnter={() => onWorkspaceHighlight(fillCandidates.filter((c) => c.source === "workspace").map((c) => c.path))}
					onMouseLeave={() => onWorkspaceHighlight(null)}
				>
					{fillCandidates.map((candidate) => {
						const active = picked.has(candidate.path);
						return (
							<MenuOption
								key={`${candidate.source}:${candidate.path}`}
								className={`${PANEL_PICK_CLASS} ${active ? "is-on border-[color-mix(in_srgb,var(--inno-accent)_45%,transparent)] bg-inno-accent-soft [&:hover:not(:disabled):not([data-disabled='']):not([data-disabled='true']):not([aria-disabled='true'])]:bg-inno-accent-soft" : ""}`}
								title={candidate.path}
								aria-pressed={active}
								onMouseEnter={() => onWorkspaceHighlight(candidate.source === "workspace" ? [candidate.path] : null)}
								onClick={(event) => {
									if (multiSelect) {
										pin(event);
										setPicked((current) => {
											const next = new Map(current);
											if (next.has(candidate.path)) next.delete(candidate.path);
											else next.set(candidate.path, candidate.source);
											return next;
										});
										return;
									}
									bindCandidate(candidate);
									onClose();
								}}
							>
								<FileTypeIcon kind={kindFromName(candidate.name)} size={14} />
								<FileName name={candidate.name} className="inno-smart-panel-name min-w-0 flex-1 overflow-hidden whitespace-nowrap text-ellipsis" />
								{candidate.source === "attach" ? <span className="inno-smart-src-tag shrink-0 rounded bg-[color-mix(in_srgb,var(--inno-text-subtle)_12%,transparent)] px-1 text-inno-micro text-inno-text-muted">{t("chat.smartInput.sourceAttach", "附件")}</span> : null}
								{multiSelect && active ? <Check size={12} className="shrink-0 text-[var(--inno-accent)]" /> : null}
							</MenuOption>
						);
					})}
				</div>
			)}
		</PopoverSurface>
	);

	const renderMenu = () => {
		const items: ContextMenuItem[] = [];
		if (slot.bubbleType === "mcp") {
			items.push({ label: t("chat.smartInput.switchMcpTitle", "切换 MCP 服务"), onSelect: () => { const chip = chipFor(slot.id); if (chip) menuNextPanel.current = { kind: "mcp", slotId: slot.id, anchor: rectOf(chip) }; } });
			if (onOpenMcpSettings) items.push({ label: t("chat.actionMenu.mcpManage", "管理 MCP 服务"), onSelect: onOpenMcpSettings });
			items.push({ label: t("chat.smartInput.deleteMcpBubble", "删除 MCP 气泡"), danger: true, onSelect: () => engine.removeSlot(slot) });
			return <ContextMenu x={activePanel.x ?? 0} y={activePanel.y ?? 0} items={items} onClose={() => { const next = menuNextPanel.current; menuNextPanel.current = null; if (next) onOpenPanel(next); else onClose(); }} />;
		}
		if (slot.bubbleType === "session") {
			items.push({
				label: t("chat.smartInput.deleteSessionBubble", "删除对话气泡"),
				danger: true,
				onSelect: () => engine.removeSlot(slot),
			});
			return (
				<ContextMenu
					x={activePanel.x ?? 0}
					y={activePanel.y ?? 0}
					items={items}
					onClose={onClose}
				/>
			);
		}
		if (slot.bubbleType === "agent") {
			const commandName = (slot.agentCommand ?? slot.word).replace(/^\/+/, "");
			if (commandName.startsWith("skill:") && commandName.slice("skill:".length)) {
				items.push({
					label: t("chat.smartInput.openSkillDescription", "打开技能说明"),
					onSelect: () => onOpenSkillPanel(commandName.slice("skill:".length)),
				});
			}
			items.push({
				label: t("chat.smartInput.deleteAgentBubble", "删除命令气泡"),
				danger: true,
				onSelect: () => engine.removeSlot(slot),
			});
			return (
				<ContextMenu
					x={activePanel.x ?? 0}
					y={activePanel.y ?? 0}
					items={items}
					onClose={onClose}
				/>
			);
		}
		if (slot.files.length > 0) {
			items.push({ label: t("chat.smartInput.viewStatus", "查看上传状态"), onSelect: () => switchPanel("status") });
			items.push({ label: t("chat.smartInput.unbindAll", "移除全部绑定（{{count}} 个文件回到附件）", { count: slot.files.length }), onSelect: () => engine.unbindAll(slot) });
		} else {
			items.push({ label: t("chat.smartInput.chooseFile", "选择文件…"), onSelect: () => switchPanel("fill") });
		}
		items.push({ label: t("chat.smartInput.ignoreBubble", "忽略气泡（还原为文字）"), onSelect: () => engine.removeSlot(slot), danger: true });

		return (
			<ContextMenu
				x={activePanel.x ?? 0}
				y={activePanel.y ?? 0}
				items={items}
				onClose={() => {
					const next = menuNextPanel.current;
					menuNextPanel.current = null;
					if (next) onOpenPanel(next);
					else onClose();
				}}
			/>
		);
	};

	const node = activePanel.kind === "status" ? renderStatusPanel() : activePanel.kind === "fill" ? renderFillMenu() : renderMenu();
	return createPortal(node, document.body);
}

type SlotFile = SmartInputEngine["slots"][number]["files"][number];
