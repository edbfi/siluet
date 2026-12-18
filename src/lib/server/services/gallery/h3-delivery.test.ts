import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { h3MaxShape } from "../../../../../tests/fixtures/video/real-clips";
import { h3MaxOperation } from "../../../shared/media-catalog/registry";
import { poyoFeedExpiryMs } from "../../../shared/pricing/poyo-feed";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { saveIntentStore } from "../../db/save-intent";
import { loadBundledPricing } from "../pricing/studio-feeds";
import { reviewSigner } from "../queue/review-signature";
import { createGallery } from "./gallery";
import { delivery, now, openDelivery, trial } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { completedVideo, videoInput, videoQueue, videoTicket } from "./single-delivery.fixture";

test("the guarded H3 price must remain current through the final claim write", async () => {
	await using fixture = await openDelivery();
	const poyo = await loadBundledPricing("poyo");
	if (poyo?.provider !== "poyo") throw new Error("Missing Poyo rates");
	let time = poyoFeedExpiryMs(poyo) - 4;
	const queue = await videoQueue(
		fixture,
		trial,
		async () => ({ poyo }),
		() => time++,
	);
	const input = videoInput();
	const review = await queue.review("owner", input);
	expect(review.quote.status).toBe("known");
	expect(
		await queue.submit("owner", { ...input, token: review.token, acceptTerms: true }),
	).toMatchObject({ error: "stale", review: { quote: { reason: "expired-feed" } } });
	expect(fixture.calls).toBeEmpty();
	expect(await imageJobStore(fixture.db).list()).toBeEmpty();
});

test("only the qualified H3 Max request changes Review and stale tickets cannot claim", async () => {
	await using fixture = await openDelivery();
	const ordinary = await videoTicket(fixture);
	const guarded = await videoTicket(fixture, trial);
	const notice = guarded.review.disclosures.join(" ");
	for (const term of [
		"one 5-second 768p video at 16:9",
		"may charge even if Save fails",
		"512 MiB for each local export",
		"additional 512 MiB free",
		"64 MiB",
		"15 seconds",
		"plus 1 second",
	])
		expect(notice).toContain(term);
	expect(notice).not.toContain("stays with the provider");
	expect(guarded.review.disclosures[0]).toBe("Selected output · 768p · 16:9");
	expect(guarded.review.disclosures.slice(0, -1)).toEqual(ordinary.review.disclosures.slice(0, -1));
	expect(guarded.review.quote).toEqual(ordinary.review.quote);
	for (const input of [
		videoInput(6),
		videoInput(5, "1080p"),
		videoInput(5, "768p", "21:9"),
		videoInput(5, "1080p", "21:9"),
	]) {
		const prior = await ordinary.queue.review("owner", input);
		const current = await guarded.queue.review("owner", input);
		expect(current.disclosures).toEqual(prior.disclosures);
		expect(current.token.split(".")[1]).toBe(prior.token.split(".")[1]);
	}
	expect(await guarded.queue.submit("owner", ordinary.click)).toMatchObject({ error: "stale" });
	expect(await ordinary.queue.submit("owner", guarded.click)).toMatchObject({ error: "stale" });
	const changed = await videoQueue(fixture, { ...trial, bytes: trial.bytes - 1 });
	expect(await changed.submit("owner", guarded.click)).toMatchObject({ error: "stale" });
	expect(fixture.calls).toEqual([]);
	expect(await imageJobStore(fixture.db).list()).toHaveLength(0);
	for (const [first, other] of [
		[ordinary, guarded],
		[guarded, ordinary],
	]) {
		const claimed = await first.queue.submit("owner", first.click);
		expect(claimed).toHaveProperty("jobId");
		expect(await other.queue.submit("owner", first.click)).toEqual(claimed);
	}
	expect(fixture.calls).toEqual(["submit", "submit"]);
});

test("the sealed H3 claim keeps the exact reviewed terms without the prompt or credential", async () => {
	await using fixture = await openDelivery();
	const { contract, binding, id, revision, review, click } = await completedVideo(fixture);
	expect(contract).not.toContain("Birds over a quiet lake.");
	expect(contract).not.toContain("fixture-key");
	expect(binding).toMatch(/^original-v1:[0-9a-f]{64}$/);
	const { seal, taskSeal, ...terms } = JSON.parse(contract);
	expect(terms).toMatchObject({
		operationKey: h3MaxOperation.key,
		adapter: "poyo-video-v1",
		revision: "0460d4a05d59ca95e0b82b8c4d84cbfe0c76c41e",
		manual: "eeb89cf4bd940e772cd1f6286d34d9028eb5f79f88e47ccd905d2b3d4193b646",
		delivery: {
			revision: "h3-max-original-v1",
			settings: click.options,
			outputs: 1,
			capture: trial,
			exportBytes: trial.bytes,
			freeBytes: trial.bytes,
			preview: {
				seconds: 15,
				saveAllowanceSeconds: 1,
				bytes: 64 * 1024 * 1024,
				edgeLimit: 1920,
				areaLimit: 2073600,
			},
			notice: review.disclosures.at(-1),
		},
	});
	const sign = await reviewSigner(fixture.db);
	expect(review.token.split(".")[1]).toBe(
		sign(
			"video-terms-v1",
			revision,
			"eligible",
			now,
			review.quote,
			review.disclosures,
			[],
			click.operation.save,
			terms.manual,
			terms,
		),
	);
	expect(seal).toBe(sign("original-claim-v1", id, revision, binding, terms));
	expect(taskSeal).toBe(sign("original-task-v1", seal, "task"));
});

