import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { compileModule } from "svelte/compiler";
import { setSessionClient } from "#lib/shared/owner/session-client.ts";

// Bun has no Svelte loader: compile the runes module for the client as Bun imports it, and stand
// in for the SvelteKit module and the tab's session it reads, so `LocalCopy` runs against a fetch
// double.
Bun.plugin({
	name: "svelte-runes-module",
	setup(build) {
		build.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
			const js = new Bun.Transpiler({ loader: "ts" }).transformSync(await Bun.file(path).text());
			return {
				contents: compileModule(js, { filename: path, generate: "client" }).js.code,
				loader: "js",
			};
		});
	},
});
mock.module("$app/navigation", () => ({ invalidateAll: async () => {} }));

type Copies = typeof import("./local-copy.svelte.ts");
let LocalCopy: Copies["LocalCopy"];
beforeAll(async () => {
	setSessionClient({ bound: () => ({ sessionId: "s", loginId: "l" }) } as never);
	({ LocalCopy } = await import("./local-copy.svelte.ts"));
});
afterAll(() => setSessionClient(null as never));

const realFetch = globalThis.fetch;
// Every copy a test makes is disposed before the real fetch returns, so none outlives its test.
const made: { dispose(): void }[] = [];
const copyOf = (file: File) => {
	const copy = new LocalCopy(file, pool());
	made.push(copy);
	return copy;
};
afterEach(async () => {
	for (const copy of made.splice(0)) copy.dispose();
	await settle();
	globalThis.fetch = realFetch;
});

const deadline = Date.now() + 60_000;
const descriptor = (draft: string) => ({
	mime: "image/png",
	transform: "none",
	draft,
	handle: crypto.randomUUID(),
	digest: "a".repeat(64),
	size: 3,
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
		watch: { setting: null, known: null, pageRevision: null, learn() {}, notice() {} },
		turn: async (run: () => Promise<void>) => run(),
		deletes: { track() {}, settled: async () => {} },
		limitNote: () => "",
	} as never;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const png = () => new File(["x"], "a.png", { type: "image/png" });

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
