import { describe, expect, it } from "vitest";
import {
	assertSafeProbeUrl,
	isBlockedProbeHost,
	normalizedHttpOrigin,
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
	});
});
