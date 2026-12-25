import { expect, test } from "bun:test";
import { DownloadError, openDownload } from "./download";
import type { Network } from "./network";

const link = "https://files.example.com/a.png?signature=private";
function fake(answers: Response[], addresses: Record<string, string> = {}) {
	const requests: { url: string; host: string | null }[] = [];
	const net: Network = {
		resolve: async (host) => addresses[host] ?? "93.184.216.34",
		async request(url, init) {
			requests.push({ url: url.href, host: new Headers(init.headers).get("host") });
			const next = answers.shift();
			if (!next) throw new Error("Connection reset");
			return next;
		},
	};
	return { net, requests };
}
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
const failure = async (work: Promise<unknown>) => {
	const error = await work.catch((e: unknown) => e);
	expect(error).toBeInstanceOf(DownloadError);
	expect(String(error)).not.toContain("private");
	return (error as DownloadError).reason;
};

test("a redirect is checked and pinned again", async () => {
	const { net, requests } = fake(
		[
			redirect("https://cdn.example.com/b.png"),
			new Response("data", { headers: { "content-length": "4" } }),
		],
		{ "cdn.example.com": "2606:4700:4700::1111" },
	);
	const { body, size } = await openDownload(link, { network: net });
	expect(size).toBe(4);
	expect(await new Response(body).text()).toBe("data");
	expect(requests).toEqual([
		{ url: "https://93.184.216.34/a.png?signature=private", host: "files.example.com" },
		{ url: "https://[2606:4700:4700::1111]/b.png", host: "cdn.example.com" },
	]);
});

test("no hop may lead into the local network or off HTTPS", async () => {
	for (const target of ["https://127.0.0.1/", "http://cdn.example.com/", "https://studio.local/"]) {
		const { net, requests } = fake([redirect(target), new Response("data")]);
		expect(await failure(openDownload(link, { network: net }))).toBe("unreachable");
		expect(requests).toHaveLength(1);
	}
	const { net, requests } = fake([new Response("data")], {
		"files.example.com": "169.254.169.254",
	});
	expect(await failure(openDownload(link, { network: net }))).toBe("unreachable");
	expect(requests).toEqual([]);
});

test("refusals, compressed replies, lost connections and redirect loops fail", async () => {
	const open = (...answers: Response[]) =>
		failure(openDownload(link, { network: fake(answers).net }));
	expect(await open(new Response(null, { status: 404 }))).toBe("refused");
	expect(await open(new Response("x", { headers: { "content-encoding": "gzip" } }))).toBe(
		"refused",
	);
	expect(await open()).toBe("unreachable");
	expect(await open(...Array.from({ length: 6 }, () => redirect(link)))).toBe("redirect");
});

test("a stop is passed on as itself", async () => {
	const signal = AbortSignal.abort(new Error("closing"));
	await expect(openDownload(link, { network: fake([]).net, signal })).rejects.toThrow("closing");
});
