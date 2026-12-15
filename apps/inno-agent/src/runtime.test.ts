import { afterEach, expect, it, vi } from "vitest";
import { applyRuntimeEnvironment, DEFAULT_SERVER_HOST, isEagerBootEnabled, parseRuntimeArgs, resolveRuntimePaths, resolveServerHost } from "./runtime.js";

const originalEnv = { ...process.env };
afterEach(() => { process.env = { ...originalEnv }; vi.clearAllMocks(); });

it("waits for the injected environment preparation hook before startup can consume it", async () => {
	let finish!: (value: string | null) => void;
	const prepareEnvironment = vi.fn(() => new Promise<string | null>((resolve) => { finish = resolve; }));
	let ready = false;
	const starting = applyRuntimeEnvironment(resolveRuntimePaths(), { prepareEnvironment }).then(() => { ready = true; });
	await Promise.resolve();
	expect(ready).toBe(false);
	finish(null);
	await starting;
	expect(ready).toBe(true);
});

it("allows startup when the environment preparation hook rejects", async () => {
	const prepareEnvironment = vi.fn().mockRejectedValue(new Error("not installed"));
	await expect(applyRuntimeEnvironment(resolveRuntimePaths(), { prepareEnvironment })).resolves.toBeUndefined();
});

it("resolves eager boot from CLI flags and INNOAGENT_BASE_EAGER_BOOT env with CLI precedence", () => {
	expect(isEagerBootEnabled({}, {})).toBe(false);
	expect(isEagerBootEnabled({}, { INNOAGENT_BASE_EAGER_BOOT: "1" })).toBe(true);
	expect(isEagerBootEnabled({}, { INNOAGENT_BASE_EAGER_BOOT: "true" })).toBe(true);
	expect(isEagerBootEnabled({}, { INNOAGENT_BASE_EAGER_BOOT: "0" })).toBe(false);

	const eagerParsed = parseRuntimeArgs(["--eager", "--port", "3100"]);
	expect(eagerParsed.options.eager).toBe(true);
	expect(eagerParsed.options.port).toBe(3100);
	expect(isEagerBootEnabled(eagerParsed.options, { INNOAGENT_BASE_EAGER_BOOT: "0" })).toBe(true);

	const noEagerParsed = parseRuntimeArgs(["--no-eager"]);
	expect(noEagerParsed.options.eager).toBe(false);
	expect(isEagerBootEnabled(noEagerParsed.options, { INNOAGENT_BASE_EAGER_BOOT: "1" })).toBe(false);
});

it("parses --host and resolves server host with CLI > INNOAGENT_BASE_HOST > config > loopback precedence", () => {
	expect(resolveServerHost({}, undefined, {})).toBe(DEFAULT_SERVER_HOST);
	expect(resolveServerHost({}, "0.0.0.0", {})).toBe("0.0.0.0");
	expect(resolveServerHost({}, "0.0.0.0", { INNOAGENT_BASE_HOST: "::1" })).toBe("::1");

	const parsed = parseRuntimeArgs(["--host", "127.0.0.1"]);
	expect(parsed.options.host).toBe("127.0.0.1");
	expect(resolveServerHost(parsed.options, "0.0.0.0", { INNOAGENT_BASE_HOST: "0.0.0.0" })).toBe("127.0.0.1");

	const inlineParsed = parseRuntimeArgs(["--host=::1"]);
	expect(inlineParsed.options.host).toBe("::1");
	expect(() => parseRuntimeArgs(["--host="])).toThrow(/Invalid host/);
});
