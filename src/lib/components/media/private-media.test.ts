import { afterAll, afterEach, expect, test } from "bun:test";
import { galleryImageLimits } from "#lib/shared/gallery/limits.ts";
import { setSessionClient } from "#lib/shared/owner/session-client.ts";
import { capturePoster } from "../gallery/capture-poster";
import { videoSource } from "../gallery/video-source";
import {
	downloadCap,
	downloadPrivate,
	exportOnMachine,
	type MediaKind,
	MediaUnavailable,
	mediaLimits,
	privateSource,
	readCap,
	readPrivate,
	readVideoRange,
	scaleLimitsForTests,
} from "./private-media";

// The tab's media limits ([browser key sessions](../../../../docs/SPEC-browser-key.md#media)):
// four reads at a time and 594 MiB held, against a fake studio whose answers the test releases.
// Images are the largest kind (257 MiB, the 8K profile's), so the cases read them. A standard
// image is 80 MiB, and three files of a third of the cap (198 MiB) fill it.
// The tab enforces every byte limit divided by `scale`, so the cases hold KiB, not GiB, of blobs
// in the same ratios. Titles and comments name production sizes; `MiB` is one at this scale.
const productionMiB = 1024 * 1024;
const scale = 1024;
const restoreLimits = scaleLimitsForTests(scale);
const MiB = productionMiB / scale;
const limitOf = (kind: MediaKind) => mediaLimits[kind] / scale;
const image = limitOf("image");
const standard = galleryImageLimits.bytes / scale;
const cap = readCap / scale;
const third = cap / 3;
// Zeroed and never written, so only the bytes a test's blobs copy become resident.
const bytes = new Uint8Array(image);
let session: string | null = "s1";
let remountKey = 0;
let leaving = false;
const listeners = new Set<() => void>();
/** Drop the tab's per-session work, as a sign-out or session change does. */
function remount() {
	remountKey++;
	for (const listener of listeners) listener();
}
setSessionClient({
	subscribe(listener: () => void) {
		listeners.add(listener);
		listener();
		return () => listeners.delete(listener);
	},
	get leaving() {
		return leaving;
	},
	bound: () => (session ? { sessionId: session, loginId: "l" } : null),
	get remountKey() {
		return remountKey;
	},
} as never);
let clicks = 0;

type Call = { src: string; init: RequestInit & { siluetSession?: string }; answer: () => void };
let calls: Call[] = [];
/** Each fetch waits for its `answer()`, then declares its size and streams once its body is released. */
const sizes = new Map<string, number>();
const bodies = new Map<string, () => void>();
/** Sources whose answer declares no length. */
const undeclared = new Set<string>();
/** Sources whose answer sends these headers instead of a `Content-Length` of its size. */
const declared = new Map<string, Record<string, string>>();
/** Sources whose body stays open after its bytes until the reader cancels it. */
const unending = new Set<string>();
/** Sources whose body the reader cancelled. */
const cancelled = new Set<string>();
// Bun shares globals across test files; the originals come back after this one.
const originals = { fetch: globalThis.fetch, document: globalThis.document };
const observer = "IntersectionObserver" in globalThis;
const visibility = new WeakMap<object, (visible: boolean) => void>();
const responses = new Map<string, Response>();
afterAll(() => {
	restoreLimits();
	Object.assign(globalThis, originals);
	if (!observer) Reflect.deleteProperty(globalThis, "IntersectionObserver");
});
globalThis.fetch = ((input: RequestInfo | URL, init: Call["init"] = {}) => {
	const src = String(input);
	const { promise, resolve } = Promise.withResolvers<void>();
	calls.push({ src, init, answer: resolve });
	return promise.then(() => {
		init.signal?.throwIfAborted();
		const reply = responses.get(src);
		if (reply) return reply;
		const size = sizes.get(src) ?? 1;
		const streamed = Promise.withResolvers<void>();
		bodies.set(src, streamed.resolve);
		if (!sizes.has(src)) streamed.resolve();
		let sent = false;
		const body = new ReadableStream<Uint8Array>({
			async pull(controller) {
				if (sent) return new Promise<void>(() => {});
				await streamed.promise;
				sent = true;
				controller.enqueue(size > bytes.length ? new Uint8Array(size) : bytes.subarray(0, size));
				if (!unending.has(src)) controller.close();
			},
			cancel() {
				cancelled.add(src);
			},
		});
		const headers: Record<string, string> =
			declared.get(src) ?? (undeclared.has(src) ? {} : { "content-length": String(size) });
		return new Response(body, { headers });
	});
}) as typeof fetch;
Object.assign(globalThis, {
	IntersectionObserver: class {
		constructor(private callback: (entries: { isIntersecting: boolean }[]) => void) {}
		observe(element: object) {
			visibility.set(element, (visible) => this.callback([{ isIntersecting: visible }]));
		}
		disconnect() {}
	},
	document: {
		createElement: () => ({
			click() {
				clicks++;
			},
			remove() {},
		}),
		body: { append() {} },
	},
});

const tick = () => Bun.sleep(1);
/** Show `src` in a fake element; resolves once its blob is attached or the element is cleared. */
function show(src: string) {
	const element = {
		src: "",
		removeAttribute() {
			element.src = "";
		},
	};
	const cleanup = privateSource(src, "image/png", "image")(element as never) as () => void;
	cleanups.push(cleanup);
	return element;
}
let cleanups: (() => void)[] = [];
afterEach(async () => {
	for (const call of calls) call.answer();
	for (const body of bodies.values()) body();
	await tick();
	for (const cleanup of cleanups) cleanup();
	cleanups = [];
	calls = [];
	sizes.clear();
	responses.clear();
	bodies.clear();
	undeclared.clear();
	declared.clear();
	unending.clear();
	cancelled.clear();
	session = "s1";
	remountKey = 0;
	leaving = false;
	clicks = 0;
});

test("an aborted waiter leaves the queue at once and the next waiter gets the freed read", async () => {
	const first = Array.from({ length: 4 }, (_, i) =>
		readPrivate(`/a${i}`, "image/png", "image", new AbortController().signal),
	);
	await tick();
	expect(calls).toHaveLength(4);
	const stopped = new AbortController();
	const aborted = readPrivate("/aborted", "image/png", "image", stopped.signal);
	const next = readPrivate("/next", "image/png", "image", new AbortController().signal);
	stopped.abort();
	await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
	calls[0].answer();
	await first[0];
	await tick();
	expect(calls.map((call) => call.src)).toEqual(["/a0", "/a1", "/a2", "/a3", "/next"]);
	for (const call of calls) call.answer();
	await Promise.all([...first, next]);
});

test("a queued read keeps the session it was asked under, even if the tab moves on", async () => {
	const first = Array.from({ length: 4 }, (_, i) =>
		readPrivate(`/b${i}`, "image/png", "image", new AbortController().signal),
	);
	const queued = readPrivate("/queued", "image/png", "image", new AbortController().signal);
	await tick();
	session = "s2";
	calls[0].answer();
	await first[0];
	await tick();
	expect(calls.at(-1)).toMatchObject({ src: "/queued", init: { siluetSession: "s1" } });
	for (const call of calls) call.answer();
	await Promise.all([...first, queued]);
});

/** Answer every request, including those the answers let start. */
async function drain() {
	for (let i = 0; i < 8; i++) {
		for (const call of calls) call.answer();
		await tick();
	}
}

/** Answer `src`'s request, then stream its body. */
async function deliver(src: string) {
	calls.find((call) => call.src === src)?.answer();
	await tick();
	bodies.get(src)?.();
	await tick();
}

