import { describe, expect, test } from "bun:test";
import { movedSettings } from "./legacy-settings";

const origin = "http://127.0.0.1:4321";
const moved = (path: string, method = "GET", isDataRequest = false) => {
	const response = movedSettings({ method, url: new URL(path, origin), isDataRequest });
	return response && { status: response.status, ...Object.fromEntries(response.headers) };
};
const to = (location: string) => ({ status: 307, location, "cache-control": "no-store" });

describe("moved Settings addresses", () => {
	test("each old address answers 307 to a fixed same-origin path", () => {
		expect(moved("/settings")).toEqual(to("/settings/providers"));
		expect(moved("/settings/files")).toEqual(to("/settings/privacy"));
		expect(moved("/settings/files/state")).toEqual(to("/settings/privacy/state"));
		expect(moved("/settings/providers?provider=toapis")).toEqual(to("/settings/providers/toapis"));
		expect(moved("/settings/providers?provider=poyo", "HEAD")).toEqual(
			to("/settings/providers/poyo"),
		);
	});

	test("only the offer flag survives, and nothing else from the query", () => {
		expect(moved("/settings/files?offer&next=%2F%2Fevil.example")).toEqual(
			to("/settings/privacy?offer"),
		);
		expect(moved("/settings/files?next=/other")).toEqual(to("/settings/privacy"));
		expect(moved("/settings?offer")).toEqual(to("/settings/providers"));
		expect(moved("/settings/providers?provider=toapis&x=1#y")).toEqual(
			to("/settings/providers/toapis"),
		);
	});

	test("an unknown provider, a missing one and every other path are left to the routes", () => {
		expect(moved("/settings/providers")).toBeNull();
		expect(moved("/settings/providers?provider=%2F%2Fevil.example")).toBeNull();
		expect(moved("/settings/providers?provider=Poyo")).toBeNull();
		expect(moved("/settings/providers?provider=__proto__")).toBeNull();
		expect(moved("/settings/privacy")).toBeNull();
		expect(moved("/settings/files/")).toBeNull();
		expect(moved("/settings/files/other")).toBeNull();
	});

	test("writes and data requests are never redirected", () => {
		expect(moved("/settings/files", "POST")).toBeNull();
		expect(moved("/settings/providers?provider=poyo", "POST")).toBeNull();
		expect(moved("/settings/files/state", "DELETE")).toBeNull();
		expect(moved("/settings/providers?provider=poyo", "GET", true)).toBeNull();
	});
});
