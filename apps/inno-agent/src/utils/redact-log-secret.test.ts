import { describe, expect, it } from "vitest";
import { redactLogSecrets, sanitizeHomePathsInText } from "./redact-log-secret.js";

describe("redact-log-secret", () => {
	it("redacts Bearer, API keys, JWTs, headers, and query credentials in free text", () => {
		const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890";
		const input = [
			"Authorization: Bearer super_secret_token_999",
			"Failed calling OpenAI with key sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
			"Google key AIzaSyD1234567890abcdefGHIJKL",
			"GitHub token ghp_1234567890abcdefghij1234567890",
			`JWT=${jwt}`,
			"GET https://api.example.com/v1/models?key=mySecretKey123&access_token=tok_abcdef123",
			"x-api-key: raw_header_secret_value",
		].join("\n");

		const out = redactLogSecrets(input, "/Users/alice");
		expect(out).not.toContain("super_secret_token_999");
		expect(out).not.toContain("sk-ant-api03");
		expect(out).not.toContain("AIzaSyD1234567890");
		expect(out).not.toContain("ghp_1234567890");
		expect(out).not.toContain(jwt);
		expect(out).not.toContain("mySecretKey123");
		expect(out).not.toContain("tok_abcdef123");
		expect(out).not.toContain("raw_header_secret_value");
		expect(out).toContain("Bearer [REDACTED]");
		expect(out).toContain("?key=[REDACTED]");
		expect(out).toContain("&access_token=[REDACTED]");
	});

	it("sanitizes POSIX and Windows home directory paths while keeping sibling usernames", () => {
		expect(
			sanitizeHomePathsInText("Error at /Users/alice/work/app.ts (not /Users/alice2/app.ts)", "/Users/alice"),
		).toBe("Error at ~/work/app.ts (not /Users/alice2/app.ts)");
		expect(
			sanitizeHomePathsInText('{"path":"C:\\\\Users\\\\alice\\\\docs\\\\a.txt"}', "C:\\Users\\alice"),
		).toBe('{"path":"~\\\\docs\\\\a.txt"}');
	});
});