test("the per-tab cap is 594 MiB, two of the largest images and a standard one, and downloads pin at most 337 MiB", () => {
	const largest = Math.max(...Object.values(mediaLimits));
	const standardImage = galleryImageLimits.bytes;
	expect(largest).toBe(mediaLimits.image);
	expect(mediaLimits.image).toBe(257 * productionMiB);
	expect(readCap).toBe(594 * productionMiB);
	expect(readCap).toBe(2 * largest + standardImage);
	expect(downloadCap).toBe(readCap - largest);
	expect(downloadCap).toBe(337 * productionMiB);
	// A held standard download never blocks the largest image's.
	expect(downloadCap).toBeGreaterThanOrEqual(mediaLimits.image + standardImage);
	expect(readCap / 3).toBe(198 * productionMiB);
	// The cases below keep these ratios at their scale.
	expect([cap, image, standard, third]).toEqual([594, 257, 80, 198].map((n) => n * MiB));
	// Independent of `thumbnailByteLimit`, so raising the thumbnail cap fails here.
	expect(mediaLimits.thumbnail).toBe(256 * 1024);
});

test.each([
	[0, "positive integer"],
	[-1024, "positive integer"],
	[1.5, "positive integer"],
	[Number.NaN, "positive integer"],
	[Number.POSITIVE_INFINITY, "positive integer"],
	[1000, "Uneven"],
])("a test scale of %p is refused", (divisor, message) => {
	const refuse = () => scaleLimitsForTests(divisor);
	expect(refuse).toThrow(RangeError);
	expect(refuse).toThrow(message);
});

test("reads in flight count against the tab's 594 MiB, evicting the least recently visible file", async () => {
	for (const src of ["/v1", "/v2", "/v3", "/v4"]) sizes.set(src, third);
	const v1 = show("/v1");
	const v2 = show("/v2");
	await tick();
	await deliver("/v1");
	await deliver("/v2");
	expect([v1.src, v2.src].every(Boolean)).toBe(true);
	// Two more declare 198 MiB each; until their bodies arrive the tab already holds 792 MiB.
	show("/v3");
	show("/v4");
	await tick();
	for (const src of ["/v3", "/v4"]) calls.find((call) => call.src === src)?.answer();
	await tick();
	expect(v1.src).toBe("");
	expect(v2.src).not.toBe("");
});

// Bun can still have server timers from crash simulations in this process.
function captureLinkExpiry(revoke: (() => void)[]) {
	const original = globalThis.setTimeout;
	globalThis.setTimeout = ((callback: () => void, delay?: number, ...args: unknown[]) =>
		delay === 60_000 ? revoke.push(callback) : original(callback, delay, ...args)) as never;
	return () => {
		globalThis.setTimeout = original;
	};
}

test("a download's blob counts until its link is revoked", async () => {
	const revoke: (() => void)[] = [];
	const restore = captureLinkExpiry(revoke);
	try {
		sizes.set("/download", third);
		const download = downloadPrivate("/download", "image/png", "image", "a.png");
		await tick();
		await deliver("/download");
		await download;
	} finally {
		restore();
	}
	const showAll = async (sources: string[]) => {
		const shown = sources.map((src) => show(src));
		await tick();
		for (const src of sources) await deliver(src);
		return shown;
	};
	for (const src of ["/w1", "/w2", "/w3", "/x1", "/x2", "/x3"]) sizes.set(src, third);
	// 198 MiB still linked plus three shown files: the first shown one gives way.
	const shown = await showAll(["/w1", "/w2", "/w3"]);
	expect(shown.map((element) => element.src !== "")).toEqual([false, true, true]);
	for (const cleanup of cleanups.splice(0)) cleanup();
	// Once the link is revoked, three files fit.
	expect(revoke).toHaveLength(1);
	revoke[0]();
	const after = await showAll(["/x1", "/x2", "/x3"]);
	expect(after.map((element) => element.src !== "")).toEqual([true, true, true]);
});

test("downloads past their 337 MiB share wait for an earlier link to be revoked", async () => {
	const revoke: (() => void)[] = [];
	const restore = captureLinkExpiry(revoke);
	try {
		const passed = { "/d1": image, "/d2": standard, "/d3": standard, "/kept": image };
		for (const [src, size] of Object.entries(passed)) sizes.set(src, size);
		for (const src of ["/d1", "/d2"] as const) {
			const download = downloadPrivate(src, "image/png", "image", "a.png", passed[src]);
			await tick();
			await deliver(src);
			await download;
		}
		// Two links hold 337 MiB, leaving 257 MiB for a shown image: the third download sends
		// nothing and evicts nothing while it waits.
		const shown = show("/kept");
		await tick();
		await deliver("/kept");
		const third = downloadPrivate("/d3", "image/png", "image", "a.png", standard);
		await tick();
		expect(revoke).toHaveLength(2);
		expect(calls.some((call) => call.src === "/d3")).toBe(false);
		expect(shown.src).not.toBe("");
		revoke[0]();
		await tick();
		await deliver("/d3");
		await third;
		expect(revoke).toHaveLength(3);
		for (const link of revoke.slice(1)) link();
	} finally {
		restore();
	}
});

test("one shown 257 MiB image, a 257 MiB and an 80 MiB download proceed, and a third waits within the cap", async () => {
	await withLinks(async (revoke) => {
		const passed = { "/dl1": image, "/dl2": standard, "/dl3": standard };
		for (const [src, size] of Object.entries({ ...passed, "/shown": image })) sizes.set(src, size);
		const shown = show("/shown");
		await tick();
		await deliver("/shown");
		const downloads = (["/dl1", "/dl2", "/dl3"] as const).map((src) =>
			downloadPrivate(src, "image/png", "image", "a.png", passed[src]),
		);
		await tick();
		expect(calls.map((call) => call.src)).toEqual(["/shown", "/dl1", "/dl2"]);
		for (const src of ["/dl1", "/dl2"]) await deliver(src);
		await Promise.all(downloads.slice(0, 2));
		// 257 MiB shown and 337 MiB linked fill the 594 MiB cap; the third download sends nothing.
		expect(shown.src).not.toBe("");
		expect(clicks).toBe(2);
		expect(calls.some((call) => call.src === "/dl3")).toBe(false);
		revoke[0]();
		await tick();
		await deliver("/dl3");
		await downloads[2];
		expect([clicks, shown.src !== ""]).toEqual([3, true]);
	});
});

test("a read that declares no length reserves its kind's whole limit", async () => {
	for (const src of ["/u1", "/u2"]) sizes.set(src, standard);
	const u1 = show("/u1");
	const u2 = show("/u2");
	await tick();
	await deliver("/u1");
	await deliver("/u2");
	sizes.set("/unknown", 1);
	undeclared.add("/unknown");
	show("/unknown");
	await tick();
	calls.find((call) => call.src === "/unknown")?.answer();
	await tick();
	// 160 MiB shown plus 257 MiB reserved fits; the shown files stay.
	expect([u1.src, u2.src].every(Boolean)).toBe(true);
	sizes.set("/next", image);
	show("/next");
	await tick();
	calls.find((call) => call.src === "/next")?.answer();
	await tick();
	// The next 257 MiB evicts the least recently visible shown file.
	expect(u1.src).toBe("");
	expect(u2.src).not.toBe("");
});

// The Gallery's image GET streams its body, and Bun then drops a set `Content-Length`; it
// declares the verified length as `X-Siluet-Length` instead, which the tab prefers.
const siluet = (length: number | string, extra: Record<string, string> = {}) => ({
	"x-siluet-length": String(length),
	...extra,
});

test("twelve 2 MiB tiles declared only by X-Siluet-Length all stay shown", async () => {
	const tiles = Array.from({ length: 12 }, (_, i) => {
		const src = `/tile${i}`;
		sizes.set(src, 2 * MiB);
		declared.set(src, siluet(2 * MiB));
		return show(src);
	});
	// Answer every request before its body streams, so four reads are in flight at once.
	for (let round = 0; round < 6; round++) {
		for (const call of calls) call.answer();
		await tick();
		for (const body of bodies.values()) body();
		await tick();
	}
	expect(calls).toHaveLength(12);
	expect(tiles.filter((tile) => tile.src !== "")).toHaveLength(12);
});

