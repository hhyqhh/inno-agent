import { createRouter, type HttpApp } from "./hono-helpers.js";

export interface RouteTestAppOptions {
	ensureAgentReady?: () => Promise<void>;
}

export function routeTestApp(register: (app: HttpApp) => void, options?: RouteTestAppOptions) {
	const app = createRouter();
	const ensureAgentReady = options?.ensureAgentReady ?? (async () => {});
	app.use("*", async (c, next) => {
		c.set("ensureAgentReady", ensureAgentReady);
		await next();
	});
	register(app);
	return app;
}

export async function requestJson<T = unknown>(app: HttpApp, method: string, path: string, body?: unknown, headers?: Record<string, string>) {
	const response = await app.request(path, {
		method, body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers },
	});
	return { status: response.status, body: await response.json() as T };
}
