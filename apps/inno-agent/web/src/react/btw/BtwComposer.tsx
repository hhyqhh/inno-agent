import type { ComponentProps, KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { ArrowUp, Square } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAppStore } from "../../stores/app-store.js";
import { useBtwStore } from "../../stores/btw-store.js";
import { AiDisclaimer } from "../chat/AiDisclaimer.js";
import { ModelPicker } from "../chat/ModelPicker.js";
import { Button, Tooltip } from "../ui/index.js";
import type { BtwTabState } from "../../types/btw.js";

type ModelPickerProps = ComponentProps<typeof ModelPicker>;

export interface BtwComposerProps {
	isDocked: boolean;
	sessionId: string;
	activeTab: BtwTabState;
	pending: boolean;
	inputRef: RefObject<HTMLTextAreaElement | null>;
	modelOptions: ModelPickerProps["models"];
	localModel: ModelPickerProps["currentModel"];
	activeThinkingLevel: ModelPickerProps["activeThinkingLevel"];
	modelPickerOpen: boolean;
	setModelPickerOpen: (open: boolean) => void;
	onSend: () => void;
	onKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
}

export function BtwComposer({
	isDocked,
	sessionId,
	activeTab,
	pending,
	inputRef,
	modelOptions,
	localModel,
	activeThinkingLevel,
	modelPickerOpen,
	setModelPickerOpen,
	onSend,
	onKeyDown,
}: BtwComposerProps) {
	const { t } = useTranslation();

	return (
		<div className={`shrink-0 ${isDocked ? "px-6 pb-[calc(6px+env(safe-area-inset-bottom,0px))] pt-1" : "px-3 pb-1.5 pt-1.5"}`}>
			{isDocked ? (
				<div className="inno-btw-composer inno-btw-composer--docked mx-auto w-full max-w-[740px] flex flex-col gap-0 rounded-3xl border border-inno-border bg-inno-surface px-2.5 py-2 shadow-[var(--inno-shadow-composer)] transition-[border-color,background-color] duration-[140ms] ease focus-within:border-inno-border-strong">
					<textarea
						ref={inputRef}
						className="inno-btw-composer-input w-full min-h-14 max-h-40 resize-none border-0 bg-transparent p-2 text-sm leading-[1.5] text-inno-text outline-none placeholder:text-inno-text-subtle"
						placeholder={t("btw.placeholder")}
						rows={2}
						value={activeTab.draft}
						onChange={(event) => { if (sessionId) useBtwStore.getState().setDraft(sessionId, activeTab.id, event.target.value); }}
						onKeyDown={onKeyDown}
					/>
					<div className="flex items-center justify-between gap-2 pt-0.5">
						<Button
							variant="ghost"
							size="xs"
							className="shrink-0"
							title={t("btw.investigateHint", "开启后可只读检索全局工作区文件、历史会话与知识库，不会修改任何文件")}
							onClick={() => useBtwStore.getState().setTabInvestigate(sessionId, activeTab.id, !activeTab.investigate)}
						>
							{activeTab.investigate ? t("btw.investigateOn", "全局调查（只读）") : t("btw.investigateOff", "纯快问")}
						</Button>
						<div className="flex items-center gap-1">
							{modelOptions.length > 0 ? (
								<ModelPicker
									models={modelOptions}
									currentModel={localModel}
									activeThinkingLevel={activeThinkingLevel}
									open={modelPickerOpen}
									onOpenChange={setModelPickerOpen}
									onSelect={(model) => {
										// Scoped strictly to this btw tab — never mutates the main conversation model.
										useBtwStore.getState().setTabModelOverride(sessionId, activeTab.id, { provider: model.provider, id: model.id });
									}}
									onThinkingLevelChange={(level) => {
										useBtwStore.getState().setTabThinkingLevelOverride(sessionId, activeTab.id, level);
									}}
									clearOnDefault={false}
									isSavingModel={false}
									isSavingThinkingLevel={false}
									locked={pending}
									onOpenSettings={() => {
										setModelPickerOpen(false);
										useAppStore.getState().openSettings("models");
									}}
								/>
							) : null}
							{pending ? (
								<Tooltip label={t("btw.stop", "停止生成")}>
									<button
										type="button"
										className="inno-composer-stop flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-0 bg-inno-danger text-white shadow-inno-soft transition-colors enabled:hover:bg-inno-danger active:enabled:scale-[0.97]"
										aria-label={t("btw.stop", "停止生成")}
										onClick={() => { if (sessionId && activeTab) useBtwStore.getState().stopGeneration(sessionId, activeTab.id); }}
									>
										<Square size={12} fill="currentColor" strokeWidth={0} aria-hidden="true" />
									</button>
								</Tooltip>
							) : (
								<Tooltip label={t("btw.send")}>
									<button
										type="button"
										className="inno-composer-send flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-0 bg-[var(--inno-send-bg)] text-[var(--inno-send-fg)] shadow-none transition-colors enabled:hover:bg-[var(--inno-send-bg-hover)] enabled:hover:shadow-[0_1px_2px_rgba(15,23,42,0.1)] active:enabled:scale-[0.97] disabled:cursor-not-allowed disabled:bg-inno-surface-muted disabled:text-inno-text-muted disabled:opacity-35 disabled:shadow-none"
										aria-label={t("btw.send")}
										disabled={!activeTab.draft.trim()}
										title={!activeTab.draft.trim() ? t("btw.send") : undefined}
										onClick={onSend}
									>
										<ArrowUp size={16} strokeWidth={2.2} />
									</button>
								</Tooltip>
							)}
						</div>
					</div>
				</div>
			) : (
				<div className="inno-btw-composer inno-btw-composer--floating flex flex-row items-center gap-2 rounded-[14px] border border-[color-mix(in_srgb,var(--inno-border)_80%,transparent)] bg-inno-surface-muted py-1.5 pr-1.5 pl-3 shadow-none transition-[border-color,background-color] duration-[140ms] ease focus-within:bg-inno-surface focus-within:border-inno-border-strong">
					<textarea
						ref={inputRef}
						className="inno-btw-composer-input w-full min-h-[22px] max-h-28 resize-none border-0 bg-transparent p-0 text-inno-caption leading-[1.5] text-inno-text outline-none placeholder:text-inno-text-subtle"
						placeholder={t("btw.placeholder")}
						rows={1}
						value={activeTab.draft}
						onChange={(event) => { if (sessionId) useBtwStore.getState().setDraft(sessionId, activeTab.id, event.target.value); }}
						onKeyDown={onKeyDown}
					/>
					{pending ? (
						<Tooltip label={t("btw.stop", "停止生成")}>
							<button
								type="button"
								className="inno-composer-stop flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-0 bg-inno-danger text-white shadow-inno-soft transition-colors enabled:hover:bg-inno-danger active:enabled:scale-[0.97]"
								aria-label={t("btw.stop", "停止生成")}
								onClick={() => { if (sessionId && activeTab) useBtwStore.getState().stopGeneration(sessionId, activeTab.id); }}
							>
								<Square size={11} fill="currentColor" strokeWidth={0} aria-hidden="true" />
							</button>
						</Tooltip>
					) : (
						<Tooltip label={t("btw.send")}>
							<button
								type="button"
								className="inno-composer-send flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-0 bg-[var(--inno-send-bg)] text-[var(--inno-send-fg)] shadow-none transition-colors enabled:hover:bg-[var(--inno-send-bg-hover)] enabled:hover:shadow-[0_1px_2px_rgba(15,23,42,0.1)] active:enabled:scale-[0.97] disabled:cursor-not-allowed disabled:bg-inno-surface-muted disabled:text-inno-text-muted disabled:opacity-35 disabled:shadow-none"
								aria-label={t("btw.send")}
								disabled={!activeTab.draft.trim()}
								title={!activeTab.draft.trim() ? t("btw.send") : undefined}
								onClick={onSend}
							>
								<ArrowUp size={15} strokeWidth={2.2} />
							</button>
						</Tooltip>
					)}
				</div>
			)}
			<AiDisclaimer className="inno-btw-disclaimer" />
		</div>
	);
}
