import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "../../logger.js";
import { importTsPlugin } from "../plugin-loader.js";
import { wrapSandboxExtension } from "./sandbox-bash-adapter.js";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

/** Both entrypoints require the same sandbox wrapper before starting a session. */
export async function loadRequiredSandboxExtension(): Promise<ExtensionFactory> {
	const ext = extname(fileURLToPath(import.meta.url));
	const sandboxAdapterPath = fileURLToPath(new URL(`./sandbox-bash-adapter${ext}`, import.meta.url));
	let sandboxExtension: ExtensionFactory;
	try {
		const loaded = await importTsPlugin<unknown>("pi-sandbox", {
			default: true,
			alias: {
				"@earendil-works/pi-coding-agent": sandboxAdapterPath,
				"@mariozechner/pi-coding-agent": sandboxAdapterPath,
				"@mariozechner/pi-tui": "@earendil-works/pi-tui",
			},
		});
		if (typeof loaded !== "function") {
			throw new Error("pi-sandbox default export is not an ExtensionFactory");
		}
		sandboxExtension = loaded as ExtensionFactory;
	} catch (err) {
		logger.error({ err }, "Required pi-sandbox extension failed to load; refusing to run unconfined");
		throw new Error(
			`Required pi-sandbox extension failed to load (fail-closed): ${err instanceof Error ? err.message : String(err)}`,
			{ cause: err },
		);
	}
	logger.info("Sandbox extension loaded with bash env scrubbing and timeout guard");
	return wrapSandboxExtension(sandboxExtension);
}