test.each(["resolve", "download"])(
	"a changed H3 task during %s refuses the next request",
	async (at) => {
		await using fixture = await openDelivery();
		const { id } = await completedVideo(fixture);
		fixture.interrupt = async (phase) => {
			if (phase !== at) return;
			await fixture.db.use((tx) =>
				tx.run(sql`UPDATE image_job SET task_id='replacement' WHERE id=${id}`),
			);
			if (phase === "download") throw new Error("primary unavailable");
		};
		fixture.start(id, undefined, trial, h3MaxShape(), () => ({
			...delivery,
			fallback: "https://cdn.example.net/other",
		}));
		await fixture.worker?.idle();
		expect(fixture.calls).toEqual(at === "resolve" ? [] : ["download"]);
		expect(await originalStorage(fixture.db).get(id, 1)).toBeNull();
		expect(await imageJobStore(fixture.db).get(id)).toMatchObject({
			save_hold: "unsupported",
			save_tries: 0,
		});
	},
);

test.each(["current", "status", "download"])(
	"H3 Max recovery rechecks the reviewed Save seconds (%s)",
	async (state) => {
		await using fixture = await openDelivery();
		const { id } = await completedVideo(fixture);
		fixture.interrupt = async (phase) => {
			if (phase === state)
				await fixture.db.use((tx) =>
					tx.run(sql`UPDATE image_job SET save_seconds=30 WHERE id=${id}`),
				);
		};
		await fixture.restart();
		fixture.start(undefined, undefined, trial, h3MaxShape());
		await fixture.worker?.idle();
		expect(fixture.calls).toEqual(state === "status" ? ["status"] : ["status", "download"]);
		const original = await originalStorage(fixture.db).get(id, 1);
		if (state === "current")
			expect(original).toMatchObject({ classification: "verified", kind: "video" });
		else expect(original).toBeNull();
	},
);

test.each(["current", "missing", "replaced task"])(
	"pending H3 Max preview rechecks the sealed claim offline (%s)",
	async (state) => {
		await using fixture = await openDelivery();
		const valid = state === "current";
		const { id } = await completedVideo(fixture);
		const attempt = crypto.randomUUID();
		const reviewed = await saveIntentStore(fixture.db).claim(id, attempt, now);
		if (!reviewed) throw new Error("Missing claim");
		const bytes = h3MaxShape();
		const path = join(fixture.db.directory, `capture-${attempt}.part`);
		await writeFile(path, bytes, { mode: 0o600 });
		expect(
			await originalStorage(fixture.db).publish(
				{ jobId: id, attempt, position: 1, kind: "video", single: true, reviewed },
				{ path, size: bytes.length, digest: createHash("sha256").update(bytes).digest("hex") },
			),
		).toBe("saved");
		if (state === "replaced task")
			await fixture.db.use((tx) =>
				tx.run(sql`UPDATE image_job SET task_id='other' WHERE id=${id}`),
			);
		if (state === "missing")
			await fixture.db.use((tx) => tx.run(sql`UPDATE image_job SET contract=NULL WHERE id=${id}`));
		await providerStore(fixture.db).remove("poyo");
		await fixture.restart();
		fixture.start();
		await fixture.worker?.idle();
		expect(fixture.calls).toEqual([]);
		expect(await originalStorage(fixture.db).get(id, 1)).toMatchObject({
			available: 1,
			classification: valid ? "verified" : "unsupported",
			reason: valid ? null : "profile",
		});
		const video = await createGallery(fixture.db).openVideo(id);
		try {
			expect(await video?.handle.readFile()).toEqual(valid ? bytes : undefined);
		} finally {
			await video?.handle.close();
		}
	},
);

test.each(["save seconds", "disclosures"])(
	"a failed transfer cannot charge the changed H3 claim (%s)",
	async (change) => {
		await using fixture = await openDelivery();
		const { id } = await completedVideo(fixture);
		const tries = change === "save seconds" ? 0 : 2;
		await fixture.db.use((tx) =>
			tx.run(sql`UPDATE image_job SET save_tries=${tries} WHERE id=${id}`),
		);
		fixture.interrupt = async (phase) => {
			if (phase !== "download") return;
			const changed = change === "save seconds" ? sql`save_seconds=30` : sql`video_terms='[]'`;
			await fixture.db.use((tx) => tx.run(sql`UPDATE image_job SET ${changed} WHERE id=${id}`));
			throw new Error("CDN reset");
		};
		fixture.start(id);
		await fixture.worker?.idle();
		expect(fixture.calls).toEqual(["download"]);
		expect(await imageJobStore(fixture.db).get(id)).toMatchObject({
			save_due: null,
			save_hold: "unsupported",
			save_attempt: null,
			save_tries: tries,
		});
	},
);
