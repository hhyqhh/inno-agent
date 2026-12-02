import { EventEmitter } from "./event-emitter.js";
import { saveHomeShortcuts } from "../api/settings.js";

export type ShortcutKey = `workspace:${string}` | `reminder:${string}` | "reminders";
export interface ShortcutCard {
	key: ShortcutKey;
	size: "standard" | "wide";
}

const storageKey = "inno.homeShortcuts.v1";

function sanitizeCards(data: unknown): ShortcutCard[] {
	if (!Array.isArray(data)) return [];
	const keys = new Set<string>();
	return data.filter((item): item is ShortcutCard => {
		if (typeof item?.key !== "string" || !/^(reminders|(?:workspace|reminder):.+)$/.test(item.key)
			|| (item.size !== "standard" && item.size !== "wide") || keys.has(item.key)) return false;
		keys.add(item.key);
		return true;
	});
}

function readCards(): ShortcutCard[] {
	try {
		return sanitizeCards(JSON.parse(window.localStorage.getItem(storageKey) ?? "[]"));
	} catch {
		return [];
	}
}

class HomeShortcutsStore extends EventEmitter<{ change: void }> {
	cards = readCards();

	constructor() {
		super();
		if (typeof window !== "undefined") window.addEventListener("storage", (event) => {
			if (event.key === storageKey || event.key === null) {
				this.cards = readCards();
				this.emit("change", undefined);
			}
		});
	}

	private writeLocal(cards: ShortcutCard[]) {
		try { window.localStorage.setItem(storageKey, JSON.stringify(cards)); } catch { /* The board still works in memory. */ }
	}

	/** Sync from backend settings on startup; migrate existing localStorage cards if backend is empty. */
	hydrate(serverCards: unknown) {
		const normalized = sanitizeCards(serverCards);
		if (normalized.length > 0) {
			this.cards = normalized;
			this.writeLocal(normalized);
			this.emit("change", undefined);
		} else if (this.cards.length > 0) {
			void saveHomeShortcuts(this.cards).catch(() => {});
		}
	}

	add(key: ShortcutKey) {
		if (!this.cards.some((card) => card.key === key)) {
			this.update([...this.cards, { key, size: key === "reminders" ? "wide" : "standard" }]);
		}
	}

	update(cards: ShortcutCard[]) {
		this.cards = cards;
		this.writeLocal(cards);
		this.emit("change", undefined);
		void saveHomeShortcuts(cards).catch(() => {});
	}
}

export const homeShortcutsStore = new HomeShortcutsStore();
