import { createContext, useContext, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { animateView, hasOpenModalDialog, promptConfirm } from "../ui/index.js";

type DraftState = "dirty" | "saving";
type DraftRegistry = Map<symbol, DraftState>;
export const ModelDraftContext = createContext<DraftRegistry | null>(null);

// Only flags live above the editor. Keys, headers and model drafts stay in the owning form.
export function useModelExit() {
	const { t } = useTranslation();
	const pending = useRef(false);
	return (next: () => void, dirty: boolean, saving: boolean) => {
		if (saving || pending.current) return;
		if (!dirty) return next();
		pending.current = true;
		void promptConfirm({
			title: t("settings.modelsUi.discardTitle", "放弃未保存的更改？"),
			message: t("settings.modelsUi.discardHint", "离开后，这次修改不会保存。"),
			confirmLabel: t("settings.modelsUi.discard", "放弃更改"),
			cancelLabel: t("settings.modelsUi.continueEditing", "继续编辑"),
			danger: true,
		}).then((discard) => {
			pending.current = false;
			if (discard) next();
		});
	};
}

export function useModelDraft(dirty: boolean, saving = false) {
	const registry = useContext(ModelDraftContext);
	const exit = useModelExit();
	useLayoutEffect(() => {
		if (!registry || (!dirty && !saving)) return;
		const key = Symbol();
		registry.set(key, saving ? "saving" : "dirty");
		return () => { registry.delete(key); };
	}, [registry, dirty, saving]);
	return (next: () => void) => exit(next, dirty, saving);
}

// A dropdown or confirmation above the editor owns Escape until it has closed.
export function useModelBack(onBack: (() => void) | null, panel?: RefObject<HTMLElement | null>) {
	useEffect(() => {
		if (!onBack) return;
		const handle = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
			if (hasOpenModalDialog(panel?.current?.closest('[data-inno-dialog="true"]'))) return;
			if (document.querySelector('[role="menu"][data-state="open"], [role="listbox"][data-state="open"]')) return;
			e.preventDefault();
			e.stopPropagation();
			onBack();
		};
		window.addEventListener("keydown", handle, true);
		return () => window.removeEventListener("keydown", handle, true);
	}, [onBack, panel]);
}

// Listen while this level owns the scroll pane. Reading scrollTop after replacing a
// long list with a short editor would lose the old offset due to browser clamping.
export function useModelPageScroll(root: RefObject<HTMLElement | null>, page: string | null) {
	const offsets = useRef(new Map<string, number>());
	const level = page === "home" || page === "picker" ? 0 : page === "detail" ? 2 : 1;
	const previous = useRef(level);
	useLayoutEffect(() => {
		const node = root.current;
		const direction = level - previous.current;
		previous.current = level;
		if (!node) return;
		// On entry the outer component owns the transition, then the wizard
		// takes over for its own connection and model detail steps.
		const stop = direction ? animateView(node, "page", direction) : undefined;
		const scroller = node.closest(".inno-centered-scroll");
		if (!page || !scroller) return stop;
		scroller.scrollTop = offsets.current.get(page) ?? 0;
		if (page === "detail") return stop;
		const remember = () => offsets.current.set(page, scroller.scrollTop);
		scroller.addEventListener("scroll", remember);
		return () => {
			scroller.removeEventListener("scroll", remember);
			stop?.();
		};
	}, [root, page, level]);
}
