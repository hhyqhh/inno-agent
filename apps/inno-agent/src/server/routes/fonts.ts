import { systemFonts, type SystemFontService } from "../../office/system-fonts.js";
import { honoJson, type HttpApp } from "../hono-helpers.js";

export function registerFontRoutes(app: HttpApp, fonts: Pick<SystemFontService, "list" | "read"> = systemFonts) {
	app.get("/api/settings/fonts", async (c) => honoJson(c, 200, { faces: await fonts.list() }));
	app.get("/api/settings/fonts/:id{[a-f0-9]{64}}", async (c) => {
		const bytes = await fonts.read(c.req.param("id"));
		if (!bytes) return honoJson(c, 404, { error: "Font not found" });
		return c.body(bytes, 200, {
			"Content-Type": "application/octet-stream",
			"Content-Length": String(bytes.length),
			"Cache-Control": "private, max-age=86400",
			"X-Content-Type-Options": "nosniff",
		});
	});
}