test.each([
	["longer", 40 * MiB + 1],
	["shorter", 40 * MiB - 1],
])("a body %s than its X-Siluet-Length fails and releases its reservation", async (_, size) => {
	sizes.set("/mismatch", size);
	declared.set("/mismatch", siluet(40 * MiB));
	// A longer body is cancelled at its first extra byte; a shorter one fails when it ends.
	if (size > 40 * MiB) unending.add("/mismatch");
	const read = readPrivate("/mismatch", "image/png", "image", new AbortController().signal);
	const failure = read.catch((error: unknown) => error);
	await tick();
	await deliver("/mismatch");
	expect(await failure).toBeInstanceOf(TypeError);
	expect(cancelled.has("/mismatch")).toBe(size > 40 * MiB);
	// A leaked 40 MiB would leave no room for three 198 MiB files.
	const shown = ["/r1", "/r2", "/r3"].map((src) => {
		sizes.set(src, third);
		return show(src);
	});
	await tick();
	for (const src of ["/r1", "/r2", "/r3"]) await deliver(src);
	expect(shown.every((element) => element.src !== "")).toBe(true);
});

test("an X-Siluet-Length over the kind's limit is unavailable and cancels the body", async () => {
	sizes.set("/huge", 1);
	declared.set("/huge", siluet(image + 1, { "content-length": "1" }));
	unending.add("/huge");
	const read = readPrivate("/huge", "image/png", "image", new AbortController().signal);
	const failure = read.catch((error: unknown) => error);
	await tick();
	await deliver("/huge");
	expect(await failure).toBeInstanceOf(MediaUnavailable);
	expect(cancelled.has("/huge")).toBe(true);
});

/**
 * Show two files that leave exactly an image's 257 MiB of the cap, answer `src` with its body
 * held, then answer a 1-byte read: it evicts the older shown file only if `src` reserved 257 MiB.
 */
async function reservesWhole(src: string, headers: Record<string, string>, size: number) {
	for (const shown of ["/s1", "/s2"]) sizes.set(shown, (cap - image) / 2);
	const s1 = show("/s1");
	const s2 = show("/s2");
	await tick();
	await deliver("/s1");
	await deliver("/s2");
	sizes.set(src, size);
	declared.set(src, headers);
	show(src);
	await tick();
	calls.find((call) => call.src === src)?.answer();
	await tick();
	sizes.set("/byte", 1);
	declared.set("/byte", siluet(1, { "content-length": "1" }));
	show("/byte");
	await tick();
	calls.find((call) => call.src === "/byte")?.answer();
	await tick();
	expect(s2.src).not.toBe("");
	return s1.src === "";
}

test.each(["", "2 MiB", "-1", "1.5", "0x10"])(
	"a malformed X-Siluet-Length %p reserves the kind's limit, never the Content-Length",
	async (value) => {
		expect(await reservesWhole("/malformed", siluet(value, { "content-length": "1" }), 1)).toBe(
			true,
		);
	},
);

test("with both headers, X-Siluet-Length decides the reservation", async () => {
	expect(await reservesWhole("/both", siluet(image, { "content-length": "1" }), image)).toBe(true);
});

test("a download without a size reserves the image limit, and its share shrinks to its X-Siluet-Length", async () => {
	await withLinks(async () => {
		sizes.set("/small", 2 * MiB);
		declared.set("/small", siluet(2 * MiB));
		sizes.set("/next", image);
		const downloads = ["/small", "/next"].map((src) =>
			downloadPrivate(src, "image/png", "image", "a.png"),
		);
		await tick();
		// Two 257 MiB reservations are past the 337 MiB share, so the second waits.
		expect(calls.map((call) => call.src)).toEqual(["/small"]);
		calls.find((call) => call.src === "/small")?.answer();
		await tick();
		// The small one now holds 2 MiB, which leaves room for 257 MiB.
		expect(calls.map((call) => call.src)).toEqual(["/small", "/next"]);
		for (const src of ["/small", "/next"]) await deliver(src);
		await Promise.all(downloads);
	});
});

/** Run `body` with link timers captured instead of scheduled, then revoke every link. */
async function withLinks(body: (revoke: (() => void)[]) => Promise<void>) {
	const revoke: (() => void)[] = [];
	const restore = captureLinkExpiry(revoke);
	try {
		await body(revoke);
	} finally {
		restore();
		for (const link of revoke.splice(0)) link();
	}
}

test("a read that eviction cannot make room for waits without evicting what is shown", async () => {
	await withLinks(async () => {
		await fill(...fullShare);
		sizes.set("/shown", 40 * MiB);
		const shown = show("/shown");
		await tick();
		await deliver("/shown");
		sizes.set("/streaming", 40 * MiB);
		show("/streaming");
		await tick();
		calls.find((call) => call.src === "/streaming")?.answer();
		await tick();
		// 337 MiB of links, 40 shown and 40 streaming: evicting the shown file cannot fit 257 more.
		sizes.set("/waiting", image);
		show("/waiting");
		await tick();
		calls.find((call) => call.src === "/waiting")?.answer();
		await tick();
		expect(shown.src).not.toBe("");
	});
});

test("a download whose session ended while it waited saves nothing, and a second click joins the first", async () => {
	await withLinks(async () => {
		sizes.set("/mine", standard);
		const first = downloadPrivate("/mine", "image/png", "image", "a.png");
		const second = downloadPrivate("/mine", "image/png", "image", "a.png");
		expect(second).toBe(first);
		await tick();
		expect(calls.filter((call) => call.src === "/mine")).toHaveLength(1);
		remount();
		await deliver("/mine");
		await first;
		expect(clicks).toBe(0);
	});
});

test("eviction skips a shown file a download link still holds, which would free nothing", async () => {
	await withLinks(async () => {
		for (const src of ["/p1", "/p2", "/p3", "/n"]) sizes.set(src, third);
		const p1 = show("/p1");
		await tick();
		await deliver("/p1");
		const p2 = show("/p2");
		await tick();
		await deliver("/p2");
		const p3 = show("/p3");
		await tick();
		await deliver("/p3");
		// The oldest shown file is also being downloaded.
		await downloadPrivate("/p1", "image/png", "image", "a.png");
		show("/n");
		await tick();
		calls.find((call) => call.src === "/n")?.answer();
		await tick();
		expect([p1.src !== "", p2.src !== "", p3.src !== ""]).toEqual([true, false, true]);
	});
});

test("a click after a remount starts its own download instead of joining the old one", async () => {
	await withLinks(async () => {
		// Each passes its 1-byte size, so both shares fit while the old one still reads.
		const old = downloadPrivate("/again", "image/png", "image", "a.png", 1);
		await tick();
		remount();
		const fresh = downloadPrivate("/again", "image/png", "image", "a.png", 1);
		expect(fresh).not.toBe(old);
		await tick();
		expect(calls.filter((call) => call.src === "/again")).toHaveLength(2);
		for (const call of calls) call.answer();
		await Promise.all([old, fresh]);
		expect(clicks).toBe(1);
	});
});

test("a download that finishes while the tab is leaving saves nothing", async () => {
	await withLinks(async () => {
		sizes.set("/late", 1);
		const download = downloadPrivate("/late", "image/png", "image", "a.png");
		await tick();
		leaving = true;
		await deliver("/late");
		await download;
		expect(clicks).toBe(0);
	});
});

