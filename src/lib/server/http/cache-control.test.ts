import { expect, test } from "bun:test";
import { cacheControl } from "./cache-control";

test("private media, staged copies, activity, Jobs and Studio page data are private, no-store", () => {
	for (const route of [
		"/gallery/[jobId]/media",
		"/gallery/[jobId]/thumbnail/[position]/[revision]",
		"/gallery/[jobId]/poster/[position]/[revision]",
		"/gallery/[jobId]/media/[position]/[revision]",
		"/gallery/[jobId]/export",
		"/gallery/[jobId]/export/[position]",
		"/gallery/[jobId]/export/[position]/[revision]",
		"/image/files/[draft]/[handle]",
		"/activity",
		"/jobs",
		"/jobs/[jobId]",
		"/jobs/batch/[batchId]",
		"/jobs/[jobId]/prompt",
		"/jobs/prompts/state",
		"/jobs/result-link",
		"/jobs/result-link/watch",
	])
		expect(cacheControl(route)).toBe("private, no-store");
	for (const route of ["/image", "/video"]) {
		expect(cacheControl(route, true)).toBe("private, no-store");
		expect(cacheControl(route)).toBe("no-store");
	}
	for (const route of ["/owner/session", "/image/files/[draft]", null])
		expect(cacheControl(route)).toBe("no-store");
});
