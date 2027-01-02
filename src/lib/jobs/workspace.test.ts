import { expect, test } from "bun:test";
import type { Attachment } from "#lib/composer/attachments.ts";
import type { Sending } from "#lib/composer/composer.svelte.ts";
import "#lib/composer/runes.fixture.ts";
import { newAttachmentId } from "#lib/core/attachment.ts";
import type { Filling, RepeatRequest, SendRequest } from "#lib/core/contract.ts";
import type { EnhanceInput } from "#lib/core/enhancer.ts";

const { Workspace } = await import("./workspace.svelte.ts");
const flush = async () => {
	for (let turn = 0; turn < 20; turn++) await Promise.resolve();
	await Bun.sleep(0);
};
const accepted = () => Response.json({ jobs: ["1"] });
const refused = (message: string) => Response.json({ message }, { status: 400 });

function setUp(answers: (() => Response | Promise<Response>)[] = []) {
	const sent: (SendRequest | RepeatRequest)[] = [];
	const released: string[] = [];
	const pauses: number[] = [];
	const uploads: { url: string; headers: Record<string, string>; signal: AbortSignal }[] = [];
	const settle: ((response: Response | Error) => void)[] = [];
	const media: { method: string; answer: (response: Response | Error) => void }[] = [];
	const asked: (PromiseWithResolvers<Response> & { signal: AbortSignal })[] = [];
	let accepts = 0;
	const workspace = new Workspace({
		async fetch(url, init) {
			if (url.startsWith("/media/"))
				return new Promise((resolve, reject) => {
					const { signal } = init;
					const stop = () => reject(new DOMException("Aborted.", "AbortError"));
					if (signal?.aborted) stop();
					signal?.addEventListener("abort", stop);
					media.push({
						method: init.method ?? "GET",
						answer: (reply) => (reply instanceof Error ? reject(reply) : resolve(reply)),
					});
				});
			if (init.method === "DELETE") {
				released.push(decodeURIComponent(url.slice("/attachments/".length)));
				return new Response(null, { status: 204 });
			}
			if (url === "/enhance") {
				const request = Promise.withResolvers<Response>();
				asked.push({ ...request, signal: init.signal as AbortSignal });
				return request.promise;
			}
			if (url === "/send") sent.push(JSON.parse(String(init.body)));
			return (answers.shift() ?? accepted)();
		},
		upload: (url, { headers, signal }) => {
			uploads.push({ url, headers, signal });
			return new Promise((resolve, reject) =>
				settle.push((answer) => (answer instanceof Error ? reject(answer) : resolve(answer))),
			);
		},
		wait: async (ms) => pauses.push(ms),
		measure: async () => 4,
		onaccepted: () => accepts++,
	});
	return {
		workspace,
		sent,
		released,
		pauses,
		uploads,
		settle,
		media,
		asked,
		accepts: () => accepts,
	};
}
const file: Attachment = {
	id: newAttachmentId(),
	name: "a.png",
	kind: "image",
	file: new File(["x"], "ä.png", { type: "image/png" }),
};
const press = (sendId: string, attachments: Attachment[] = []): Sending => ({
	sendId,
	model: { provider: "north", operation: "generate", id: "sketch-1" },
	input: { prompt: sendId },
	attachments,
	jobs: 1,
	estimate: { known: false, text: "" },
});
const question: EnhanceInput = {
	requestId: "1",
	revision: 1,
	output: "image",
	action: "format",
	prompt: "Harbor",
	instructions: "",
	images: 0,
	videos: 0,
	audio: 0,
};
const builtAt = "2026-01-01T00:00:00.000Z";
const lost = () => Promise.reject(new TypeError("lost"));

test("a lost answer is asked for again with the same Send ID", async () => {
	const { workspace, sent, pauses, accepts } = setUp([
		lost,
		() => new Response(null, { status: 502 }),
	]);
	workspace.send("image", press("a"), builtAt);
	expect(workspace.holdsWork).toBe(true);
	await flush();
	expect(sent.map(({ sendId }) => sendId)).toEqual(["a", "a", "a"]);
	for (const request of sent) expect(request).toMatchObject({ catalogBuiltAt: builtAt });
	expect(pauses).toEqual([500, 1000]);
	expect([accepts(), workspace.holdsWork, workspace.sends.failed("image")]).toEqual([
		1,
		false,
		undefined,
	]);
});