// Shown files keep priority over a second download, but a download never starves behind them.
test("while a download reads, a shown file waiting for a read goes ahead of a further download", async () => {
	await withLinks(async () => {
		// Each passes its 1-byte size, so both downloads' shares fit.
		const reading = downloadPrivate("/reading", "image/png", "image", "a.png", 1);
		await tick();
		const first = Array.from({ length: 3 }, (_, i) =>
			readPrivate(`/q${i}`, "image/png", "image", new AbortController().signal),
		);
		await tick();
		const download = downloadPrivate("/later", "image/png", "image", "a.png", 1);
		await tick();
		show("/tile");
		await tick();
		calls[1].answer();
		await first[0];
		await tick();
		expect(calls.map((call) => call.src).slice(4)).toEqual(["/tile"]);
		calls[2].answer();
		await first[1];
		await tick();
		expect(calls.map((call) => call.src).slice(4)).toEqual(["/tile", "/later"]);
		for (const call of calls) call.answer();
		await Promise.all([...first, reading, download]);
	});
});

test("with no download reading, the oldest waiting download takes the next free read", async () => {
	await withLinks(async () => {
		let n = 0;
		const shown: Promise<Blob>[] = [];
		const read = () => {
			const read = readPrivate(`/r${n++}`, "image/png", "image", new AbortController().signal);
			shown.push(read);
			return read;
		};
		for (let i = 0; i < 4; i++) read();
		await tick();
		const download = downloadPrivate("/starved", "image/png", "image", "a.png");
		// The display queue never empties: another shown read waits whenever one ends.
		for (let i = 0; i < 4; i++) {
			read();
			await tick();
			calls[i].answer();
			await tick();
		}
		expect(calls.some((call) => call.src === "/starved")).toBe(true);
		await drain();
		await download;
		expect(clicks).toBe(1);
		await Promise.all(shown);
	});
});

test("downloads hold at most three of the tab's four reads, so a shown file always gets one", async () => {
	await withLinks(async () => {
		// Staged files' 32,000,000-byte limit lets four downloads' shares fit; only reads are short.
		const downloads = ["/g1", "/g2", "/g3", "/g4"].map((src) =>
			downloadPrivate(src, "image/png", "staged", "a.png"),
		);
		await tick();
		expect(calls.map((call) => call.src)).toEqual(["/g1", "/g2", "/g3"]);
		const seen = show("/seen");
		await tick();
		expect(calls.map((call) => call.src)).toEqual(["/g1", "/g2", "/g3", "/seen"]);
		await deliver("/seen");
		expect(seen.src).not.toBe("");
		// The free read stays with shown files while three downloads are still reading.
		expect(calls).toHaveLength(4);
		calls[0].answer();
		await downloads[0];
		await tick();
		expect(calls.at(-1)?.src).toBe("/g4");
		for (const call of calls) call.answer();
		await Promise.all(downloads);
	});
});

test("a shown file is linked for download only within the downloads' share", async () => {
	await withLinks(async (revoke) => {
		await fill(...fullShare);
		sizes.set("/big", standard);
		show("/big");
		await tick();
		await deliver("/big");
		const reads = calls.length;
		const download = downloadPrivate("/big", "image/png", "image", "a.png");
		await tick();
		expect([clicks, revoke.length]).toEqual([2, 2]);
		revoke.shift()?.();
		await download;
		// The shown blob was reused, not read again.
		expect([clicks, calls.length]).toEqual([3, reads]);
	});
});

test("a download keeps the session it was clicked under while it waits for its share", async () => {
	await withLinks(async (revoke) => {
		await fill(...fullShare);
		sizes.set("/gone", standard);
		show("/gone");
		await tick();
		await deliver("/gone");
		const download = downloadPrivate("/gone", "image/png", "image", "a.png");
		await tick();
		session = "s2";
		// The shown file goes before the share frees, so the download reads it once it may.
		for (const cleanup of cleanups.splice(0)) cleanup();
		await tick();
		expect(calls.filter((call) => call.src === "/gone")).toHaveLength(1);
		revoke.shift()?.();
		await tick();
		const read = calls.filter((call) => call.src === "/gone").at(-1);
		expect(calls.filter((call) => call.src === "/gone")).toHaveLength(2);
		expect(read?.init.siluetSession).toBe("s1");
		read?.answer();
		await tick();
		bodies.get("/gone")?.();
		await download;
		expect(clicks).toBe(3);
	});
});

/**
 * Download `src` and keep its link, holding its bytes against the downloads' share. An image
 * passes its size, as the Gallery pages do; other kinds pass none.
 */
async function link(src: string, size: number, kind: MediaKind) {
	sizes.set(src, size);
	const download = downloadPrivate(
		src,
		"video/mp4",
		kind,
		"a",
		kind === "image" ? size : undefined,
	);
	await tick();
	await deliver(src);
	await download;
}
/** Fill the downloads' share with links of these sizes and kinds, oldest first. */
async function fill(...links: [number, MediaKind][]) {
	for (const [i, [size, kind]] of links.entries()) await link(`/link${i}`, size, kind);
}
/** A 257 MiB and an 80 MiB image link fill the 337 MiB share. */
const fullShare: [number, "image"][] = [
	[image, "image"],
	[standard, "image"],
];

test("a download waiting for its share has sent nothing and leaves every read to shown files", async () => {
	await withLinks(async () => {
		await fill(...fullShare);
		const before = calls.length;
		const waiting = downloadPrivate("/waits", "image/png", "image", "a.png");
		await tick();
		const tiles = ["/f1", "/f2", "/f3", "/f4"].map((src) => show(src));
		await tick();
		expect(calls.slice(before).map((call) => call.src)).toEqual(["/f1", "/f2", "/f3", "/f4"]);
		for (const call of calls) call.answer();
		await tick();
		expect(tiles.every((tile) => tile.src !== "")).toBe(true);
		remount();
		await waiting;
	});
});

test.each([
	["a fresh read", false],
	["a shown file", true],
])("a newer, smaller download waits behind an older one, as %s", async (_, reuse) => {
	await withLinks(async (revoke) => {
		// 16, 64 and 257 MiB fill the 337 MiB share.
		await fill([16 * MiB, "staged"], [64 * MiB, "video"], [image, "image"]);
		sizes.set("/older", standard);
		sizes.set("/newer", 40 * MiB);
		if (reuse) {
			show("/newer");
			await tick();
			await deliver("/newer");
		}
		const before = calls.length;
		const order: string[] = [];
		const older = downloadPrivate("/older", "image/png", "image", "a", standard).then(() =>
			order.push("older"),
		);
		// A fresh read of the newer one reserves a video's 64 MiB until it declares its length.
		const newer = downloadPrivate("/newer", "video/mp4", "video", "a").then(() =>
			order.push("newer"),
		);
		await tick();
		// 64 MiB frees: enough for the newer download, not the older 80 MiB one, which keeps its turn.
		revoke[1]();
		await tick();
		await deliver("/newer");
		expect(calls.slice(before)).toEqual([]);
		expect(order).toEqual([]);
		revoke[0]();
		await tick();
		await deliver("/older");
		await older;
		revoke[2]();
		await tick();
		await deliver("/newer");
		await newer;
		expect(order).toEqual(["older", "newer"]);
	});
});

test("a read that stops while waiting for room cancels the body it was answered with", async () => {
	for (const src of ["/h1", "/h2", "/h3", "/h4"]) sizes.set(src, third);
	const signal = () => new AbortController().signal;
	const first = ["/h1", "/h2", "/h3"].map((src) =>
		readPrivate(src, "image/png", "image", signal()),
	);
	await tick();
	for (const call of calls) call.answer();
	await tick();
	// Three reads stream 594 MiB, which nothing can evict; the fourth waits for room.
	const stopped = new AbortController();
	const fourth = readPrivate("/h4", "image/png", "image", stopped.signal);
	await tick();
	calls[3].answer();
	await tick();
	stopped.abort();
	await expect(fourth).rejects.toMatchObject({ name: "AbortError" });
	expect(cancelled.has("/h4")).toBe(true);
	for (const body of bodies.values()) body();
	await Promise.all(first);
});

