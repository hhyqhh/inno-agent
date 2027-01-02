import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRouter, requireAgent, type HttpApp, type HttpMiddleware } from "./hono-helpers.js";
import { registerRoutes, type RouteContexts } from "./routes/index.js";

const routesDir = join(import.meta.dirname, "routes");

/** Sub-modules composed internally by parent route modules rather than `routes/index.ts`. */
const SUB_ROUTE_OWNERS: Record<string, string> = {
	"workspace-files.ts": "workspaces.ts",
	"workspace-preview.ts": "workspaces.ts",
	"workspace-private-skills.ts": "workspace-files.ts",
};

/** Business expectation: exact set of routes that require the Agent runtime. */
const EXPECTED_AGENT_ROUTES = [
	"GET /api/commands",
	"GET /api/subagents/:sessionId/runs/:runId",
	"POST /api/bridge/messages",
	"POST /api/btw/ask",
	"POST /api/btw/ask/stream",
	"POST /api/btw/bring-back",
	"POST /api/chat",
	"POST /api/chat/stream",
	"POST /api/jobs/:id/run",
	"POST /api/jobs/:id/run/stream",
	"POST /api/learner/profile/goals/suggest-criteria",
	"POST /api/learner/profile/summary/generate",
	"POST /api/prompt-assist/optimize",
	"POST /api/prompt-assist/predict",
	"POST /api/sessions",
	"POST /api/sessions/:id/activate",
	"POST /api/sessions/:id/branch-before-message",
	"POST /api/sessions/:id/generate-topic",
	"POST /api/subagents/:sessionId/runs/:runId/steer",
	"POST /api/subagents/:sessionId/runs/:runId/stop",
	"POST /api/workspaces/draft",
].sort();

interface RecordedRegistration {
	method: string;
	path: string;
	handlers: unknown[];
}

function createThrowingGetter(label: string) {
	return {
		get() {
			throw new Error(`Lazy dependency "${label}" must not be accessed during route registration`);
		},
		enumerable: true,
		configurable: true,
	};
}

/**
 * Builds stub `RouteContexts` where every bootstrap-initialized store throws if
 * touched during `registerRoutes()`, catching accidental top-level destructuring.
 */
function createLazyContractContexts(): RouteContexts {
	const lazyStore = <T extends object>(base: T, lazyKeys: string[]): T => {
		const target = { ...base };
		for (const key of lazyKeys) {
			Object.defineProperty(target, key, createThrowingGetter(key));
		}
		return target;
	};

	return {
		fonts: { list: async () => [], read: async () => null },
		presets: {} as never,
		mcp: {} as never,
		settingsUi: {} as never,
		settingsProviders: {} as never,
		settings: {} as never,
		sessions: lazyStore({}, ["workspaceRegistry"]) as never,
		workspaces: lazyStore({}, ["workspaceRegistry"]) as never,
		practice: lazyStore({}, ["workspaceRegistry", "terminalManager", "runRecordStore"]) as never,
		learner: {} as never,
		checkIns: lazyStore({}, ["checkInStore", "jobStore"]) as never,
		channels: lazyStore({}, ["channelRegistry"]) as never,
		search: lazyStore({}, ["workspaceRegistry"]) as never,
		jobs: lazyStore({}, ["jobStore", "channelRegistry", "checkInStore"]) as never,
		plugins: {} as never,
		btw: lazyStore({}, ["workspaceRegistry"]) as never,
		promptAssist: {} as never,
		chat: lazyStore({}, ["workspaceRegistry"]) as never,
		skills: {} as never,
		subagents: {} as never,
		wiki: {} as never,
	};
}

/**
 * Wraps an `HttpApp` to record every individual route registration call along
 * with its middleware/handler chain, avoiding ambiguity from Hono flattening
 * multi-handler routes into multiple `app.routes` entries.
 */
