import { describe, expect, test } from "bun:test";
import { dirname } from "node:path";
import type { RequestEvent } from "@sveltejs/kit";
import { Glob } from "bun";
import type { DoorState } from "../door";
import {
	admit,
	classify,
	fromOwnOrigin,
	isTooLarge,
	pageRoutes,
	selfCheckedRoutes,
} from "./admission";

const origin = new URL("http://127.0.0.1:4321");
function request(
	method: string,
	route: string | null,
	{ data = false, headers = {} }: { data?: boolean; headers?: Record<string, string> } = {},
) {
	const url = new URL(route ?? "/missing", origin);
	return {
		request: new Request(url, { method, headers: { host: origin.host, ...headers } }),
		route: { id: route },
		url,
		isDataRequest: data,
		locals: {},
	} as unknown as RequestEvent;
}

describe("the route tree", () => {
	const routes = (pattern: string) =>
		[...new Glob(pattern).scanSync("src/routes")].map((file) => {
			const directory = dirname(file);
			return directory === "." ? "/" : `/${directory}`;
		});

	test("the listed pages are exactly the routes with a page", () => {
		expect([...pageRoutes].sort()).toEqual(routes("**/+page.svelte").sort());
	});
	test("every endpoint needs a bearer, apart from those that check the request themselves", () => {
		const endpoints = routes("**/+server.ts");
		for (const route of endpoints)
			for (const method of ["GET", "HEAD", "POST", "PUT", "DELETE"]) {
				const kind = classify(method, route, false);
				if (route === "/healthz") expect(kind).toBe("health");
				else if (method === "POST" && selfCheckedRoutes.has(route))
					expect(kind).toBe("self-checked");
				else expect([route, method, kind]).toEqual([route, method, "private"]);
			}
		for (const route of selfCheckedRoutes) expect(endpoints).toContain(route);
	});
	test("pages are public shells, while their data and actions are private", () => {
		for (const route of pageRoutes) {
			expect(classify("GET", route, false)).toBe("document");
			expect(classify("POST", route, false)).toBe("private");
			expect(classify("GET", route, true)).toBe(
				route === "/setup" || route === "/sign-in" ? "public-data" : "private",
			);
		}
		expect(classify("GET", null, false)).toBe("document");
		expect(classify("GET", null, true)).toBe("private");
	});
	test("every page has a load, so opening it asks for data that needs a session", () => {
		const loads = new Set([...routes("**/+page.server.ts"), ...routes("**/+layout.server.ts")]);
		for (const route of routes("**/+page.svelte"))
			expect([route, loads.has(route)]).toEqual([route, true]);
	});
});

describe("the request's origin", () => {
	const allowed = (...args: Parameters<typeof request>) => fromOwnOrigin(request(...args), origin);
	const own = { origin: origin.origin };

	test("another host, or a change without this exact origin, is refused", () => {
		expect(allowed("GET", "/")).toBe(true);
		expect(allowed("GET", "/", { headers: { host: "localhost:4321" } })).toBe(false);
		expect(allowed("GET", "/", { headers: { host: "127.0.0.1:4322" } })).toBe(false);
		expect(allowed("POST", "/owner/claim", { headers: own })).toBe(true);
		for (const origin of [undefined, "null", "http://127.0.0.1:4322", "http://localhost:4321"])
			expect(allowed("POST", "/owner/claim", { headers: origin ? { origin } : {} })).toBe(false);
	});
	test("another site or port can open a page but load nothing else", () => {
		for (const site of ["cross-site", "same-site"]) {
			const headers = { "sec-fetch-site": site };
			expect(allowed("GET", "/gallery", { headers })).toBe(true);
			expect(allowed("GET", "/gallery", { headers, data: true })).toBe(false);
			expect(allowed("GET", "/media/[id]", { headers })).toBe(false);
			expect(allowed("POST", "/download", { headers: { ...headers, ...own } })).toBe(false);
		}
		expect(allowed("GET", "/media/[id]", { headers: { "sec-fetch-site": "same-origin" } })).toBe(
			true,
		);
		expect(allowed("GET", "/media/[id]", { headers: { origin: "http://127.0.0.1:4322" } })).toBe(
			false,
		);
	});
});

test("only a file's own route takes a large body, or one that does not state its length", () => {
	const send = (route: string, length?: number) => {
		const event = request("POST", route);
		const headers = length === undefined ? undefined : { "content-length": String(length) };
		const body = new Response("x").body;
		return isTooLarge({
			...event,
			request: new Request(event.url, { method: "POST", headers, body }),
		} as RequestEvent);
	};
	for (const route of ["/download", "/owner/sign-in", "/send", "/media/[id]/poster"])
		expect([send(route, 512 * 1024), send(route, 512 * 1024 + 1), send(route)]).toEqual([
			false,
			true,
			true,
		]);
	expect(send("/attachments/[id]", 100 * 1024 * 1024)).toBe(false);
	expect(isTooLarge(request("POST", "/owner/sign-out"))).toBe(false);
});

