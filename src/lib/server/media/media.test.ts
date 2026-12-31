import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codeMs, createMedia } from "./media";
import { maxRangeBytes } from "./reply";

/** Larger than a reply that is read whole. */
const bytes = new Uint8Array(9 * 1024 * 1024).map((_, i) => i % 251);
const going = new AbortController().signal;
let directory: string;
let ended: AbortController;
let live: boolean;
let time: number;
let opened: number;
let closed: number;
beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "siluet-media-"));
	await writeFile(join(directory, "file"), bytes);
	ended = new AbortController();
	live = true;
	time = 1000;
	opened = closed = 0;
});
afterEach(() => rm(directory, { recursive: true, force: true }));

function create(type = "video/webm", name = "clip.webm", isLive = async () => live) {
	return createMedia(
		{
			find: async () => [{ id: "clip", name, size: bytes.length, savedAt: 0 }],
			async open(id) {
				if (id !== "clip") return null;
				const handle = await open(join(directory, "file"));
				opened++;
				const close = handle.close.bind(handle);
				handle.close = () => {
					closed++;
					return close();
				};
				return { name, type, size: bytes.length, handle };
			},
		},
		{ ended: () => ended.signal, isLive },
		{ shutdown: new AbortController().signal, now: () => time },
	);
}
const get = (range?: string, method = "GET") =>
	new Request("http://127.0.0.1/media/clip", { method, headers: range ? { range } : {} });
const reply = async (range?: string, method?: string) => {
	const response = await create().reply(get(range, method), "clip", "session");
	if (!response) throw new Error("Expected a reply.");
	return response;
};
// Bun decides some headers only when it sends the reply, so those are checked on the wire.
const server = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch: async (request) =>
		(await create().reply(request, "clip", "session")) ?? new Response(null, { status: 404 }),
});
afterAll(() => server.stop(true));

test("a whole file is private and inert", async () => {
	const response = await reply();
	expect(response.status).toBe(200);
	expect(Object.fromEntries(response.headers)).toMatchObject({
		"accept-ranges": "bytes",
		"cache-control": "private, no-store",
		"content-type": "video/webm",
		"cross-origin-resource-policy": "same-origin",
	});
	expect(response.headers.get("content-security-policy")).toContain("sandbox");
	expect(await response.bytes()).toEqual(bytes);
	expect(closed).toBe(1);
});

test.each([
	["bytes=10-19", 10, 19],
	["bytes=-5", bytes.length - 5, bytes.length - 1],
	["bytes=0-", 0, maxRangeBytes - 1],
	["bytes=100-", 100, maxRangeBytes + 99],
	["bytes=9000000-", 9_000_000, bytes.length - 1],
])("%s answers exactly bytes %i to %i", async (range, start, end) => {
	const response = await fetch(server.url, { headers: { range } });
	expect(response.status).toBe(206);
	expect(response.headers.get("content-range")).toBe(`bytes ${start}-${end}/${bytes.length}`);
	expect(response.headers.get("content-length")).toBe(String(end - start + 1));
	expect(await response.bytes()).toEqual(bytes.slice(start, end + 1));
	expect(closed).toBe(1);
});

test("an impossible range and a HEAD request send no body and close the file", async () => {
	const beyond = await reply(`bytes=${bytes.length}-`);
	expect(beyond.status).toBe(416);
	expect(beyond.headers.get("content-range")).toBe(`bytes */${bytes.length}`);
	const head = await reply(undefined, "HEAD");
	expect(head.headers.get("content-length")).toBe(String(bytes.length));
	expect(await head.text()).toBe("");
	expect(closed).toBe(2);
});

test.each(["image/svg+xml", "text/html", "constructor"])(
	"%s is only ever a download",
	async (type) => {
		const response = await create(type, 'naïve "file".svg').reply(get(), "clip", "session");
		expect(response?.headers.get("content-type")).toBe("application/octet-stream");
		expect(response?.headers.get("content-disposition")).toBe(
			"attachment; filename=\"na_ve _file_.svg\"; filename*=UTF-8''na%C3%AFve%20%22file%22.svg",
		);
		await response?.body?.cancel();
		expect(closed).toBe(1);
	},
);

test("a file stays closed when its session ends while that is asked", async () => {
	const media = create(undefined, undefined, async () => {
		ended.abort();
		return true;
	});
	expect(await media.reply(get(), "clip", "session")).toBeNull();
	expect(opened).toBe(0);
});

test.each(["session", "request"])("a small file is not sent once its %s ends", async (what) => {
	const request = new AbortController();
	let [reads, closes] = [0, 0];
	const handle = {
		async read(_: Uint8Array, _offset: number, length: number) {
			if (++reads === 2) (what === "session" ? ended : request).abort();
			return { bytesRead: length };
		},
		close: async () => void closes++,
	};
	const media = createMedia(
		{
			find: async () => [],
			open: async () => ({ name: "a.png", type: "image/png", size: 4 * 1024 * 1024, handle }),
		},
		{ ended: () => ended.signal, isLive: async () => true },
		{ shutdown: new AbortController().signal },
	);
	const { signal } = request;
	expect(await media.reply(new Request("http://127.0.0.1/", { signal }), "a", "one")).toBeNull();
	expect({ reads, closes }).toEqual({ reads: 2, closes: 1 });
});

test("an open file closes when its session ends", async () => {
	const response = await reply();
	const reader = response.body?.getReader();
	expect((await reader?.read())?.done).toBe(false);
	ended.abort();
	const drain = async () => {
		while (!(await reader?.read())?.done);
	};
	await expect(drain()).rejects.toThrow("closed");
	expect(closed).toBe(1);
});

test("an open file closes when its session runs out", async () => {
	jest.useFakeTimers();
	try {
		const response = await reply();
		const reader = response.body?.getReader();
		await reader?.read();
		jest.advanceTimersByTime(60_000);
		await Promise.resolve();
		expect(closed).toBe(0);
		live = false;
		jest.advanceTimersByTime(60_000);
		for (let i = 0; i < 5; i++) await Promise.resolve();
		expect(closed).toBe(1);
	} finally {
		jest.useRealTimers();
	}
});

test("a download code works once, for a minute, for its own file and live session", async () => {
	const media = create();
	const download = (code: string) => media.download(get("bytes=0-9"), code);
	const code = await media.createCode(["clip"], "session", going);
	const response = await download(code);
	expect(response?.status).toBe(200);
	expect(response?.headers.get("content-disposition")).toStartWith("attachment");
	expect(await response?.bytes()).toEqual(bytes);
	expect(await download(code)).toBeNull();
	expect(await download("guess")).toBeNull();
	await expect(media.createCode(["missing"], "session", going)).rejects.toThrow("cannot be read");
	const late = await media.createCode(["clip"], "session", going);
	time += codeMs;
	expect(await download(late)).toBeNull();
	const signedOut = await media.createCode(["clip"], "session", going);
	live = false;
	expect(await download(signedOut)).toBeNull();
	// One check for each code, and the one download.
	expect(opened).toBe(4);
	expect(closed).toBe(4);
});

test("a check of files ends with its session, and gives no code to a browser that has left", async () => {
	const checking = create().createCode(["clip"], "session", going);
	ended.abort();
	await expect(checking).rejects.toThrow("Your sign-in changed");
	expect(closed).toBe(opened);
});
