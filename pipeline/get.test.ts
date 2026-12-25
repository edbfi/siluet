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

test("follows no redirect and sends a token only when asked", async () => {
	const { fetched } = reply(new Response("one"), new Response("two"));
	expect(await get("https://docs.example.com/a")).toBe("one");
	expect(await get("https://docs.example.com/b", { token: "secret" })).toBe("two");
	const options = fetched.mock.calls.map(([, init]) => init);
	expect(options[0]).toMatchObject({
		redirect: "error",
		headers: { "user-agent": "catalog-builder" },
	});
	expect(options[0]?.headers).not.toHaveProperty("authorization");
	expect(options[1]?.headers).toHaveProperty("authorization", "Bearer secret");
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
