import { describe, expect, test } from "bun:test";
import { foreignRead } from "./foreign-read";

const origin = "http://127.0.0.1:4321";
const foreign = (route: string | null, headers: Record<string, string>, isDataRequest = true) =>
	foreignRead({ route, isDataRequest, headers: new Headers(headers) }, origin);

describe("reads private to this origin", () => {
	const routes = [
		"/settings/diagnostics",
		"/jobs/result-link",
		"/jobs/result-link/watch",
		"/image/files/[draft]/[handle]",
		"/video/files/[draft]/audio",
		"/video/files/[draft]/video",
	];

	test("a foreign Origin or a cross-site Sec-Fetch-Site is refused", () => {
		for (const route of routes) {
			expect(foreign(route, { origin: "https://evil.example" })).toBe(true);
			expect(foreign(route, { "sec-fetch-site": "cross-site" })).toBe(true);
			expect(foreign(route, { "sec-fetch-site": "same-site" })).toBe(true);
		}
	});

	test("this origin, a direct load and a request without either header pass", () => {
		for (const route of routes) {
			expect(foreign(route, { origin, "sec-fetch-site": "same-origin" })).toBe(false);
			expect(foreign(route, { "sec-fetch-site": "none" })).toBe(false);
			expect(foreign(route, {})).toBe(false);
		}
	});

	test("the Diagnostics document shell and other routes are not guarded here", () => {
		const cross = { origin: "https://evil.example", "sec-fetch-site": "cross-site" };
		expect(foreign("/settings/diagnostics", cross, false)).toBe(false);
		expect(foreign("/settings/privacy", cross)).toBe(false);
		expect(foreign(null, cross)).toBe(false);
	});
});