test("a remount drops a waiting download at once, and it sends nothing later", async () => {
	await withLinks(async (revoke) => {
		await fill(...fullShare);
		const before = calls.length;
		let settled = false;
		const waiting = downloadPrivate("/dropped", "image/png", "image", "a.png").then(() => {
			settled = true;
		});
		await tick();
		remount();
		await tick();
		expect(settled).toBe(true);
		revoke[0]();
		await tick();
		expect(calls.slice(before)).toEqual([]);
		await waiting;
		expect(clicks).toBe(2);
	});
});

test("a download waiting while the tab leaves sends nothing once its share frees", async () => {
	await withLinks(async (revoke) => {
		await fill(...fullShare);
		const before = calls.length;
		const waiting = downloadPrivate("/left", "image/png", "image", "a.png");
		await tick();
		leaving = true;
		revoke[0]();
		await waiting;
		expect(calls.slice(before)).toEqual([]);
		expect(clicks).toBe(2);
	});
});

test("a download of a shown file that the tab drops while it waits sends nothing", async () => {
	await withLinks(async (revoke) => {
		await fill(...fullShare);
		sizes.set("/kept", 40 * MiB);
		show("/kept");
		await tick();
		await deliver("/kept");
		const before = calls.length;
		let settled = false;
		const waiting = downloadPrivate("/kept", "image/png", "image", "a.png").then(() => {
			settled = true;
		});
		await tick();
		remount();
		await tick();
		expect(settled).toBe(true);
		revoke[0]();
		await waiting;
		expect([calls.length - before, clicks]).toEqual([0, 2]);
	});
});

// An image download passes its saved size, so it reserves that, not the 257 MiB image limit; a
// video passes none until its response declares a length it keeps (G14).
test("a download that passes a valid size reserves that size", async () => {
	await withLinks(async () => {
		await link("/large", image, "image");
		sizes.set("/sized", standard);
		const download = downloadPrivate("/sized", "image/png", "image", "a.png", standard);
		await tick();
		// 257 + 80 MiB is the whole share.
		expect(calls.at(-1)?.src).toBe("/sized");
		await deliver("/sized");
		await download;
		expect(clicks).toBe(2);
	});
});

test.each([
	["missing", undefined],
	["negative", -1],
	["fractional", 1.5],
	["unsafe", Number.MAX_SAFE_INTEGER + 1],
	["not a number", Number.NaN],
	["over the image limit", image + 1],
])("a download whose size is %s reserves the kind's limit", async (_, size) => {
	await withLinks(async (revoke) => {
		await link("/large", image, "image");
		sizes.set("/probe", 1);
		const download = downloadPrivate("/probe", "image/png", "image", "a.png", size);
		await tick();
		// 257 MiB more does not fit beside the 257 MiB link, so it waits for the link to go.
		expect(calls.some((call) => call.src === "/probe")).toBe(false);
		revoke[0]();
		await tick();
		await deliver("/probe");
		await download;
		expect(clicks).toBe(2);
	});
});

test.each([
	["declares more than its size", { "x-siluet-length": String(standard + 1) }],
	["declares no length", {}],
])(
	"a size-reserved download whose response %s fails, cancels its body and frees its share",
	async (_, headers) => {
		await withLinks(async () => {
			await link("/large", image, "image");
			sizes.set("/wrong", standard + 1);
			declared.set("/wrong", headers);
			unending.add("/wrong");
			const download = downloadPrivate("/wrong", "image/png", "image", "a.png", standard);
			const failure = download.catch((error: unknown) => error);
			await tick();
			await deliver("/wrong");
			// A Retry download, never a share past the 337 MiB cap.
			expect(await failure).toBeInstanceOf(TypeError);
			expect(cancelled.has("/wrong")).toBe(true);
			expect(clicks).toBe(1);
			// The full 80 MiB share is free again.
			sizes.set("/after", standard);
			const after = downloadPrivate("/after", "image/png", "image", "a.png", standard);
			await tick();
			expect(calls.at(-1)?.src).toBe("/after");
			await deliver("/after");
			await after;
			expect(clicks).toBe(2);
		});
	},
);

test("a size-reserved download whose response declares less keeps only that", async () => {
	await withLinks(async () => {
		await link("/large", image, "image");
		sizes.set("/less", 2 * MiB);
		declared.set("/less", siluet(2 * MiB));
		const download = downloadPrivate("/less", "image/png", "image", "a.png", standard);
		await tick();
		await deliver("/less");
		await download;
		// 257 + 2 MiB linked leaves 78 MiB of the share.
		sizes.set("/fits", 78 * MiB);
		const fits = downloadPrivate("/fits", "image/png", "image", "a.png", 78 * MiB);
		await tick();
		expect(calls.at(-1)?.src).toBe("/fits");
		await deliver("/fits");
		await fits;
		expect(clicks).toBe(3);
	});
});

test("a video download passes no size, reserves the video limit and reads a body that declares no length", async () => {
	await withLinks(async () => {
		// 257 MiB linked leaves 80 MiB: room for the video's 64 MiB, not for an image's 257.
		await link("/large", image, "image");
		sizes.set("/clip", 10 * MiB);
		undeclared.add("/clip");
		const download = downloadPrivate("/clip", "video/mp4", "video", "a.mp4");
		await tick();
		expect(calls.at(-1)?.src).toBe("/clip");
		await deliver("/clip");
		await download;
		expect(clicks).toBe(2);
	});
});

test("a held 2 MiB link never blocks a 257 MiB download, and a second 257 MiB download waits for the first link", async () => {
	await withLinks(async (revoke) => {
		await link("/small", 2 * MiB, "image");
		await link("/first", image, "image");
		expect(clicks).toBe(2);
		sizes.set("/second", image);
		const second = downloadPrivate("/second", "image/png", "image", "a.png", image);
		await tick();
		expect(calls.some((call) => call.src === "/second")).toBe(false);
		// The 2 MiB link's revocation is not enough; the first 257 MiB link's is.
		revoke[0]();
		await tick();
		expect(calls.some((call) => call.src === "/second")).toBe(false);
		revoke[1]();
		await tick();
		await deliver("/second");
		await second;
		expect(clicks).toBe(3);
	});
});

function thumbnail(id: number, reply?: Response, broken = false) {
	const src = `/gallery/${id}/thumbnail`;
	let focused = false;
	const card = Object.assign(new EventTarget(), { matches: () => focused });
	card.addEventListener("focus", () => (focused = true));
	card.addEventListener("blur", () => (focused = false));
	const failures: boolean[] = [];
	let deferred = false;
	const element = {
		src: "",
		closest: () => card,
		removeAttribute() {
			element.src = "";
		},
		async decode() {
			if (broken) throw Error("Not an image");
		},
	};
	if (reply) responses.set(src, reply);
	else
		declared.set(src, {
			"content-type": "image/webp",
			"content-length": "1",
			"x-siluet-revision": "original",
		});
	const cleanup = privateSource(src, "image/webp", "thumbnail", {
		failed: (missing) => failures.push(missing),
		deferred: (value) => {
			deferred = value;
		},
	})(element as never) as () => void;
	cleanups.push(cleanup);
	return {
		src,
		element,
		failures,
		card,
		visible: (value: boolean) => visibility.get(element)?.(value),
		get deferred() {
			return deferred;
		},
	};
}

