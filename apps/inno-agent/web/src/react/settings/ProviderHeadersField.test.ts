import { describe, expect, it } from "vitest";
import { formatHeadersLines, parseHeadersLines } from "./ProviderHeadersField.js";

describe("ProviderHeadersField helpers", () => {
	it("formats and parses custom HTTP header lines including colons in values", () => {
		const raw = formatHeadersLines({
			"X-Auth": "****1234",
			"X-Endpoint": "https://example.com:8443/v1",
		});
		expect(raw).toBe("X-Auth: ****1234\nX-Endpoint: https://example.com:8443/v1");
		expect(parseHeadersLines(`\n${raw}\n\n`)).toEqual({
			headers: {
				"X-Auth": "****1234",
				"X-Endpoint": "https://example.com:8443/v1",
			},
		});
	});

	it("returns an empty map when cleared and rejects malformed lines", () => {
		expect(parseHeadersLines("   \n\t\n")).toEqual({ headers: {} });
		expect(parseHeadersLines("missing-colon")).toEqual({ headers: {}, invalidLine: "missing-colon" });
		expect(parseHeadersLines("Bad Header: value")).toEqual({ headers: {}, invalidLine: "Bad Header: value" });
	});
});
