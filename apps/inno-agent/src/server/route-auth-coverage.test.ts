import { describe, expect, it, vi } from "vitest";
import { createHttpApp } from "./http-app.js";
import { requireAgent, type HttpApp } from "./hono-helpers.js";
import { HttpError } from "./http-helpers.js";
import { registerRoutes, type RouteContexts } from "./routes/index.js";

/**
 * Exhaustive boundary tests over the REAL production route registration entry
 * (`registerRoutes()`).
 *
 * `http-app.ts` encodes its security and lifecycle invariants through
 * middleware ordering:
 *   Security (Host/Origin) -> API Token -> HEAD Guard -> Bootstrap -> requireAgent -> Handler
 *
 * These tests verify every unique registered route against that invariant
 * without executing real business side effects.
 */

/** Routes intentionally reachable without a token. Keep this list minimal. */
const PUBLIC_ROUTES = new Set([
	"GET /health",
	"GET /healthz",
	"GET /readyz",
	"GET /api/health",
]);

/** Routes allowed to skip Host/Origin validation (liveness probes only). */
const SECURITY_EXEMPT_ROUTES = new Set(["GET /health", "GET /healthz"]);

/** Diagnostics endpoints reachable with a valid token BEFORE bootstrap runs. */
const PRE_BOOTSTRAP_AUTH_ROUTES = new Set([
	"GET /api/diagnostics",
	"GET /api/diagnostics/bundle",
	"POST /api/diagnostics/bundle",
]);

/** Mirrors HEAD_API_PATHS in http-app.ts: the only `/api/*` paths allowed to answer HEAD. */
const HEAD_ALLOWED_PATHS = new Set([
	"/api/workspace/raw",
	"/api/workspace/download-folder",
	"/api/workspace/word-preview",
]);

/**
 * Explicit sample values for constrained Hono path params (`:name{regex}`).
 * Any new constrained param without an explicit sample fails immediately
 * instead of silently falling back to `"x"` and missing the route.
 */
const CONSTRAINED_PARAM_SAMPLES: Record<string, string> = {
	"[a-f0-9]{64}": "a".repeat(64),
};

const BOOTSTRAP_SENTINEL_STATUS = 418;
const AGENT_SENTINEL_STATUS = 419;

interface UniqueRoute {
	method: string;
	path: string;
	key: string;
	requiresAgent: boolean;
}

/** Turn a Hono path pattern into a concrete URL that satisfies param constraints. */
function concretePath(path: string): string {
	return path
		.replace(/:([A-Za-z0-9_]+)\{((?:[^{}]|\{[^{}]*\})*)\}/g, (_match, name: string, constraint: string) => {
			const sample = CONSTRAINED_PARAM_SAMPLES[constraint];
			if (!sample) {
				throw new Error(`Missing concrete sample for constrained route param :${name}{${constraint}} in ${path}`);
			}
			return sample;
		})
		.replace(/:([A-Za-z0-9_]+)/g, "sample-id");
}

function createStubRouteContexts(overrides?: {
	bridgeToken?: string;
	hasDispatcher?: boolean;
}): RouteContexts {
	return {
		fonts: { list: async () => [], read: async () => null },
		presets: {} as never,
		mcp: {} as never,
		settingsUi: {} as never,
		settingsProviders: {} as never,
		settings: {} as never,
		sessions: {} as never,
		workspaces: {} as never,
		practice: {} as never,
		learner: {} as never,
		checkIns: {} as never,
		channels: {
			getBridgeToken: () => overrides?.bridgeToken,
			getDispatcher: () => (overrides?.hasDispatcher ? ({ handle: async () => {} } as never) : null),
		} as never,
		search: {} as never,
		jobs: {} as never,
		plugins: {} as never,
		btw: {} as never,
		promptAssist: {} as never,
		chat: {} as never,
		skills: {} as never,
		wiki: {} as never,
	};
}