test("grid previews share the four reads and never supply the original download", async () => {
	await withLinks(async () => {
		const tiles = Array.from({ length: 5 }, (_, i) => thumbnail(i));
		await tick();
		expect(calls).toHaveLength(0);
		for (const tile of tiles) tile.visible(true);
		await tick();
		expect(calls).toHaveLength(4);
		expect(calls[0].init).toMatchObject({ cache: "no-store", siluetSession: "s1" });
		const download = downloadPrivate("/gallery/0/media", "image/png", "image", "a.png");
		await tick();
		expect(calls).toHaveLength(4);
		await deliver(tiles[0].src);
		expect(tiles[0].element.src).toStartWith("blob:");
		expect(calls[4].src).toBe("/gallery/0/media");
		await deliver("/gallery/0/media");
		await download;
		expect(clicks).toBe(1);
		expect(calls[5].src).toBe(tiles[4].src);
	});
});

test("returning to a completed thumbnail reuses it while unfinished reads are cancelled", async () => {
	const saved = thumbnail(0);
	const pending = thumbnail(1);
	saved.visible(true);
	pending.visible(true);
	await tick();
	await deliver(saved.src);
	const url = saved.element.src;
	expect(url).toStartWith("blob:");
	saved.visible(false);
	pending.visible(false);
	expect(calls[1].init.signal?.aborted).toBe(true);
	expect(saved.element.src).toBe("");
	responses.set(
		saved.src,
		new Response(null, { status: 204, headers: { "x-siluet-revision": "original" } }),
	);
	saved.visible(true);
	await tick();
	expect(saved.element.src).toBe("");
	expect(calls[2].init.headers).toEqual({ "x-siluet-revision": "original" });
	calls[2].answer();
	await tick();
	expect(saved.element.src).toStartWith("blob:");
	saved.visible(false);
	responses.set(saved.src, new Response(null, { status: 404 }));
	saved.visible(true);
	await tick();
	calls[3].answer();
	await tick();
	expect(saved.element.src).toBe("");
	expect(saved.failures).toEqual([true]);
});

test("more than 32 visible previews settle, admit a focused card and restore deferred tiles", async () => {
	const tiles = Array.from({ length: 33 }, (_, i) => thumbnail(i));
	for (const tile of tiles) tile.visible(true);
	for (let i = 0; i < 8; i++) {
		await tick();
		expect(calls).toHaveLength((i + 1) * 4);
		for (const call of calls.slice(-4)) call.answer();
	}
	await tick();
	const shown = () => tiles.filter((t) => t.element.src);
	expect(shown()).toEqual(tiles.slice(0, 32));
	const parked = tiles[32];
	expect(parked.deferred).toBe(true);
	const before = calls.length;
	await tick();
	expect(calls).toHaveLength(before);
	parked.visible(false);
	parked.card.dispatchEvent(new Event("focus"));
	parked.card.dispatchEvent(new Event("blur"));
	parked.visible(true);
	await tick();
	expect(calls).toHaveLength(before);
	parked.visible(false);
	parked.card.dispatchEvent(new Event("focus"));
	parked.visible(true);
	await tick();
	calls.at(-1)?.answer();
	await tick();
	expect(parked.element.src).toStartWith("blob:");
	expect(shown()).toHaveLength(32);
	const next = tiles.find((t) => t.deferred);
	if (!next) throw Error("No deferred preview");
	const leaving = shown()[7];
	leaving.visible(false);
	await tick();
	calls.at(-1)?.answer();
	await tick();
	expect(leaving.element.src).toBe("");
	expect(next.element.src).toStartWith("blob:");
	expect(shown()).toHaveLength(32);
	expect(tiles.some((t) => t.deferred)).toBe(false);
	expect(calls.length).toBeLessThanOrEqual(36);
});

test.each([
	[404, true],
	[410, true],
	[413, false],
	[500, false],
	["image/png", false],
	["oversize", false],
	["stream", false],
	["decode", false],
] as const)("a thumbnail failure (%s) distinguishes missing originals", async (kind, missing) => {
	const headers = {
		"content-type": kind === "image/png" ? kind : "image/webp",
		...(kind === "oversize" && { "content-length": String(limitOf("thumbnail") + 1) }),
	};
	const data = kind === "stream" ? new Uint8Array(limitOf("thumbnail") + 1) : new Uint8Array(1);
	const tile = thumbnail(
		0,
		new Response(data, { status: typeof kind === "number" ? kind : 200, headers }),
		kind === "decode",
	);
	tile.visible(true);
	await tick();
	await deliver(tile.src);
	expect(tile.failures).toEqual([missing]);
	expect(tile.element.src).toBe("");
	// Admitting another tile must not restart this failed request.
	const next = thumbnail(1);
	next.visible(true);
	await tick();
	expect(calls.map((c) => c.src)).toEqual([tile.src, next.src]);
});

test("byte pressure evicts the newer offscreen thumbnail before an older visible tile", async () => {
	const visible = thumbnail(0);
	const hidden = thumbnail(1);
	for (const tile of [visible, hidden]) {
		tile.visible(true);
		await tick();
		await deliver(tile.src);
	}
	hidden.visible(false);
	const before = visible.element.src;
	expect(before).toStartWith("blob:");
	// Hold all but one byte of the cap. Only the visible tile should fit.
	for (const [i, n] of [third, third, third - 1].entries()) {
		const src = `/pressure${i}`;
		declared.set(src, { "content-length": String(n) });
		show(src);
	}
	await tick();
	for (const call of calls.slice(2)) call.answer();
	await tick();
	expect(visible.element.src).toBe(before);
	hidden.visible(true);
	await tick();
	expect(calls.at(-1)?.src).toBe(hidden.src);
	expect(calls.at(-1)?.init.headers).toBeUndefined();
});

test("byte pressure evicts a retained preview and pointer entry can restore it", async () => {
	const tile = thumbnail(0);
	tile.visible(true);
	await tick();
	await deliver(tile.src);
	expect(tile.element.src).toStartWith("blob:");
	// Declarations fill the cap together, then short bodies release the reservations.
	for (const src of ["/pressure1", "/pressure2", "/pressure3"]) {
		declared.set(src, { "content-length": String(third) });
		show(src);
	}
	await tick();
	for (const call of calls.slice(1)) call.answer();
	await tick();
	expect(tile.element.src).toBe("");
	expect(tile.deferred).toBe(true);
	tile.card.dispatchEvent(new Event("pointerenter"));
	await tick();
	expect(calls.at(-1)?.src).toBe(tile.src);
	calls.at(-1)?.answer();
	await tick();
	expect(tile.element.src).toStartWith("blob:");
	expect(tile.deferred).toBe(false);
});

const original = "/gallery/job/media/2";
const fileUrl = `${original}?download=1`;
const destination = (signal?: AbortController) => {
	const writes: unknown[] = [];
	const file = {
		name: "copy.png",
		async createWritable() {
			return new WritableStream({
				write(value: Uint8Array) {
					writes.push([...value]);
					signal?.abort();
				},
				close() {
					writes.push("closed");
				},
				abort() {
					writes.push("aborted");
				},
			});
		},
	} as FileSystemFileHandle;
	return { writes, file };
};
const streamCopy = (file: FileSystemFileHandle, controller = new AbortController()) =>
	downloadPrivate(fileUrl, "image/png", "image", "copy.png", 3, { file, controller });

test("a chosen video reserves the video limit until headers and checks its saved size", async () => {
	await withLinks(async (revoke) => {
		// 63 MiB free, enough for the saved file but short of the pre-header reservation.
		await fill([image, "image"], [17 * MiB, "image"]);
		responses.set(
			fileUrl,
			new Response(new Uint8Array(3), {
				headers: { "content-length": "3", "content-type": "video/mp4" },
			}),
		);
		const { file, writes } = destination();
		const result = downloadPrivate(fileUrl, "video/mp4", "video", "clip.mp4", 3, {
			file,
			controller: new AbortController(),
		});
		await tick();
		const sentEarly = calls.some((call) => call.src === fileUrl);
		revoke.pop()?.();
		await tick();
		await deliver(fileUrl);
		await result;
		expect(sentEarly).toBe(false);
		expect(writes).toEqual([[0, 0, 0], "closed"]);
	});
});

