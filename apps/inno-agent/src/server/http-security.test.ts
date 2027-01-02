import { describe, expect, it } from "vitest";
import { isLoopbackHost, parseHostHeader, validateApiToken, validateHttpRequestSecurity } from "./http-security.js";

describe("isLoopbackHost", () => {
	it("recognizes standard IPv4, IPv6, and localhost bind targets", () => {
		expect(isLoopbackHost("127.0.0.1")).toBe(true);
		expect(isLoopbackHost("127.0.1.1")).toBe(true);
		expect(isLoopbackHost("localhost")).toBe(true);
		expect(isLoopbackHost("LOCALHOST")).toBe(true);
		expect(isLoopbackHost("::1")).toBe(true);
		expect(isLoopbackHost("[::1]")).toBe(true);
		expect(isLoopbackHost("::ffff:127.0.0.1")).toBe(true);
	});

	it("rejects wildcard and LAN/external addresses", () => {
		expect(isLoopbackHost("")).toBe(false);
		expect(isLoopbackHost("0.0.0.0")).toBe(false);
		expect(isLoopbackHost("::")).toBe(false);
		expect(isLoopbackHost("192.168.1.20")).toBe(false);
		expect(isLoopbackHost("example.com")).toBe(false);
	});
});

describe("parseHostHeader", () => {
	it("parses IPv4, localhost, and bracketed IPv6 hosts", () => {
		expect(parseHostHeader("127.0.0.1:3000")).toEqual({
			raw: "127.0.0.1:3000",
			hostname: "127.0.0.1",
			host: "127.0.0.1:3000",
		});
		expect(parseHostHeader("[::1]:3000")).toEqual({
			raw: "[::1]:3000",
			hostname: "[::1]",
			host: "[::1]:3000",
		});
		expect(parseHostHeader("LOCALHOST")).toEqual({
			raw: "LOCALHOST",
			hostname: "localhost",
			host: "localhost",
		});
	});

	it("rejects malformed, array, or userinfo-bearing Host headers", () => {
		expect(parseHostHeader(undefined)).toBeNull();
		expect(parseHostHeader(["localhost", "evil.example"])).toBeNull();
		expect(parseHostHeader("evil.example@localhost:3000")).toBeNull();
		expect(parseHostHeader("localhost:3000/api")).toBeNull();
		expect(parseHostHeader("localhost:3000, evil.example")).toBeNull();
	});
});

describe("validateHttpRequestSecurity", () => {
	it("allows no-Origin requests when Host is a valid loopback host", () => {
		expect(validateHttpRequestSecurity({ headers: { host: "127.0.0.1:3000" } }, { loopbackOnly: true })).toEqual({ ok: true });
		expect(validateHttpRequestSecurity({ headers: { host: "127.0.0.2:3000" } }, { loopbackOnly: true })).toEqual({ ok: true });
		expect(validateHttpRequestSecurity({ headers: { host: "localhost:3000" } }, { loopbackOnly: true })).toEqual({ ok: true });
		expect(validateHttpRequestSecurity({ headers: { host: "[::1]:3000" } }, { loopbackOnly: true })).toEqual({ ok: true });
	});

	it("allows same-origin requests including Vite dev proxy preserved Host", () => {
		expect(validateHttpRequestSecurity({
			headers: { host: "localhost:5173", origin: "http://localhost:5173" },
		}, { loopbackOnly: true })).toEqual({ ok: true });
		expect(validateHttpRequestSecurity({
			headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" },
		}, { loopbackOnly: true })).toEqual({ ok: true });
	});

	it("rejects cross-origin requests and invalid/null Origins", () => {
		expect(validateHttpRequestSecurity({
			headers: { host: "127.0.0.1:3000", origin: "https://evil.example" },
		}, { loopbackOnly: true })).toMatchObject({ ok: false, statusCode: 403 });

		expect(validateHttpRequestSecurity({
			headers: { host: "127.0.0.1:3000", origin: "http://localhost:3000" },
		}, { loopbackOnly: true })).toMatchObject({ ok: false, statusCode: 403 });

		expect(validateHttpRequestSecurity({
			headers: { host: "127.0.0.1:3000", origin: "null" },
		}, { loopbackOnly: true })).toMatchObject({ ok: false, statusCode: 403 });

		expect(validateHttpRequestSecurity({
			headers: { host: "127.0.0.1:3000", origin: "file://" },
		}, { loopbackOnly: true })).toMatchObject({ ok: false, statusCode: 403 });
	});

	it("blocks DNS-rebinding Host headers when bound to loopback even if Origin matches Host", () => {
		expect(validateHttpRequestSecurity({
			headers: { host: "evil.example:3000", origin: "http://evil.example:3000" },
		}, { loopbackOnly: true })).toMatchObject({ ok: false, statusCode: 403 });

		expect(validateHttpRequestSecurity({
			headers: { host: "evil.example" },
		}, { loopbackOnly: true })).toMatchObject({ ok: false, statusCode: 403 });
	});

	it("allows LAN Hosts when not bound to loopback, while still enforcing Origin === Host", () => {
		expect(validateHttpRequestSecurity({
			headers: { host: "192.168.1.50:3000", origin: "http://192.168.1.50:3000" },
		}, { loopbackOnly: false })).toEqual({ ok: true });

		expect(validateHttpRequestSecurity({
			headers: { host: "192.168.1.50:3000", origin: "http://evil.example" },
		}, { loopbackOnly: false })).toMatchObject({ ok: false, statusCode: 403 });
	});

	it("rejects missing or malformed Host headers when loopback-bound or Origin is present", () => {
		expect(validateHttpRequestSecurity({ headers: {} }, { loopbackOnly: true })).toMatchObject({
			ok: false,
			statusCode: 400,
		});
		expect(validateHttpRequestSecurity({ headers: { origin: "http://localhost:3000" } }, { loopbackOnly: false })).toMatchObject({
			ok: false,
			statusCode: 400,
		});
	});
});