test("only a reply for the whole batch and its own files releases a send", async () => {
	const jobs = ["1", "2"];
	const replies = [
		{ jobs: "12" },
		{ jobs: ["1"] },
		{ jobs: ["1", "1"] },
		{ jobs: ["1", 2] },
		{ jobs, awaited: {} },
		{ jobs, awaited: [file.id, null] },
		{ jobs, awaited: [newAttachmentId()] },
	];
	for (const reply of replies) {
		const { workspace, sent, accepts, settle, released, uploads } = setUp([
			() => Response.json(reply),
			() => refused("Request could not be read."),
			() => Response.json({ jobs }),
		]);
		workspace.attach(file);
		settle[0]?.(Response.json({ treatment: "cleaned" }));
		await flush();
		const request = press(crypto.randomUUID(), [file]);
		workspace.send("image", { ...request, jobs: 2, input: { image_url: file.id } }, builtAt);
		workspace.detach(file.id);
		await flush();
		expect(workspace.sends.failed("image")).toMatchObject({ unknown: 1 });
		expect([accepts(), released, uploads.length]).toEqual([0, [], 1]);
		workspace.sends.failed("image")?.retry();
		await flush();
		expect(sent).toEqual([sent[0], sent[0], sent[0]]);
		expect(accepts()).toBe(1);
		expect(released).toEqual([file.id]);
	}
});

test("a send that never left the browser says why, but not that an earlier try was not sent", async () => {
	const unsent = () => Response.json({ message: "No key.", unsent: true }, { status: 503 });
	const { workspace, pauses } = setUp([
		unsent,
		lost,
		unsent,
		() => new Response("bad", { status: 400 }),
		() => refused("Too many."),
	]);
	const failed = () => workspace.sends.failed("image");
	workspace.send("image", press("a"), builtAt);
	await flush();
	expect(failed()).toMatchObject({ unknown: 0, message: "No key." });
	expect(pauses).toEqual([]);
	// A refusal can arrive before the studio checks the Send ID.
	for (let retry = 0; retry < 3; retry++) {
		failed()?.retry();
		await flush();
		expect(failed()).toMatchObject({ count: 1, unknown: 1 });
	}
	expect(failed()?.message).toBe("Too many.");
});

test("a refused send stays until it is repeated with its own ID or dismissed", async () => {
	const { workspace, sent, pauses } = setUp([() => refused("No key."), () => refused("No key.")]);
	workspace.send("image", press("a"), builtAt);
	workspace.send("image", press("b"), builtAt);
	workspace.send("video", press("c"), builtAt);
	await flush();
	expect(workspace.sends.failed("image")).toMatchObject({
		count: 2,
		unknown: 0,
		message: "No key.",
	});
	expect(workspace.sends.failed("video")).toBeUndefined();
	expect(pauses).toEqual([]);
	workspace.sends.failed("image")?.retry();
	await flush();
	expect(sent.map(({ sendId }) => sendId)).toEqual(["a", "b", "c", "a", "b"]);
	expect(workspace.sends.failed("image")).toBeUndefined();
});

test("retry and dismiss apply only to the failed sends that offered them", async () => {
	const answer = Promise.withResolvers<Response>();
	const { workspace, sent, accepts } = setUp([
		() => refused("No key."),
		() => answer.promise,
		() => refused("Price changed."),
	]);
	workspace.send("image", press("a"), builtAt);
	await flush();
	const first = workspace.sends.failed("image");
	first?.retry();
	first?.retry();
	first?.dismiss();
	expect(workspace.holdsWork).toBe(true);
	answer.resolve(accepted());
	await flush();
	expect(accepts()).toBe(1);
	workspace.send("image", press("b"), builtAt);
	await flush();
	const second = workspace.sends.failed("image");
	expect(second?.message).toBe("Price changed.");
	workspace.reset();
	second?.retry();
	await flush();
	expect(sent.map(({ sendId }) => sendId)).toEqual(["a", "a", "b"]);
	expect(workspace.holdsWork).toBe(false);
});

