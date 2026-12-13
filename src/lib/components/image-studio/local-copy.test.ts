import "../runes.fixture.ts";
import { afterAll, afterEach, beforeAll, expect, jest, mock, spyOn, test } from "bun:test";
import { setImmediate } from "node:timers/promises";
import { stageGenerationHeader } from "#lib/shared/media-staging/descriptor.ts";
import * as upload from "#lib/shared/owner/authenticated-xhr.ts";
import { setSessionClient } from "#lib/shared/owner/session-client.ts";
import { referencePng } from "../../../../tests/fixtures/reference-image.ts";
import { oneAtATime, PendingDeletes } from "./local-copies.ts";

// Stand in for the SvelteKit module. The tests supply staging responses at the transport
// boundary and use a fetch double for discards.
mock.module("$app/navigation", () => ({ invalidateAll: async () => {} }));

type Copies = typeof import("./local-copy.svelte.ts");
type CopyPool = ConstructorParameters<Copies["LocalCopy"]>[1];
type Send = ReturnType<typeof upload.authenticatedXhr>;
let LocalCopy: Copies["LocalCopy"];
let staging: ReturnType<typeof spyOn<typeof upload, "authenticatedXhr">>;
const stagingFetch: typeof upload.authenticatedXhr =
	() =>
	(input, { method }) =>
		fetch(input, { method });
beforeAll(async () => {
	staging = spyOn(upload, "authenticatedXhr").mockImplementation(stagingFetch);
	setSessionClient({ bound: () => ({ sessionId: "s", loginId: "l" }) } as never);
	({ LocalCopy } = await import("./local-copy.svelte.ts"));
});
afterAll(() => {
	staging.mockRestore();
	setSessionClient(null as never);
});

const realFetch = globalThis.fetch;
// Every copy a test makes is disposed before the real fetch returns, so none outlives its test.
const made: { dispose(): void }[] = [];
const copyOf = (
	file: File,
	shared = pool(),
	kind?: ConstructorParameters<Copies["LocalCopy"]>[2],
) => {
	const copy = new LocalCopy(file, shared, kind);
	made.push(copy);
	return copy;
};
afterEach(async () => {
	jest.useRealTimers();
	for (const copy of made.splice(0)) copy.dispose();
	await settle();
	staging.mockReset().mockImplementation(stagingFetch);
	globalThis.fetch = realFetch;
});

const deadline = Date.now() + 60_000;
const descriptor = (draft: string, generation = 1) => ({
	mime: "image/png",
	transform: "none",
	draft,
	generation,
	handle: crypto.randomUUID(),
	digest: "a".repeat(64),
	size: referencePng.byteLength,
	deadline,
});

/** Answers each staging POST with `answer(draft)`, and every other request with 204. */
function stub(answer: (draft: string) => unknown, status = 200) {
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (init?.method !== "POST") return new Response(null, { status: 204 });
		const draft = url.split("/").at(-1) as string;
		return Response.json(answer(draft), {
			status,
			headers: { date: new Date().toUTCString() },
		});
	}) as typeof fetch;
}

