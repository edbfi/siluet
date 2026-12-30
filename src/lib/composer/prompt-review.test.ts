import { expect, test } from "bun:test";
import type { EnhanceInput, EnhanceResult } from "#lib/core/enhancer.ts";
import "./runes.fixture.ts";

const { PromptReview } = await import("./prompt-review.svelte.ts");

const input = (action: EnhanceInput["action"] = "format"): EnhanceInput => ({
	requestId: crypto.randomUUID(),
	revision: 1,
	output: "image",
	action,
	prompt: "Harbor",
	instructions: "",
	images: 0,
	videos: 0,
	audio: 0,
});
const noChange = async () => {};
const reply = (result: EnhanceResult, status = 200) => Response.json(result, { status });
const noReply = "No reply arrived. Check your text provider before requesting another.";
const stopped = "Stopped waiting. The provider may still process the request.";

/** Its requests end only when a test answers them, even after they were aborted. */
function setUp() {
	const requests: (PromiseWithResolvers<Response> & { signal: AbortSignal })[] = [];
	const review = new PromptReview((_, { signal }) => {
		const request = { ...Promise.withResolvers<Response>(), signal: signal as AbortSignal };
		requests.push(request);
		return request.promise;
	});
	return { review, requests };
}

test("a reply becomes the candidate and ends the instructions, and a refinement counts", async () => {
	const { review, requests } = setUp();
	const first = review.ask(input(), "draft 1", noChange);
	expect([review.busy, review.holdsWork]).toEqual([true, true]);
	requests[0]?.resolve(reply({ prompt: "A harbor." }));
	expect(await first).toBe(true);
	expect(review).toMatchObject({ busy: false, source: "draft 1", candidate: "A harbor." });
	expect(review.refinements).toBe(0);

	const advice = review.ask(input("suggest"), "draft 2", noChange);
	requests[1]?.resolve(reply({ critique: "Flat.", ideas: ["Add mist."] }));
	expect(await advice).toBe(false);
	expect(review.critique?.ideas).toEqual(["Add mist."]);
	expect([review.source, review.candidate]).toEqual(["draft 1", "A harbor."]);

	review.notes = true;
	review.instructions = "Add mist.";
	const refined = review.ask(input("refine"), "draft 1", noChange);
	requests[2]?.resolve(reply({ prompt: "A misty harbor." }));
	expect(await refined).toBe(true);
	expect(review).toMatchObject({ candidate: "A misty harbor.", refinements: 1, notes: false });
	expect([review.critique, review.instructions]).toEqual([undefined, ""]);
});

test("a lost reply is said to be lost, keeps the text and is never asked for again", async () => {
	const { review, requests } = setUp();
	review.candidate = "A harbor.";
	review.instructions = "Add mist.";
	const answers = [
		() => requests[0]?.reject(new TypeError("lost")),
		() => requests[1]?.resolve(new Response("Bad gateway", { status: 502 })),
		() => requests[2]?.resolve(new Response("{", { status: 200 })),
	];
	for (const [at, answer] of answers.entries()) {
		const asked = review.ask(input("refine"), "draft", noChange);
		expect(review.error).toBe("");
		answer();
		expect(await asked).toBe(false);
		expect(review).toMatchObject({ busy: false, error: noReply, refinements: 0 });
		expect([review.candidate, review.instructions]).toEqual(["A harbor.", "Add mist."]);
		expect(requests).toHaveLength(at + 1);
	}
});

test("a request that never left the browser says why and does not blame the provider", async () => {
	const { review, requests } = setUp();
	const asked = review.ask(input(), "draft", noChange);
	requests[0]?.resolve(Response.json({ message: "No key.", isUnsent: true }, { status: 503 }));
	expect(await asked).toBe(false);
	expect(review).toMatchObject({ busy: false, error: "No key." });
});

test("a refusal says why", async () => {
	const { review, requests } = setUp();
	const refused = review.ask(input(), "draft", noChange);
	requests[0]?.resolve(reply({ error: "The key is wrong." }, 400));
	expect(await refused).toBe(false);
	expect(review.error).toBe("The key is wrong.");
	const long = review.ask(input(), "draft", noChange);
	requests[1]?.resolve(new Response(null, { status: 413 }));
	expect(await long).toBe(false);
	expect(review.error).toBe("Shorten the prompt or instructions before sending.");
});

