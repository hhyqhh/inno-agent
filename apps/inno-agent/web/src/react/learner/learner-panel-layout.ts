export const learnerMainPanelIds = ["knowledge", "goals", "misconceptions"] as const;
export const learnerSidePanelIds = ["summary", "preferences"] as const;

export type LearnerMainPanelId = (typeof learnerMainPanelIds)[number];
export type LearnerSidePanelId = (typeof learnerSidePanelIds)[number];
export type LearnerPanelId = LearnerMainPanelId | LearnerSidePanelId;

const mainOrderStorageKey = "inno.learnerMainOrder.v2";
const sideOrderStorageKey = "inno.learnerSideOrder.v2";

function readOrder<T extends string>(key: string, defaults: readonly T[]): T[] {
	try {
		const saved: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
		if (Array.isArray(saved)) {
			const known = saved.filter((id): id is T => defaults.some((item) => item === id));
			return [...new Set([...known, ...defaults])];
		}
	} catch {
		// Layout preferences can be unavailable or invalid.
	}
	return [...defaults];
}

function saveOrder<T extends string>(key: string, order: readonly T[]) {
	try {
		window.localStorage.setItem(key, JSON.stringify(order));
	} catch {
		// Keep the current layout usable when storage is unavailable.
	}
}

export function readLearnerMainOrder(): LearnerMainPanelId[] {
	return readOrder(mainOrderStorageKey, learnerMainPanelIds);
}

export function saveLearnerMainOrder(order: LearnerMainPanelId[]) {
	saveOrder(mainOrderStorageKey, order);
}

export function readLearnerSideOrder(): LearnerSidePanelId[] {
	return readOrder(sideOrderStorageKey, learnerSidePanelIds);
}

export function saveLearnerSideOrder(order: LearnerSidePanelId[]) {
	saveOrder(sideOrderStorageKey, order);
}
