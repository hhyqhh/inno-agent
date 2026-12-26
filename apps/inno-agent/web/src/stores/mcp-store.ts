import { create } from "zustand";
import { deleteMcpServer, getMcpOverview, setMcpServerDisabled, upsertMcpServer } from "../api/mcp.js";
import type { McpOverview, McpServerEntry } from "../types/mcp.js";

export interface McpState {
	overview: McpOverview | null;
	isLoading: boolean;
	isSaving: boolean;
	error: string | null;
	load: () => Promise<void>;
	upsertServer: (name: string, entry: McpServerEntry) => Promise<void>;
	setDisabled: (name: string, disabled: boolean) => Promise<void>;
	deleteServer: (name: string) => Promise<void>;
}

export const useMcpStore = create<McpState>()((set) => {
	const run = async (action: () => Promise<McpOverview>): Promise<void> => {
		set({ isSaving: true, error: null });
		try {
			const overview = await action();
			set({ overview });
		} catch (err) {
			set({ error: err instanceof Error ? err.message : "MCP operation failed" });
			throw err;
		} finally {
			set({ isSaving: false });
		}
	};

	return {
		overview: null,
		isLoading: false,
		isSaving: false,
		error: null,

		async load(): Promise<void> {
			set({ isLoading: true, error: null });
			try {
				const overview = await getMcpOverview();
				set({ overview });
			} catch (err) {
				set({ error: err instanceof Error ? err.message : "Failed to load MCP overview" });
			} finally {
				set({ isLoading: false });
			}
		},

		async upsertServer(name: string, entry: McpServerEntry): Promise<void> {
			await run(() => upsertMcpServer(name, entry));
		},

		async setDisabled(name: string, disabled: boolean): Promise<void> {
			await run(() => setMcpServerDisabled(name, disabled));
		},

		async deleteServer(name: string): Promise<void> {
			await run(() => deleteMcpServer(name));
		},
	};
});
