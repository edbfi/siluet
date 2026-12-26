import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { politeGet } from "./get";

const get = politeGet(["docs.example.com"]);
afterEach(() => mock.restore());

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
	for (const status of [403, 404, 429]) {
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
	reply(huge(), huge(), huge());
	expect(get("https://docs.example.com/a")).rejects.toThrow("too large");
});
