import { create } from "zustand";
import { saveHomeShortcuts } from "../api/settings.js";

export type ShortcutKey = `workspace:${string}` | `reminder:${string}` | `skill:${string}` | `chat:${string}` | "reminders";
export interface ShortcutCard {
	key: ShortcutKey;
	size: "standard" | "wide";
}

const storageKey = "inno.homeShortcuts.v1";

function sanitizeCards(data: unknown): ShortcutCard[] {
	if (!Array.isArray(data)) return [];
	const keys = new Set<string>();
	return data.filter((item): item is ShortcutCard => {
		if (typeof item?.key !== "string" || !/^(reminders|(?:workspace|reminder|skill|chat):.+)$/.test(item.key)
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

function writeLocal(cards: ShortcutCard[]): void {
	try {
		window.localStorage.setItem(storageKey, JSON.stringify(cards));
	} catch {
		// The board still works in memory.
	}
}

export interface HomeShortcutsState {
	cards: ShortcutCard[];
	hydrate: (serverCards: unknown) => void;
	add: (key: ShortcutKey) => void;
	update: (cards: ShortcutCard[]) => void;
}

export const useHomeShortcutsStore = create<HomeShortcutsState>()((set, get) => ({
	cards: readCards(),

	/** Sync from backend settings on startup; migrate existing localStorage cards if backend is empty. */
	hydrate(serverCards: unknown) {
		const normalized = sanitizeCards(serverCards);
		if (normalized.length > 0) {
			writeLocal(normalized);
			set({ cards: normalized });
		} else if (get().cards.length > 0) {
			void saveHomeShortcuts(get().cards).catch(() => {});
		}
	},

	add(key: ShortcutKey) {
		const current = get().cards;
		if (!current.some((card) => card.key === key)) {
			get().update([...current, { key, size: key === "reminders" ? "wide" : "standard" }]);
		}
	},

	update(cards: ShortcutCard[]) {
		writeLocal(cards);
		set({ cards });
		void saveHomeShortcuts(cards).catch(() => {});
	},
}));

if (typeof window !== "undefined") {
	window.addEventListener("storage", (event) => {
		if (event.key === storageKey || event.key === null) {
			useHomeShortcutsStore.setState({ cards: readCards() });
		}
	});
}