function pool() {
	return {
		watch: {
			setting: null,
			known: null,
			pageRevision: null,
			learn() {},
		} as unknown as CopyPool["watch"],
		turn: oneAtATime(),
		deletes: new PendingDeletes(),
		limitNote: () => "",
	};
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const png = (name = "a.png") => new File([referencePng], name, { type: "image/png" });
const generationOf = (init: Parameters<Send>[1]) =>
	new Headers(init.headers).get(stageGenerationHeader);

function nextUpload() {
	const started = Promise.withResolvers<{
		path: string;
		draft: string;
		init: Parameters<Send>[1];
	}>();
	const answer = Promise.withResolvers<Response>();
	staging.mockImplementationOnce(() => (path, init) => {
		started.resolve({ path, draft: path.split("/")[3], init });
		return answer.promise;
	});
	return { started: started.promise, reply: answer.resolve };
}

test("staging shows byte progress after 500 ms and keeps later files waiting through a busy reply", async () => {
	jest.useFakeTimers();
	stub(() => ({}));
	const first = nextUpload();
	const retry = nextUpload();
	const second = nextUpload();
	const shared = pool();
	const file = png();
	const copy = copyOf(file, shared);
	const queued = copyOf(png("b.png"), shared);
	const { draft, init } = await first.started;
	const pending = { kind: "pending", draft, generation: 1 } as const;
	expect(copy.pendingSlot).toEqual(pending);
	expect(generationOf(init)).toBe("1");
	const waitingSlot = queued.pendingSlot;
	expect(waitingSlot?.generation).toBe(1);
	expect(init.body).toBe(file);
	init.onStart?.(false);
	init.onProgress?.(1, file.size);
	expect(copy.status(1, 2)).toBe("Sending to Siluet");
	jest.advanceTimersByTime(499);
	expect(copy.showsProgress).toBe(false);
	jest.advanceTimersByTime(1);
	expect(copy.progress).toEqual({
		phase: "sending",
		again: false,
		bytes: { loaded: 1, total: file.size },
	});
	init.onProgress?.(2, file.size);
	expect(copy.progress).toMatchObject({ bytes: { loaded: 2, total: file.size } });
	init.onSent?.();
	expect(copy.status(1, 2)).toBe("Waiting for Siluet");
	expect(copy.showsProgress).toBe(true);

	first.reply(Response.json({ code: "busy", enabled: true, revision: 0 }, { status: 422 }));
	await setImmediate();
	expect(copy.status(1, 2)).toBe("Waiting for Siluet");
	expect(copy.showsProgress).toBe(false);
	expect(queued.status(2, 2)).toBe("Waiting · file 2 of 2");
	jest.advanceTimersByTime(500);
	const next = await retry.started;
	expect(next.draft).toBe(draft);
	expect(generationOf(next.init)).toBe("1");
	next.init.onStart?.(false);
	expect(copy.status(1, 2)).toBe("Waiting for Siluet");
	next.init.onSent?.();
	next.init.onRefused?.();
	expect(copy.status(1, 2)).toBe("Waiting · file 1 of 2");
	next.init.onStart?.(true);
	expect(copy.pendingSlot).toEqual(pending);
	expect(copy.status(1, 2)).toBe("Sending again");
	next.init.onSent?.();
	retry.reply(Response.json({ stage: descriptor(draft) }));

	const waiting = await second.started;
	expect(copy.pendingSlot).toBeNull();
	expect(waitingSlot?.draft).toBe(waiting.draft);
	expect(copy.status(1, 2)).toBe("Cleaned copy ready.");
	expect(copy.progress).toBeNull();
	expect(waiting.init.body?.name).toBe("b.png");
	waiting.init.onStart?.(false);
	waiting.init.onSent?.();
	second.reply(Response.json({ stage: descriptor(waiting.draft) }));
	await shared.turn(async () => {});
	expect(queued.status(2, 2)).toBe("Cleaned copy ready.");
});

test("a cleaning change and an idle renewal each require a higher generation in the same draft", async () => {
	jest.useFakeTimers();
	stub(() => ({}));
	const initial = nextUpload();
	const changed = nextUpload();
	const renewal = nextUpload();
	const shared = pool();
	const copy = copyOf(png(), shared);
	const { draft } = await initial.started;
	initial.reply(Response.json({ code: "cleaning-changed", revision: 1 }, { status: 409 }));
	const second = await changed.started;
	expect(second.draft).toBe(draft);
	expect(generationOf(second.init)).toBe("2");
	expect(copy.pendingSlot).toEqual({ kind: "pending", draft, generation: 2 });
	changed.reply(Response.json({ stage: descriptor(draft, 2) }));
	await shared.turn(async () => {});
	expect(copy.stage?.generation).toBe(2);
	copy.extend(100, 0);
	jest.advanceTimersByTime(100);
	const third = await renewal.started;
	expect(third.draft).toBe(draft);
	expect(generationOf(third.init)).toBe("3");
	expect(copy.pendingSlot).toEqual({ kind: "pending", draft, generation: 3 });
	renewal.reply(Response.json({ stage: descriptor(draft, 3) }));
	await shared.turn(async () => {});
	expect(copy.stage?.generation).toBe(3);
	expect(copy.pendingSlot).toBeNull();
});

test.each(["lost", "missing", "changed"])(
	"a %s generation reply retires the draft before retrying",
	async (failure) => {
		const deletes: string[] = [];
		globalThis.fetch = (async (input, init) => {
			if (init?.method === "DELETE") deletes.push(String(input));
			return new Response(null, { status: 204 });
		}) as typeof fetch;
		const shared = pool();
		const first = nextUpload();
		const later = nextUpload();
		const copy = copyOf(png(), shared);
		const other = copyOf(png("later.png"), shared);
		const { draft } = await first.started;
		first.reply(
			failure === "lost"
				? new Response("interrupted")
				: Response.json({
						stage: { ...descriptor(draft), generation: failure === "changed" ? 9 : undefined },
					}),
		);
		const next = await later.started;
		later.reply(Response.json({ stage: descriptor(next.draft) }));
		await shared.turn(async () => {});
		expect(copy.failed).toBeTrue();
		expect(copy.stage).toBeNull();
		expect(copy.pendingSlot).toBeNull();
		expect(deletes).toEqual([`/image/files/${draft}`]);
		const retry = nextUpload();
		copy.retry();
		const restarted = await retry.started;
		expect(restarted.draft).not.toBe(draft);
		expect(generationOf(restarted.init)).toBe("1");
		retry.reply(Response.json({ stage: descriptor(restarted.draft) }));
		await shared.turn(async () => {});
		expect(copy.stage?.draft).toBe(restarted.draft);
		expect(other.stage?.draft).toBe(next.draft);
	},
);

test("a newer cleaning revision cannot turn a mismatched reply into a retry on that draft", async () => {
	const shared = pool();
	shared.watch.known = 2;
	const requests: string[] = [];
	stub((draft) => {
		requests.push(draft);
		return { stage: descriptor(draft, 2), revision: 1 };
	});
	const copy = copyOf(png(), shared);
	await shared.turn(async () => {});
	expect(requests).toHaveLength(1);
	expect(copy.stage).toBeNull();
	expect(copy.failed).toBeTrue();
});

test("replaced staging ignores the retired attempt's callbacks and reply", async () => {
	jest.useFakeTimers();
	stub(() => ({}));
	const first = nextUpload();
	const replacement = nextUpload();
	const shared = pool();
	const file = png();
	const copy = copyOf(file, shared);
	const retired = await first.started;
	retired.init.onStart?.(false);
	retired.init.onSent?.();
	copy.replace();
	expect(retired.init.signal?.aborted).toBe(true);
	retired.init.onStart?.(true);
	expect(copy.status(1, 1)).toBe("Waiting · file 1 of 1");
	retired.init.onSent?.();
	expect(copy.status(1, 1)).toBe("Waiting · file 1 of 1");
	first.reply(Response.json({ stage: descriptor(retired.draft), revision: 1 }));

	const active = await replacement.started;
	expect(active.draft).not.toBe(retired.draft);
	expect(copy.stage).toBeNull();
	expect(copy.revision).toBeNull();
	active.init.onStart?.(false);
	jest.advanceTimersByTime(500);
	retired.init.onProgress?.(2, file.size);
	expect(copy.progress).toEqual({
		phase: "sending",
		again: false,
		bytes: { loaded: 0, total: file.size },
	});
	retired.init.onRefused?.();
	expect(copy.status(1, 1)).toBe("Sending to Siluet");
	active.init.onSent?.();
	replacement.reply(Response.json({ stage: descriptor(active.draft), revision: 2 }));
	await shared.turn(async () => {});
	expect(copy.stage?.draft).toBe(active.draft);
	expect(copy.revision).toBe(2);
});

test("a staged copy's shape comes from the staging response, beside its descriptor", async () => {
	stub((draft) => ({ stage: descriptor(draft), shape: { width: 3024, height: 4032 } }));
	const copy = copyOf(png());
	await settle();
	expect(copy.stage).not.toBeNull();
	expect(copy.shape).toEqual({ width: 3024, height: 4032 });
});

test("a missing or malformed shape leaves the copy staged with no shape", async () => {
	for (const shape of [
		undefined,
		{ width: 0, height: 10 },
		{ width: 1.5, height: 10 },
		{ width: "3", height: 4 },
		{ width: 3, height: 4, depth: 1 },
		[3, 4],
	]) {
		stub((draft) => ({ stage: descriptor(draft), ...(shape !== undefined && { shape }) }));
		const copy = copyOf(png());
		await settle();
		expect(copy.stage).not.toBeNull();
		expect(copy.shape).toBeNull();
	}
});

test("the shape clears with its copy: on replacement, failure, unavailable, suspend and dispose", async () => {
	stub((draft) => ({ stage: descriptor(draft), shape: { width: 30, height: 20 } }));
	const copy = copyOf(png());
	await settle();
	expect(copy.shape).toEqual({ width: 30, height: 20 });
	// A replacement prepares again: no shape while it stages, then the new one.
	stub((draft) => ({ stage: descriptor(draft), shape: { width: 20, height: 30 } }));
	copy.replace();
	expect(copy.shape).toBeNull();
	await settle();
	expect(copy.shape).toEqual({ width: 20, height: 30 });
	// Unavailable: the copy is prepared again; a failure leaves no shape.
	stub(() => ({ error: "Image preparation unavailable.", code: "unavailable" }), 422);
	copy.unavailable(copy.stage as never);
	expect(copy.shape).toBeNull();
	await settle();
	expect(copy.failed).toBe(true);
	expect(copy.shape).toBeNull();
	stub((draft) => ({ stage: descriptor(draft), shape: { width: 30, height: 20 } }));
	copy.retry();
	await settle();
	expect(copy.shape).toEqual({ width: 30, height: 20 });
	copy.suspend();
	expect(copy.shape).toBeNull();
	copy.resume();
	await settle();
	expect(copy.shape).toEqual({ width: 30, height: 20 });
	copy.dispose();
	expect(copy.shape).toBeNull();
});

test("an expired copy has no shape", async () => {
	stub((draft) => ({
		stage: { ...descriptor(draft), deadline: Date.now() - 5_000 },
		shape: { width: 30, height: 20 },
	}));
	const copy = copyOf(png());
	await settle();
	expect(copy.failed).toBe(true);
	expect(copy.shape).toBeNull();
});

test("the attachment UUID survives retirement of its preparation but not reattachment", async () => {
	stub((draft) => ({ stage: descriptor(draft) }));
	const file = png();
	const shared = pool();
	const copy = copyOf(file, shared);
	const attachment = copy.attachment;
	const initial = copy.preparationId;
	await shared.turn(async () => {});
	expect(copy.preparationId).toEqual(initial);
	copy.replace();
	await shared.turn(async () => {});
	expect(copy.attachment).toBe(attachment);
	expect(copy.preparationId).not.toEqual(initial);
	copy.dispose();
	const reattached = copyOf(file, shared);
	expect(reattached.attachment).not.toBe(attachment);
	await shared.turn(async () => {});
});

test.each([undefined, "aac-lc", "unknown"] as const)(
	"an MP4 uses the video route and keeps its measurements off the staged slot, audio %s",
	async (audio) => {
		const deletes: string[] = [];
		globalThis.fetch = (async (input, init) => {
			if (init?.method === "DELETE") deletes.push(String(input));
			return new Response(null, { status: 204 });
		}) as typeof fetch;
		const shared = pool();
		const sent = nextUpload();
		const file = new File(["clip"], "private-name.mp4", { type: "video/mp4" });
		const copy = copyOf(file, shared, "video");
		const { path, draft, init } = await sent.started;
		expect(path).toBe(`/video/files/${draft}/video`);
		expect(generationOf(init)).toBe("1");
		expect(init.body).toBe(file);
		expect(copy.pendingSlot).toEqual({ kind: "pending", draft, generation: 1 });
		const stage = { ...descriptor(draft), mime: "video/mp4", transform: "original" } as const;
		const mp4 = { duration: 4.25, width: 854, height: 480, codec: "avc1" } as const;
		sent.reply(Response.json({ stage, mp4: { ...mp4, audio } }));
		await shared.turn(async () => {});
		expect(copy.stage).toEqual(stage);
		if (audio === "unknown") expect(copy.mp4).toBeNull();
		else expect(copy.mp4).toEqual(audio ? { ...mp4, audio } : mp4);
		expect(copy.status(1, 1)).toBe("File checked · Not cleaned.");
		copy.dispose();
		expect(deletes).toEqual([path]);
		expect(copy.mp4).toBeNull();
	},
);

test.each(["audio", "video"] as const)(
	"the %s stage rejects the other media kind",
	async (kind) => {
		stub(() => ({}));
		const shared = pool();
		const sent = nextUpload();
		const copy = copyOf(new File(["clip"], "private"), shared, kind);
		const { path, draft } = await sent.started;
		expect(path).toBe(`/video/files/${draft}/${kind}`);
		const mime = kind === "audio" ? "video/mp4" : "audio/wav";
		sent.reply(Response.json({ stage: { ...descriptor(draft), mime } }));
		await shared.turn(async () => {});
		expect(copy.stage).toBeNull();
		expect(copy.failed).toBeTrue();
		expect(copy.message).toBe(
			kind === "audio" ? "WAV preparation unavailable." : "MP4 preparation unavailable.",
		);
	},
);

test("the MP4 attachment limit is distinct from the upload limit", async () => {
	stub(() => ({}));
	const shared = pool();
	const sent = nextUpload();
	const copy = copyOf(new File(["clip"], "private"), shared, "video");
	await sent.started;
	sent.reply(new Response(null, { status: 413 }));
	await shared.turn(async () => {});
	expect(copy.status(1, 1)).toBe("The attached MP4 exceeds 60 MB.");
	expect(copy.pendingSlot).toBeNull();
	expect(copy.stage).toBeNull();
});

test("Mini keeps the counted duration separate from playback and the staged MP4 slot", async () => {
	stub(() => ({}));
	const shared = pool();
	const sent = nextUpload();
	const copy = copyOf(new File(["clip"], "private.mp4"), shared, "video");
	const { draft } = await sent.started;
	const stage = { ...descriptor(draft), mime: "video/mp4", transform: "none" } as const;
	const miniDuration = { numerator: "96001", denominator: "48000", longer: true } as const;
	const mp4 = { duration: 2, width: 854, height: 480, codec: "avc1", miniDuration } as const;
	sent.reply(Response.json({ stage, mp4 }));
	await shared.turn(async () => {});
	expect(copy.mp4).toEqual(mp4);
	expect(copy.stage).toEqual(stage);
});