test("counts the sends that may have arrived apart from the refused ones", async () => {
	const { workspace } = setUp([() => refused("No key."), ...Array(20).fill(lost)]);
	workspace.send("image", press("a"), builtAt);
	await flush();
	workspace.send("image", press("b"), builtAt);
	await flush();
	expect(workspace.sends.failed("image")).toMatchObject({ count: 2, unknown: 1 });
});

test("a studio that stays away ends in a failed send, not in silence", async () => {
	const { workspace, sent } = setUp(Array(20).fill(lost));
	workspace.send("image", press("a"), builtAt);
	await flush();
	expect(new Set(sent.map(({ sendId }) => sendId))).toEqual(new Set(["a"]));
	expect(workspace.sends.failed("image")).toMatchObject({
		unknown: 1,
		message: expect.stringContaining("never sends a job twice"),
	});
	workspace.sends.failed("image")?.dismiss();
	expect(workspace.sends.failed("image")).toBeUndefined();
});

test("a file taken out of the draft is kept until its sends are answered and it has arrived", async () => {
	const answer = Promise.withResolvers<Response>();
	const { workspace, released, settle, uploads } = setUp([() => answer.promise]);
	workspace.attach(file);
	workspace.send("image", press("a", [file]), builtAt);
	workspace.detach(file.id);
	await flush();
	expect([released, uploads[0]?.signal.aborted]).toEqual([[], false]);
	expect(uploads[0]?.headers["x-file-name"]).toBe("%C3%A4.png");
	settle[0]?.(Response.json({ treatment: "cleaned" }));
	await flush();
	expect(released).toEqual([]);
	answer.resolve(accepted());
	await flush();
	expect(released).toEqual([file.id]);
	expect(workspace.uploads).toEqual({});
});

test("a send reports only measured clip lengths and names saved inputs separately", async () => {
	const { workspace, sent } = setUp();
	const saved: Attachment = {
		id: newAttachmentId(),
		name: "Clip",
		kind: "video",
		retained: true,
		seconds: 1.25,
	};
	const unread = { ...saved, id: newAttachmentId(), seconds: 0 };
	const sending = press(crypto.randomUUID(), [file, saved, unread]);
	sending.input = { image_url: file.id, video_urls: [saved.id, unread.id] };
	workspace.send("video", sending, builtAt);
	await flush();
	expect(sent[0]).toEqual({
		...sending,
		catalogBuiltAt: builtAt,
		attachments: [file.id, saved.id, unread.id],
		held: [saved.id, unread.id],
		clipSeconds: { [saved.id]: 1.25 },
	});
});

test("a file that was never sent stops uploading when it is removed", async () => {
	const { workspace, released, uploads } = setUp();
	workspace.attach(file);
	workspace.detach(file.id);
	expect([released, uploads[0]?.signal.aborted, workspace.holdsWork]).toEqual([
		[file.id],
		true,
		false,
	]);
});

test("an image that cannot be cleaned is sent unchanged only after the user says so", async () => {
	const { workspace, settle, uploads } = setUp();
	workspace.attach(file);
	settle[0]?.(Response.json({ message: "Not cleaned.", uncleaned: true }, { status: 422 }));
	await flush();
	expect(workspace.uploads[file.id]).toEqual({
		state: "failed",
		message: "Not cleaned.",
		uncleaned: true,
	});
	expect(uploads[0]?.headers).not.toHaveProperty("x-send-unchanged");
	void workspace.upload(file.id, true);
	settle[1]?.(Response.json({ treatment: "as-is" }));
	await flush();
	expect(uploads[1]?.headers).toMatchObject({ "x-send-unchanged": "true" });
	expect(workspace.uploads[file.id]).toEqual({ state: "done", treatment: "as-is" });
});

