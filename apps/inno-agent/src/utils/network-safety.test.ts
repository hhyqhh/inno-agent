import { describe, expect, it } from "vitest";
import {
	assertSafeOutboundUrl,
	assertSafeProbeUrl,
	createSsrfSafeLookup,
	isBlockedProbeHost,
	normalizedHttpOrigin,
	readBoundedResponseBytes,
	readBoundedResponseText,
	sameHttpOrigin,
} from "./network-safety.js";

describe("network-safety", () => {
	it("normalizes and compares HTTP(S) origins while rejecting embedded credentials", () => {
		expect(normalizedHttpOrigin("https://API.Example.com:443/v1/models")).toBe("https://api.example.com");
		expect(sameHttpOrigin("https://api.example.com/v1", "https://api.example.com/v2/chat")).toBe(true);
		expect(sameHttpOrigin("https://api.example.com/v1", "https://evil.example.com/v1")).toBe(false);
		expect(sameHttpOrigin("https://api.example.com/v1", "http://api.example.com/v1")).toBe(false);
		expect(normalizedHttpOrigin("https://user:pass@api.example.com/v1")).toBeNull();
		expect(normalizedHttpOrigin("file:///etc/passwd")).toBeNull();
	});

	it("blocks cloud metadata, link-local, unspecified, and multicast targets while allowing local Ollama/LAN", () => {
		for (const blocked of [
			"http://169.254.169.254/latest/meta-data/",
			"http://[::ffff:169.254.169.254]/latest/meta-data/",
			"http://[fe80::1]/",
			"http://[fd00:ec2::254]/latest/meta-data/",
			"http://100.100.100.200/latest/meta-data/",
			"http://0.0.0.0:8080/",
			"http://[::]/",
			"http://metadata.google.internal/computeMetadata/v1/",
			"http://user:pass@api.example.com/v1",
			"file:///tmp/models",
		]) {
			expect(() => assertSafeProbeUrl(blocked, "Base URL"), blocked).toThrow();
		}

		expect(isBlockedProbeHost("127.0.0.1")).toBe(false);
		expect(isBlockedProbeHost("localhost")).toBe(false);
		expect(isBlockedProbeHost("192.168.1.50")).toBe(false);
		expect(() => assertSafeProbeUrl("http://127.0.0.1:11434/v1", "Base URL")).not.toThrow();
		expect(() => assertSafeProbeUrl("http://localhost:1234/v1", "Base URL")).not.toThrow();
		expect(() => assertSafeProbeUrl("https://api.openai.com/v1", "Base URL")).not.toThrow();
	});

	it("enforces response byte caps via both Content-Length and streamed chunks", async () => {
		const small = new Response("hello", { status: 200 });
		expect(await readBoundedResponseText(small, 10)).toBe("hello");

		const declaredTooBig = new Response("x", {
			status: 200,
			headers: { "content-length": "1024" },
		});
		await expect(readBoundedResponseText(declaredTooBig, 16)).rejects.toThrow("安全限制");

		const streamedTooBig = new Response(
			new ReadableStream({
				start(controller) {
					controller.enqueue(new Uint8Array(12));
					controller.enqueue(new Uint8Array(12));
					controller.close();
				},
			}),
			{ status: 200 },
		);
		await expect(readBoundedResponseText(streamedTooBig, 16)).rejects.toThrow("安全限制");
		const exactBytes = await readBoundedResponseBytes(new Response(new Uint8Array([1, 2, 3])), 3);
		expect([...exactBytes]).toEqual([1, 2, 3]);
	});

	it("validates DNS-resolved IPs in createSsrfSafeLookup to block DNS alias and rebinding pivots", async () => {
		const lookupProbe = createSsrfSafeLookup("probe", (_host, _opts, cb) => {
			cb(null, [{ address: "169.254.169.254", family: 4 }]);
		});
		await new Promise<void>((resolve) => {
			lookupProbe("imds-alias.example.com", { all: true }, (err) => {
				expect(err?.code).toBe("EACCES");
				resolve();
			});
		});

		const lookupPublic = createSsrfSafeLookup("public-only", (_host, _opts, cb) => {
			cb(null, [{ address: "127.0.0.1", family: 4 }]);
		});
		await new Promise<void>((resolve) => {
			lookupPublic("loopback-alias.example.com", {}, (err) => {
				expect(err?.code).toBe("EACCES");
				resolve();
			});
		});

		const lookupSafe = createSsrfSafeLookup("public-only", (_host, _opts, cb) => {
			cb(null, [{ address: "93.184.216.34", family: 4 }]);
		});
		await new Promise<void>((resolve) => {
			lookupSafe("example.com", {}, (err, addr, family) => {
				expect(err).toBeNull();
				expect(addr).toBe("93.184.216.34");
				expect(family).toBe(4);
				resolve();
			});
		});

		expect(() => assertSafeOutboundUrl("http://10.0.0.1/x", "Public", "public-only")).toThrow();
	});
});