test("a chosen file streams a checked original even when the viewer already holds it", async () => {
	const preview = show(original);
	await tick();
	await deliver(original);
	expect(preview.src).toStartWith("blob:");
	let finish!: () => void;
	const body = new ReadableStream<Uint8Array>({
		start(s) {
			s.enqueue(new Uint8Array([0, 1]));
			finish = () => {
				s.enqueue(new Uint8Array([2]));
				s.close();
			};
		},
	});
	responses.set(
		fileUrl,
		new Response(body, { headers: { "x-siluet-length": "3", "content-type": "image/png" } }),
	);
	const { writes, file } = destination();
	const done = streamCopy(file);
	await tick();
	expect(calls.at(-1)?.init).toMatchObject({ siluetSession: "s1", cache: "no-store" });
	await deliver(fileUrl);
	const partial = [...writes];
	finish();
	await done;
	expect(partial).toEqual([[0, 1]]);
	expect(writes).toEqual([[0, 1], [2], "closed"]);
	expect(clicks).toBe(0);
});

test.each([
	["short", 200, "3", 2],
	["long", 200, "3", 4],
	["wrong declaration", 200, "2", 2],
	["unknown", 200, "?", 3],
	["partial", 206, "3", 3],
	["gone", 410, "3", 3],
] as const)("a chosen file never commits a %s response", async (_, status, length, size) => {
	responses.set(
		fileUrl,
		new Response(new Uint8Array(size), {
			status,
			headers: { "x-siluet-length": length, "content-type": "image/png" },
		}),
	);
	const { file, writes } = destination();
	const result = streamCopy(file).catch((error) => error);
	await tick();
	await deliver(fileUrl);
	expect(await result).toBeInstanceOf(Error);
	expect(writes).not.toContain("closed");
	if (status === 200 && length === "3") expect(writes).toContain("aborted");
	expect(clicks).toBe(0);
});

test("cancelling while a chosen file streams aborts the writer and the response", async () => {
	let cancelled = false;
	const body = new ReadableStream<Uint8Array>({
		start(s) {
			s.enqueue(new Uint8Array([1]));
		},
		cancel() {
			cancelled = true;
		},
	});
	responses.set(
		fileUrl,
		new Response(body, { headers: { "content-length": "3", "content-type": "image/png" } }),
	);
	const stop = new AbortController();
	const { file, writes } = destination(stop);
	const result = streamCopy(file, stop).catch((error) => error);
	await tick();
	await deliver(fileUrl);
	expect(writes).toEqual([[1], "aborted"]);
	expect(await result).toMatchObject({ name: "AbortError" });
	expect(cancelled).toBe(true);
});

const pairRevision = "0123456789abcdef0123456789abcdef";
const ordinaryRevision = pairRevision.repeat(2);
const pairVideo = `/gallery/job/media/1/${pairRevision}`;
const ordinaryVideo = "/gallery/job/media";

test.each([
	[ordinaryVideo, ordinaryRevision],
	[pairVideo, pairRevision],
])("poster capture waits for a picture from %s and cancels on unmount", (src, revision) => {
	let pending = false;
	const player = {
		requestVideoFrameCallback() {
			pending = true;
			return 0;
		},
		cancelVideoFrameCallback() {
			pending = false;
		},
	};
	const stop = capturePoster(player as never, src, revision);
	expect(pending).toBe(true);
	expect(calls).toHaveLength(0);
	stop?.();
	expect(pending).toBe(false);
});

test.each([
	[ordinaryVideo, pairRevision],
	[ordinaryVideo, ordinaryRevision.toUpperCase()],
	["/jobs/job/media", ordinaryRevision],
	["/gallery/job/media/1", pairRevision],
	[pairVideo.replace("/1/", "/2/"), pairRevision],
	[pairVideo, "a".repeat(32)],
	[pairVideo.slice(0, -1), pairRevision.slice(0, -1)],
	[`/gallery/job/media/1/${ordinaryRevision}`, ordinaryRevision],
	[`${pairVideo}?download=1`, pairRevision],
	[`${pairVideo}/media`, ordinaryRevision],
])("invalid video %s at revision %s cannot start playback or capture", (src, revision) => {
	let failed = false;
	const player = {
		src: "",
		requestVideoFrameCallback() {
			throw new Error("unexpected poster request");
		},
	};
	expect(capturePoster(player as never, src, revision)).toBeUndefined();
	videoSource(player as never, src, 2, () => (failed = true), revision);
	expect(failed).toBe(true);
	expect(player.src).toBe("");
});

const capture = "/jobs/job/original/8/0123456789abcdef0123456789abcdef";
test.each([
	["/gallery/job/media", "/gallery/job/export", false],
	[original, "/gallery/job/export/2", true],
	[
		"/gallery/job/media/1/0123456789abcdef0123456789abcdef",
		"/gallery/job/export/1/0123456789abcdef0123456789abcdef",
		false,
	],
	[
		"/gallery/job/media/2/0123456789abcdef0123456789abcdef",
		"/gallery/job/export/2/0123456789abcdef0123456789abcdef",
		false,
	],
	[capture, capture, false],
] as const)(
	"machine export posts only the original identity for %s",
	async (source, target, syncUnconfirmed) => {
		responses.set(target, Response.json({ path: "/exports/selected.png", syncUnconfirmed }));
		const controller = new AbortController();
		const result = exportOnMachine(source, controller.signal);
		await tick();
		expect(calls.map((c) => c.src)).toEqual([target]);
		expect(calls[0].init).toMatchObject({ method: "POST", cache: "no-store", siluetSession: "s1" });
		expect(calls[0].init.signal).toBe(controller.signal);
		expect(calls[0].init.body).toBeUndefined();
		await deliver(target);
		expect(await result).toContain("/exports/selected.png");
		expect((await result).includes("could not confirm")).toBe(syncUnconfirmed);
	},
);

test.each([404, 410, 501, 507, 500])(
	"machine export reports status %i without echoing errors",
	async (status) => {
		responses.set("/gallery/job/export/2", new Response("provider secret", { status }));
		const result = exportOnMachine(original, new AbortController().signal).catch((error) =>
			error instanceof MediaUnavailable ? "unavailable" : "failed",
		);
		await tick();
		await deliver("/gallery/job/export/2");
		const text = await result;
		expect(text).not.toContain("provider secret");
		if (status === 507) expect(text).toContain("space");
		else if (status === 501) expect(text).toContain("hard links");
		else if (status === 500) expect(text).toBe("failed");
		else expect(text).toContain("unavailable");
	},
);

test("the browser file writer waits for the download share and leaves on session change", async () => {
	await withLinks(async () => {
		await fill(...fullShare);
		const { file, writes } = destination();
		const result = streamCopy(file).catch((error) => error);
		await tick();
		expect(calls.some((call) => call.src === fileUrl)).toBe(false);
		remount();
		expect(await result).toMatchObject({ name: "AbortError" });
		expect(writes).toEqual([]);
	});
});

test("a denied writable file cancels the private response", async () => {
	let cancelled = false;
	const body = new ReadableStream<Uint8Array>({
		cancel() {
			cancelled = true;
		},
	});
	responses.set(
		fileUrl,
		new Response(body, { headers: { "content-length": "3", "content-type": "image/png" } }),
	);
	const { file } = destination();
	file.createWritable = async () => {
		throw new Error("Write refused");
	};
	const result = streamCopy(file).catch((error) => error);
	await tick();
	await deliver(fileUrl);
	expect(await result).toBeInstanceOf(Error);
	expect(cancelled).toBe(true);
});

