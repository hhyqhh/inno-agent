import { apiFetch } from "./client.js";
import type {
	LibreOfficeInstallProgress,
	OfficeEngineInspection,
	PluginDescriptor,
	PluginId,
	PluginsOverviewResponse,
	UpdatePluginPayload,
} from "../types/plugins.js";

export async function getPluginsOverview(): Promise<PluginsOverviewResponse> {
	return apiFetch<PluginsOverviewResponse>("/api/plugins");
}

export async function updatePlugin(
	id: PluginId,
	payload: UpdatePluginPayload,
): Promise<{ plugin?: PluginDescriptor; overview: PluginsOverviewResponse }> {
	return apiFetch<{ plugin?: PluginDescriptor; overview: PluginsOverviewResponse }>(
		`/api/plugins/${encodeURIComponent(id)}`,
		{
			method: "PUT",
			body: JSON.stringify(payload),
		},
	);
}

export async function checkOfficeEngine(path?: string): Promise<{ inspection: OfficeEngineInspection }> {
	return apiFetch<{ inspection: OfficeEngineInspection }>("/api/plugins/office-engine/check", {
		method: "POST",
		body: JSON.stringify(path ? { path } : {}),
	});
}

export async function startOfficeEngineInstall(): Promise<{ progress: LibreOfficeInstallProgress }> {
	return apiFetch<{ progress: LibreOfficeInstallProgress }>("/api/plugins/office-engine/install", {
		method: "POST",
		body: JSON.stringify({}),
	});
}

export async function cancelOfficeEngineInstall(): Promise<{ cancelled: boolean; progress: LibreOfficeInstallProgress }> {
	return apiFetch<{ cancelled: boolean; progress: LibreOfficeInstallProgress }>("/api/plugins/office-engine/install/cancel", {
		method: "POST",
		body: JSON.stringify({}),
	});
}

export async function uninstallManagedOfficeEngine(): Promise<{ overview: PluginsOverviewResponse }> {
	return apiFetch<{ overview: PluginsOverviewResponse }>("/api/plugins/office-engine/managed", {
		method: "DELETE",
	});
}

export function subscribeOfficeEngineInstall(handlers: {
	onProgress: (progress: LibreOfficeInstallProgress) => void;
	onComplete: (payload: { progress: LibreOfficeInstallProgress; overview?: PluginsOverviewResponse }) => void;
	onError?: () => void;
}): () => void {
	if (typeof EventSource === "undefined") return () => {};
	const es = new EventSource("/api/plugins/office-engine/install/stream");
	es.addEventListener("progress", (event) => {
		try {
			handlers.onProgress(JSON.parse((event as MessageEvent<string>).data) as LibreOfficeInstallProgress);
		} catch {
			// Ignore malformed progress frames.
		}
	});
	es.addEventListener("complete", (event) => {
		try {
			handlers.onComplete(
				JSON.parse((event as MessageEvent<string>).data) as {
					progress: LibreOfficeInstallProgress;
					overview?: PluginsOverviewResponse;
				},
			);
		} finally {
			es.close();
		}
	});
	es.onerror = () => {
		es.close();
		handlers.onError?.();
	};
	return () => {
		es.close();
	};
}