test("a file that the studio has deleted meanwhile is uploaded again as it was", async () => {
	const waits = () => Response.json({ jobs: ["1"], awaited: [file.id] });
	const { workspace, settle, uploads } = setUp([waits, waits]);
	workspace.attach(file);
	workspace.send("image", press("a", [file]), builtAt);
	await flush();
	// Its first upload is still under way.
	expect(uploads).toHaveLength(1);
	settle[0]?.(Response.json({ treatment: "as-is" }));
	await flush();
	workspace.send("image", press("b", [file]), builtAt);
	await flush();
	expect(uploads).toHaveLength(2);
	expect(uploads[1]?.headers).toMatchObject({ "x-send-unchanged": "true" });
	expect(workspace.sends.failed("image")).toBeUndefined();
});

test("a file that arrives while its job is being sent is not uploaded again", async () => {
	const answer = Promise.withResolvers<Response>();
	const { workspace, settle, uploads } = setUp([() => answer.promise]);
	workspace.attach(file);
	workspace.send("image", press("a", [file]), builtAt);
	settle[0]?.(Response.json({ treatment: "cleaned" }));
	await flush();
	// The studio wrote this answer before it had the file.
	answer.resolve(Response.json({ jobs: ["1"], awaited: [file.id] }));
	await flush();
	expect(uploads).toHaveLength(1);
});

test("a sent file that failed after it left the draft can still be uploaded again", async () => {
	const { workspace, settle } = setUp();
	workspace.attach(file);
	workspace.send("image", press("a", [file]), builtAt);
	workspace.detach(file.id);
	settle[0]?.(new Error("lost"));
	await flush();
	expect(workspace.stranded).toEqual([{ id: file.id, name: "a.png" }]);
});

test("an earlier job fills a studio, attaches files again and can be undone", async () => {
	const { workspace, uploads, released, sent } = setUp();
	workspace.setDraft("image", { values: { prompt: "mine" }, attachments: [] });
	workspace.attach(file);
	workspace.send("image", press("a", [file]), builtAt);
	await flush();
	workspace.fill({
		name: "Sketch 1",
		output: "image",
		model: press("a").model,
		input: { prompt: "attachment: earlier", image_urls: [file.id, newAttachmentId()] },
	});
	const { values, attachments } = workspace.draft("image");
	const id = attachments[0]?.id as string;
	expect(id).not.toBe(file.id);
	expect(values).toEqual({ prompt: "attachment: earlier", image_urls: [id] });
	expect(workspace.filled("image")).toMatchObject({ missingFiles: 1, continues: false });
	expect(uploads).toHaveLength(2);
	expect(sent).toHaveLength(1);

	workspace.restore("image");
	expect(workspace.draft("image").values).toEqual({ prompt: "mine" });
	expect(released).toEqual([id]);
	expect(workspace.filled("image")).toBeUndefined();
});

test("Edit draft twice keeps the user's own draft, until they edit the filled one", () => {
	const { workspace, released, asked } = setUp();
	const fill = (prompt: string) =>
		workspace.fill({
			name: "Sketch 1",
			output: "image",
			model: press("a").model,
			input: { prompt },
		});
	workspace.setDraft("image", { values: { prompt: "mine" }, attachments: [file] });
	const review = workspace.review("image");
	fill("first job");
	review.candidate = "My formatted prompt";
	workspace.review("image").instructions = "Add mist.";
	void workspace.review("image").ask(question, "", async () => {});
	workspace.setDraft("image", { ...workspace.draft("image"), jobs: "3" });
	fill("second job");
	expect(released).toEqual([]);
	expect(asked[0]?.signal.aborted).toBe(true);
	expect(workspace.review("image").candidate).toBeUndefined();
	workspace.restore("image");
	expect(workspace.review("image").candidate).toBe("My formatted prompt");
	expect(workspace.draft("image")).toEqual({ values: { prompt: "mine" }, attachments: [file] });

	const json = { text: "{", error: "This is not complete JSON." };
	fill("first job");
	workspace.setDraft("image", { ...workspace.draft("image"), json });
	fill("second job");
	workspace.restore("image");
	expect(workspace.draft("image")).toMatchObject({ values: { prompt: "first job" }, json });

	workspace.setDraft("image", { values: {}, attachments: [file] });
	released.length = 0;
	fill("first job");
	workspace.setDraft("image", { ...workspace.draft("image"), values: { prompt: "edited" } });
	fill("second job");
	expect(released).toEqual([file.id]);
	workspace.restore("image");
	expect(workspace.draft("image").values).toEqual({ prompt: "edited" });
});

