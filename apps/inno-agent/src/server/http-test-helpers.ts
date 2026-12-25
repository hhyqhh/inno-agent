import { createRouter, type HttpApp } from "./hono-helpers.js";

export function routeTestApp(register: (app: HttpApp) => void) {
	const app = createRouter();
	register(app);
	return app;
}

export async function requestJson<T = unknown>(app: HttpApp, method: string, path: string, body?: unknown, headers?: Record<string, string>) {
	const response = await app.request(path, {
		method, body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers },
	});
	return { status: response.status, body: await response.json() as T };
}