describe("validateApiToken", () => {
	it("allows all requests when no token is configured", () => {
		expect(validateApiToken({ headers: {}, url: "/api/sessions" }, undefined)).toEqual({ ok: true });
		expect(validateApiToken({ headers: {}, url: "/api/sessions" }, "   ")).toEqual({ ok: true });
	});

	it.each(["/api/terminal/sessions/demo/ws", "/api/plugins/office-engine/install/stream", "/api/subagents/demo/stream"])(
		"limits query authentication to the actual streaming GET endpoint %s", (path) => {
			const url = path + "?token=test";
			expect(validateApiToken({ headers: {}, url, method: "GET" }, "test")).toEqual({ ok: true });
			expect(validateApiToken({ headers: {}, url, method: "POST" }, "test").ok).toBe(false);
			expect(validateApiToken({ headers: {}, url: path + "/other?token=test", method: "GET" }, "test").ok).toBe(false);
		},
	);

	it("accepts matching Bearer headers, restricts query tokens to SSE/WS/media/download GET routes, and rejects invalid tokens with 401", () => {
		expect(validateApiToken({ headers: { authorization: "Bearer secret-123" }, url: "/api/sessions", method: "GET" }, "secret-123"))
			.toEqual({ ok: true });
		expect(validateApiToken({ headers: {}, url: "/api/chat/events/s1?token=secret-123", method: "GET" }, "secret-123"))
			.toEqual({ ok: true });
		expect(validateApiToken({ headers: {}, url: "/api/workspace/raw?path=a.png&token=secret-123", method: "GET" }, "secret-123"))
			.toEqual({ ok: true });
		expect(validateApiToken({ headers: {}, url: "/api/terminal/ws?token=secret-123", method: "GET" }, "secret-123"))
			.toMatchObject({ ok: false, statusCode: 401 });
		// Query tokens must be rejected on regular REST routes and mutating methods.
		expect(validateApiToken({ headers: {}, url: "/api/sessions?token=secret-123", method: "GET" }, "secret-123"))
			.toMatchObject({ ok: false, statusCode: 401 });
		expect(validateApiToken({ headers: {}, url: "/api/chat/events/s1?token=secret-123", method: "POST" }, "secret-123"))
			.toMatchObject({ ok: false, statusCode: 401 });
		expect(validateApiToken({ headers: {}, url: "/api/sessions", method: "GET" }, "secret-123"))
			.toMatchObject({ ok: false, statusCode: 401 });
		expect(validateApiToken({ headers: { authorization: "Bearer wrong" }, url: "/api/sessions", method: "GET" }, "secret-123"))
			.toMatchObject({ ok: false, statusCode: 401 });
	});
});
