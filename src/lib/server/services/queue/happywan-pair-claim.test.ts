import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import type { ImageJob } from "../../db/image-job-store";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { reviewSignerIn } from "../../db/review-signature";
import { now, openDelivery } from "../gallery/original-delivery.fixture";
import type { PromptSnapshot } from "../prompts/snapshot";
import { videoPrefill } from "../prompts/video-prefill";
import { createVideoAccess } from "../providers/video-access";
import {
	acknowledgePair,
	issuePairClaim,
	pairBinding,
	validPairClaim,
} from "./contracts/happywan-pair-claim";
import { happyWanPairProfile } from "./contracts/happywan-pair-v1";
import { sharedClosed, sharedVersion } from "./contracts/shared-video-binding";
import { sharedDistinctOutput, validSharedClaim } from "./contracts/shared-video-claim";
import { createDerivedVideoQueue, parseDerivedVideoRequest } from "./derived-video";
import { derivedVideoWording } from "./derived-video/review";
import { sharedReviewId } from "./review-signature";
import type { VideoTarget } from "./video";

const settings = {
	model: "happywan",
	duration: 5,
	resolution: "1080p",
	ratio: "16:9",
	audio: true,
	watermark: false,
	reference_task_type: "auto",
	disable_nsfw: false,
	output_format: "mp4",
	return_last_frame: true,
};
const target = {
	provider: "toapis",
	body: { ...settings, prompt: "Wind in the grass" },
	business: null,
	objects: ["generation.task"],
} as const satisfies VideoTarget;

async function fixture(db: Awaited<ReturnType<typeof openDelivery>>["db"]) {
	const profile = happyWanPairProfile(settings);
	if (!profile) throw Error("Invalid profile");
	const id = sharedReviewId(now);
	const sign = await db.use(reviewSignerIn);
	const binding = pairBinding(sign("accepted-pair", id));
	const row = await db.use((tx) =>
		tx.get<ImageJob>(sql`INSERT INTO image_job
			(id,binding,provider,model,operation,revision,quote,accepted_unknown,state,created_at,video_terms,save_seconds)
			VALUES (${id},${binding},'toapis','happywan','text-to-video',1,'{"status":"unknown"}',1,'submitting',${now},'["fixture"]',45) RETURNING *`),
	);
	if (!row) throw Error("Missing row");
	const key = "offline-credential";
	const issued = issuePairClaim(sign, row, profile, target, key);
	if (!issued) throw Error("Missing pair");
	return {
		job: { ...row, contract: issued.contract },
		profile,
		sign,
		dispatch: { target, key, proof: issued.proof },
	};
}

test("a pair binds the accepted job, precise target and acknowledgement in independent domains", async () => {
	await using f = await openDelivery();
	const { job, sign, dispatch } = await fixture(f.db);
	expect(job.binding).toStartWith("original-shared-pair-v1:");
	expect(sharedVersion(job.binding)).toBeUndefined();
	expect(sharedClosed(job)).toBeTrue();
	expect(validSharedClaim(job, sign, "replay")).toBeFalse();
	expect(validPairClaim(job, sign, "replay")).toBeTrue();
	expect(validPairClaim(job, sign, dispatch)).toBeTrue();
	expect(job.contract).not.toContain(target.body.prompt);
	expect(job.contract).not.toContain(dispatch.key);
	expect(JSON.parse(job.contract).inputTags).toEqual([]);
	for (const changed of [
		{ key: "replacement" },
		{ proof: "x" },
		{ target: { ...target, body: { ...target.body, prompt: "Different" } } },
	])
		expect(validPairClaim(job, sign, { ...dispatch, ...changed })).toBeFalse();
	for (const changed of [
		{ id: crypto.randomUUID() },
		{ id: sharedReviewId(now) },
		{ binding: "a".repeat(64) },
		{ binding: job.binding?.replace("pair-v1", "single-v4") },
		{ revision: 2 },
		{ accepted_unknown: 0 },
		{ save_seconds: 15 },
		{ business_id: "lookup" },
		{ video_terms: "[]" },
		{ submission_recorded_at: now },
		{ file_phase: "edit-unknown" as const },
		{ quote: "{}" },
		{ created_at: now + 1 },
		{ contract: `${job.contract} ` },
	]) {
		expect(validPairClaim({ ...job, ...changed }, sign, "replay")).toBeFalse();
	}
	const task_id = "task-pair";
	const recorded = now + 1000;
	const contract = acknowledgePair(job, sign, task_id, recorded);
	if (!contract) throw Error("Missing signed task");
	const ack = {
		...job,
		state: "waiting" as const,
		submission_recorded_at: recorded,
		task_id,
		contract,
	};
	expect(validPairClaim(ack, sign)).toBeTrue();
	expect(validPairClaim(ack, sign, "replay")).toBeTrue();
	expect(validPairClaim(ack, sign, dispatch)).toBeFalse();
	expect(sharedDistinctOutput(ack, sign)).toBeUndefined();
	expect(validPairClaim({ ...ack, task_id: "other" }, sign)).toBeFalse();
	expect(validPairClaim({ ...ack, submission_recorded_at: now }, sign)).toBeFalse();
	expect(acknowledgePair(ack, sign, "other", recorded)).toBeNull();
	expect(acknowledgePair(job, sign, task_id, now - 1)).toBeNull();
	expect(acknowledgePair(job, sign, "bad task", recorded)).toBeNull();
	expect(f.calls).toBeEmpty();
});

