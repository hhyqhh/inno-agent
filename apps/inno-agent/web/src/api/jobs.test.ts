import { expect, it, vi } from "vitest";
import { apiFetch } from "./client.js";
import { deleteJob, updateJob } from "./jobs.js";

vi.mock("./client.js", () => ({ apiFetch: vi.fn() }));

it("encodes the job ID as one path segment for update and delete", async () => {
	const id = "a/b%2F?#";
	const url = "/api/jobs/a%2Fb%252F%3F%23";
	await updateJob(id, {});
	await deleteJob(id);
	expect(apiFetch).toHaveBeenNthCalledWith(1, url, { method: "PATCH", body: "{}" });
	expect(apiFetch).toHaveBeenNthCalledWith(2, url, { method: "DELETE" });
});
