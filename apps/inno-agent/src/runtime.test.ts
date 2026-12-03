import { afterEach, expect, it, vi } from "vitest";
import { applyRuntimeEnvironment, isEagerBootEnabled, parseRuntimeArgs, resolveRuntimePaths } from "./runtime.js";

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

it("resolves eager boot from CLI flags and INNO_EAGER_BOOT env with CLI precedence", () => {
	expect(isEagerBootEnabled({}, {})).toBe(false);
	expect(isEagerBootEnabled({}, { INNO_EAGER_BOOT: "1" })).toBe(true);
	expect(isEagerBootEnabled({}, { INNO_EAGER_BOOT: "true" })).toBe(true);
	expect(isEagerBootEnabled({}, { INNO_EAGER_BOOT: "0" })).toBe(false);

	const eagerParsed = parseRuntimeArgs(["--eager", "--port", "3100"]);
	expect(eagerParsed.options.eager).toBe(true);
	expect(eagerParsed.options.port).toBe(3100);
	expect(isEagerBootEnabled(eagerParsed.options, { INNO_EAGER_BOOT: "0" })).toBe(true);

	const noEagerParsed = parseRuntimeArgs(["--no-eager"]);
	expect(noEagerParsed.options.eager).toBe(false);
	expect(isEagerBootEnabled(noEagerParsed.options, { INNO_EAGER_BOOT: "1" })).toBe(false);
});
