import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { zodRootAliasPlugin } from "./apps/inno-agent/web/vite.zod-alias.js";

const webDir = fileURLToPath(new URL("./apps/inno-agent/web/", import.meta.url));

export default defineConfig({
	plugins: [zodRootAliasPlugin(webDir)],
	test: {
		exclude: ["**/node_modules/**", "runtime/**", "workspace/**", "**/*.integration.test.{ts,tsx}"],
		setupFiles: ["./vitest.setup.ts"],
		// Component tests (*.test.tsx) render real DOM; pure store/util tests
		// (*.test.ts) stay in the faster node environment.
		projects: [
			{
				extends: true,
				test: {
					name: "node",
					include: ["apps/inno-agent/src/**/*.test.ts", "apps/inno-agent/web/src/**/*.test.ts", "electron/**/*.test.ts"],
					environment: "node",
				},
			},
			{
				extends: true,
				test: {
					name: "web",
					include: ["apps/inno-agent/web/src/**/*.test.tsx"],
					environment: "jsdom",
					setupFiles: ["./vitest.setup.ts", "./apps/inno-agent/web/src/i18n/index.ts"],
				},
			},
		],
	},
});