function productionShapedApp(options?: {
	apiToken?: string;
	bootstrapSentinel?: boolean;
	agentSentinel?: boolean;
	bridgeToken?: string;
	hasDispatcher?: boolean;
}) {
	const trace: string[] = [];
	const ensureBootstrapped = vi.fn(async () => {
		trace.push("bootstrap");
		if (options?.bootstrapSentinel) {
			throw new HttpError(BOOTSTRAP_SENTINEL_STATUS, "reached-bootstrap");
		}
	});
	const ensureAgentReady = vi.fn(async () => {
		trace.push("requireAgent");
		if (options?.agentSentinel) {
			throw new HttpError(AGENT_SENTINEL_STATUS, "reached-agent");
		}
	});
	const app = createHttpApp({
		loopbackOnly: true,
		apiToken: options?.apiToken ?? "test-token",
		logDir: "",
		webDistDir: "",
		ensureBootstrapped,
		ensureAgentReady,
		getConfig: vi.fn(() => ({ providers: {} }) as never),
		getDiagnostics: vi.fn(() => ({ uptimeMs: 1 }) as never),
		getReadiness: vi.fn(() => ({ ready: true }) as never),
		registerRoutes(router) {
			registerRoutes(router, createStubRouteContexts({
				bridgeToken: options?.bridgeToken,
				hasDispatcher: options?.hasDispatcher,
			}));
		},
	});
	return { app, trace, ensureBootstrapped, ensureAgentReady };
}

function uniqueRegisteredRoutes(app: HttpApp): UniqueRoute[] {
	const byKey = new Map<string, UniqueRoute>();
	for (const route of app.routes) {
		if (route.method === "ALL") continue;
		const key = `${route.method} ${route.path}`;
		const existing = byKey.get(key);
		if (existing) {
			if (route.handler === requireAgent) existing.requiresAgent = true;
		} else {
			byKey.set(key, {
				method: route.method,
				path: route.path,
				key,
				requiresAgent: route.handler === requireAgent,
			});
		}
	}
	return [...byKey.values()];
}