test("one request at a time, also while a changed connection is read again", async () => {
	const { review, requests } = setUp();
	const reload = Promise.withResolvers<void>();
	const reloading = Promise.withResolvers<void>();
	const asked = review.ask(input(), "draft", () => {
		reloading.resolve();
		return reload.promise;
	});
	expect(await review.ask(input(), "draft", noChange)).toBe(false);
	requests[0]?.resolve(reply({ error: "The connection changed.", changed: true }, 400));
	await reloading.promise;
	expect(review).toMatchObject({ busy: true, error: "The connection changed." });
	expect(await review.ask(input(), "draft", noChange)).toBe(false);
	reload.resolve();
	expect(await asked).toBe(false);
	expect(review).toMatchObject({ busy: false, error: "The connection changed." });
	expect(requests).toHaveLength(1);
});

test("stopping while a changed connection is read again keeps the reason", async () => {
	const { review, requests } = setUp();
	const reading = Promise.withResolvers<void>();
	void review.ask(input(), "draft", () => {
		reading.resolve();
		return new Promise(() => {});
	});
	requests[0]?.resolve(reply({ error: "The connection changed.", changed: true }, 400));
	await reading.promise;
	review.stop();
	expect(review).toMatchObject({ busy: false, error: "The connection changed." });
});

test("the reason stays when the changed connection cannot be read again", async () => {
	const { review, requests } = setUp();
	const asked = review.ask(input(), "draft", () => Promise.reject(new Error("No page.")));
	requests[0]?.resolve(reply({ error: "The connection changed.", changed: true }, 400));
	expect(await asked).toBe(false);
	expect(review).toMatchObject({ busy: false, error: "The connection changed." });
});

test("a reply after the user stopped waiting changes nothing, also during the next request", async () => {
	const { review, requests } = setUp();
	const first = review.ask(input(), "draft 1", noChange);
	review.stop();
	expect(requests[0]?.signal.aborted).toBe(true);
	expect(review).toMatchObject({ busy: false, holdsWork: false, error: stopped });
	const second = review.ask(input(), "draft 2", noChange);
	requests[0]?.resolve(reply({ prompt: "Too late." }));
	expect(await first).toBe(false);
	expect(review).toMatchObject({ busy: true, candidate: undefined, error: "" });
	requests[1]?.resolve(reply({ prompt: "A harbor." }));
	expect(await second).toBe(true);
	expect(review).toMatchObject({ source: "draft 2", candidate: "A harbor." });
});

test("the message stays when the stopped request fails", async () => {
	const { review, requests } = setUp();
	const asked = review.ask(input(), "draft", noChange);
	review.stop();
	requests[0]?.reject(new DOMException("Stopped.", "AbortError"));
	expect(await asked).toBe(false);
	expect(review.error).toBe(stopped);
});

test("clearing empties everything, and a late reply does not fill it again", async () => {
	const { review, requests } = setUp();
	const empty = values(review);
	Object.assign(review, {
		source: "draft",
		candidate: "A harbor.",
		refinements: 2,
		notes: true,
		instructions: "Add mist.",
		error: "No.",
		critique: { critique: "Flat.", ideas: ["Add mist."] },
		selected: ["Add mist."],
	});
	const asked = review.ask(input("refine"), "draft", noChange);
	review.clear();
	expect(requests[0]?.signal.aborted).toBe(true);
	expect(values(review)).toEqual(empty);
	requests[0]?.resolve(reply({ prompt: "Too late." }));
	expect(await asked).toBe(false);
	expect(values(review)).toEqual(empty);
});

function values(review: InstanceType<typeof PromptReview>) {
	const { busy, holdsWork, source, candidate, refinements, notes } = review;
	const { instructions, error, critique, selected } = review;
	return {
		busy,
		holdsWork,
		source,
		candidate,
		refinements,
		notes,
		instructions,
		error,
		critique,
		selected,
	};
}