test("a review that was set aside still gets its reply, and comes back with its draft", async () => {
	const { workspace, asked } = setUp();
	const review = workspace.review("image");
	void review.ask(question, "", async () => {});
	workspace.fill({ name: "Sketch 1", output: "image", model: press("a").model, input: {} });
	asked[0]?.resolve(Response.json({ prompt: "A quiet harbor." }));
	await flush();
	expect(workspace.review("image").candidate).toBeUndefined();
	// Only the set-aside review is left to lose.
	workspace.setDraft("image", { values: {}, attachments: [] });
	expect(workspace.holdsWork).toBe(true);
	workspace.restore("image");
	expect(workspace.review("image")).toBe(review);
	expect(review.candidate).toBe("A quiet harbor.");
	expect(asked).toHaveLength(1);
});

test("a set-aside text request stops when its draft is dismissed or the login ends", () => {
	for (const action of ["dismiss", "reset"]) {
		const { workspace, asked } = setUp();
		void workspace.review("image").ask(question, "", async () => {});
		workspace.fill({ name: "Sketch 1", output: "image", model: press("a").model, input: {} });
		expect(asked[0]?.signal.aborted).toBe(false);
		if (action === "dismiss") workspace.dismissFilled("image");
		else workspace.reset();
		expect(asked[0]?.signal.aborted).toBe(true);
	}
});

test("closing the tab loses drafts and sends without an answer, but nothing of a fresh studio", async () => {
	const { workspace } = setUp([() => refused("No key.")]);
	expect(workspace.holdsWork).toBe(false);
	const model = { provider: "north", operation: "generate", id: "sketch-1" };
	workspace.setDraft("image", { model, values: {}, attachments: [] });
	expect(workspace.holdsWork).toBe(true);
	workspace.reset();
	// A result that still waits for a model.
	workspace.setDraft("image", { values: {}, attachments: [file] });
	expect(workspace.holdsWork).toBe(true);
	workspace.reset();
	workspace.send("image", press("a"), builtAt);
	expect(workspace.holdsWork).toBe(true);
	await flush();
	expect(workspace.holdsWork).toBe(true);
	workspace.sends.failed("image")?.dismiss();
	expect(workspace.holdsWork).toBe(false);
});

test("an upload cut off by a change of session under the same login is repeated", async () => {
	const { workspace, uploads, settle } = setUp();
	workspace.attach(file);
	settle[0]?.(new DOMException("The studio changed session.", "AbortError"));
	await flush();
	expect(uploads.map(({ url }) => url)).toEqual(
		Array(2).fill(`/attachments/${encodeURIComponent(file.id)}`),
	);
	settle[1]?.(Response.json({ treatment: "cleaned" }));
	await flush();
	expect(workspace.uploads[file.id]).toEqual({ state: "done", treatment: "cleaned" });
});

test("a change of login empties everything and stops what is under way", async () => {
	const { workspace, sent, uploads, asked } = setUp([lost]);
	void workspace.review("video").ask(question, "", async () => {});
	workspace.review("image").candidate = "Private draft";
	workspace.setDraft("video", { values: { prompt: "mine" }, attachments: [file] });
	workspace.attach(file);
	workspace.send("video", press("a"), builtAt);
	workspace.reset();
	await flush();
	expect(sent).toHaveLength(1);
	expect(uploads[0]?.signal.aborted).toBe(true);
	expect(asked[0]?.signal.aborted).toBe(true);
	expect(workspace.review("image").candidate).toBeUndefined();
	expect(workspace.draft("video").values).toEqual({});
	expect(workspace.holdsWork).toBe(false);
});

test("a file over the limit is never uploaded and says why", () => {
	const { workspace, uploads } = setUp();
	const file = new File([], "film.mp4");
	Object.defineProperty(file, "size", { value: 100 * 1024 * 1024 + 1 });
	const id = newAttachmentId();
	workspace.attach({ id, name: file.name, kind: "video", file });
	expect(workspace.uploads[id]).toEqual({
		state: "failed",
		message: "It is larger than 100 MB.",
	});
	expect(uploads).toEqual([]);
});

