import { expect, it, vi } from "vitest";
import { routeTestApp } from "../http-test-helpers.js";
import { registerCommandsRoutes } from "./commands.js";

vi.mock("../../agent/pi-runner.js", () => ({ listSlashCommands: () => [{ name: "demo" }] }));

it("exposes commands only on the exact GET route", async () => {
	const app = routeTestApp(registerCommandsRoutes);
	expect(await (await app.request("/api/commands")).json()).toEqual({ commands: [{ name: "demo" }] });
	expect((await app.request("/api/commands-extra")).status).toBe(404);
	expect((await app.request("/api/commands", { method: "POST" })).status).toBe(404);
});
