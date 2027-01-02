import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	downloadFileWithProgress,
	fetchHttpsWithSafeRedirects,
	fetchOfficialLibreOfficeSha256,
	parseSha256ChecksumText,
	resolveLibreOfficeDownloadSpec,
} from "./libreoffice-installer.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "inno-lo-test-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("libreoffice-installer HTTPS redirect and SHA-256 verification (B3)", () => {
	it("includes an official .sha256 checksumUrl in resolved download specs", () => {
		const spec = resolveLibreOfficeDownloadSpec("darwin", "arm64", "26.8.3");
		expect(spec).not.toBeNull();
		expect(spec?.checksumUrl).toBe(`${spec?.url}.sha256`);
	});

	it("rejects HTTP downgrade redirects and blocked metadata hosts", async () => {
		const ac = new AbortController();
		const httpDowngradeFetch: typeof fetch = async () =>
			new Response(null, {
				status: 302,
				headers: { location: "http://mirror.example.org/LibreOffice.dmg" },
			});
		await expect(
			fetchHttpsWithSafeRedirects("https://download.documentfoundation.org/file.dmg", ac.signal, {
				fetchImpl: httpDowngradeFetch,
			}),
		).rejects.toThrow(/non-HTTPS/i);

		const metadataRedirectFetch: typeof fetch = async () =>
			new Response(null, {
				status: 302,
				headers: { location: "https://169.254.169.254/latest/meta-data" },
			});
		await expect(
			fetchHttpsWithSafeRedirects("https://download.documentfoundation.org/file.dmg", ac.signal, {
				fetchImpl: metadataRedirectFetch,
			}),
		).rejects.toThrow(/blocked/i);

		for (const privateLocation of ["https://127.0.0.1/file.dmg", "https://192.168.1.10/file.dmg", "https://localhost/file.dmg"]) {
			await expect(
				fetchHttpsWithSafeRedirects("https://download.documentfoundation.org/file.dmg", ac.signal, {
					fetchImpl: async () => new Response(null, { status: 302, headers: { location: privateLocation } }),
				}),
			).rejects.toThrow(/blocked/i);
		}
	});

	it("refuses checksum redirects off trusted Document Foundation hosts", async () => {
		const ac = new AbortController();
		const untrustedRedirectFetch: typeof fetch = async () =>
			new Response(null, {
				status: 302,
				headers: { location: "https://evil-mirror.example.org/file.dmg.sha256" },
			});
		await expect(
			fetchOfficialLibreOfficeSha256(
				"https://download.documentfoundation.org/libreoffice/stable/26.8.3/mac/aarch64/LibreOffice_26.8.3_MacOS_aarch64.dmg.sha256",
				"LibreOffice_26.8.3_MacOS_aarch64.dmg",
				ac.signal,
				untrustedRedirectFetch,
			),
		).rejects.toThrow(/untrusted/i);
	});

	it("parses valid official SHA-256 files and rejects mismatched filenames", () => {
		const digest = "a".repeat(64);
		expect(parseSha256ChecksumText(`${digest}  LibreOffice_26.8.3_MacOS_aarch64.dmg\n`, "LibreOffice_26.8.3_MacOS_aarch64.dmg"))
			.toBe(digest);
		expect(() => parseSha256ChecksumText(`${digest}  OtherFile.dmg\n`, "LibreOffice_26.8.3_MacOS_aarch64.dmg"))
			.toThrow(/Unable to parse official SHA-256/i);
	});

	it("closes a stalled download and removes the partial file when cancelled", async () => {
		const path = join(makeTempDir(), "partial.dmg");
		const abort = new AbortController();
		let cancelled = false;
		const body = new ReadableStream<Uint8Array>({
			start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])); },
			cancel() { cancelled = true; },
		});
		await expect(downloadFileWithProgress(
			"https://download.documentfoundation.org/LibreOffice.dmg", path, abort.signal,
			() => abort.abort(), { fetchImpl: async () => new Response(body) },
		)).rejects.toMatchObject({ name: "AbortError" });
		expect(cancelled).toBe(true);
		expect(existsSync(path)).toBe(false);
	});

	it("verifies downloaded payload SHA-256 and deletes tampered artifacts on mismatch", async () => {
		const dir = makeTempDir();
		const payload = Buffer.from("fake-libreoffice-dmg-payload");
		const goodHash = createHash("sha256").update(payload).digest("hex");
		const badHash = "0".repeat(64);
		const ac = new AbortController();

		const makeFetch = (): typeof fetch => async (input) => {
			const url = String(input);
			if (url.includes("download.documentfoundation.org")) {
				return new Response(null, {
					status: 302,
					headers: { location: "https://mirror.example.org/LibreOffice.dmg" },
				});
			}
			return new Response(payload, {
				status: 200,
				headers: { "content-length": String(payload.byteLength) },
			});
		};

		const okDest = join(dir, "ok.dmg");
		const ok = await downloadFileWithProgress(
			"https://download.documentfoundation.org/LibreOffice.dmg",
			okDest,
			ac.signal,
			() => {},
			{ expectedSha256: goodHash, fetchImpl: makeFetch() },
		);
		expect(ok.sha256).toBe(goodHash);
		expect(existsSync(okDest)).toBe(true);

		const badDest = join(dir, "tampered.dmg");
		await expect(
			downloadFileWithProgress(
				"https://download.documentfoundation.org/LibreOffice.dmg",
				badDest,
				ac.signal,
				() => {},
				{ expectedSha256: badHash, fetchImpl: makeFetch() },
			),
		).rejects.toThrow(/SHA-256 checksum mismatch/i);
		expect(existsSync(badDest)).toBe(false);
	});

	it("rejects downloads exceeding maxBytes by header or streamed body and removes partial files", async () => {
		const dir = makeTempDir();
		const ac = new AbortController();

		const headerDest = join(dir, "too-big-header.dmg");
		await expect(
			downloadFileWithProgress(
				"https://download.documentfoundation.org/LibreOffice.dmg",
				headerDest,
				ac.signal,
				() => {},
				{
					maxBytes: 8,
					fetchImpl: async () => new Response("1234567890", { headers: { "content-length": "10" } }),
				},
			),
		).rejects.toThrow(/maximum allowed download size/i);
		expect(existsSync(headerDest)).toBe(false);

		const streamDest = join(dir, "too-big-stream.dmg");
		await expect(
			downloadFileWithProgress(
				"https://download.documentfoundation.org/LibreOffice.dmg",
				streamDest,
				ac.signal,
				() => {},
				{
					maxBytes: 8,
					fetchImpl: async () => new Response("1234567890"),
				},
			),
		).rejects.toThrow(/maximum allowed download size/i);
		expect(existsSync(streamDest)).toBe(false);
	});
});
