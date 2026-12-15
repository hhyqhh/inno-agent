import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Privacy tests for the LLM fetch logger (issue #162): by default, request
 * and response bodies must NOT be written to the log file — only metadata.
 * LOG_LLM_BODY=1 opts back into (truncated) body logging.
 *
 * The logger resolves its log directory lazily from INNOAGENT_BASE_DATA_DIR on each
 * write, so pointing that env var at a tmp dir captures this file's output.
 * installFetchLogger wraps globalThis.fetch for the whole test process, so
 * every fetch below goes through the wrapper.
 */

const BODY_MARKER = "private-prompt-content-marker";
const SECRET_TOKEN = "sk-super-secret-prompt-content";

let dataDir: string;
let server: Server;
let baseUrl: string;

function readLog(): string {
	const logDir = join(dataDir, "log");
	if (!existsSync(logDir)) return "";
	return readdirSync(logDir)
		.filter((f) => f.startsWith("server-"))
		.map((f) => readFileSync(join(logDir, f), "utf-8"))
		.join("");
}

async function waitForLog(predicate: (log: string) => boolean): Promise<string> {
	const deadline = Date.now() + 5_000;
	while (Date.now() < deadline) {
		const log = readLog();
		if (predicate(log)) return log;
		await new Promise((r) => setTimeout(r, 50));
	}
	return readLog();
}

beforeAll(async () => {
	dataDir = mkdtempSync(join(tmpdir(), "inno-fetchlog-"));
	process.env.INNOAGENT_BASE_DATA_DIR = dataDir;
	delete process.env.LOG_LLM_BODY;

	server = createServer((req, res) => {
		req.resume();
		req.on("end", () => {
			if (req.url === "/v1/responses/large") {
				res.writeHead(200, { "Content-Type": "text/event-stream" });
				const payload = `data: ${"x".repeat(6000)}\n\n`;
				res.end(payload);
				return;
			}
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ ok: true, echo: `${BODY_MARKER} ${SECRET_TOKEN}` }));
		});
	});
	await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
	baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

	const { installFetchLogger } = await import("./fetch-logger.js");
	installFetchLogger();
});

afterAll(async () => {
	await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
	rmSync(dataDir, { recursive: true, force: true });
});

describe("fetch logger privacy", () => {
	it("logs metadata only by default — no request/response bodies", async () => {
		await fetch(`${baseUrl}/v1/chat/completions`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ messages: [{ role: "user", content: `${BODY_MARKER} ${SECRET_TOKEN}` }] }),
		});

		const log = await waitForLog((l) => l.includes("RESP"));
		expect(log).toContain("REQ →");
		expect(log).toContain("RESP ← 200");
		expect(log).not.toContain(BODY_MARKER);
		expect(log).not.toContain(SECRET_TOKEN);
		// Quoted field names — requestBodyBytes/responseBodyBytes are allowed.
		expect(log).not.toContain('"requestBody"');
		expect(log).not.toContain('"responseBody"');
	});

	it("logs truncated bodies when LOG_LLM_BODY=1", async () => {
		process.env.LOG_LLM_BODY = "1";
		try {
			await fetch(`${baseUrl}/v1/chat/completions`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ messages: [{ role: "user", content: `${BODY_MARKER} ${SECRET_TOKEN}` }] }),
			});

			const log = await waitForLog((l) => (l.match(/RESP ←/g) ?? []).length >= 2);
			expect(log).toContain(BODY_MARKER);
			// Even when LOG_LLM_BODY=1 is enabled, value-level secret redaction still scrubs API keys.
			expect(log).not.toContain(SECRET_TOKEN);
			expect(log).toContain("[REDACTED]");
		} finally {
			delete process.env.LOG_LLM_BODY;
		}
	});

	it("matches OpenAI Responses and Gemini endpoints while excluding Feishu /open-apis/ messages", async () => {
		const { isLlmApiUrl } = await import("./fetch-logger.js");
		expect(isLlmApiUrl("https://api.openai.com/v1/chat/completions")).toBe(true);
		expect(isLlmApiUrl("https://api.openai.com/v1/responses")).toBe(true);
		expect(isLlmApiUrl("https://api.anthropic.com/v1/messages")).toBe(true);
		expect(isLlmApiUrl("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse")).toBe(true);
		expect(isLlmApiUrl("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent")).toBe(true);
		expect(isLlmApiUrl("https://open.feishu.cn/open-apis/im/v1/messages")).toBe(false);
	});

	it("truncates oversized streaming responses in logs without truncating the caller response", async () => {
		process.env.LOG_LLM_BODY = "1";
		try {
			const res = await fetch(`${baseUrl}/v1/responses/large`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ input: "hello" }),
			});
			const callerBody = await res.text();
			expect(callerBody.length).toBeGreaterThan(6000);

			const log = await waitForLog((l) => l.includes("/v1/responses/large") && l.includes("...[truncated]"));
			expect(log).toContain("...[truncated]");
		} finally {
			delete process.env.LOG_LLM_BODY;
		}
	});
});