const clip = { id: "clip-1", name: "Tide loop.webm", type: "video/webm" };
const found = (size: number) => new Response(null, { headers: { "content-length": String(size) } });
const stay = new AbortController().signal;

test("a saved clip joins the draft at once, is read there and uploaded as it is", async () => {
	const { workspace, media, uploads, settle, sent } = setUp();
	workspace.setDraft("video", { values: { prompt: "mine" }, attachments: [file] });
	const taken = workspace.take("video", clip, stay);
	expect(workspace.draft("video").attachments).toEqual([file]);
	media[0]?.answer(found(5));
	expect(await taken).toBeUndefined();
	const { values, attachments, arrived } = workspace.draft("video");
	const added = attachments[1];
	const id = added?.id as string;
	expect(values).toEqual({ prompt: "mine" });
	expect(added).toMatchObject({ name: clip.name, kind: "video" });
	expect(arrived).toEqual([id]);
	expect(workspace.uploads[id]).toEqual({ state: "sending", loaded: 0, total: 10 });
	expect(media.map(({ method }) => method)).toEqual(["HEAD", "GET"]);

	// A second press while it is read finds it there.
	const again = workspace.take("video", clip, stay);
	media[2]?.answer(found(5));
	await again;
	expect(workspace.draft("video").attachments).toHaveLength(2);
	expect(media).toHaveLength(3);

	media[1]?.answer(new Response("bytes"));
	await flush();
	expect(workspace.uploads[id]).toEqual({ state: "sending", loaded: 5, total: 10 });
	const held = workspace.draft("video").attachments[1];
	expect(held).toMatchObject({ seconds: 4 });
	expect([held?.file?.name, held?.file?.type, await held?.file?.text()]).toEqual([
		clip.name,
		clip.type,
		"bytes",
	]);
	expect(uploads).toHaveLength(1);
	settle[0]?.(Response.json({ treatment: "as-is" }));
	await flush();
	expect(workspace.uploads[id]).toEqual({ state: "done", treatment: "as-is" });
	expect(sent).toEqual([]);
	expect(workspace.draft("image").attachments).toEqual([]);
});

test("a saved file that is missing, too large or no longer wanted leaves the draft alone", async () => {
	const { workspace, media } = setUp();
	const take = async (answer: Response | Error, left = stay) => {
		const taken = workspace.take("video", clip, left);
		media.at(-1)?.answer(answer);
		return taken;
	};
	expect(await take(new Response(null, { status: 404 }))).toBe(
		"This file is no longer in Gallery.",
	);
	expect(await take(found(100 * 1024 * 1024 + 1))).toBe(
		"Tide loop.webm cannot be used. It is larger than 100 MB.",
	);
	expect(await take(Response.json({ message: "No key." }, { status: 503 }))).toBe("No key.");
	// It asks once more before it says so.
	const lost = take(new TypeError("lost"));
	await flush();
	media.at(-1)?.answer(new TypeError("lost"));
	expect(await lost).toBe("Siluet did not answer. Try again.");
	expect(await take(found(5), AbortSignal.abort())).toBeUndefined();
	const late = workspace.take("video", clip, stay);
	workspace.reset();
	media.at(-1)?.answer(found(5));
	expect(await late).toBeUndefined();
	expect(workspace.draft("video").attachments).toEqual([]);
	expect(media.every(({ method }) => method === "HEAD")).toBe(true);
});

test("a saved file is taken although the first answer about it is lost", async () => {
	const { workspace, media } = setUp();
	const taken = workspace.take("video", clip, stay);
	media[0]?.answer(new TypeError("lost"));
	await flush();
	media[1]?.answer(found(5));
	expect(await taken).toBeUndefined();
	expect(workspace.draft("video").attachments).toMatchObject([{ name: clip.name }]);
});

