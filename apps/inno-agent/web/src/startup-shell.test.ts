import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const webIndexPath = resolve(here, "../index.html");
const electronLoadingPath = resolve(here, "../../../../electron/loading.html");
const webMainPath = resolve(here, "./main.tsx");
const webAppPath = resolve(here, "./react/App.tsx");

describe("startup badge shell and handoff", () => {
	it("keeps the parallel IA ribbon geometry and handwritten wordmark consistent", async () => {
		const [loadingHtml, webHtml] = await Promise.all([
			readFile(electronLoadingPath, "utf-8"),
			readFile(webIndexPath, "utf-8"),
		]);

		for (const html of [loadingHtml, webHtml]) {
			expect(html).toContain("width: 96px;");
			expect(html).toContain("height: 96px;");
			expect(html).toContain("border-radius: 24px;");
			expect(html).toContain("background: #fafbfd;");
			expect(html).toContain("background: #222222;");
			expect(html).toContain("prefers-reduced-motion: reduce");
			expect(html).toContain("M13.1 46.9Q20.2 33.4 27.0 19.1");
			expect(html).toContain("M24.0 46.9Q31.2 33.4 37.9 19.1Q45.4 32.6 50.9 46.9");
			expect(html).toContain("M37.7 38.6L43.4 47.0Q44.0 47.9 42.9 47.9L32.5 47.9Q31.4 47.9 32.0 47.0Z");
			expect(html).toContain('stop-color="#85A6FF"');
			expect(html).toContain('stop-color="#B8A9FF"');
			expect(html).toContain("M50.5 10.2L52.0 14.2L56.0 15.7L52.0 17.2L50.5 21.2L49.0 17.2L45.0 15.7L49.0 14.2L50.5 10.2Z");
		}

		expect(loadingHtml).toContain("Inno Agent");
		expect(loadingHtml).toContain("inno-wordmark-text");
		expect(loadingHtml).toContain("Noteworthy");
		expect(loadingHtml).toContain("window.__innoPlayStartup");
		expect(loadingHtml).toContain("window.__innoStartExit");
	});

	it("skips web overlay under electronShell, fades out instantly for web, and notifies desktop after app init", async () => {
		const [webHtml, mainTsx, appTsx] = await Promise.all([
			readFile(webIndexPath, "utf-8"),
			readFile(webMainPath, "utf-8"),
			readFile(webAppPath, "utf-8"),
		]);

		expect(webHtml).toContain("electronShell");
		expect(webHtml).toContain("inno-skip-startup");
		expect(webHtml).toContain('cleanUrl.searchParams.delete("electronShell")');
		expect(webHtml).toContain('cleanUrl.searchParams.delete("startupTheme")');
		expect(webHtml).toContain("window.history.replaceState");
		expect(webHtml).toContain("inno-web-badge-reveal");
		expect(webHtml).toContain("inno-react-startup-ready");
		expect(mainTsx).not.toContain("StartupReadyNotifier");
		expect(mainTsx).toContain('new Event("inno-react-startup-ready")');
		expect(appTsx).toContain('new Event("inno-react-startup-ready")');
		expect(appTsx).toContain("notifyStartupReady");
	});
});
