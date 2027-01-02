import { afterEach, describe, expect, it, vi } from "vitest";
import { clearRecentClientLogs, createWebLogger, getRecentClientLogs, redactClientLogText } from "./logger.js";

afterEach(() => {
	clearRecentClientLogs();
	vi.restoreAllMocks();
});

describe("web/utils/logger", () => {
	it("redacts tokens and API keys from client log text", () => {
		const out = redactClientLogText("failed Bearer tok_secret_123456 with sk-live-1234567890abcdefghij");
		expect(out).not.toContain("tok_secret_123456");
		expect(out).not.toContain("sk-live-1234567890");
		expect(out).toContain("Bearer [REDACTED]");
		expect(out).toContain("[REDACTED]");
	});

	it("records bounded ring buffer entries for warn/error and redacts detail", () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const log = createWebLogger("test-scope");

		for (let i = 0; i < 210; i++) {
			log.warn(`warn ${i}`, { auth: "Bearer secret_token_99999" });
		}
		const entries = getRecentClientLogs();
		expect(entries).toHaveLength(200);
		expect(entries[0].message).toBe("warn 10");
		expect(entries[199].scope).toBe("test-scope");
		expect(entries[199].detail).not.toContain("secret_token_99999");
		expect(entries[199].detail).toContain("Bearer [REDACTED]");
	});
});
