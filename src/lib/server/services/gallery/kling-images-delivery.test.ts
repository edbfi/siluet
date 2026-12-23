import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { orderedSetSave } from "../../../shared/gallery/image-set";
import { poyoFeedExpiryMs } from "../../../shared/pricing/poyo-feed";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { signingKeyChanges } from "../../db/review-signature.fixture";
import { saveIntentStore } from "../../db/save-intent";
import { createHistoryReader } from "../jobs/history-reader";
import { poyoResultWindowMs } from "../jobs/result-window";
import { summarizeJob } from "../jobs/summary";
import { loadBundledPricing, loadStudioPricingFeeds } from "../pricing/studio-feeds";
import { signingKeyRefusals } from "../queue/contracts/sealed-input";
import { reviewSigner } from "../queue/review-signature";
import { createGallery } from "./gallery";
import {
	completedSet,
	imageQueue,
	klingInput,
	klingKey,
	pair,
	setTicket,
	stripClaim,
} from "./kling-images-delivery.fixture";
import { delivery, now, openDelivery, trial } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { createSlots } from "./slots";
import { galleryStorage } from "./storage";

test.each([2, 3])("the guarded %i-image quote expires during the final claim write", async (n) => {
	await using fixture = await openDelivery();
	const poyo = await loadBundledPricing("poyo");
	if (poyo?.provider !== "poyo") throw new Error("Missing Poyo rates");
	let time = poyoFeedExpiryMs(poyo) - 4;
	const feeds = await loadStudioPricingFeeds(time, fixture.db.directory);
	const queue = await imageQueue(
		fixture,
		{ captureLimits: trial },
		async () => feeds,
		() => time++,
	);
	const input = klingInput(n);
	const review = await queue.review("owner", input);
	if (!("token" in review)) throw new Error("Missing set Review");
	expect(review.quote).toMatchObject({
		status: "known",
		perRequest: String(n * 32),
		images: { count: n, each: "32" },
	});
	expect(
		await queue.submit("owner", { ...input, token: review.token, acknowledgeD4: true }),
	).toMatchObject({ error: "stale", review: { quote: { reason: "expired-feed" } } });
	expect(fixture.calls).toBeEmpty();
	expect(await imageJobStore(fixture.db).list()).toBeEmpty();
});
test.each([2, 3])(
	"only the guarded %i-image Kling ticket binds capture and preview separately",
	async (n) => {
		await using fixture = await openDelivery();
		const { queue, review, click } = await setTicket(fixture, n);
		const ordinary = await setTicket(fixture, n, {});
		expect(review).not.toHaveProperty("original");
		expect(review.quote).toEqual(ordinary.review.quote);
		if (!("deliveryNotice" in review)) throw new Error("Missing Kling delivery notice");
		const notice = review.deliveryNotice;
		for (const text of [
			`${n} independent 8K square PNGs`,
			"may charge",
			"512 MiB per file",
			`${512 * n} MiB`,
			"512 MiB for each local export",
			"512 MiB free",
			"257 MiB",
			"preview",
		])
			expect(notice).toContain(text);
		expect(review.wording.images).toContain(ordinary.review.wording.images?.at(-1));
		expect(review.wording.images).toContain("Poyo.ai’s 8K example at 1:1 is 8192 × 8192.");
		expect(JSON.stringify(review.wording)).not.toMatch(/stays with the provider|× 257 MiB/);
		expect(await queue.submit("owner", { ...click, acknowledgeD4: false })).toEqual({
			error: "invalid",
		});
		expect(await queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		expect(await queue.submit("owner", ordinary.click)).toMatchObject({ error: "stale" });
		expect(await ordinary.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		for (const changed of [
			{ captureLimits: { ...trial, bytes: trial.bytes - 1 } },
			{ captureLimits: trial, manualPins: {} },
			{ captureLimits: trial, contracts: () => "0".repeat(64) },
		]) {
			const other = await imageQueue(fixture, changed);
			expect(await other.submit("owner", click)).toMatchObject({ error: "stale" });
		}
		expect(fixture.calls).toEqual([]);
		const result = await queue.submit("owner", click);
		if (!("jobId" in result)) throw new Error("Missing claim");
		const { contract, binding, id, revision } = await fixture.complete(result.jobId);
		expect(contract).not.toMatch(/Birds over|fixture-key/);
		expect(binding).toMatch(/^original-set-v1:[0-9a-f]{64}$/);
		const { seal, taskSeal, ...terms } = JSON.parse(contract);
		expect(terms).toMatchObject({
			operationKey: klingKey,
			revision: "51e1b3557cb54ff486c8781af96f687e151aa3b3",
			rowDigest: "94c9c011fc2498606ee37df16259fbd5f012df528b377d4ee1e9169fee95c613",
			manual: "7231163a89a4e449de52dcb3230b5d4de7b9f205d901d58a25ce7d5a8c87fbe7",
			save: orderedSetSave(n, ["image/png", "image/jpeg", "image/webp"], "8k"),
			delivery: {
				revision: "kling-images-original-v1",
				settings: { n, resolution: "8K", size: "1:1", enable_sequential: false },
				outputs: n,
				capture: trial,
				totalBytes: trial.bytes * n,
				exportBytes: trial.bytes,
				freeBytes: trial.bytes,
				preview: { bytes: 257 * 1024 * 1024, pngPixels: 67_108_864, pixels: 20_000_000 },
				notice,
			},
		});
		expect(seal).toBe(
			(await reviewSigner(fixture.db))("original-claim-v1", id, revision, binding, terms),
		);
		expect(taskSeal).toBe((await reviewSigner(fixture.db))("original-task-v1", seal, "task"));
		expect(await ordinary.queue.submit("owner", click)).toEqual(result);
		expect(fixture.calls).toEqual(["submit"]);
	},
);

test.each(signingKeyChanges)(
	"a signing key %s since Review refuses a guarded image set without a job",
	async (_, change, refusal) => {
		await using fixture = await openDelivery();
		const { queue, click } = await setTicket(fixture, 3);
		await fixture.db.use((tx) => tx.run(change));
		expect(await queue.submit("owner", click)).toEqual(signingKeyRefusals[refusal]);
		expect(await imageJobStore(fixture.db).list()).toBeEmpty();
		expect(fixture.calls).toBeEmpty();
	},
);

test("other Kling counts and settings retain the ordinary signed terms", async () => {
	await using fixture = await openDelivery();
	const ordinary = await imageQueue(fixture);
	const guarded = await imageQueue(fixture, { captureLimits: trial });
	for (const request of [
		klingInput(1),
		klingInput(4),
		klingInput(3, "4K"),
		klingInput(2, "8K", "16:9"),
	]) {
		const prior = await ordinary.review("owner", request);
		const next = await guarded.review("owner", request);
		if (!("token" in prior) || !("token" in next)) throw new Error("Missing review");
		expect(next).not.toHaveProperty("deliveryNotice");
		expect(next.token.split(".")[1]).toBe(prior.token.split(".")[1]);
	}
});

test.each(["current", "before retry", "during status", "unrelated task"])(
	"Kling retries only the missing position under a current claim (%s)",
	async (phase) => {
		await using fixture = await openDelivery();
		const { id } = await completedSet(fixture, 3);
		await fixture.restart();
		let third: string | null = null;
		fixture.start(undefined, undefined, trial, referencePng, () => ({
			taskId: phase === "unrelated task" && third ? "other" : "task",
			set: [delivery, delivery, { url: third }],
		}));
		await fixture.worker?.idle();
		expect((await createGallery(fixture.db).get(id))?.set).toMatchObject({
			requested: 3,
			saved: 2,
		});
		expect(fixture.calls).toEqual(["status", "download", "download", "preview", "preview"]);
		third = delivery.url;
		fixture.calls.length = 0;
		if (phase === "before retry")
			await fixture.db.use((tx) =>
				tx.run(
					sql`UPDATE image_job SET contract=json_set(contract,'$.seal','invalid') WHERE id=${id}`,
				),
			);
		if (phase === "during status")
			fixture.interrupt = async (at) => {
				if (at === "status") await stripClaim(fixture, id);
			};
		expect(await fixture.worker?.retryMissing(id)).toBe(phase !== "before retry");
		await fixture.worker?.idle();
		expect(fixture.calls).toEqual(
			phase === "current"
				? ["status", "download", "preview"]
				: phase === "during status" || phase === "unrelated task"
					? ["status"]
					: [],
		);
		expect((await createGallery(fixture.db).get(id))?.set).toMatchObject({
			requested: 3,
			saved: phase === "current" ? 3 : 2,
		});
	},
);

test.each(["settings", "profile", "count", "seal", "task", "task seal", "other job", "guard off"])(
	"Kling rejects changed set delivery before recovery (%s)",
	async (change) => {
		await using fixture = await openDelivery();
		const { id, binding, revision, contract } = await completedSet(fixture);
		const { seal, taskSeal, ...terms } = JSON.parse(contract);
		if (change === "settings") terms.delivery.settings.resolution = "4K";
		if (change === "profile") terms.delivery.preview.bytes++;
		if (change === "count") terms.save.count = 3;
		const sign = await reviewSigner(fixture.db);
		const signed = sign(
			"original-claim-v1",
			change === "other job" ? crypto.randomUUID() : id,
			revision,
			binding,
			terms,
		);
		const changed = JSON.stringify({
			...terms,
			seal: change === "seal" ? "invalid" : signed,
			taskSeal: change === "task seal" ? "invalid" : sign("original-task-v1", signed, "task"),
		});
		if (change === "task")
			await fixture.db.use((tx) =>
				tx.run(sql`UPDATE image_job SET task_id='replacement' WHERE id=${id}`),
			);
		await fixture.db.use((tx) =>
			tx.run(sql`UPDATE image_job SET contract=${changed} WHERE id=${id}`),
		);
		fixture.start(undefined, undefined, change === "guard off" ? null : trial, referencePng, pair);
		await fixture.worker?.idle();
		expect(fixture.calls).toEqual([]);
		expect(await imageJobStore(fixture.db).get(id)).toMatchObject({
			save_hold: "unsupported",
			save_due: null,
			save_tries: 0,
		});
	},
);

test.each(["current", "missing", "waiting", "preview", "rebound"])(
	"Kling classifies both originals without the provider key only under the reviewed claim (%s)",
	async (phase) => {
		await using fixture = await openDelivery();
		const { id } = await completedSet(fixture);
		const verification = createSlots(1);
		const waiting = Promise.withResolvers<void>();
		const { run } = verification;
		verification.run = (signal, work) => {
			waiting.resolve();
			return run(signal, work);
		};
		const release = await verification.take(new AbortController().signal);
		try {
			fixture.start(id, verification, trial, referencePng, pair);
			await Promise.race([waiting.promise, fixture.worker?.idle()]);
			expect(fixture.calls).toEqual(["download", "download"]);
			if (phase === "waiting") {
				await stripClaim(fixture, id);
				release();
				await fixture.worker?.idle();
				expect(fixture.calls).toEqual(["download", "download"]);
			}
			await fixture.worker?.close();
		} finally {
			release();
		}
		await providerStore(fixture.db).remove("poyo");
		if (phase === "rebound") {
			const sign = await reviewSigner(fixture.db);
			const job = await imageJobStore(fixture.db).get(id);
			const { seal } = JSON.parse(job?.contract ?? "null");
			await fixture.db.use((tx) =>
				tx.run(
					sql`UPDATE image_job SET task_id='other',contract=json_set(contract,'$.taskSeal',${sign("original-task-v1", seal, "other")}) WHERE id=${id}`,
				),
			);
		}
		if (phase === "missing") await stripClaim(fixture, id);
		if (phase === "preview")
			fixture.interrupt = async (at) => {
				if (at === "preview") await stripClaim(fixture, id);
			};
		await fixture.restart();
		fixture.start();
		await fixture.worker?.idle();
		if (phase === "preview") {
			await fixture.restart();
			fixture.start();
			await fixture.worker?.idle();
		}
		const valid = phase === "current";
		expect(fixture.calls).toEqual([
			"download",
			"download",
			...(valid ? ["preview", "preview"] : phase === "preview" ? ["preview"] : []),
		]);
		for (const position of [1, 2])
			expect(await originalStorage(fixture.db).get(id, position)).toMatchObject({
				classification: valid ? "verified" : "unsupported",
				available: 1,
				reason: valid ? null : "profile",
			});
		expect((await createGallery(fixture.db).get(id))?.set?.saved).toBe(valid ? 2 : undefined);
		expect(await imageJobStore(fixture.db).get(id)).toMatchObject({
			save_due: null,
			save_attempt: null,
			save_outcome: null,
			save_tries: 0,
		});
	},
);

test.each(["status", "first download", "second download"])(
	"a change during %s fences a Kling set without spending a try",
	async (at) => {
		await using fixture = await openDelivery();
		const { id } = await completedSet(fixture);
		const trace = ["status", "download", "download"].slice(
			0,
			at === "status" ? 1 : at === "first download" ? 2 : 3,
		);
		fixture.interrupt = async () => {
			if (fixture.calls.length === trace.length) await stripClaim(fixture, id);
		};
		fixture.start(undefined, undefined, trial, referencePng, pair);
		await fixture.worker?.idle();
		expect(fixture.calls).toEqual(trace);
		const file = await originalStorage(fixture.db).get(id, 1);
		if (at === "second download")
			expect(file).toMatchObject({
				available: 1,
				classification: "unsupported",
				reason: "profile",
			});
		else expect(file).toBeNull();
		expect(await originalStorage(fixture.db).get(id, 2)).toBeNull();
		expect(await createGallery(fixture.db).get(id)).toBeNull();
		expect(await imageJobStore(fixture.db).get(id)).toMatchObject({
			save_due: null,
			save_attempt: null,
			save_tries: 0,
		});
	},
);

test.each([true, false])(
	"Kling Retry download admits only the unchanged claim (%p)",
	async (valid) => {
		await using fixture = await openDelivery();
		const { id } = await completedSet(fixture);
		await fixture.db.use((tx) =>
			tx.run(sql`UPDATE image_job SET save_due=NULL,save_hold='failed' WHERE id=${id}`),
		);
		if (!valid) await stripClaim(fixture, id);
		fixture.start(undefined, undefined, trial, referencePng, pair);
		expect(await fixture.worker?.retry(id)).toBe(valid);
		await fixture.worker?.idle();
		expect(fixture.calls).toEqual(
			valid ? ["status", "download", "download", "preview", "preview"] : [],
		);
	},
);

test.each(["failed", "removed"] as const)(
	"Kling %s retries stop at the three-day boundary even without expires_at",
	async (hold) => {
		await using fixture = await openDelivery();
		const { id } = await completedSet(fixture);
		const job = await fixture.db.use((tx) =>
			tx.get<ImageJob>(
				sql`UPDATE image_job SET save_due=NULL,save_hold=${hold} WHERE id=${id} RETURNING *`,
			),
		);
		if (!job) throw Error("Missing claim");
		expect(job.expires_at).toBeNull();
		fixture.start(undefined, undefined, trial, referencePng, pair, () => now + poyoResultWindowMs);
		const admitted = await fixture.worker?.retry(id);
		await fixture.worker?.idle();
		expect({ admitted, calls: fixture.calls }).toEqual({ admitted: false, calls: [] });
		expect(summarizeJob(job, true, now + poyoResultWindowMs - 1).retryable).toBe(true);
		expect(summarizeJob(job, true, now + poyoResultWindowMs).retryable).toBe(false);
		expect((await imageJobStore(fixture.db).get(id))?.save_hold).toBe(hold);
	},
);

test.each(["backoff", "status", "first download"])(
	"the three-day Kling cutoff stops recovery at %s",
	async (phase) => {
		await using fixture = await openDelivery();
		const { id } = await completedSet(fixture);
		const end = now + poyoResultWindowMs;
		let time = end - 1;
		if (phase === "backoff") {
			await fixture.db.use((tx) =>
				tx.run(sql`UPDATE image_job SET save_due=${end + 30000} WHERE id=${id}`),
			);
			expect(await saveIntentStore(fixture.db).nextDue(time)).toBe(end);
			time = end;
		}
		let during: unknown;
		fixture.interrupt = async (at) => {
			if (phase !== at && !(phase === "first download" && at === "download")) return;
			time = end;
			const history = createHistoryReader(
				fixture.db,
				providerStore(fixture.db).jobReadability,
				() => time,
			);
			during = {
				active: (await history.overview({ filter: "active" })).items,
				attention: (await history.overview({ filter: "attention" })).items,
			};
		};
		fixture.start(undefined, undefined, trial, referencePng, pair, () => time);
		await fixture.worker?.idle();
		if (phase === "status")
			expect(during).toMatchObject({
				active: [],
				attention: [{ anchor: { library: "expired" }, counts: { failed: 1 } }],
			});
		if (phase === "first download")
			expect(during).toMatchObject({
				active: [{ anchor: { library: "saving" }, counts: { saving: 1 } }],
				attention: [],
			});
		expect(fixture.calls).toEqual(
			phase === "backoff"
				? []
				: phase === "status"
					? ["status"]
					: ["status", "download", "preview"],
		);
		expect(await imageJobStore(fixture.db).get(id)).toMatchObject({
			save_due: null,
			save_attempt: null,
			save_tries: 0,
		});
		if (phase === "first download")
			expect((await createGallery(fixture.db).get(id))?.set?.saved).toBe(1);
	},
);

test("Kling history moves an unsaved set from Active to Needs attention at the three-day cutoff", async () => {
	await using fixture = await openDelivery();
	const { id } = await completedSet(fixture);
	let time = now + poyoResultWindowMs - 1;
	const history = createHistoryReader(
		fixture.db,
		providerStore(fixture.db).jobReadability,
		() => time,
	);
	expect((await history.overview({ filter: "active" })).items).toMatchObject([
		{ id, anchor: { library: "waiting" }, counts: { saving: 1 } },
	]);
	expect((await history.overview({ filter: "attention" })).total).toBe(0);
	time++;
	expect((await history.overview({ filter: "active" })).total).toBe(0);
	expect((await history.overview({ filter: "attention" })).items).toMatchObject([
		{ id, anchor: { library: "expired" }, counts: { failed: 1 } },
	]);
	await fixture.db.use((tx) => tx.run(sql`UPDATE image_job SET save_due=NULL WHERE id=${id}`));
	const ordinary = await completedSet(fixture, 3, {});
	expect((await history.overview({ filter: "attention" })).total).toBe(1);
	expect((await history.overview({ filter: "active" })).items).toMatchObject([
		{ id: ordinary.id, anchor: { library: "waiting" }, counts: { saving: 1 } },
	]);
	await saveIntentStore(fixture.db).claim(ordinary.id, crypto.randomUUID(), time);
	expect((await history.overview({ filter: "active" })).items).toMatchObject([
		{ id: ordinary.id, anchor: { library: "saving" }, counts: { saving: 1 } },
	]);
});

test.each(["queued", "claimed", "status"])(
	"Kling history no longer counts an expired missing-position retry as saving (%s)",
	async (phase) => {
		await using fixture = await openDelivery();
		const { id } = await completedSet(fixture);
		fixture.start(id, undefined, trial, referencePng, () => ({
			taskId: "task",
			set: [delivery, { url: null }],
		}));
		await fixture.worker?.idle();
		await fixture.restart();
		// If recovery creates a capture marker, it replaces the previous disk warning.
		await fixture.db.use((tx) =>
			tx.run(sql`UPDATE image_job SET save_outcome='{"reason":"disk"}' WHERE id=${id}`),
		);
		let time = now + poyoResultWindowMs - 1;
		const history = createHistoryReader(
			fixture.db,
			providerStore(fixture.db).jobReadability,
			() => time,
		);
		const saves = saveIntentStore(fixture.db);
		const job = await imageJobStore(fixture.db).get(id);
		const revision = (await galleryStorage(fixture.db).setHeader(id))?.setAttempt;
		if (!job || !revision) throw Error("Missing partial set");
		if (phase === "claimed")
			expect(await saves.claimMissing(id, crypto.randomUUID(), time)).toBeDefined();
		else expect(await saves.queueMissing(job, revision, () => time)).toBe(true);
		expect((await history.overview({ filter: "active" })).total).toBe(1);
		if (phase === "status") {
			fixture.calls.length = 0;
			fixture.interrupt = async (at) => {
				if (at === "status") time++;
			};
			fixture.start(undefined, undefined, trial, referencePng, pair, () => time);
			await fixture.worker?.idle();
			expect(fixture.calls).toEqual(["status"]);
		} else time++;
		expect((await history.overview({ filter: "active" })).total).toBe(0);
		expect((await history.overview({ filter: "attention" })).items).toMatchObject([
			{ id, anchor: { library: "saved", diskFull: true }, counts: { saved: 1 } },
		]);
	},
);
