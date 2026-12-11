import { expect, test } from "bun:test";
import { cacheControl } from "./cache-control";

test("private media, staged copies, activity and Jobs are private, no-store", () => {
	for (const route of [
		"/gallery/[jobId]/media",
		"/image/files/[draft]/[handle]",
		"/activity",
		"/jobs",
		"/jobs/[jobId]/prompt",
	])
		expect(cacheControl(route)).toBe("private, no-store");
	for (const route of ["/owner/session", "/image/files/[draft]", null])
		expect(cacheControl(route)).toBe("no-store");
});
