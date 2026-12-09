import { expect, test } from "bun:test";
import { cacheControl } from "./cache-control";

test("private media, staged copies and activity are private, no-store; everything else no-store", () => {
	for (const route of ["/gallery/[jobId]/media", "/image/files/[draft]/[handle]", "/activity"])
		expect(cacheControl(route)).toBe("private, no-store");
	for (const route of ["/jobs", "/owner/session", "/image/files/[draft]", null])
		expect(cacheControl(route)).toBe("no-store");
});