test("a saved file that could not be read can be tried again, and stops when it is removed", async () => {
	const { workspace, media, uploads, released } = setUp();
	const taken = workspace.take("video", clip, stay);
	media[0]?.answer(found(5));
	await taken;
	const id = workspace.draft("video").attachments[0]?.id as string;
	// Its end is missing, and then the file is gone.
	media[1]?.answer(new Response("byte"));
	await flush();
	media[2]?.answer(new Response(null, { status: 404 }));
	await flush();
	expect(workspace.uploads[id]).toEqual({
		state: "failed",
		message: "It is no longer in Gallery.",
	});
	void workspace.upload(id);
	expect(workspace.uploads[id]).toMatchObject({ state: "sending", loaded: 0 });
	workspace.detach(id);
	media[3]?.answer(new Response("bytes"));
	await flush();
	expect(uploads).toEqual([]);
	expect(released).toEqual([id]);
	expect(workspace.uploads).toEqual({});
});

test("Edit draft keeps a draft that a saved file was added to", async () => {
	const { workspace, media, released } = setUp();
	const again = () =>
		workspace.fill({ name: "Reel 2", output: "video", model: press("a").model, input: {} });
	again();
	const taken = workspace.take("video", clip, stay);
	media[0]?.answer(found(5));
	await taken;
	again();
	expect(released).toEqual([]);
	workspace.restore("video");
	expect(workspace.draft("video").attachments).toMatchObject([{ name: clip.name }]);
});

test("Generate again has one ID across reconnects and leaves the draft and its review intact", async () => {
	const { workspace, sent, accepts } = setUp([lost, accepted, accepted]);
	const draft = {
		model: press("a").model,
		values: { prompt: "New" },
		attachments: [file],
		jobs: "5",
	};
	workspace.setDraft("image", draft);
	const review = workspace.review("image");
	review.instructions = "Add fog.";
	const offer = {
		output: "image",
		estimate: { known: true, amount: 4, currency: "credits", basis: "exact" },
	} as const;
	const work = workspace.sends.repeat("selected", offer);
	await workspace.sends.repeat("selected", offer);
	expect(await work).toEqual({ job: "1" });
	expect(sent).toHaveLength(2);
	expect(sent[0]).toEqual({
		sendId: expect.any(String),
		repeat: "selected",
		estimate: offer.estimate,
	});
	expect(sent.slice(1)).toEqual(sent.slice(0, 1));
	await workspace.sends.repeat("selected", offer);
	expect(sent[2]?.sendId).not.toBe(sent[0]?.sendId);
	expect(accepts()).toBe(2);
	expect(workspace.draft("image")).toBe(draft);
	expect(workspace.review("image")).toBe(review);
	expect(review.instructions).toBe("Add fog.");
});

test("retrying a draft leaves a failed repeat for its own button", async () => {
	const { workspace, sent } = setUp([() => refused("Price changed."), () => refused("No key.")]);
	await workspace.sends.repeat("selected", {
		output: "image",
		estimate: { known: true, amount: 4, currency: "credits", basis: "exact" },
	});
	workspace.send("image", press("draft"), builtAt);
	await flush();
	expect(workspace.sends.failed("image")?.count).toBe(1);
	workspace.sends.failed("image")?.retry();
	await flush();
	expect(sent.slice(2)).toEqual([sent[1]]);
	expect(workspace.sends.failed("image", "selected")?.message).toBe("Price changed.");
});

test("Edit draft uses retained copies in place and identifies the missing role", async () => {
	const { workspace, sent, uploads, released } = setUp();
	const mask = newAttachmentId();
	const other = newAttachmentId();
	const filling: Filling = {
		name: "Sketch 1",
		output: "image",
		model: press("a").model,
		input: { prompt: "Earlier", mask_url: mask, image_urls: [file.id] },
		retained: [file.id, other].map((id) => ({
			id,
			type: "image/png",
			size: 20,
			treatment: "cleaned",
		})),
		fileLabels: { [file.id]: "Images 1", [mask]: "Mask" },
	};
	workspace.fill(filling);
	const draft = workspace.draft("image");
	expect(draft.attachments).toEqual([
		{ id: file.id, name: "Images 1", kind: "image", retained: true },
	]);
	expect(draft.values.image_urls).toEqual([file.id]);
	expect(draft.values.mask_url).toBeUndefined();
	expect(workspace.filled("image")?.missingLabels).toEqual(["Mask"]);
	workspace.fill(filling);
	expect(released).toEqual([]);
	workspace.send(
		"image",
		{ ...press("one", draft.attachments), input: { image_urls: [file.id] } },
		builtAt,
	);
	workspace.restore("image");
	expect(released).toEqual([]);
	await flush();
	expect(uploads).toEqual([]);
	expect(sent[0]).toMatchObject({ attachments: [file.id], held: [file.id] });
	expect(released).toEqual([file.id]);
});