// The playback window is a fixed 1 MiB, past the scaled 64 MiB video limit, so this case reads
// at the production limits.
test("playback requests a bounded window with the original session, including after a seek", async () => {
	const restore = scaleLimitsForTests(1);
	try {
		const signal = new AbortController().signal;
		const window = productionMiB;
		const seek = 10 * window;
		const size = 14 * window;
		const headers = {
			"Content-Type": "video/mp4",
			"Content-Range": `bytes ${seek}-${seek + window - 1}/${size}`,
			"X-Siluet-Length": String(window),
		};
		responses.set("clip", new Response(new Uint8Array(window), { status: 206, headers }));
		const result = readVideoRange("clip", size, `bytes=${seek}-`, signal, "fixture-revision");
		await tick();
		const { init } = calls[0];
		expect(new Headers(init.headers).get("range")).toBe(`bytes=${seek}-${seek + window - 1}`);
		expect(new Headers(init.headers).get("x-siluet-revision")).toBe("fixture-revision");
		expect(init.siluetSession).toBe("s1");
		expect(init.cache).toBe("no-store");
		await deliver("clip");
		const { blob, start, last, size: total } = await result;
		expect(blob).toHaveProperty("size", window);
		expect([start, last, total]).toEqual([seek, size - 1, size]);
	} finally {
		restore();
	}
});

test("a player can request the tail without fetching the whole video", async () => {
	const signal = new AbortController().signal;
	responses.set(
		"tail",
		new Response("end", {
			status: 206,
			headers: {
				"Content-Type": "video/mp4",
				"Content-Range": "bytes 7-9/10",
				"X-Siluet-Length": "3",
			},
		}),
	);
	const result = readVideoRange("tail", 10, "bytes=-3", signal, "fixture-revision").catch(
		(error: unknown) => error,
	);
	await tick();
	await deliver("tail");
	expect(await result).toMatchObject({ start: 7, last: 9, size: 10 });
	expect(new Headers(calls[0].init.headers).get("range")).toBe("bytes=7-9");
});

test("playback rejects mismatched partial responses", async () => {
	const signal = new AbortController().signal;
	const headers = {
		"Content-Type": "video/mp4",
		"Content-Range": "bytes 8-9/10",
		"X-Siluet-Length": "2",
	};
	for (const [i, [body, init]] of (
		[
			["ab", { status: 200, headers }],
			["ab", { status: 206, headers: { ...headers, "Content-Type": "text/plain" } }],
			["ab", { status: 206, headers: { ...headers, "Content-Range": "bytes 0-1/10" } }],
			["a", { status: 206, headers: { ...headers, "X-Siluet-Length": "1" } }],
			["a", { status: 206, headers }],
			["abc", { status: 206, headers }],
		] as const
	).entries()) {
		const key = String(i);
		responses.set(key, new Response(body, init));
		const result = readVideoRange(key, 10, "bytes=8-9", signal, "fixture-revision").catch(
			(error: unknown) => error,
		);
		await tick();
		await deliver(key);
		expect(await result).toBeInstanceOf(Error);
	}
});

test("playback rejects malformed and out-of-bounds requests without fetching", async () => {
	const signal = new AbortController().signal;
	for (const range of ["bytes=1-2,4-5", "bytes=10-"]) {
		await expect(readVideoRange("clip", 10, range, signal, "fixture-revision")).rejects.toThrow();
	}
	session = null;
	await expect(
		readVideoRange("clip", 10, "bytes=0-", signal, "fixture-revision"),
	).rejects.toThrow();
	expect(calls).toHaveLength(0);
});

test("a playback request waiting behind four reads leaves the queue on cancellation", async () => {
	const current = new AbortController();
	const first = Array.from({ length: 4 }, (_, i) =>
		readPrivate(String(i), "image/png", "image", current.signal),
	);
	const waiting = new AbortController();
	const result = readVideoRange("clip", 10, "bytes=0-1", waiting.signal, "fixture-revision").catch(
		(error: unknown) => error,
	);
	await tick();
	expect(calls).toHaveLength(4);
	waiting.abort();
	expect(await result).toBeInstanceOf(Error);
	await drain();
	await Promise.all(first);
	expect(calls).toHaveLength(4);
});

const binary = "application/octet-stream";
test.each(["image", "video"] as const)(
	"a large captured %s streams to disk without raising the blob limit",
	async (kind) => {
		const size = limitOf(kind) + MiB;
		const chunk = new Uint8Array(MiB);
		let sent = 0;
		let written = 0;
		let closed = false;
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				controller.enqueue(chunk);
				sent += chunk.length;
				if (sent === size) controller.close();
			},
		});
		const headers = { "x-siluet-length": String(size), "content-type": binary };
		responses.set(capture, new Response(stream, { headers }));
		const file = {
			async createWritable() {
				return new WritableStream({
					write(value: Uint8Array) {
						written += value.length;
					},
					close() {
						closed = true;
					},
				});
			},
		} as FileSystemFileHandle;
		const result = downloadPrivate(capture, binary, kind, "original.bin", size, {
			file,
			controller: new AbortController(),
		}).catch((error) => error);
		await tick();
		await deliver(capture);
		expect(await result).toBeUndefined();
		expect(written).toBe(size);
		expect(closed).toBe(true);
		expect(clicks).toBe(0);
		responses.set(capture, new Response(new Uint8Array(1), { headers }));
		const blob = downloadPrivate(capture, binary, kind, "original.bin", size).catch(
			(error) => error,
		);
		await tick();
		calls.at(-1)?.answer();
		expect(await blob).toBeInstanceOf(MediaUnavailable);
		expect(clicks).toBe(0);
	},
);

test("the direct blob player resets its decoder after unmount revokes its source", async () => {
	const resets: string[] = [];
	const video = {
		src: "",
		removeAttribute() {
			video.src = "";
		},
		load() {
			resets.push(video.src);
		},
	};
	const src = "/gallery/clip/media";
	const stop = videoSource(video as never, src, 1, () => {}, ordinaryRevision);
	await tick();
	await deliver(src);
	expect(video.src).toMatch(/^blob:/);
	stop?.();
	expect(resets).toEqual([""]);
	expect(new Headers(calls[0].init.headers).get("x-siluet-revision")).toBe(ordinaryRevision);
});

test("only the mounted pair video can answer its revision's playback requests", async () => {
	const worker = Object.assign(new EventTarget(), { controller: {} });
	const video = Object.assign(new EventTarget(), {
		src: "",
		removeAttribute() {
			video.src = "";
		},
		load() {},
	});
	const revision = "a".repeat(32);
	const src = `/gallery/pair/media/1/${revision}`;
	const path = `/gallery/pair/playback/1/${revision}`;
	const request = (path: string) =>
		worker.dispatchEvent(
			Object.assign(new Event("message"), {
				source: worker.controller,
				data: { path, range: "bytes=0-" },
				ports: [{ postMessage() {}, close() {} }],
			}),
		);
	Object.assign(navigator, { serviceWorker: worker });
	try {
		let failures = 0;
		const mount = (rev: string) => videoSource(video as never, src, 2, () => failures++, rev);
		const stop = mount("b".repeat(32));
		expect(video.src).toBe("");
		stop();
		expect(failures).toBe(1);
		cleanups.push(mount(revision));
		expect(video.src).toBe(path);
		request("/gallery/pair/playback");
		request(path.replace(revision, "b".repeat(32)));
		request(path);
		await tick();
		expect(calls.map(({ src }) => src)).toEqual([src]);
		expect(new Headers(calls[0].init.headers).get("x-siluet-revision")).toBe(revision);
		remount();
		expect(calls[0].init.signal?.aborted).toBe(true);
		expect(video.src).toBe("");
	} finally {
		Reflect.deleteProperty(navigator, "serviceWorker");
	}
});