function instrumentRouter(app: HttpApp) {
	const registrations: RecordedRegistration[] = [];
	const middlewareCalls: string[] = [];
	const HTTP_METHODS = ["get", "post", "put", "patch", "delete"] as const;

	const proxy = new Proxy(app, {
		get(target, prop, receiver) {
			if (typeof prop === "string" && (HTTP_METHODS as readonly string[]).includes(prop)) {
				return (path: string, ...handlers: unknown[]) => {
					registrations.push({ method: prop.toUpperCase(), path, handlers });
					return (target[prop as (typeof HTTP_METHODS)[number]] as (...args: unknown[]) => unknown)(path, ...handlers);
				};
			}
			if (prop === "on") {
				return (methods: string | string[], paths: string | string[], ...handlers: unknown[]) => {
					const methodList = Array.isArray(methods) ? methods : [methods];
					const pathList = Array.isArray(paths) ? paths : [paths];
					for (const method of methodList) {
						for (const path of pathList) {
							registrations.push({ method: method.toUpperCase(), path, handlers });
						}
					}
					return (target.on as (...args: unknown[]) => unknown)(methods, paths, ...handlers);
				};
			}
			if (prop === "use") {
				return (...args: unknown[]) => {
					middlewareCalls.push(typeof args[0] === "string" ? args[0] : "*");
					return (target.use as (...args: unknown[]) => unknown)(...args);
				};
			}
			const value = Reflect.get(target, prop, receiver);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});

	return { proxy, registrations, middlewareCalls };
}

describe("Route registration invariants", () => {
	const routeFiles = readdirSync(routesDir)
		.filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && file !== "index.ts")
		.sort();

	it("registers every business route module once through server/routes/index.ts", () => {
		const indexSource = readFileSync(join(routesDir, "index.ts"), "utf8");
		const serverSource = readFileSync(join(import.meta.dirname, "../server-app.ts"), "utf8");

		// server-app.ts delegates all domain route registration to the single entry point.
		expect(serverSource).toContain('import { registerRoutes } from "./server/routes/index.js";');
		expect(serverSource.split("registerRoutes(app,").length - 1).toBe(1);

		for (const file of routeFiles) {
			const source = readFileSync(join(routesDir, file), "utf8");
			const registerFn = source.match(/export function (register\w+Routes)\(/)?.[1];
			expect(registerFn, `missing register*Routes export in ${file}`).toBeDefined();

			const ownerFile = SUB_ROUTE_OWNERS[file];
			const ownerSource = ownerFile ? readFileSync(join(routesDir, ownerFile), "utf8") : indexSource;
			expect(
				ownerSource.split(`${registerFn}(app`).length - 1,
				`${file} (${registerFn}) must be registered once in ${ownerFile ?? "routes/index.ts"}`,
			).toBe(1);

			// Production server-app.ts must not bypass routes/index.ts by registering modules directly.
			expect(serverSource.includes(`${registerFn}(`), `${file} registered directly in server-app.ts`).toBe(false);
		}
	});

	it("registers unique /api/* method/path endpoints with no rogue global middleware and respects lazy getters", () => {
		const app = createRouter();
		const { proxy, registrations, middlewareCalls } = instrumentRouter(app);

		// Must not throw: proves no route module eagerly dereferences lazy stores during registration.
		registerRoutes(proxy, createLazyContractContexts());

		expect(registrations.length).toBeGreaterThan(0);
		expect(middlewareCalls).toEqual([]);

		const seen = new Set<string>();
		for (const reg of registrations) {
			const key = `${reg.method} ${reg.path}`;
			expect(reg.path.startsWith("/api/"), `non-/api/ business route: ${key}`).toBe(true);
			expect(seen.has(key), `duplicate route registration: ${key}`).toBe(false);
			seen.add(key);
			expect(reg.handlers.length, `missing handler for ${key}`).toBeGreaterThanOrEqual(1);
		}
	});

	it("attaches requireAgent to the exact set of runtime-dependent routes and always before the handler", () => {
		const app = createRouter();
		const { proxy, registrations } = instrumentRouter(app);
		registerRoutes(proxy, createLazyContractContexts());

		const agentRegistrations = registrations.filter((reg) => reg.handlers.includes(requireAgent));
		const gatedKeys = agentRegistrations.map((reg) => `${reg.method} ${reg.path}`).sort();
		expect(gatedKeys).toEqual(EXPECTED_AGENT_ROUTES);

		for (const reg of agentRegistrations) {
			const key = `${reg.method} ${reg.path}`;
			const agentIdx = reg.handlers.indexOf(requireAgent);
			const lastIdx = reg.handlers.length - 1;
			expect(agentIdx, `${key}: requireAgent must run before the route handler`).toBeGreaterThanOrEqual(0);
			expect(agentIdx, `${key}: requireAgent cannot be the terminal handler`).toBeLessThan(lastIdx);
		}

		// Bridge messages must authenticate bridge credentials BEFORE requireAgent runs.
		const bridgeReg = registrations.find((reg) => reg.method === "POST" && reg.path === "/api/bridge/messages");
		expect(bridgeReg).toBeDefined();
		const bridgeAgentIdx = bridgeReg!.handlers.indexOf(requireAgent as HttpMiddleware);
		expect(bridgeAgentIdx, "POST /api/bridge/messages must run bridge auth before requireAgent").toBeGreaterThan(0);
		expect(bridgeAgentIdx).toBeLessThan(bridgeReg!.handlers.length - 1);

		// Ensure no other route file references requireAgent outside the registered set.
		const filesUsingRequireAgent = routeFiles
			.filter((file) => readFileSync(join(routesDir, file), "utf8").includes("requireAgent"))
			.sort();
		expect(filesUsingRequireAgent).toEqual([
			"btw.ts",
			"channels.ts",
			"chat-stream.ts",
			"chat.ts",
			"commands.ts",
			"jobs.ts",
			"learner.ts",
			"prompt-assist.ts",
			"sessions.ts",
			"subagents.ts",
			"workspaces.ts",
		]);
	});
});