describe("admission", () => {
	const id = "7d4f3f0e-2a1b-4c5d-8e9f-0a1b2c3d4e5f";
	/** A door in one state. Its one live bearer is `live`. */
	function harness(
		state: DoorState = "open",
		{ recovery = false, during }: { recovery?: boolean; during?: DoorState } = {},
	) {
		const peeks: boolean[] = [];
		let uses = 0;
		const access = {
			async session(bearer: string | null, { peek = false } = {}) {
				peeks.push(peek);
				if (during) door.state = during;
				return bearer === "live" ? { digest: "session" } : null;
			},
		};
		const door = {
			id,
			state,
			hasOwner: state !== "unclaimed",
			access: state === "opening" || state === "open" ? access : null,
			recovery: recovery ? {} : null,
			studio: state === "open" || state === "finishing" ? {} : null,
			use: () => uses++,
		} as unknown as Parameters<typeof admit>[2] & { state: DoorState };
		const send = async (...args: Parameters<typeof request>) => {
			const event = request(...args);
			const response = await admit(
				event,
				(_event, options) => {
					const html = options?.transformPageChunk?.({ html: "%siluet.installation%", done: true });
					return new Response((html as string | undefined) ?? "resolved");
				},
				door,
			);
			return { response, session: event.locals.session };
		};
		return { send, peeks, uses: () => uses };
	}
	const bearer = (value: string) => ({ headers: { authorization: `Bearer ${value}` } });

	test("a page is a shell that names the installation", async () => {
		const { response } = await harness().send("GET", "/gallery");
		expect(await response.text()).toBe(id);
		expect(response.headers.get("cross-origin-opener-policy")).toBe("same-origin");
	});
	test("private requests get the live session, or are told where to sign in", async () => {
		const { send, peeks, uses } = harness();
		expect(
			(await send("GET", "/gallery", { data: true, ...bearer("live") })).session,
		).toMatchObject({
			digest: "session",
		});
		const { authorization } = bearer("live").headers;
		await send("GET", "/activity", { headers: { authorization, "x-siluet-automatic": "true" } });
		expect(peeks).toEqual([false, true]);
		expect(uses()).toBe(1);
		// Whoever has no session cannot keep the studio open.
		await send("GET", "/activity", bearer("old"));
		expect(uses()).toBe(1);
		const anonymous = (await send("GET", "/media/[id]")).response;
		expect(anonymous.status).toBe(401);
		expect(anonymous.headers.get("www-authenticate")).toBe("Bearer");
		expect(await anonymous.json()).toMatchObject({ location: "/sign-in" });
		const stale = (await send("POST", "/settings/security", bearer("old"))).response;
		expect(stale.headers.get("www-authenticate")).toBe('Bearer error="invalid_token"');
		expect(await stale.json()).toEqual({ type: "redirect", status: 303, location: "/sign-in" });
	});
	test("Setup exists only until there is an owner", async () => {
		expect((await harness().send("GET", "/setup")).response.status).toBe(404);
		expect((await harness().send("GET", "/setup", { data: true })).response.status).toBe(404);
		const { send } = harness("unclaimed");
		expect((await send("GET", "/setup")).response.status).toBe(200);
		expect(await (await send("GET", "/", { data: true })).response.json()).toMatchObject({
			location: "/setup",
		});
	});
	const closedReason = async (response: Response) => [
		response.status,
		(await response.json()).reason,
		response.headers.get("www-authenticate"),
	];
	test.each(["locked", "finishing"] as const)(
		"a studio that is %s asks a tab for the password, and answers nothing else",
		async (state) => {
			const { send } = harness(state);
			for (const [method, route] of [
				["GET", "/activity"],
				["POST", "/send"],
				["GET", "/media/[id]"],
				["POST", "/settings/security"],
			] as const)
				expect(await closedReason((await send(method, route, bearer("old"))).response)).toEqual([
					423,
					state,
					null,
				]);
			expect(await closedReason((await send("POST", "/download")).response)).toEqual([
				423,
				state,
				null,
			]);
			// A tab without a session goes to the sign-in page, which is there.
			expect(await (await send("GET", "/activity")).response.json()).toMatchObject({
				location: "/sign-in",
			});
			expect((await send("GET", "/sign-in", { data: true })).response.status).toBe(200);
			expect((await send("POST", "/owner/sign-in")).response.status).toBe(200);
			expect((await send("GET", "/healthz")).response.status).toBe(200);
		},
	);
	test("until the recovery key is saved, a session reaches only that step", async () => {
		const { send } = harness("opening", { recovery: true });
		for (const route of ["/recovery-key", "/owner/session"])
			expect((await send("GET", route, { data: true, ...bearer("live") })).response.status).toBe(
				200,
			);
		expect((await send("GET", "/recovery-key", { data: true })).response.status).toBe(401);
		expect(await closedReason((await send("GET", "/activity", bearer("live"))).response)).toEqual([
			423,
			"recovery-key",
			null,
		]);
	});
	test.each(["locking", "finishing"] as const)(
		"a request that waits for its session while the state becomes %s is not let in",
		async (during) => {
			const { send, uses } = harness("open", { during });
			const { response, session } = await send("POST", "/send", bearer("live"));
			expect(await closedReason(response)).toEqual([423, during, null]);
			expect([session, uses()]).toEqual([null, 0]);
		},
	);
	test("while Siluet locks, every request is told so", async () => {
		const { send } = harness("locking");
		expect((await send("GET", "/healthz")).response.status).toBe(503);
		expect((await send("GET", "/gallery")).response.status).toBe(503);
		for (const route of ["/activity", "/owner/resume", "/owner/sign-in", "/download"])
			expect(
				(await closedReason((await send("POST", route, bearer("live"))).response)).slice(0, 2),
			).toEqual([423, "locking"]);
	});
});