test("pair issuance never signs a modified target, a correlated request or a different delivery", async () => {
	await using f = await openDelivery();
	const {
		job,
		sign,
		profile,
		dispatch: { key },
	} = await fixture(f.db);
	for (const changed of [
		{ body: { ...target.body, return_last_frame: false } },
		{ body: { ...target.body, reference_images: [] } },
		{ body: { ...target.body, watermark: true } },
		{ body: { ...target.body, prompt: "" } },
		{ body: { ...target.body, prompt: "🌊".repeat(25_001) } },
		{ business: "unexpected" },
		{ objects: ["video"] as const },
		{ checkTaskPrivacy: true as const },
		{ statuses: ["queued"] },
	])
		expect(issuePairClaim(sign, job, profile, { ...target, ...changed }, key)).toBeNull();
	expect(issuePairClaim(sign, { ...job, created_at: -1 }, profile, target, key)).toBeNull();
});

test("the text pair always requires empty input tags and the exact recovery agreement, even on replay", async () => {
	await using f = await openDelivery();
	const { job, sign } = await fixture(f.db);
	const { seal: original, ...agreement } = JSON.parse(job.contract);
	for (const edit of [
		{ inputTags: undefined },
		{ inputTags: ["a".repeat(64)] },
		{ submitObjects: ["video"] },
		{ recovery: undefined },
		{ rowDigest: "b".repeat(64) },
		{ delivery: { ...agreement.delivery, kind: "single-video" } },
		{ delivery: { ...agreement.delivery, result: { count: 2, roles: ["video", "last-frame"] } } },
		{ delivery: { ...agreement.delivery, settings: { ...settings, return_last_frame: false } } },
	]) {
		const stored = { ...agreement, ...edit };
		const seal = sign(
			"shared-pair-claim-v1",
			job.id,
			job.revision,
			job.binding,
			job.provider,
			job.model,
			job.operation,
			job.business_id,
			job.quote,
			job.accepted_unknown,
			job.video_terms,
			job.save_seconds,
			job.created_at,
			stored,
		);
		const contract = JSON.stringify({ ...stored, seal });
		expect(validPairClaim({ ...job, contract }, sign, "replay")).toBeFalse();
	}
	const recoded = JSON.stringify({ ...agreement, seal: [...Buffer.from(original)] });
	expect(validPairClaim({ ...job, contract: recoded }, sign, "replay")).toBeFalse();
});

