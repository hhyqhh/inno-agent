import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		exclude: ["**/node_modules/**", "runtime/**", "workspace/**"],
		setupFiles: ["./vitest.setup.ts"],
		projects: [
			{
				extends: true,
				test: {
					name: "integration-node",
					include: [
						"apps/inno-agent/src/**/*.integration.test.ts",
						"apps/inno-agent/web/src/**/*.integration.test.ts",
						"electron/**/*.integration.test.ts",
					],
					environment: "node",
				},
			},
		],
	},
});
