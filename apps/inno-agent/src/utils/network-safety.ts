/**
 * Shared outbound URL & origin-matching safety helpers used by settings secret
 * preservation and server-side connection probes (`model-probe.ts`,
 * `literature-review-config.ts`, `config.ts`, `mcp-config-store.ts`, `settings.ts`).
 *
 * Foundation-level `utils/` module: depends only on Node built-ins so both
 * `config.ts`, domain modules, and HTTP routes can share one source of truth.
 */
import { isIP } from "node:net";

const BLOCKED_METADATA_HOSTS = new Set([
	"metadata.google.internal",
	"metadata.goog",
	"instance-data",
]);

function parseIpv6Hextets(raw: string): number[] | null {
	const clean = raw.split("%", 1)[0];
	const halves = clean.split("::");
	if (halves.length > 2) return null;
	const parseSide = (side: string): number[] | null => {
		if (!side) return [];
		const parts = side.split(":");
		const out: number[] = [];
		for (let i = 0; i < parts.length; i += 1) {
			const part = parts[i];
			if (part.includes(".") && i === parts.length - 1) {
				const octets = part.split(".").map((n) => Number.parseInt(n, 10));
				if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
				out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
			} else {
				if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
				out.push(Number.parseInt(part, 16));
			}
		}
		return out;
	};
	const left = parseSide(halves[0] ?? "");
	const right = halves.length === 2 ? parseSide(halves[1] ?? "") : [];
	if (!left || !right) return null;
	if (halves.length === 1) return left.length === 8 ? left : null;
	const missing = 8 - (left.length + right.length);
	if (missing < 1) return null;
	return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedMetadataOrLinkLocalIpv4(octets: readonly number[]): boolean {
	const [a, b, c, d] = octets;
	if (a === 0 || a >= 224) return true; // 0.0.0.0/8 unspecified, 224.0.0.0/4 multicast & reserved
	if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & AWS/GCP/Azure IMDS
	if (a === 100 && b === 100 && c === 100 && d === 200) return true; // Alibaba Cloud IMDS
	return false;
}

/**
 * Return true when a host targets cloud metadata, link-local, unspecified, or
 * multicast ranges. Deliberately allows loopback (`127.0.0.1`/`localhost`) and
 * RFC1918 LAN hosts so local Ollama / LM Studio / self-hosted gateways keep working.
 */
export function isBlockedProbeHost(rawHost: string): boolean {
	const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
	if (!host) return true;
	if (BLOCKED_METADATA_HOSTS.has(host) || host.endsWith(".metadata.google.internal")) {
		return true;
	}
	const family = isIP(host);
	if (family === 4) {
		const octets = host.split(".").map((n) => Number.parseInt(n, 10));
		return isBlockedMetadataOrLinkLocalIpv4(octets);
	}
	if (family === 6) {
		const h = parseIpv6Hextets(host);
		if (!h) return true;
		const isAllZeroPrefix = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
		if (isAllZeroPrefix && h[5] === 0 && h[6] === 0 && h[7] === 0) return true; // :: unspecified
		if (isAllZeroPrefix && h[5] === 0xffff) {
			return isBlockedMetadataOrLinkLocalIpv4([h[6] >> 8, h[6] & 0xff, h[7] >> 8, h[7] & 0xff]);
		}
		if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
		if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
		// AWS IPv6 IMDS (fd00:ec2::254)
		if (h[0] === 0xfd00 && h[1] === 0x0ec2 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0 && h[6] === 0 && h[7] === 0x0254) {
			return true;
		}
	}
	return false;
}

/**
 * Return the lowercased `http(s)` origin for `rawUrl`, or `null` when missing,
 * invalid, non-HTTP(S), or containing embedded URL credentials.
 */
export function normalizedHttpOrigin(rawUrl: string | undefined): string | null {
	const trimmed = rawUrl?.trim();
	if (!trimmed) return null;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
		if (parsed.username || parsed.password) return null;
		return parsed.origin.toLowerCase();
	} catch {
		return null;
	}
}

/** True iff both URLs parse to valid HTTP(S) URLs with the exact same origin. */
export function sameHttpOrigin(a: string | undefined, b: string | undefined): boolean {
	const originA = normalizedHttpOrigin(a);
	const originB = normalizedHttpOrigin(b);
	return originA !== null && originA === originB;
}

/**
 * Validate a server-side outbound probe/config URL before issuing `fetch()`.
 * Rejects non-HTTP(S) schemes, embedded credentials, and metadata/link-local targets.
 */
export function assertSafeProbeUrl(rawUrl: string, label: string): URL {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl.trim());
	} catch {
		throw new Error(`${label} URL 格式无效`);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new Error(`${label} 必须以 http(s):// 开头`);
	}
	if (parsed.username || parsed.password) {
		throw new Error(`${label} 不允许在 URL 中携带凭据`);
	}
	if (isBlockedProbeHost(parsed.hostname)) {
		throw new Error(`${label} 不允许访问云元数据或链路本地地址`);
	}
	return parsed;
}

/**
 * Read a Fetch response body as UTF-8 text while enforcing a hard byte cap so a
 * malicious or misconfigured probe endpoint cannot OOM the server process.
 */
export async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string> {
	const contentLengthHeader = res.headers.get("content-length");
	if (contentLengthHeader) {
		const declared = Number.parseInt(contentLengthHeader, 10);
		if (Number.isFinite(declared) && declared > maxBytes) {
			await res.body?.cancel().catch(() => {});
			throw new Error("服务商响应体积超出安全限制");
		}
	}
	if (!res.body) {
		const buf = await res.arrayBuffer();
		if (buf.byteLength > maxBytes) {
			throw new Error("服务商响应体积超出安全限制");
		}
		return new TextDecoder().decode(buf);
	}
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			totalBytes += value.byteLength;
			if (totalBytes > maxBytes) {
				await reader.cancel().catch(() => {});
				throw new Error("服务商响应体积超出安全限制");
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const merged = new Uint8Array(totalBytes);
	let offset = 0;
	for (const chunk of chunks) {
		merged.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(merged);
}
