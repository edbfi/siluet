import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import type { RequestEvent } from "@sveltejs/kit";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { standard, standardPricing } from "../../../../../tests/fixtures/toapis-standard-pricing";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import {
	miniImageAudioKey,
	miniLocalFrameKey,
} from "../../../shared/media-catalog/toapis-video-rows";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { h3LocalReferenceKey } from "../../../shared/video-studio/h3-local-references";
import { mediaCleaning } from "../../db/media-cleaning";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { createDraftBatches } from "./draft-batches";
import { fileAction } from "./http";
import { createFileQueue } from "./queue";
import { openTestStages } from "./stages.fixture";

const pending = () => ({ kind: "pending", draft: crypto.randomUUID(), generation: 2 });
const body = (...references: unknown[]) => ({
	draft: { ...createSeedreamDraft("poyo", "edit"), prompt: "Meadow", references },
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
async function open(mode?: "drafts" | "expiring", poolBytes?: number) {
	const feeds: PricingFeeds = {};
	const root = await createOwnerDirectory();
	const db = await openRuntimeInstallation(root);
	const scope = { owner: "creator", session: "active" };
	let now = Date.now();
	await claimOwner(db, scope.owner, scope.session, now);
	const store = providerStore(db);
	await store.save("poyo", "fixture", now, true, 0);
	await store.save("toapis", "fixture", now, true, 0, false, ["doubao-seedream-5-5"]);
	const cleaning = mediaCleaning(db);
	const batches = createDraftBatches(8, () => now);
	const uploads: number[][] = [];
	const edits: unknown[] = [];
	const queueObserver = { observe: async () => null };
	const stages = await openTestStages(db, { now: () => now }, poolBytes);
	let sent = 0;
	const queue = () =>
		createFileQueue(
			db,
			"fixture",
			stages,
			store.credential,
			mode
				? {
						batches,
						schedule: () => {},
						options: {
							pin: async () => async () => {
								throw new Error("unexpected transport");
							},
							balance: async () => "10",
							async upload(_provider, _key, _stage, bytes) {
								if (!(bytes instanceof Uint8Array)) throw new Error("Expected a buffered image.");
								uploads.push([...bytes]);
								return {
									kind: "ready",
									url: `https://storage.example.org/${uploads.length}`,
									...(mode === "expiring" && { expiresAt: now + 60000 }),
								};
							},
							async video(_key, wire) {
								edits.push(wire.body);
								return { kind: "accepted", taskId: "task" };
							},
							async edit(_provider, _key, wire) {
								edits.push(wire.body);
								return { kind: "accepted", taskId: "task" };
							},
						},
					}
				: async (_id, _key, _live, held) => {
						sent++;
						await held.release();
					},
			{
				now: () => now,
				loadFeeds: async () => feeds,
			},
		);
	let files = await queue();
	const post = async (
		data: unknown,
		operation: "review" | "submit" = "review",
		media: "image" | "video" = "image",
		session = scope.session,
	) => {
		const answer = await fileAction(
			{
				request: new Request("https://studio.test", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(data),
				}),
				locals: {
					session: { username: scope.owner, digest: session },
					studio: { files, queue: queueObserver, videoQueue: queueObserver },
				},
			} as unknown as RequestEvent,
			operation,
			media,
		);
		return { status: answer.status, ...(await answer.json()) };
	};
	async function stage(
		{ draft, generation }: { draft: string; generation?: number },
		n: number,
		rotated = false,
	) {
		const bytes = new Uint8Array([n]);
		const setting = await cleaning.read();
		return {
			kind: "file",
			stage: await stages.put(
				{ ...scope, draft },
				{
					bytes,
					digest: createHash("sha256").update(bytes).digest("hex"),
					size: 1,
					mime: "image/jpeg",
					transform: setting.enabled ? (rotated ? "reencoded-rotation" : "none") : "original",
					revision: setting.revision,
					rotated: !setting.enabled && rotated,
					width: 300,
					height: 200,
				},
				{ generation },
			),
		};
	}
	return {
		post,
		batches,
		discard: (draft: string) => stages.discardDraft({ ...scope, draft }),
		feeds,
		store,
		cleaning,
		uploads,
		edits,
		stage,
		now: () => now,
		advance: (ms: number) => {
			now += ms;
		},
		sent: () => sent,
		async restart() {
			await files.close();
			files = await queue();
		},
		async [Symbol.asyncDispose]() {
			await files.close();
			batches.shutdown();
			await stages.close();
			await db.close();
			await rm(root, { recursive: true, force: true });
		},
	};
}

test("pending and ready positions survive renewal, cleaned rotation and exact replay after expiry", async () => {
	await using api = await open();
	const first = await api.stage(pending(), 1);
	const second = pending();
	const link = { kind: "url", url: "https://images.example.com/r?photo=One" };
	const accepted = await api.post(body(first, link, second));
	expect(accepted).toMatchObject({
		status: 200,
		provisional: true,
		deadline: api.now() + 900000,
		unresolved: [],
		files: [{ position: 1, stage: first.stage }],
	});
	expect(accepted.editDisclosure.join(" ")).toContain("re-encoded if rotated");
	api.advance(500);
	const ready = await api.stage(second, 2, true);
	const request = body(first, link, ready);
	const final = await api.post(request);
	expect(final.files[0].stage.deadline).toBeGreaterThan(first.stage.deadline);
	const click = {
		...body({ kind: "file", stage: final.files[0].stage }, link, ready),
		acceptUnknown: true,
		token: final.token,
		whenReady: accepted.token,
	};
	expect(await api.post({ ...click, whenReady: `${accepted.token}a` }, "submit")).toMatchObject({
		status: 400,
	});
	expect(
		await api.post(
			{
				...click,
				whenReady: (
					await api.post({ ...body(second), ratioChosen: true }, "review", "image", "foreign")
				).token,
			},
			"submit",
		),
	).toMatchObject({ status: 400 });
	const forged = final.token.split(".");
	forged[3] = "fake";
	expect(await api.post({ ...click, token: forged.join(".") }, "submit")).toMatchObject({
		status: 400,
	});
	expect(await api.post({ ...click, token: accepted.token }, "submit")).toMatchObject({
		status: 400,
	});
	expect(await api.post({ ...click, ...body(first, link, second) }, "submit")).toMatchObject({
		status: 400,
	});
	expect(api.sent()).toBe(0);
	const result = await api.post(click, "submit");
	expect(result).toMatchObject({ status: 200, jobId: expect.any(String) });
	api.advance(900000);
	await api.restart();
	expect(await api.post(click, "submit")).toEqual(result);
	expect(await api.post({ ...click, whenReady: undefined }, "submit")).toMatchObject({
		status: 400,
	});
	expect(api.sent()).toBe(1);
});

test("reject malformed pending slots, changed positions, changed URLs and expired authority", async () => {
	await using api = await open();
	const slot = pending();
	for (const bad of [
		{ ...slot, generation: 0 },
		{ ...slot, draft: "x" },
		{ ...slot, extra: 1 },
	]) {
		expect(await api.post(body(bad))).toMatchObject({ status: 400 });
	}
	const link = { kind: "url", url: "https://images.example.com/r?photo=One" };
	const accepted = await api.post({ ...body(slot, link), ratioChosen: true });
	expect(accepted.unresolved).toEqual([]);
	const ready = await api.stage(slot, 1);
	for (const request of [
		body(link, ready),
		body(ready, { ...link, url: `${link.url}2` }),
		body(await api.stage(pending(), 2), link),
	]) {
		const final = await api.post(request);
		expect(
			await api.post(
				{ ...request, acceptUnknown: true, token: final.token, whenReady: accepted.token },
				"submit",
			),
		).toMatchObject({
			status: 409,
			error: "changed",
			categories: expect.arrayContaining(["request"]),
		});
	}
	api.advance(900000);
	const later = await api.stage({ ...slot, generation: 3 }, 3);
	const request = body(later, link);
	const final = await api.post(request);
	expect(
		await api.post(
			{ ...request, acceptUnknown: true, token: final.token, whenReady: accepted.token },
			"submit",
		),
	).toMatchObject({ status: 409, error: "stale" });
	expect(api.sent()).toBe(0);
});

test("the pending generation must match a numbered final descriptor", async () => {
	await using api = await open();
	const slot = pending();
	const approved = await api.post(body(slot));
	for (const generation of [undefined, 1, 3]) {
		const ready = await api.stage({ ...slot, generation }, 12);
		const request = body(ready);
		const final = await api.post(request);
		expect(
			await api.post(
				{ ...request, acceptUnknown: true, token: final.token, whenReady: approved.token },
				"submit",
			),
		).toMatchObject({ status: 409, error: "changed", categories: ["request"] });
	}
	expect(api.sent()).toBe(0);
});

test("original rotation, setting changes and credential changes require a fresh click", async () => {
	await using api = await open();
	const slot = pending();
	const clean = await api.post(body(slot));
	await api.cleaning.set(false, 0);
	const original = await api.post(body(slot));
	const ready = await api.stage(slot, 5, true);
	const request = body(ready);
	const final = await api.post(request);
	const submit = (token: string, whenReady: string) =>
		api.post({ ...request, acceptUnknown: true, token, whenReady }, "submit");
	expect(await submit(final.token, clean.token)).toMatchObject({
		error: "changed",
		categories: expect.arrayContaining(["cleaning"]),
	});
	expect(await submit(final.token, original.token)).toMatchObject({
		error: "changed",
		categories: ["disclosure"],
	});
	await api.store.save("poyo", "updated", api.now(), true, 1);
	expect(await submit((await api.post(request)).token, original.token)).toMatchObject({
		error: "changed",
		categories: expect.arrayContaining(["provider"]),
	});
	expect(api.sent()).toBe(0);
});

test("a fresh D2 target carries the first transfer through Review, and re-preparation cannot authorize a replacement", async () => {
	await using api = await open("drafts");
	const batch = { composer: crypto.randomUUID(), revision: 1, attachments: [crypto.randomUUID()] };
	const slot = pending();
	const accepted = await api.post({ ...body(slot), batch });
	expect(accepted.unresolved).toEqual([]);
	const ready = await api.stage(slot, 7);
	const request = { ...body(ready), batch };
	const final = await api.post(request);
	expect(final.batch.terms).toEqual(accepted.batch.terms);
	const click = {
		...request,
		token: final.token,
		whenReady: accepted.token,
		acceptUnknown: true,
		batch: { ...batch, terms: final.batch.terms, acceptUploadCost: false },
	};
	const result = await api.post(click, "submit");
	expect(result).toHaveProperty("jobId");
	for (let i = 0; i < 100 && !api.edits.length; i++) await Bun.sleep(5);
	expect(api.uploads).toEqual([[7]]);
	expect(api.edits).toHaveLength(1);
	expect(JSON.stringify(api.edits)).toContain("https://storage.example.org/1");
	const renewed = await api.post({ ...body({ ...slot, generation: 3 }), batch });
	expect(renewed.unresolved).toContain("existing batch");
	const replaced = await api.post(request);
	expect(replaced.batch.terms.slots[0]).toMatchObject({ copy: 2, transfer: "first-use-only" });
	expect(
		await api.post(
			{ ...click, token: replaced.token, batch: { ...click.batch, terms: replaced.batch.terms } },
			"submit",
		),
	).toMatchObject({ error: "changed", categories: expect.arrayContaining(["batch"]) });
	expect(api.uploads).toEqual([[7]]);
	expect(await api.post(click, "submit")).toEqual(result);
});

const h3 = (references: unknown[]) => ({
	...body(),
	operationKey: h3LocalReferenceKey,
	draft: {
		model: "h3-max",
		operation: h3LocalReferenceKey.operation,
		prompt: "Meadow",
		options: { duration: 5, resolution: "768p", aspect_ratio: "3:4" },
		references,
	},
});
test("a missing key blocks the file Review without hiding it", async () => {
	await using api = await open("drafts");
	await api.store.remove("poyo");
	const batch = { composer: crypto.randomUUID(), revision: 1, attachments: [crypto.randomUUID()] };
	const slot = pending();
	for (const file of [slot, await api.stage(slot, 3)]) {
		const answer = await api.post({ ...h3([file]), batch }, "review", "video");
		expect(answer.status).toBe(200);
		expect(answer.blockers).toContain("Connect a balance-verified Poyo.ai key in Settings.");
		expect(answer.batch.terms.revision).toBe(batch.revision);
	}
	expect(api.uploads).toEqual([]);
	expect(api.edits).toEqual([]);
});

test("H3 Max requires a final click for an unresolved signed count, including two slots that resolve to one file", async () => {
	await using api = await open();
	const first = await api.stage(pending(), 1);
	const slot = pending();
	const accepted = await api.post(h3([first, slot]), "review", "video");
	expect(accepted.unresolved).toContain("upload count");
	const ready = await api.stage(slot, 1);
	const request = h3([first, ready]);
	const final = await api.post(request, "review", "video");
	expect(final.uploads).toBe(1);
	expect(
		await api.post(
			{
				...request,
				token: final.token,
				whenReady: accepted.token,
				acceptTerms: true,
				acceptUnknown: true,
			},
			"submit",
			"video",
		),
	).toMatchObject({ error: "changed", categories: expect.arrayContaining(["disclosure"]) });
	expect(api.sent()).toBe(0);
});
test("H3 Max accepts a single pending reference and a signed Save acknowledgement", async () => {
	await using api = await open();
	const slot = pending();
	const inferred = await api.post(h3([slot]), "review", "video");
	expect(inferred.unresolved).toContain("aspect ratio");
	const accepted = await api.post({ ...h3([slot]), ratioChosen: true }, "review", "video");
	expect(accepted.unresolved).toEqual([]);
	const request = h3([await api.stage(slot, 1, true)]);
	const final = await api.post(request, "review", "video");
	const click = { ...request, token: final.token, whenReady: accepted.token, acceptUnknown: true };
	expect(await api.post(click, "submit", "video")).toMatchObject({ error: "invalid" });
	expect(await api.post({ ...click, acceptTerms: true }, "submit", "video")).toHaveProperty(
		"jobId",
	);
});

test("Kling 4.5 defers each pending frame and still checks its prepared partner", async () => {
	await using api = await open();
	const operationKey = {
		...h3LocalReferenceKey,
		model: "kling-4.5-preview",
		operation: "first-and-last-frame-to-video",
	};
	const review = (...frames: unknown[]) =>
		api.post(
			{
				...body(),
				operationKey,
				draft: {
					model: operationKey.model,
					operation: operationKey.operation,
					prompt: "",
					frames,
					options: { duration: 10, resolution: "480p" },
				},
			},
			"review",
			"video",
		);
	const link = "https://images.example.com/start.webp";
	const slot = pending();
	const projected = await review(link, slot);
	expect(projected).toMatchObject({
		status: 200,
		provisional: true,
		unresolved: ["ending frame dimensions"],
		wording: { framing: expect.stringContaining("Ending frame dimensions pending") },
	});
	expect(JSON.stringify(projected)).not.toContain("0 × 0");
	expect((await review(slot, slot)).unresolved).toEqual([
		"starting frame dimensions",
		"ending frame dimensions",
	]);
	const small = await api.stage(slot, 3, true);
	for (const start of [link, pending()])
		expect(await review(start, small)).toMatchObject({
			status: 400,
			error: "frame-shape",
			position: 2,
			width: 300,
			height: 200,
		});
	expect(await review(small, pending())).toMatchObject({
		status: 400,
		error: "frame-shape",
		position: 1,
	});
	expect(api.sent()).toBe(0);
});

test.each(["seedance-2-mini", "seedance-2"])("%s Auto names pending frames", async (model) => {
	await using api = await open();
	const link = "https://images.example.com/frame.webp";
	const review = (operation: string, frames: unknown[], aspect_ratio = "auto") =>
		api.post(
			{
				...body(),
				operationKey: { ...h3LocalReferenceKey, model, operation },
				ratioChosen: true,
				draft: {
					model,
					operation,
					prompt: "Meadow",
					frames,
					options: { duration: 4, resolution: "720p", generate_audio: false, aspect_ratio },
				},
			},
			"review",
			"video",
		);
	const [start, pair] = ["first-frame-to-video", "first-and-last-frame-to-video"];
	const slot = pending();
	const ready = await api.stage(pending(), 3, true);
	const waiting = (frame: string) => `${frame} frame dimensions pending.`;
	const linked = (frame: string) => `${frame} frame is a link Siluet does not open.`;
	const sized = (frame: string) => `${frame} frame 300 × 200 px.`;
	for (const [operation, frames, lines, unresolved] of [
		[start, [slot], [waiting("Starting")], ["starting"]],
		[pair, [slot, link], [waiting("Starting"), linked("Ending")], ["starting"]],
		[pair, [link, slot], [linked("Starting"), waiting("Ending")], ["ending"]],
		[pair, [slot, ready], [waiting("Starting"), sized("Ending")], ["starting"]],
		[pair, [ready, slot], [sized("Starting"), waiting("Ending")], ["ending"]],
		[pair, [slot, pending()], [waiting("Starting"), waiting("Ending")], ["starting", "ending"]],
	] as const) {
		const result = await review(operation, [...frames]);
		expect(result).toMatchObject({ status: 200, provisional: true });
		expect(
			(result.unresolved as string[]).filter((item) => item.endsWith("frame dimensions")),
		).toEqual(unresolved.map((role) => `${role} frame dimensions`));
		const { framing } = result.wording as { framing: string };
		expect(framing).toStartWith("Poyo.ai does not explain Auto.");
		expect(framing).toContain(`${lines.join(" ")} Gallery saves`);
		expect(framing).toContain("is still charged but not saved.");
		expect(framing).not.toContain("0 × 0");
	}
	// Without Auto a pending start keeps the shared line, and the ending frame is not checked.
	const fixed = await review(pair, [slot, link], "16:9");
	expect(fixed.wording).toMatchObject({
		framing:
			"Siluet will check the starting frame dimensions when preparation finishes. Siluet sends the ending frame link without opening it.",
	});
	expect((await review(pair, [link, slot], "16:9")).unresolved ?? []).not.toContain(
		"ending frame dimensions",
	);
	expect(api.sent()).toBe(0);
});

test("pending starting frames defer dimensions and pending WAVs defer audio properties", async () => {
	await using api = await open();
	const options = { duration: 10, resolution: "720p", aspect_ratio: "16:9", generate_audio: false };
	const key = { ...h3LocalReferenceKey, operation: "first-frame-to-video" };
	const seedance = { ...key, model: "seedance-2", operation: "first-and-last-frame-to-video" };
	const veo = { ...seedance, model: "veo3.1-fast-official" };
	for (const operationKey of [key, miniLocalFrameKey, seedance, veo]) {
		const request = {
			...body(),
			operationKey,
			ratioChosen: true,
			draft: {
				model: operationKey.model,
				operation: operationKey.operation,
				prompt: "Meadow",
				frames:
					operationKey === seedance || operationKey === veo
						? [pending(), "https://images.example.com/end.png"]
						: [pending()],
				options:
					operationKey === veo
						? { duration: 4, resolution: "1080p", aspect_ratio: "16:9", sound: true }
						: operationKey === key
							? { duration: 5, resolution: "768p" }
							: options,
			},
		};
		const result = await api.post(request, "review", "video");
		expect(result.unresolved).toContain("starting frame dimensions");
		expect(JSON.stringify(result)).not.toContain("0 × 0");
		if (operationKey === veo)
			expect(result).toMatchObject({
				wording: {
					framing: expect.stringContaining(
						"ending frame link to Poyo.ai in full without opening it",
					),
				},
			});
	}
	const request = {
		...body(),
		operationKey: miniImageAudioKey,
		draft: {
			model: miniImageAudioKey.model,
			operation: miniImageAudioKey.operation,
			prompt: "Meadow",
			references: ["https://images.example.com/r", pending()],
			options,
		},
	};
	expect(await api.post(request, "review", "video")).toMatchObject({
		status: 200,
		provisional: true,
		unresolved: ["audio properties"],
	});
});

test("Ideogram defers source area pricing and automatic ratio but accepts a pending guide", async () => {
	await using api = await open();
	const operationKey = {
		...h3LocalReferenceKey,
		model: "ideogram-v4.6-edit",
		operation: "reference-image-edit",
	} as const;
	const row = queueRowFor(operationKey);
	if (!row) throw new Error("Expected an Ideogram row");
	const draft = createDerivedDraft(row, "Meadow");
	draft.options = { ...draft.options, size: "auto", quality: "high" };
	const request = { ...body(), operationKey, draft: { ...draft, references: [pending()] } };
	const accepted = await api.post(request);
	expect(accepted.unresolved).toContain("price");
	const guide = pending();
	const guided = {
		...request,
		draft: {
			...draft,
			references: [{ kind: "url", url: "https://images.example.com/a" }],
			guides: [guide],
		},
	};
	const preview = await api.post(guided);
	expect(preview.unresolved).toEqual([]);
	const ready = { ...guided, draft: { ...guided.draft, guides: [await api.stage(guide, 1)] } };
	const final = await api.post(ready);
	expect(
		await api.post(
			{
				...ready,
				token: final.token,
				whenReady: preview.token,
				acknowledgeD4: true,
				acceptUnknown: true,
			},
			"submit",
		),
	).toHaveProperty("jobId");
});

test("a new quote changes price and consent, even with no change to the request", async () => {
	await using api = await open();
	const slot = pending();
	const approved = await api.post(body(slot));
	const now = new Date(api.now()).toISOString().replace(/\.\d{3}Z$/, "Z");
	api.feeds.poyo = {
		provider: "poyo",
		revision: "a".repeat(40),
		sourceDate: now,
		confirmedAt: now,
		rates: {
			"z-image": { kind: "per-request", credits: "2" },
			"seedream-5.5": {
				kind: "per-image-with-references",
				perReference: "1.6",
				resolutions: { "1K": "4", "1.5K": "4", "2K": "7" },
			},
		},
	};
	const request = body(await api.stage(slot, 5));
	const final = await api.post(request);
	expect(final.quote.status).toBe("known");
	expect(
		await api.post(
			{ ...request, token: final.token, whenReady: approved.token, acceptUnknown: true },
			"submit",
		),
	).toMatchObject({ status: 409, error: "changed", categories: ["price", "consent"] });
	expect(api.sent()).toBe(0);
});

test.each(["shipped", "derived"])(
	"ToAPIs %s file Review expires during batch issuance",
	async (path) => {
		await using api = await open("drafts");
		const key = {
			provider: "toapis",
			model: "doubao-seedream-5-0",
			operation: "reference-image-edit",
			route: "POST /v1/images/generations",
		} as const;
		const row = queueRowFor(key);
		if (!row) throw new Error("Missing Seedream fixture.");
		await api.store.save("toapis", "fixture", api.now(), true, 1, false, [
			"doubao-seedream-5-5",
			key.model,
		]);
		api.advance(inventoryFreshMs - 1);
		const batch = {
			composer: crypto.randomUUID(),
			revision: 1,
			attachments: [crypto.randomUUID()],
		};
		const references = [await api.stage(pending(), 1)];
		const request = {
			...body(),
			batch,
			...(path === "shipped"
				? { draft: { ...createSeedreamDraft("toapis", "edit"), prompt: "Meadow", references } }
				: { operationKey: key, draft: { ...createDerivedDraft(row, "Meadow"), references } }),
		};
		const review = api.batches.review;
		api.batches.review = (...args) => {
			const result = review(...args);
			api.advance(1);
			return result;
		};
		expect(await api.post(request)).toMatchObject({ status: 409, error: "stale" });
		expect(await api.post(request)).toMatchObject({ status: 200, access: { state: "stale" } });
		expect(api.uploads).toEqual([]);
	},
);

test("Standard keeps upload consent separate and binds the delivery rate through Queue when ready", async () => {
	await using api = await open("drafts");
	const key = {
		provider: "toapis",
		model: standard,
		operation: "reference-image-edit",
		route: "POST /v1/images/generations",
	} as const;
	const row = queueRowFor(key);
	if (!row) throw new Error("Missing Standard fixture.");
	await api.store.save("toapis", "fixture", api.now(), true, 1, false, [standard]);
	const batch = { composer: crypto.randomUUID(), revision: 1, attachments: [crypto.randomUUID()] };
	const slot = pending();
	const draft = createDerivedDraft(row, "Meadow");
	const request = (ref: unknown) => ({
		...body(),
		batch,
		operationKey: key,
		draft: { ...draft, references: [ref] },
	});
	const legacy = {
		...standardPricing(),
		observedAt: new Date(api.now()).toISOString().replace(/\.\d{3}Z$/, "Z"),
	};
	api.feeds.toapis = legacy;
	const pendingReview = () => api.post({ ...request(slot), ratioChosen: true });
	const approved = await pendingReview();
	expect(approved).toMatchObject({
		provisional: true,
		unresolved: [],
		requiresConsent: true,
		acceptUnknown: false,
		quote: { status: "unknown", advertisedUnitRate: { unit: "delivered-image", usd: "0.04" } },
		batch: { terms: { requiresUploadConsent: true } },
	});
	expect(approved.wording.priceConsent).toContain("charges for multiple images");
	api.feeds.toapis = undefined;
	const gap = await pendingReview();
	expect(gap).toMatchObject({
		requiresConsent: true,
		acceptUnknown: false,
		quote: { status: "unknown", reason: "missing-feed" },
	});
	expect(gap.wording).toEqual(approved.wording);
	const ready = request(await api.stage(slot, 1));
	const final = await api.post(ready);
	const click = {
		...ready,
		token: final.token,
		whenReady: gap.token,
		acceptUnknown: true,
		batch: { ...batch, terms: final.batch.terms, acceptUploadCost: true },
	};
	expect(await api.post({ ...click, whenReady: approved.token }, "submit")).toMatchObject({
		status: 409,
		error: "changed",
		categories: ["price"],
	});
	expect(await api.post({ ...click, acceptUnknown: false }, "submit")).toMatchObject({
		status: 400,
	});
	expect(
		await api.post({ ...click, batch: { ...click.batch, acceptUploadCost: false } }, "submit"),
	).toMatchObject({ status: 409 });
	expect(api.uploads).toEqual([]);
	expect(api.edits).toEqual([]);
	const claim = await api.post(click, "submit");
	expect(claim).toHaveProperty("jobId");
	for (let i = 0; i < 100 && !api.edits.length; i++) await Bun.sleep(5);
	await api.restart();
	api.feeds.toapis = legacy;
	expect(await api.post(click, "submit")).toEqual(claim);
	expect(api.uploads).toEqual([[1]]);
	expect(api.edits).toEqual([
		{
			model: standard,
			prompt: "Meadow",
			size: "auto",
			background: "auto",
			output_format: "png",
			metadata: {
				resolution: "4K",
				grounding: "none",
				thinkingConfig: { thinkingLevel: "auto" },
				media_resolution: "ultra_high",
			},
			n: 1,
			disable_nsfw: false,
			image_urls: ["https://storage.example.org/1"],
		},
	]);
});

test("Muse Image 2 binds 20 distinct pending files through Queue when ready and replay", async () => {
	await using api = await open("drafts", 20);
	const operationKey = {
		provider: "toapis",
		model: "muse-image-2",
		route: "POST /v1/images/generations",
		operation: "reference-image-edit",
	} as const;
	await api.store.save("toapis", "fixture", api.now(), true, 1, false, [operationKey.model]);
	const row = queueRowFor(operationKey);
	if (!row) throw Error("Missing Muse Image 2 edit");
	const prompt = "Light @Image20 like @Image1";
	const slots = Array.from({ length: 20 }, pending);
	const batch = {
		composer: crypto.randomUUID(),
		revision: 1,
		attachments: slots.map(() => crypto.randomUUID()),
	};
	const request = (references: unknown[]) => ({
		...body(),
		batch,
		operationKey,
		draft: { ...createDerivedDraft(row, prompt), references },
	});
	const pendingRequest = { ...request(slots), ratioChosen: true };
	const approved = await api.post(pendingRequest);
	expect(approved).toMatchObject({
		provisional: true,
		unresolved: [],
		requiresConsent: true,
		batch: { terms: { requiresUploadConsent: true } },
		wording: {
			edit: {
				order: expect.stringContaining("@Image20"),
				limit: "This model takes 1–20 references.",
			},
		},
	});
	expect(approved.batch.terms.slots).toEqual(
		slots.map((_, i) => ({ position: i + 1, copy: 1, transfer: "first" })),
	);
	for (const invalid of [
		{ ...pendingRequest, operationKey: { ...operationKey, model: "minimax-h3-image" } },
		{
			...pendingRequest,
			operationKey: { ...operationKey, provider: "poyo", route: "POST /api/generate/submit" },
		},
		{ ...pendingRequest, draft: { ...pendingRequest.draft, guides: [] } },
		{
			...pendingRequest,
			batch: { ...batch, attachments: [...batch.attachments.slice(0, 19), batch.attachments[0]] },
		},
		{
			...pendingRequest,
			batch: { ...batch, attachments: [...batch.attachments, crypto.randomUUID()] },
		},
		request([...slots, pending()]),
	])
		expect((await api.post(invalid)).status).toBe(400);
	expect(await api.post(request([...slots.slice(0, 19), slots[0]]))).toMatchObject({
		error: "duplicate",
		positions: [1, 20],
	});
	// Each prepared fixture costs one byte. A different draft still holds the last byte.
	const extra = pending();
	await api.stage(extra, 21);
	const stages = await Promise.all(slots.slice(0, 19).map((slot, i) => api.stage(slot, i + 1)));
	await expect(api.stage(slots[19], 20)).rejects.toThrow("Local scratch full");
	expect(api.uploads).toEqual([]);
	await api.discard(extra.draft);
	stages.push(await api.stage(slots[19], 20));
	const ready = request(stages);
	const final = await api.post(ready);
	expect(final.batch.terms).toEqual(approved.batch.terms);
	const click = {
		...ready,
		token: final.token,
		whenReady: approved.token,
		acceptUnknown: true,
		batch: { ...batch, terms: final.batch.terms, acceptUploadCost: true },
	};
	for (const change of [
		{ acceptUnknown: false },
		{ batch: { ...click.batch, acceptUploadCost: false } },
		{ batch: { ...click.batch, attachments: batch.attachments.toReversed() } },
		{ draft: { ...ready.draft, references: stages.toReversed() } },
	])
		expect(await api.post({ ...click, ...change }, "submit")).not.toHaveProperty("jobId");
	expect(api.uploads).toEqual([]);
	const claim = await api.post(click, "submit");
	expect(claim).toHaveProperty("jobId");
	for (let i = 0; i < 500 && !api.edits.length; i++) await Bun.sleep(5);
	expect(api.uploads).toEqual(slots.map((_, i) => [i + 1]));
	expect(JSON.stringify(api.edits)).toBe(
		JSON.stringify([
			{
				model: "muse-image-2",
				prompt,
				resolution: "2K",
				size: "1:1",
				n: 1,
				disable_nsfw: false,
				image_urls: slots.map((_, i) => `https://storage.example.org/${i + 1}`),
			},
		]),
	);
	await api.restart();
	expect(await api.post(click, "submit")).toEqual(claim);
	expect(api.edits).toHaveLength(1);
	expect(api.uploads).toHaveLength(20);
});

test("ToAPIs auto framing defers, a fixed ratio queues only with upload cost consent", async () => {
	await using api = await open("drafts");
	const batch = { composer: crypto.randomUUID(), revision: 1, attachments: [crypto.randomUUID()] };
	const slot = pending();
	const request = (ref: unknown) => ({
		...body(),
		batch,
		draft: { ...createSeedreamDraft("toapis", "edit"), prompt: "Meadow", references: [ref] },
	});
	const deferred = await api.post(request(slot));
	expect(deferred.unresolved).toContain("aspect ratio");
	const approved = await api.post({ ...request(slot), ratioChosen: true });
	expect(approved.unresolved).toEqual([]);
	const ready = request(await api.stage(slot, 1));
	const final = await api.post(ready);
	const click = {
		...ready,
		token: final.token,
		whenReady: approved.token,
		acceptUnknown: true,
		batch: { ...batch, terms: final.batch.terms, acceptUploadCost: true },
	};
	expect(await api.post({ ...click, whenReady: deferred.token }, "submit")).toMatchObject({
		error: "changed",
	});
	expect(
		await api.post({ ...click, batch: { ...click.batch, acceptUploadCost: false } }, "submit"),
	).toMatchObject({ status: 409 });
	expect(api.uploads).toEqual([]);
	expect(await api.post(click, "submit")).toHaveProperty("jobId");
});

test("two positions bound to the same preparation keep both first permissions and use one hosted URL", async () => {
	await using api = await open("expiring");
	const slot = pending();
	const batch = {
		composer: crypto.randomUUID(),
		revision: 1,
		attachments: [crypto.randomUUID(), crypto.randomUUID()],
	};
	const approved = await api.post(
		{ ...h3([slot, slot]), ratioChosen: true, batch },
		"review",
		"video",
	);
	expect(approved.unresolved).toEqual([]);
	const ready = await api.stage(slot, 2);
	const request = { ...h3([ready, ready]), batch };
	const final = await api.post(request, "review", "video");
	expect(final.batch.terms).toEqual(approved.batch.terms);
	expect(final.batch.terms.slots).toEqual(
		[1, 2].map((position) => ({ position, copy: 1, transfer: "first" })),
	);
	const click = {
		...request,
		token: final.token,
		whenReady: approved.token,
		acceptUnknown: true,
		acceptTerms: true,
		batch: { ...batch, terms: final.batch.terms, acceptUploadCost: false },
	};
	expect(await api.post(click, "submit", "video")).toHaveProperty("jobId");
	for (let i = 0; i < 100 && !api.edits.length; i++) await Bun.sleep(5);
	expect(api.uploads).toEqual([[2]]);
	expect(api.edits).toMatchObject([
		{ input: { reference_image_urls: Array(2).fill("https://storage.example.org/1") } },
	]);
});

test("signed category mismatches are reported before checking the final stage, but a match still verifies the exact bytes", async () => {
	await using api = await open();
	const slot = pending();
	const approved = await api.post(body(slot));
	const ready = await api.stage(slot, 5);
	const request = body(ready);
	const changed = { ...request, draft: { ...request.draft, prompt: "Quiet lake" } };
	const final = await api.post(request);
	const different = await api.post(changed);
	await api.discard(slot.draft);
	const submit = (data: unknown) => api.post(data, "submit");
	expect(
		await submit({
			...changed,
			token: different.token,
			whenReady: approved.token,
			acceptUnknown: true,
		}),
	).toMatchObject({ error: "changed", categories: ["request"] });
	expect(
		await submit({
			...request,
			token: final.token,
			whenReady: approved.token,
			acceptUnknown: true,
		}),
	).toMatchObject({ error: "stale", positions: [1] });
	expect(api.sent()).toBe(0);
});