test("the fixture alone signs both pair consents and a disabled queue can only replay an accepted click", async () => {
	await using f = await openDelivery();
	const store = providerStore(f.db);
	await store.save("toapis", "offline", now, false, 0);
	await f.db.use((tx) =>
		tx.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["happywan"]')`),
	);
	const operationKey = {
		provider: "toapis",
		model: "happywan",
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	} as const;
	const options = {
		duration: -1,
		resolution: "1080p",
		ratio: "16:9",
		audio: true,
		watermark: false,
		return_last_frame: true,
	};
	const request = parseDerivedVideoRequest({
		operationKey,
		draft: {
			model: "happywan",
			operation: "text-to-video",
			prompt: "  Wind in the grass  ",
			options,
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!request) throw Error("Missing request");
	const access = createVideoAccess(f.db, store);
	let enabled = true;
	let withdraw = false;
	const snapshots: PromptSnapshot[] = [];
	const queue = (offline: boolean, withdrawAfterClaim = false, issueSharedOriginals = true) =>
		createDerivedVideoQueue(
			f.db,
			access,
			async (id, key, sent, proof) => {
				f.calls.push("dispatch");
				const row = await imageJobStore(f.db).get(id);
				if (!row) throw Error("Missing issued contract");
				const sign = await f.db.use(reviewSignerIn);
				expect(sent).toEqual({ ...target, body: { ...target.body, duration: -1 } });
				expect(validPairClaim(row, sign, { key, target: sent, proof })).toBeTrue();
				expect(validSharedClaim(row, sign, "replay")).toBeFalse();
				expect(sharedClosed(row)).toBeTrue();
			},
			{
				now: () => now,
				feeds: async () => {
					if (withdraw) enabled = false;
					return {};
				},
				prompts: {
					enter: () => ({ leave() {} }),
					save: (_id, _storage, snapshot) => {
						snapshots.push(snapshot());
						if (withdrawAfterClaim) enabled = false;
					},
				},
				wording: withdrawAfterClaim
					? (row, input) => ({ ...derivedVideoWording(row, input), terms: undefined })
					: undefined,
				issueSharedOriginals,
				offlinePair: offline ? () => enabled : undefined,
			},
		);
	const production = await queue(false);
	const guarded = await queue(true);
	expect(await production.review("owner", request)).toEqual({ error: "invalid" });
	const archive = await queue(true, false, false);
	expect(await archive.review("owner", request)).toEqual({ error: "invalid" });
	const review = await guarded.review("owner", request);
	if (!("token" in review)) throw Error("Missing pair review");
	expect(review).toMatchObject({
		requiresConsent: true,
		requiresTerms: true,
		acceptUnknown: false,
		acceptTerms: false,
		blockers: [],
		preview: { return_last_frame: true },
	});
	expect(review.wording.save).toContain("512 MiB per file");
	expect(review.wording.save).toContain("1 GiB");
	expect(review.wording.output).toContain("JPEG");
	expect(review.wording.output).toContain("multiple clips");
	expect(review.wording.price).toContain("surcharge");
	expect(review.wording.scalarOptions?.join(" ")).toContain("45 seconds");
	const click = { ...request, token: review.token, acceptUnknown: true, acceptTerms: true };
	expect(await guarded.submit("other", click)).toEqual({ error: "invalid" });
	for (const edit of [
		{ acceptUnknown: false },
		{ acceptTerms: false },
		{ draft: { ...request.draft, options: { ...options, return_last_frame: false } } },
	]) {
		expect(await guarded.submit("owner", { ...click, ...edit })).toEqual({ error: "invalid" });
	}
	expect(await production.submit("owner", click)).toMatchObject({ error: "stale" });
	withdraw = true;
	expect(await guarded.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(f.calls).toBeEmpty();
	withdraw = false;
	enabled = true;
	const accepted = await guarded.submit("owner", click);
	expect(accepted).toEqual({ jobId: review.token.split(".")[0] });
	enabled = false;
	expect(await production.submit("owner", click)).toEqual(accepted);
	expect(await guarded.submit("owner", { ...click, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	expect(f.calls).toEqual(["dispatch"]);
	expect(snapshots).toHaveLength(1);
	const [saved] = snapshots;
	expect(saved.draft.options).toEqual(options);
	const restored = videoPrefill(saved.draft, saved.prompt ?? "");
	expect(restored.draft.prompt).toBe("Wind in the grass");
	expect(restored).not.toHaveProperty("derived");
	expect(restored.message).toContain("last frame");
	enabled = true;
	const stopped = await queue(true, true);
	const next = await stopped.review("owner", request);
	if (!("token" in next)) throw Error("Missing second pair review");
	expect(next.requiresTerms).toBeTrue();
	const another = { ...click, token: next.token };
	expect(await stopped.submit("owner", { ...another, acceptTerms: undefined })).toEqual({
		error: "invalid",
	});
	const jobId = next.token.split(".")[0];
	expect(await stopped.submit("owner", another)).toEqual({ jobId });
	expect(await imageJobStore(f.db).get(jobId)).toMatchObject({
		state: "rejected",
		skipped: "interrupted",
		task_id: null,
	});
	expect(await production.submit("owner", another)).toEqual({ jobId });
	expect(f.calls).toEqual(["dispatch"]);
});
