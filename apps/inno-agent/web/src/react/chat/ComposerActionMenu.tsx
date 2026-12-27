import { useEffect, useRef, type ReactNode } from "react";
import {
	BookOpen,
	Code2,
	Globe,
	GraduationCap,
	Info,
	Mail,
	MessageSquare,
	Palette,
	Paperclip,
	Sparkles,
	Wand2,
	Zap,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { FileName } from "../FileName.js";
import { FileTypeIcon } from "../FileTypeIcon.js";
import { MenuOption, PopoverContent } from "../ui/index.js";
import { kindFromName } from "./smart-input/kinds.js";
import type { ComposerActionEntry, ComposerActionGroup } from "./composer-action-menu-utils.js";

export type ComposerActionMenuMode = "plus" | "context" | "skill";

export interface ComposerActionMenuProps {
	mode: ComposerActionMenuMode;
	entries: ComposerActionEntry[];
	activeIndex: number;
	query?: string;
	/** Preferred vertical placement; welcome screen opens downward, conversation opens upward. */
	side?: "top" | "bottom";
	/** Ref to the `+` trigger button so clicking it toggles cleanly without double-firing. */
	triggerRef?: React.RefObject<HTMLElement | null>;
	onSelect: (entry: ComposerActionEntry) => void;
	onActiveChange: (index: number) => void;
	onClose: () => void;
}

function renderSkillIcon(slug: string): ReactNode {
	const lower = slug.toLowerCase();
	if (lower === "pdf") return <FileTypeIcon kind="pdf" size={16} />;
	if (lower === "docx" || lower === "comment-on-docx" || lower === "doc-coauthoring") return <FileTypeIcon kind="doc" size={16} />;
	if (lower === "xlsx") return <FileTypeIcon kind="xls" size={16} />;
	if (lower === "pptx" || lower.includes("slide")) return <FileTypeIcon kind="ppt" size={16} />;
	if (lower.includes("skill-creator") || lower.includes("prompt")) return <Wand2 size={16} />;
	if (lower.includes("art") || lower.includes("design") || lower.includes("comic") || lower.includes("illustrat") || lower.includes("infographic") || lower.includes("theme")) {
		return <Palette size={16} />;
	}
	if (lower.includes("search") || lower.includes("url") || lower.includes("web") || lower.includes("research")) return <Globe size={16} />;
	if (lower.includes("edu") || lower.includes("lesson") || lower.includes("tutor") || lower.includes("exam") || lower.includes("homework") || lower.includes("k12")) {
		return <GraduationCap size={16} />;
	}
	if (lower.includes("paper") || lower.includes("citation") || lower.includes("scholar")) return <BookOpen size={16} />;
	if (lower.includes("email")) return <Mail size={16} />;
	if (lower.includes("code") || lower.includes("mcp") || lower.includes("api") || lower.includes("understand")) return <Code2 size={16} />;
	if (lower.includes("smart") || lower.includes("ai")) return <Sparkles size={16} />;
	return <Zap size={16} />;
}

function groupLabelKey(group: ComposerActionGroup): string {
	switch (group) {
		case "add": return "chat.actionMenu.groupAdd";
		case "skills": return "chat.actionMenu.groupSkills";
		case "files": return "chat.actionMenu.groupFiles";
		case "sessions": return "chat.actionMenu.groupSessions";
	}
}

/**
 * Full-width composer popover shared by `+` (action menu), `@` (context
 * mentions: files + conversations), and `$` / `¥` / `￥` (skills).
 */
export function ComposerActionMenu({
	mode,
	entries,
	activeIndex,
	query = "",
	side = "top",
	triggerRef,
	onSelect,
	onActiveChange,
	onClose,
}: ComposerActionMenuProps) {
	const { t } = useTranslation();
	const listRef = useRef<HTMLDivElement | null>(null);

	// Keep the keyboard-active row in view inside the menu list only.
	useEffect(() => {
		const list = listRef.current;
		const active = list?.querySelector<HTMLElement>('[data-active="true"]');
		active?.scrollIntoView({ block: "nearest" });
	}, [activeIndex]);

	// In `+` mode the menu can be opened while focus is on the `+` button or
	// textarea; handle arrow/Enter/Tab globally while open (Escape is handled
	// by PopoverContent.onEscapeKeyDown so onClose only fires once).
	useEffect(() => {
		if (mode !== "plus") return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.isComposing || event.keyCode === 229) return;
			if (entries.length === 0) return;
			if (event.key === "ArrowDown") {
				event.preventDefault();
				onActiveChange((activeIndex + 1) % entries.length);
			} else if (event.key === "ArrowUp") {
				event.preventDefault();
				onActiveChange((activeIndex - 1 + entries.length) % entries.length);
			} else if (event.key === "Enter" || event.key === "Tab") {
				event.preventDefault();
				const chosen = entries[Math.min(activeIndex, entries.length - 1)];
				if (chosen) onSelect(chosen);
			}
		};
		document.addEventListener("keydown", onKeyDown, true);
		return () => document.removeEventListener("keydown", onKeyDown, true);
	}, [mode, entries, activeIndex, onActiveChange, onSelect]);

	const ariaLabel = mode === "plus"
		? t("chat.actionMenu.ariaLabel")
		: mode === "context"
			? t("chat.actionMenu.contextAriaLabel")
			: t("chat.actionMenu.skillsAriaLabel");

	const hasSkills = entries.some((entry) => entry.group === "skills");
	const renderedGroups: Array<{ group: ComposerActionGroup; items: Array<{ entry: ComposerActionEntry; index: number }> }> = [];

	entries.forEach((entry, index) => {
		const last = renderedGroups[renderedGroups.length - 1];
		if (last && last.group === entry.group) {
			last.items.push({ entry, index });
		} else {
			renderedGroups.push({ group: entry.group, items: [{ entry, index }] });
		}
	});

	// In `+` mode, keep the Skills section visible with an empty state even when
	// no skills are currently enabled (matches ZCode's action menu contract).
	if (mode === "plus" && !hasSkills) {
		const addIdx = renderedGroups.findIndex((g) => g.group === "add");
		renderedGroups.splice(addIdx + 1, 0, { group: "skills", items: [] });
	}

	const optionClass = (isActive: boolean) =>
		`inno-composer-action-option min-h-9 gap-2.5 rounded-lg px-2.5 py-1.5 text-sm leading-5 ${isActive ? "is-selected" : ""}`;
	const iconClass = "inno-composer-action-icon inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center text-inno-text-muted";
	const titleClass = "inno-composer-action-title max-w-[55%] shrink-0 overflow-hidden text-ellipsis whitespace-nowrap font-medium text-inno-text";
	const descClass = "inno-composer-action-desc min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-xs text-inno-text-subtle";

	const renderRow = (entry: ComposerActionEntry, index: number) => {
		const isActive = index === activeIndex;
		switch (entry.kind) {
			case "attachment":
				return (
					<MenuOption
						key={entry.key}
						role="option"
						aria-selected={isActive}
						data-active={isActive}
						className={optionClass(isActive)}
						onClick={() => onSelect(entry)}
					>
						<span className={iconClass} aria-hidden="true">
							<Paperclip size={16} />
						</span>
						<span className={titleClass}>{t("chat.actionMenu.attachment")}</span>
					</MenuOption>
				);
			case "skill":
				return (
					<MenuOption
						key={entry.key}
						role="option"
						aria-selected={isActive}
						data-active={isActive}
						className={optionClass(isActive)}
						onClick={() => onSelect(entry)}
					>
						<span className={iconClass} aria-hidden="true">
							{renderSkillIcon(entry.skill.name)}
						</span>
						<span className={titleClass}>{entry.skill.displayName}</span>
						{entry.skill.description ? (
							<span className={descClass}>{entry.skill.description}</span>
						) : null}
					</MenuOption>
				);
			case "file":
				return (
					<MenuOption
						key={entry.key}
						role="option"
						aria-selected={isActive}
						data-active={isActive}
						className={optionClass(isActive)}
						onClick={() => onSelect(entry)}
					>
						<span className={iconClass} aria-hidden="true">
							<FileTypeIcon kind={kindFromName(entry.file.name)} size={16} />
						</span>
						<FileName name={entry.file.name} className={titleClass} />
						{entry.file.path !== entry.file.name ? (
							<span className={descClass}>{entry.file.path}</span>
						) : null}
					</MenuOption>
				);
			case "session":
				return (
					<MenuOption
						key={entry.key}
						role="option"
						aria-selected={isActive}
						data-active={isActive}
						className={optionClass(isActive)}
						onClick={() => onSelect(entry)}
					>
						<span className={iconClass} aria-hidden="true">
							<MessageSquare size={16} />
						</span>
						<span className={titleClass}>{entry.session.name}</span>
					</MenuOption>
				);
		}
	};

	const showFooter = mode === "plus" || (mode === "context" && !query);

	return (
		<PopoverContent
			className="inno-composer-action-menu flex w-[var(--radix-popover-trigger-width)] max-w-[var(--radix-popover-content-available-width)] max-h-[min(28rem,var(--radix-popover-content-available-height))] flex-col overflow-hidden p-0"
			side={side}
			sideOffset={8}
			avoidCollisions={false}
			collisionPadding={{ top: 24, right: 8, bottom: 8, left: 8 }}
			onOpenAutoFocus={(event) => event.preventDefault()}
			onCloseAutoFocus={(event) => event.preventDefault()}
			onEscapeKeyDown={(event) => {
				event.preventDefault();
				onClose();
			}}
			onInteractOutside={(event) => {
				if (triggerRef?.current && event.target instanceof Node && triggerRef.current.contains(event.target)) {
					event.preventDefault();
					return;
				}
				onClose();
			}}
			role="listbox"
			aria-label={ariaLabel}
		>
			<div ref={listRef} className="inno-composer-action-list min-h-0 max-h-96 flex-1 overflow-y-auto p-2">
				{renderedGroups.length === 0 ? (
					<div className="inno-composer-action-empty px-2.5 py-2 text-xs text-inno-text-muted">
						{mode === "context"
							? t("chat.actionMenu.contextEmpty", { query })
							: query
								? t("chat.actionMenu.skillsQueryEmpty", { query })
								: t("chat.actionMenu.skillsEmpty")}
					</div>
				) : (
					renderedGroups.map((section) => (
						<div key={section.group} className="inno-composer-action-section [&+.inno-composer-action-section]:mt-1.5">
							<div className="inno-composer-action-heading px-2.5 pt-1.5 pb-1 text-xs font-medium leading-4 text-inno-text-subtle">{t(groupLabelKey(section.group))}</div>
							{section.items.length === 0 ? (
								<div className="inno-composer-action-empty px-2.5 py-2 text-xs text-inno-text-muted">{t("chat.actionMenu.skillsEmpty")}</div>
							) : (
								section.items.map(({ entry, index }) => renderRow(entry, index))
							)}
						</div>
					))
				)}
			</div>
			{showFooter ? (
				<div className="inno-composer-action-footer flex select-none flex-wrap items-center gap-x-4 gap-y-2 border-t border-inno-border px-3.5 py-2.5 text-xs leading-[18px] text-inno-text-muted" aria-hidden="true">
					{mode === "plus" ? (
						<>
							<span className="inno-composer-action-hint-item inline-flex items-center gap-1.5 whitespace-nowrap">
								<kbd className="inno-composer-action-kbd inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-inno-surface-muted px-[5px] font-[inherit] text-xs font-medium leading-none text-inno-text">@</kbd>
								<span>{t("chat.actionMenu.footerContext")}</span>
							</span>
							<span className="inno-composer-action-hint-item inline-flex items-center gap-1.5 whitespace-nowrap">
								<kbd className="inno-composer-action-kbd inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-inno-surface-muted px-[5px] font-[inherit] text-xs font-medium leading-none text-inno-text">/</kbd>
								<span>{t("chat.actionMenu.footerCommand")}</span>
							</span>
							<span className="inno-composer-action-hint-item inline-flex items-center gap-1.5 whitespace-nowrap">
								<kbd className="inno-composer-action-kbd inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-inno-surface-muted px-[5px] font-[inherit] text-xs font-medium leading-none text-inno-text">$</kbd>
								<span>{t("chat.actionMenu.footerSkill")}</span>
							</span>
							<span className="inno-composer-action-hint-item inno-composer-action-hint-note inline-flex items-center gap-1.5 whitespace-nowrap text-inno-text-subtle">
								<Info size={14} />
								<span>{t("chat.actionMenu.footerHint")}</span>
							</span>
						</>
					) : (
						<span className="inno-composer-action-hint-item inno-composer-action-hint-note inline-flex items-center gap-1.5 whitespace-nowrap text-inno-text-subtle">
							<Info size={14} />
							<span>{t("chat.actionMenu.contextFooterHint")}</span>
						</span>
					)}
				</div>
			) : null}
		</PopoverContent>
	);
}