test("saved inputs wait for placement and opening another copy preserves the original draft", () => {
	const { workspace, uploads, sent, released } = setUp();
	const mine = { values: { prompt: "mine" }, attachments: [{ ...file, id: newAttachmentId() }] };
	workspace.setDraft("image", mine);
	const copy: Filling = {
		name: "Sketch 1",
		output: "image",
		model: press("a").model,
		input: { seed: 3 },
		optionsOnly: true,
		retained: [{ id: file.id, type: "image/png", size: 20, treatment: "cleaned" }],
	};
	workspace.fill(copy);
	expect(workspace.draft("image")).toMatchObject({
		values: { seed: 3 },
		leftOut: { files: [file.id] },
		attachments: [{ id: file.id, retained: true }],
	});
	expect(workspace.filled("image")?.missingFiles).toBe(0);
	workspace.fill(copy);
	expect(released).toEqual([]);
	workspace.restore("image");
	expect(workspace.draft("image")).toBe(mine);
	expect([uploads, sent]).toEqual([[], []]);
});

test("restoring and resending a shared attachment keeps the preview and the draft hold", async () => {
	const { workspace, uploads, released, settle } = setUp();
	const mine = { values: { image_urls: [file.id] }, attachments: [file] };
	workspace.setDraft("image", mine);
	workspace.attach(file);
	settle[0]?.(Response.json({ treatment: "cleaned" }));
	workspace.send("image", press("original", [file]), builtAt);
	await flush();
	workspace.fill({
		name: "Sketch 1",
		output: "image",
		model: press("a").model,
		input: mine.values,
		retained: [{ id: file.id, type: "image/png", size: 20, treatment: "cleaned" }],
	});
	const restored = workspace.draft("image").attachments[0];
	workspace.setDraft("image", { values: {}, attachments: [] });
	workspace.detach(file.id);
	workspace.restore("image");
	workspace.send("image", press("next", workspace.draft("image").attachments), builtAt);
	await flush();
	expect(released).toEqual([]);
	expect(restored?.file).toBe(file.file);
	expect(restored?.name).toBe(file.name);
	expect(uploads).toHaveLength(1);
	workspace.setDraft("image", { values: {}, attachments: [] });
	workspace.detach(file.id);
	expect(released).toEqual([file.id]);
});

test("a late Edit draft cannot overwrite newer work or bring back a request after sign-out", async () => {
	const earlier = Promise.withResolvers<Response>();
	const later = Promise.withResolvers<Response>();
	const { workspace, sent, released } = setUp([() => earlier.promise, () => later.promise]);
	const reply = () =>
		Response.json({
			name: "Sketch 1",
			output: "image",
			model: press("a").model,
			input: { prompt: "Earlier", image_urls: [file.id] },
			retained: [{ id: file.id, type: "image/png", size: 20, treatment: "cleaned" }],
		});
	const pending = workspace.edit("first", stay);
	workspace.setDraft("image", { values: { prompt: "Typing" }, attachments: [] });
	earlier.resolve(reply());
	expect(await pending).toMatchObject({ message: expect.stringContaining("draft changed") });
	expect(workspace.draft("image").values.prompt).toBe("Typing");
	expect(released).toEqual([file.id]);
	const reset = workspace.edit("second", stay);
	workspace.reset();
	later.resolve(reply());
	expect(await reset).toBeUndefined();
	expect(workspace.draft("image").values).toEqual({});
	expect(sent).toEqual([]);
});