describe("Route-level access boundary (shared production registerRoutes)", () => {
	it("matches every unique registered route with its concrete sample path", () => {
		const { app } = productionShapedApp();
		const routes = uniqueRegisteredRoutes(app);
		expect(routes.length).toBeGreaterThan(0);

		const allRoutesByKey = new Set(routes.map((r) => r.key));
		expect(allRoutesByKey.has("GET /api/settings/fonts/:id{[a-f0-9]{64}}")).toBe(true);

		for (const route of routes) {
			const sample = concretePath(route.path);
			const [matched] = app.router.match(route.method, sample);
			// Every concrete path must match the exact target route (method + path),
			// not merely global `use("*")` middleware that would fall through to 404.
			const hitTarget = matched.some(([[, matchedRoute]]) =>
				matchedRoute.method === route.method && matchedRoute.path === route.path,
			);
			expect(hitTarget, `concretePath("${route.path}") -> "${sample}" failed to match ${route.key}`).toBe(true);
		}

		// Constrained param must reject malformed values (not matched as the font route).
		const [badFontMatched] = app.router.match("GET", "/api/settings/fonts/not-a-sha256");
		expect(
			badFontMatched.some(([[, matchedRoute]]) => matchedRoute.path === "/api/settings/fonts/:id{[a-f0-9]{64}}"),
		).toBe(false);
	});

	it("enforces missing, wrong, and valid API tokens across every route without side effects", async () => {
		const missingRun = productionShapedApp({ bootstrapSentinel: true });
		const routes = uniqueRegisteredRoutes(missingRun.app);

		// 1. Missing token
		for (const route of routes) {
			const res = await missingRun.app.request(concretePath(route.path), { method: route.method });
			if (PUBLIC_ROUTES.has(route.key)) {
				expect(res.status, `missing token: ${route.key}`).toBe(200);
			} else {
				expect(res.status, `missing token: ${route.key}`).toBe(401);
			}
		}
		expect(missingRun.ensureBootstrapped).not.toHaveBeenCalled();
		expect(missingRun.ensureAgentReady).not.toHaveBeenCalled();

		// 2. Wrong token (both Authorization header and query param)
		const wrongRun = productionShapedApp({ bootstrapSentinel: true });
		for (const route of routes) {
			if (PUBLIC_ROUTES.has(route.key)) continue;
			const sample = concretePath(route.path);
			const badHeader = await wrongRun.app.request(sample, {
				method: route.method,
				headers: { authorization: "Bearer wrong-token" },
			});
			expect(badHeader.status, `wrong bearer: ${route.key}`).toBe(401);

			const badQuery = await wrongRun.app.request(`${sample}?token=wrong-token`, { method: route.method });
			expect(badQuery.status, `wrong query token: ${route.key}`).toBe(401);
		}
		expect(wrongRun.ensureBootstrapped).not.toHaveBeenCalled();
		expect(wrongRun.ensureAgentReady).not.toHaveBeenCalled();

		// 3. Valid token: public & diagnostics succeed pre-bootstrap; all business routes reach bootstrap
		const validRun = productionShapedApp({ bootstrapSentinel: true });
		for (const route of routes) {
			const sample = concretePath(route.path);
			const res = await validRun.app.request(sample, {
				method: route.method,
				headers: { authorization: "Bearer test-token" },
			});
			if (PUBLIC_ROUTES.has(route.key) || PRE_BOOTSTRAP_AUTH_ROUTES.has(route.key)) {
				expect(res.status, `valid token pre-bootstrap: ${route.key}`).toBe(200);
			} else if (route.method === "HEAD") {
				// HEAD on whitelisted download endpoints passes HEAD guard and reaches bootstrap.
				expect(HEAD_ALLOWED_PATHS.has(route.path), `unexpected HEAD route: ${route.key}`).toBe(true);
				expect(res.status, `valid token HEAD whitelist: ${route.key}`).toBe(BOOTSTRAP_SENTINEL_STATUS);
			} else {
				expect(res.status, `valid token business route reaches bootstrap: ${route.key}`).toBe(BOOTSTRAP_SENTINEL_STATUS);
			}
		}
		expect(validRun.ensureAgentReady).not.toHaveBeenCalled();
	});

	it("independently enforces Host and Origin security on every non-liveness route", async () => {
		const { app, ensureBootstrapped, ensureAgentReady } = productionShapedApp({ bootstrapSentinel: true });
		const routes = uniqueRegisteredRoutes(app);

		for (const route of routes) {
			const sample = concretePath(route.path);

			// Invalid non-loopback Host header
			const badHost = await app.request(`http://evil.example${sample}`, {
				method: route.method,
				headers: { host: "evil.example", authorization: "Bearer test-token" },
			});
			// Cross-origin request
			const badOrigin = await app.request(sample, {
				method: route.method,
				headers: { origin: "https://evil.example", authorization: "Bearer test-token" },
			});
			// Malformed Host header
			const malformedHost = await app.request(sample, {
				method: route.method,
				headers: { host: "bad host", authorization: "Bearer test-token" },
			});

			if (SECURITY_EXEMPT_ROUTES.has(route.key)) {
				expect(badHost.status, `bad host: ${route.key}`).toBe(200);
				expect(badOrigin.status, `bad origin: ${route.key}`).toBe(200);
				expect(malformedHost.status, `malformed host: ${route.key}`).toBe(200);
			} else {
				expect(badHost.status, `bad host: ${route.key}`).toBe(403);
				expect(badOrigin.status, `bad origin: ${route.key}`).toBe(403);
				expect(malformedHost.status, `malformed host: ${route.key}`).toBe(400);
			}
		}

		expect(ensureBootstrapped).not.toHaveBeenCalled();
		expect(ensureAgentReady).not.toHaveBeenCalled();
	});

	it("enforces HEAD allowlist (positive and negative) without bootstrapping rejected requests", async () => {
		const { app, ensureBootstrapped, ensureAgentReady } = productionShapedApp({ bootstrapSentinel: true });
		const getPaths = new Set(
			uniqueRegisteredRoutes(app)
				.filter((route) => route.method === "GET")
				.map((route) => route.path),
		);

		// Negative: every non-whitelisted GET path (including probes and diagnostics) rejects HEAD with 404 before bootstrap.
		for (const path of getPaths) {
			if (HEAD_ALLOWED_PATHS.has(path)) continue;
			const res = await app.request(concretePath(path), {
				method: "HEAD",
				headers: { authorization: "Bearer test-token" },
			});
			expect(res.status, `HEAD denied: ${path}`).toBe(404);
		}
		expect(ensureBootstrapped).not.toHaveBeenCalled();
		expect(ensureAgentReady).not.toHaveBeenCalled();

		// Positive: whitelisted download paths reject missing token with 401 and reach bootstrap when authenticated.
		for (const path of HEAD_ALLOWED_PATHS) {
			const unauth = await app.request(path, { method: "HEAD" });
			expect(unauth.status, `HEAD whitelist unauth: ${path}`).toBe(401);
		}
		expect(ensureBootstrapped).not.toHaveBeenCalled();

		for (const path of HEAD_ALLOWED_PATHS) {
			const authed = await app.request(path, {
				method: "HEAD",
				headers: { authorization: "Bearer test-token" },
			});
			expect(authed.status, `HEAD whitelist authed: ${path}`).toBe(BOOTSTRAP_SENTINEL_STATUS);
		}
		expect(ensureBootstrapped).toHaveBeenCalledTimes(HEAD_ALLOWED_PATHS.size);
		expect(ensureAgentReady).not.toHaveBeenCalled();
	});

	it("preserves exact guard ordering: Security -> Token -> HEAD -> Bootstrap -> requireAgent -> Handler", async () => {
		// 1. Guard precedence when multiple violations occur simultaneously.
		const precedence = productionShapedApp({ bootstrapSentinel: true });
		// Security (403) runs before Token (401)
		expect((await precedence.app.request("http://evil.example/api/sessions", {
			headers: { host: "evil.example" },
		})).status).toBe(403);
		// Token (401) runs before HEAD guard (404)
		expect((await precedence.app.request("/api/sessions", { method: "HEAD" })).status).toBe(401);
		// Security (403) runs before root-probe HEAD rejection (404)
		expect((await precedence.app.request("/health", {
			method: "HEAD",
			headers: { origin: "https://evil.example" },
		})).status).toBe(403);
		expect(precedence.ensureBootstrapped).not.toHaveBeenCalled();

		// 2. Every requireAgent route runs Bootstrap -> requireAgent before the handler.
		const agentRun = productionShapedApp({
			agentSentinel: true,
			bridgeToken: "bridge-secret",
			hasDispatcher: true,
		});
		const agentRoutes = uniqueRegisteredRoutes(agentRun.app).filter((route) => route.requiresAgent);
		expect(agentRoutes.length).toBeGreaterThan(0);

		for (const route of agentRoutes) {
			agentRun.trace.length = 0;
			const headers: Record<string, string> = { authorization: "Bearer test-token" };
			if (route.key === "POST /api/bridge/messages") {
				// Bad bridge token must fail with 401 BEFORE requireAgent runs.
				const badBridge = await agentRun.app.request(route.path, { method: route.method, headers });
				expect(badBridge.status).toBe(401);
				expect(agentRun.trace).toEqual(["bootstrap"]);

				agentRun.trace.length = 0;
				headers["x-inno-bridge-token"] = "bridge-secret";
			}

			const res = await agentRun.app.request(concretePath(route.path), {
				method: route.method,
				headers,
			});
			expect(res.status, `requireAgent sentinel: ${route.key}`).toBe(AGENT_SENTINEL_STATUS);
			expect(agentRun.trace, `middleware order: ${route.key}`).toEqual(["bootstrap", "requireAgent"]);
		}

		// 3. Non-agent business route runs Bootstrap -> Handler without invoking requireAgent.
		const nonAgentRun = productionShapedApp({ agentSentinel: true });
		const fontsRes = await nonAgentRun.app.request("/api/settings/fonts", {
			headers: { authorization: "Bearer test-token" },
		});
		expect(fontsRes.status).toBe(200);
		expect(await fontsRes.json()).toEqual({ faces: [] });
		expect(nonAgentRun.trace).toEqual(["bootstrap"]);
		expect(nonAgentRun.ensureAgentReady).not.toHaveBeenCalled();
	});
});
