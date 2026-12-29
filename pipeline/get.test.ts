import { afterEach, beforeEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { politeGet } from "./get";
import type { Get } from "./source";

let get: Get;
beforeEach(() => {
	get = politeGet(["docs.example.com", "example.net"]);
});
afterEach(() => {
	mock.restore();
	setSystemTime();
});

function reply(...replies: Response[]) {
	const sleep = spyOn(Bun, "sleep").mockResolvedValue(undefined);
	const fetched = spyOn(globalThis, "fetch");
	for (const response of replies) fetched.mockResolvedValueOnce(response);
	return { fetched, sleep };
}

test("reads only the given hosts over HTTPS", async () => {
	const { fetched } = reply();
	for (const url of ["http://docs.example.com/a", "https://example.com/a", "file:///etc/hosts"])
		expect(get(url)).rejects.toThrow("Refused to read");
	expect(fetched).not.toHaveBeenCalled();
});

test("says who it is, and follows a redirect only to a given host", async () => {
	const to = (location: string) => new Response("", { status: 308, headers: { location } });
	const { fetched } = reply(to("/b"), new Response("two"), to("https://example.com/c"));
	expect(await get("https://docs.example.com/a")).toBe("two");
	expect(fetched.mock.calls.map(([url]) => String(url))).toEqual([
		"https://docs.example.com/a",
		"https://docs.example.com/b",
	]);
	expect(fetched.mock.calls[0]?.[1]).toMatchObject({
		redirect: "manual",
		headers: { "user-agent": "catalog-builder" },
	});
	expect(get("https://docs.example.com/a")).rejects.toThrow("Refused to read");
});

test("does not ask again after a clear answer", async () => {
	for (const status of [403, 404]) {
		const { fetched } = reply(new Response("", { status }));
		expect(await get("https://docs.example.com/a").catch((error) => error)).toMatchObject({
			status,
		});
		expect(fetched).toHaveBeenCalledTimes(1);
		mock.restore();
	}
});

test("tries again, then gives up", async () => {
	const busy = () => new Response("", { status: 503 });
	reply(busy(), new Response("ok"));
	expect(await get("https://docs.example.com/a")).toBe("ok");
	mock.restore();
	reply(busy(), busy(), busy());
	expect(get("https://docs.example.com/a")).rejects.toThrow("HTTP 503");
});

test("stops at an oversized reply", async () => {
	const huge = () => new Response(new Uint8Array(8_000_001));
	reply(huge());
	expect(get("https://docs.example.com/a")).rejects.toThrow("too large");
});

test("takes the break that a busy site asks for", async () => {
	const busy = (after: string) =>
		new Response("", { status: 429, headers: { "retry-after": after } });
	const { sleep } = reply(busy("20"), new Response("ok"));
	expect(await get("https://docs.example.com/a")).toBe("ok");
	expect(sleep.mock.calls.at(-1)?.[0]).toBeGreaterThan(19_000);
});

/** Every page of the first site gives this answer, and those of the other are fine. */
function answer(status: number, headers = {}) {
	const { fetched } = reply();
	fetched.mockImplementation((async (url: string) =>
		url.startsWith("https://docs.")
			? new Response("", { status, headers })
			: new Response("ok")) as unknown as typeof fetch);
	return fetched;
}
const pages = Array.from({ length: 40 }, (_, at) => `https://docs.example.com/${at}`);

test("leaves a site alone that asks for a long break or keeps refusing, but not the others", async () => {
	const busy = answer(429, { "retry-after": "3600" });
	const results = await Promise.allSettled(pages.map((url) => get(url)));
	expect(results.every(({ status }) => status === "rejected")).toBe(true);
	expect(busy.mock.calls.length).toBeLessThanOrEqual(4);
	expect(await get("https://example.net/a")).toBe("ok");

	mock.restore();
	get = politeGet(["docs.example.com"]);
	const refusing = answer(403);
	await Promise.allSettled(pages.map((url) => get(url)));
	expect(refusing.mock.calls.length).toBeLessThan(10);

	mock.restore();
	get = politeGet(["docs.example.com"]);
	const missing = answer(404);
	await Promise.allSettled(pages.map((url) => get(url)));
	expect(missing).toHaveBeenCalledTimes(40);
});

test("asks for a few pages at once, each a little after the last", async () => {
	const { sleep } = reply();
	setSystemTime(new Date("2030-01-01"));
	let open = 0;
	let most = 0;
	spyOn(globalThis, "fetch").mockImplementation((async () => {
		most = Math.max(most, ++open);
		await Promise.resolve();
		open--;
		return new Response("ok");
	}) as unknown as typeof fetch);
	const urls = Array.from({ length: 10 }, (_, at) => `https://docs.example.com/${at}`);
	expect(await Promise.all(urls.map(get))).toEqual(urls.map(() => "ok"));
	expect(most).toBeGreaterThan(1);
	expect(most).toBeLessThanOrEqual(4);
	expect(sleep.mock.calls.map(([ms]) => ms)).toEqual(urls.map((_, at) => at * 100));
});

test("leaves the rest of a slow site for another day", async () => {
	const { fetched } = reply(new Response("ok"));
	const start = Date.now();
	expect(await get("https://docs.example.com/a")).toBe("ok");
	setSystemTime(start + 9 * 60_000);
	await expect(get("https://docs.example.com/b")).rejects.toThrow("took too long");
	expect(fetched).toHaveBeenCalledTimes(1);
	// Another site has time of its own.
	fetched.mockResolvedValueOnce(new Response("prices"));
	expect(await get("https://example.net/prices")).toBe("prices");
});
