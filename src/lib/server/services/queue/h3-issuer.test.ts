import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { poyoFeedExpiryMs } from "../../../shared/pricing/poyo-feed";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { signingKeyChanges } from "../../db/review-signature.fixture";
import { originalClaimSql } from "../../db/set-retry";
import { now, openDelivery, trial } from "../gallery/original-delivery.fixture";
import { videoInput, videoQueue } from "../gallery/single-delivery.fixture";
import { createJobTracking } from "../jobs/tracking";
import { loadBundledPricing } from "../pricing/studio-feeds";
import { createVideoAccess } from "../providers/video-access";
import { h3ReviewId } from "./review-signature";
import { createVideoQueue } from "./video";

test("H3 UUIDv5 hashes the random name in the assigned namespace", () => {
	expect(h3ReviewId("00112233-4455-4677-8899-aabbccddeeff")).toBe(
		"b20c2a2d-8227-5d7c-92c8-094c37f60fa2",
	);
});

test("only a new exact H3 Review in the offline archive uses UUIDv5", async () => {
	await using f = await openDelivery();
	const ordinary = await videoQueue(f);
	const guarded = await videoQueue(f, trial);
	const queue = await videoQueue(f, undefined, undefined, undefined, true);
	const input = videoInput();
	const review = await queue.review("owner", input);
	const previous = await ordinary.review("owner", input);
	const id = review.token.split(".")[0];
	expect(id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
	expect((await queue.review("owner", input)).token.split(".")[0]).not.toBe(id);
	expect(previous.token.split(".")[0][14]).toBe("4");
	expect((await guarded.review("owner", input)).token.split(".")[0][14]).toBe("4");
	expect(review.quote).toEqual(previous.quote);
	expect(review.disclosures.slice(0, -1)).toEqual(previous.disclosures.slice(0, -1));
	for (const word of [
		"may charge",
		"512 MiB for the original",
		"512 MiB for each local export",
		"512 MiB free",
		"64 MiB",
		"15 seconds",
		"Jobs",
		"uploads",
		"legacy video",
	])
		expect(review.disclosures.at(-1)).toContain(word);
	for (const other of [
		videoInput(6),
		videoInput(5, "1080p"),
		videoInput(5, "480p"),
		videoInput(5, "768p", "21:9"),
	]) {
		const prior = await ordinary.review("owner", other);
		expect((await queue.review("owner", other)).token.split(".")[1]).toBe(
			prior.token.split(".")[1],
		);
	}
	const click = { ...input, token: review.token, acceptTerms: true };
	expect(await ordinary.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(await queue.submit("owner", { ...click, token: previous.token })).toMatchObject({
		error: "stale",
	});
	expect(await queue.submit("owner", { ...click, acceptTerms: false })).toEqual({
		error: "invalid",
	});
	expect(f.calls).toBeEmpty();
	expect(await Promise.all([queue.submit("owner", click), queue.submit("owner", click)])).toEqual([
		{ jobId: id },
		{ jobId: id },
	]);
	expect(f.calls).toEqual(["submit"]);
	const claimed = await imageJobStore(f.db).get(id);
	expect(JSON.parse(claimed?.contract ?? "null")).toMatchObject({
		issuer: "h3-max-production-v1",
		revision: "51e1b3557cb54ff486c8781af96f687e151aa3b3",
		rowDigest: null,
		submit: "POST https://api.poyo.ai/api/generate/submit",
		delivery: { revision: "h3-max-original-v1", notice: review.disclosures.at(-1) },
	});
	await f.complete(id);
	await providerStore(f.db).remove("poyo");
	await f.restart();
	const replay = await videoQueue(f, undefined, async () => {
		throw Error("Read live prices");
	});
	expect(await replay.submit("owner", click)).toEqual({ jobId: id });
	for (const change of [
		sql`save_seconds=30`,
		sql`save_seconds=${claimed?.save_seconds},video_terms='[]'`,
		sql`binding=substr(binding,13),contract=NULL,video_terms=NULL,save_seconds=NULL`,
	]) {
		await f.db.use((tx) => tx.run(sql`UPDATE image_job SET ${change}`));
		expect(await replay.submit("owner", click)).toEqual({ error: "invalid" });
	}
	expect(
		await f.db.use((tx) => tx.get(sql`SELECT ${originalClaimSql} AS marked FROM image_job`)),
	).toEqual({ marked: 1 });
	expect(f.calls).toEqual(["submit"]);
});

test.each(["ok", "wire", "quote", "key", "before", "balance", "post", "ack", "conflict"])(
	"H3 rechecks the signed send across wallet and acknowledgement (%s)",
	async (phase) => {
		await using f = await openDelivery();
		const store = providerStore(f.db);
		const jobs = createJobTracking(f.db, store, {
			now: () => now,
			scheduleRead: () => () => {},
			fetch: async (url, init) => {
				const post = url.endsWith("/submit");
				f.calls.push(post ? "post" : "balance");
				if (phase === (post ? "post" : "balance")) await store.remove("poyo");
				if (post) {
					expect(JSON.parse(String(init.body))).toEqual(videoInput().body);
					if (phase === "ack") await f.db.use((tx) => tx.run(sql`UPDATE image_job SET quote='{}'`));
					return Response.json({
						code: 200,
						data: { task_id: "task" },
						...(phase === "conflict" && { model_id: "other" }),
					});
				}
				return Response.json({ code: 200, data: { credits_amount: 20 } });
			},
		});
		try {
			const queue = await createVideoQueue(
				f.db,
				createVideoAccess(f.db, store),
				async (id, key, target, proof) => {
					if (phase === "wire") Object.assign(target.body, { model: "other" });
					if (phase === "quote")
						await f.db.use((tx) => tx.run(sql`UPDATE image_job SET quote='{}'`));
					if (phase === "before") await store.remove("poyo");
					await jobs.dispatchVideo(id, phase === "key" ? "other" : key, target, proof);
				},
				async () => ({}),
				() => now,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				true,
			);
			const input = videoInput();
			const { token } = await queue.review("owner", input);
			const id = token.split(".")[0];
			expect(await queue.submit("owner", { ...input, token, acceptTerms: true })).toEqual({
				jobId: id,
			});
			const job = await imageJobStore(f.db).get(id);
			const sent = ["ok", "post", "ack", "conflict"].includes(phase);
			const acknowledged = ["ok", "post"].includes(phase);
			expect(f.calls).toEqual(sent ? ["balance", "post"] : phase === "balance" ? ["balance"] : []);
			expect(job?.state).toBe(acknowledged ? "waiting" : sent ? "unknown" : "rejected");
			expect(job?.task_id).toBe(acknowledged ? "task" : null);
			expect(Boolean(JSON.parse(job?.contract ?? "{}").taskSeal)).toBe(acknowledged);
			if (!sent) expect(job?.wallet_open).toBe(0);
		} finally {
			await jobs.close();
		}
	},
);

test("a known price still requires consent and cannot expire during the final H3 claim write", async () => {
	await using f = await openDelivery();
	const poyo = await loadBundledPricing("poyo");
	if (poyo?.provider !== "poyo") throw Error("Missing rates");
	let time = poyoFeedExpiryMs(poyo) - 4;
	const queue = await videoQueue(
		f,
		undefined,
		async () => ({ poyo }),
		() => time++,
		true,
	);
	const input = videoInput();
	const review = await queue.review("owner", input);
	expect(review.quote).toMatchObject({ status: "known" });
	const click = { ...input, token: review.token };
	expect(await queue.submit("owner", click)).toEqual({ error: "invalid" });
	expect(await queue.submit("owner", { ...click, acceptTerms: true })).toMatchObject({
		error: "stale",
		review: { quote: { reason: "expired-feed" } },
	});
	expect(await imageJobStore(f.db).list()).toBeEmpty();
	expect(f.calls).toBeEmpty();
});

test("an unused H3 Review cannot claim with a retired installation signing key", async () => {
	await using f = await openDelivery();
	const queue = await videoQueue(f, undefined, undefined, undefined, true);
	const input = videoInput();
	const { token } = await queue.review("owner", input);
	await f.db.use((tx) =>
		tx.run(sql`UPDATE image_review_key SET secret=lower(hex(randomblob(32)))`),
	);
	expect(await queue.submit("owner", { ...input, token, acceptTerms: true })).toMatchObject({
		error: "signing-key",
	});
	expect(f.calls).toBeEmpty();
	expect(await imageJobStore(f.db).get(token.split(".")[0])).toBeUndefined();
});

test.each(signingKeyChanges)(
	"the H3 capture trial refuses a claim whose signing key was %s",
	async (_, change) => {
		await using f = await openDelivery();
		const queue = await videoQueue(f, trial);
		const input = videoInput();
		const { token } = await queue.review("owner", input);
		await f.db.use((tx) => tx.run(change));
		expect(await queue.submit("owner", { ...input, token, acceptTerms: true })).toMatchObject({
			error: "signing-key",
		});
		expect(f.calls).toBeEmpty();
		expect(await imageJobStore(f.db).list()).toEqual([]);
	},
);

test("a stale H3 Review still says so when the signing key is lost as well", async () => {
	await using f = await openDelivery();
	const queue = await videoQueue(f, trial);
	const input = videoInput();
	const { token } = await queue.review("owner", input);
	await f.db.use((tx) => tx.run("DELETE FROM image_review_key"));
	await providerStore(f.db).remove("poyo");
	expect(await queue.submit("owner", { ...input, token, acceptTerms: true })).toMatchObject({
		error: "stale",
	});
});
