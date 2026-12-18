import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import {
	happyAudio,
	happyLinks,
	happyWanRequest,
} from "../../../../../tests/fixtures/video/poyo-happywan";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { claimDraftMember, DraftContractChanged } from "../../db/draft-batch";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import { resultLinkStore } from "../../db/job-result-links";
import { providerStore } from "../../db/provider-store";
import { reviewSignerIn } from "../../db/review-signature";
import { type DeliveryFixture, now, openDelivery } from "../gallery/original-delivery.fixture";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import { sharedDistinctOutput, validSharedClaim } from "./contracts/shared-video-claim";
import { videoDispatchCheck } from "./contracts/video-dispatch";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import { unstatedCountDisclosure } from "./derived-video/review/toapis/disclosures";
import { isSharedOriginal } from "./review-signature";

function queue(f: DeliveryFixture, issueSharedOriginals: boolean) {
	return createDerivedVideoQueue(
		f.db,
		createVideoAccess(f.db, providerStore(f.db)),
		async () => {
			f.calls.push("dispatch");
		},
		{ now: () => now, feeds: async () => ({}), issueSharedOriginals },
	);
}

test("only the production HappyWan Review uses the shared ID and original disclosure", async () => {
	await using f = await openDelivery();
	const { request } = happyWanRequest("happywan", "text-to-video");
	const plain = await (await queue(f, false)).review("owner", request);
	const production = await (await queue(f, true)).review("owner", request);
	if (!("token" in plain) || !("token" in production)) throw Error("Missing Review");
	expect(plain.blockers).toEqual([]);
	expect(production.blockers).toEqual([]);
	expect(plain.token[14]).toBe("4");
	expect(isSharedOriginal(production.token.split(".")[0])).toBe(true);
	expect(production.wording.save).toContain("512 MiB");
	expect(production.quote).toEqual(plain.quote);
	expect(f.calls).toBeEmpty();
});

test("an unused earlier approval cannot dispatch under a new delivery agreement", async () => {
	await using f = await openDelivery();
	const { request } = happyWanRequest("happywan", "text-to-video");
	const old = await (await queue(f, false)).review("owner", request);
	if (!("token" in old)) throw Error("Missing earlier Review");
	const production = await queue(f, true);
	const response = await production.submit("owner", {
		...request,
		token: old.token,
		acceptUnknown: true,
		acknowledgeD4: true,
	});
	expect(f.calls).toBeEmpty();
	expect(response).toMatchObject({ error: "stale" });
});

async function listHappyWan(f: DeliveryFixture) {
	await providerStore(f.db).save("toapis", "offline", now, false, 0);
	await f.db.use((c) =>
		c.run(sql`INSERT INTO provider_inventory VALUES
		('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["happywan","happywan-prime"]')`),
	);
}
function toapisHappyWan(model: string, duration: number) {
	const operationKey = {
		provider: "toapis",
		model,
		route: "POST /v1/videos/generations",
		operation: "text-to-video",
	} as const;
	const row = derivedVideoRows.row(operationKey);
	if (!row) throw Error("Missing row");
	const draft = createDerivedVideoDraft(row, "Moonlight");
	const request = parseDerivedVideoRequest({
		operationKey,
		draft: { ...draft, options: { ...draft.options, duration } },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!request) throw Error("Missing request");
	return request;
}

test("ToAPIs Review preserves count and consent for fixed and Smart durations", async () => {
	await using f = await openDelivery();
	await listHappyWan(f);
	const production = await queue(f, true);
	const plain = await queue(f, false);
	for (const model of ["happywan", "happywan-prime"]) {
		for (const duration of [5, -1]) {
			const request = toapisHappyWan(model, duration);
			const reviewed = await production.review("owner", request);
			if (!("token" in reviewed)) throw Error("Missing review");
			expect(reviewed).toMatchObject({ blockers: [], requiresConsent: true, requiresTerms: true });
			const ordinary = await plain.review("owner", request);
			if (!("token" in ordinary)) throw Error("Missing ordinary review");
			expect(ordinary.token[14]).toBe("4");
			expect(isSharedOriginal(reviewed.token.split(".")[0])).toBe(true);
			expect(reviewed.quote).toEqual(ordinary.quote);
			expect(reviewed.wording.output).toContain(unstatedCountDisclosure);
			expect(reviewed.wording.save).toContain("512 MiB");
		}
	}
	expect(f.calls).toBeEmpty();
});

// Seal the historical text profiles independently of the reader's pins.
// Allow crossed markers and missing input tags to test even a valid seal.
function reseal(
	issued: ImageJob,
	sign: Awaited<ReturnType<typeof reviewSignerIn>>,
	version: 1 | 2 | 3,
	tags: boolean,
	{
		marker = version,
		pins = version,
		crossRevision = false,
	}: {
		marker?: 1 | 2 | 3;
		pins?: 1 | 2 | 3;
		crossRevision?: boolean;
	} = {},
) {
	if (!issued.contract || !issued.binding) throw Error("Missing shared contract");
	const { id, provider } = issued;
	const { seal: _, taskSeal: _task, ...stored } = JSON.parse(issued.contract);
	const binding = issued.binding.replace("single-v3:", `single-v${marker}:`);
	stored.delivery.version = version;
	if (provider === "poyo") {
		stored.revision =
			(version === 3) !== crossRevision
				? "0460d4a05d59ca95e0b82b8c4d84cbfe0c76c41e"
				: "ecfa1803c30eb12678cc86fac18a51e5ce5fd697";
	} else if (crossRevision) stored.revision = "0".repeat(64);
	if (pins === 1) {
		stored.rowDigest =
			provider === "poyo"
				? "971dd5620502610c3b8da99844e2d1ceefb8cdd7f82728eb29269287e47d0eab"
				: "5f2ef5992a6acc146a0e4a9c83d5454587c258910021b6c3424b5e99a06a915b";
	} else if (pins === 2) {
		stored.rowDigest =
			provider === "poyo"
				? "dc498def3b3dcaf0c8e58d74bc74d673c6b01cf4791fae0c044d2580f2a81afa"
				: "dc77d92199c6d550ef3093dd04be9a282351c66bd1dd66396d726fa26f87ab06";
	}
	stored.delivery.rowDigest = stored.rowDigest;
	if (!tags) delete stored.inputTags;
	const seal = sign(
		"shared-single-video-claim-v1",
		id,
		issued.revision,
		binding,
		provider,
		issued.model,
		issued.operation,
		issued.business_id,
		issued.quote,
		issued.accepted_unknown,
		issued.video_terms,
		issued.save_seconds,
		issued.created_at,
		stored,
	);
	const taskSeal = sign(
		"shared-single-video-task-v1",
		seal,
		issued.task_id,
		issued.submission_recorded_at,
	);
	const contract = JSON.stringify({ ...stored, seal, taskSeal });

	return { ...issued, binding, contract };
}

test.each(["poyo", "toapis"] as const)(
	"the %s HappyWan dispatch and acknowledged task stay bound through replay",
	async (provider) => {
		await using f = await openDelivery();
		if (provider === "toapis") await listHappyWan(f);
		const request =
			provider === "poyo"
				? happyWanRequest("happywan", "text-to-video").request
				: toapisHappyWan("happywan", 5);
		const store = providerStore(f.db);
		const jobs = imageJobStore(f.db);
		const queue = await createDerivedVideoQueue(
			f.db,
			createVideoAccess(f.db, store),
			async (id, key, target, proof) => {
				expect(proof).toBeString();
				const check = videoDispatchCheck(id, key, target, now, undefined, proof);
				expect(await jobs.beginDispatch(id, target.provider, now, check)).toEqual({ id });
				f.calls.push("dispatch");
				for (const invalid of [
					videoDispatchCheck(id, key, target, now),
					videoDispatchCheck(id, `${key}x`, target, now, undefined, proof),
					videoDispatchCheck(
						id,
						key,
						{ ...target, body: { ...target.body, model: "happywan-prime" } } as typeof target,
						now,
						undefined,
						proof,
					),
				])
					expect(await f.db.use((db) => db.transaction(invalid))).toBe(false);
				await jobs.recordSubmission(
					id,
					{ kind: "accepted", taskId: "shared-task" },
					now + 500,
					0,
					undefined,
					undefined,
					check,
				);
			},
			{ now: () => now, feeds: async () => ({}) },
		);
		const review = await queue.review("owner", request);
		if (!("token" in review)) throw Error("Missing Review");
		const click = {
			...request,
			token: review.token,
			acceptUnknown: true,
			...(provider === "poyo" ? { acknowledgeD4: true } : { acceptTerms: true }),
		};
		const id = review.token.split(".")[0];
		expect(await queue.submit("owner", click)).toEqual({ jobId: id });
		expect(f.calls).toEqual(["dispatch"]);
		const issued = await jobs.get(id);
		expect(issued).toMatchObject({
			state: "waiting",
			task_id: "shared-task",
			save_seconds: 45,
			business_id: null,
		});
		expect(issued?.contract).not.toContain(provider === "poyo" ? "🌅" : "Moonlight");
		if (!issued?.contract) throw Error("Missing shared contract");
		expect(issued.binding).toStartWith("original-shared-single-v3:");
		const sign = await f.db.use(reviewSignerIn);
		const previous = reseal(issued, sign, 2, true);
		expect(validSharedClaim(previous, sign)).toBe(true);
		expect(sharedDistinctOutput(previous, sign)?.("https://example.org/output.mp4")).toBe(true);
		for (const version of [2, 3] as const) {
			const other = version === 2 ? 3 : 2;
			const crossed = reseal(issued, sign, version, true, { crossRevision: true });
			expect(validSharedClaim(crossed, sign, "replay")).toBe(false);
			expect(validSharedClaim(reseal(issued, sign, version, false), sign, "replay")).toBe(false);
			expect(
				validSharedClaim(reseal(issued, sign, version, true, { marker: other }), sign, "replay"),
			).toBe(false);
			if (provider === "poyo") {
				const mixed = reseal(issued, sign, version, true, { pins: other });
				expect(validSharedClaim(mixed, sign, "replay")).toBe(false);
			}
		}
		const trial = reseal(issued, sign, 1, true);
		await f.db.use((db) =>
			db.run(
				sql`UPDATE image_job SET binding=${trial.binding},contract=${trial.contract} WHERE id=${id}`,
			),
		);
		await f.restart();
		const ordinary = createJobTracking(f.db, providerStore(f.db), {
			now: () => now + 10_000,
			scheduleRead: () => {
				f.calls.push("poll");
				return () => {};
			},
			fetch: async () => {
				f.calls.push("provider read");
				return new Response(null, { status: 401 });
			},
		});
		try {
			await ordinary.resume();
			await ordinary.refresh(id, "status");
			expect(f.calls).toEqual(["dispatch"]);
			expect(await imageJobStore(f.db).get(id)).toMatchObject({
				pause_reason: null,
				next_read_at: issued?.next_read_at,
			});
		} finally {
			await ordinary.close();
		}
		await f.db.use((db) =>
			db.run(
				sql`UPDATE image_job SET binding=${issued.binding},contract=${issued.contract} WHERE id=${id}`,
			),
		);
		await providerStore(f.db).remove(provider);
		const replay = await createDerivedVideoQueue(
			f.db,
			createVideoAccess(f.db, providerStore(f.db)),
			async () => {
				f.calls.push("second");
			},
			{
				rows: {
					row() {
						throw Error("Read live row");
					},
					schemas() {
						throw Error("Read live schemas");
					},
				},
				feeds: async () => {
					throw Error("Read live price");
				},
			},
		);
		expect(await replay.submit("owner", click)).toEqual({ jobId: id });
		for (const change of [
			sql`task_id='other'`,
			sql`submission_recorded_at=submission_recorded_at+1,poll_deadline=poll_deadline+1`,
			sql`contract=NULL`,
			sql`contract=json_remove(contract,'$.inputTags')`,
			sql`quote='{}'`,
			sql`save_seconds=5`,
			sql`contract=json_set(contract,'$.delivery.kind','layer')`,
		]) {
			await f.db.use((tx) => tx.run(sql`UPDATE image_job SET ${change} WHERE id=${id}`));
			expect(await replay.submit("owner", click)).toEqual({ error: "invalid" });
			await f.db.use((tx) =>
				tx.run(
					sql`UPDATE image_job SET task_id=${issued.task_id},submission_recorded_at=${issued.submission_recorded_at},poll_deadline=${issued.poll_deadline},contract=${issued.contract},quote=${issued.quote},save_seconds=${issued.save_seconds} WHERE id=${id}`,
				),
			);
		}
		for (const job of [previous, trial, reseal(issued, sign, 1, false)]) {
			await f.db.use((db) =>
				db.run(
					sql`UPDATE image_job SET binding=${job.binding},contract=${job.contract} WHERE id=${id}`,
				),
			);
			expect(await replay.submit("owner", click)).toEqual({ jobId: id });
			expect(validSharedClaim(job, sign)).toBe(job === previous);
			if (job !== previous) expect(sharedDistinctOutput(job, sign)).toBeUndefined();
		}
		expect(f.calls).toEqual(["dispatch"]);
	},
);

test("an accepted legacy HappyWan request replays only without a crossed delivery marker", async () => {
	await using f = await openDelivery();
	const { request } = happyWanRequest("happywan", "text-to-video");
	const legacy = await queue(f, false);
	const first = await legacy.review("owner", request);
	if (!("token" in first)) throw Error("Missing legacy Review");
	const click = { ...request, token: first.token, acceptUnknown: true, acknowledgeD4: true };
	const id = first.token.split(".")[0];
	expect(await legacy.submit("owner", click)).toEqual({ jobId: id });
	const production = await queue(f, true);
	expect(await production.submit("owner", click)).toEqual({ jobId: id });
	await f.db.use((tx) =>
		tx.run(
			sql`UPDATE image_job SET contract=json_set(contract,'$.delivery',json('{}')) WHERE id=${id}`,
		),
	);
	expect(await production.submit("owner", click)).toEqual({ error: "invalid" });
	expect(f.calls).toEqual(["dispatch"]);
});

test("shared draft members can have independent seals but must agree on delivery settings", async () => {
	await using f = await openDelivery();
	await listHappyWan(f);
	const production = await queue(f, true);
	async function add(duration: number) {
		const request = toapisHappyWan("happywan", duration);
		const review = await production.review("owner", request);
		if (!("token" in review)) throw Error("Missing production Review");
		const id = review.token.split(".")[0];
		expect(
			await production.submit("owner", {
				...request,
				token: review.token,
				acceptUnknown: true,
				acceptTerms: true,
			}),
		).toEqual({ jobId: id });
		return f.db.use((db) =>
			db.transaction((tx) => claimDraftMember(tx, "runtime", id, "batch", [], () => now), {
				behavior: "immediate",
			}),
		);
	}
	expect(await add(5)).toBe(1);
	expect(await add(5)).toBe(2);
	await expect(add(6)).rejects.toBeInstanceOf(DraftContractChanged);
});

test.each(["poyo", "toapis"] as const)(
	"%s checks every shared reference at Jobs commit and again on disclosure",
	async (provider) => {
		await using f = await openDelivery();
		const poyo = provider === "poyo";
		if (!poyo) await listHappyWan(f);
		const operationKey = poyo
			? ({
					provider,
					model: "happywan",
					route: "POST /api/generate/submit",
					operation: "reference-to-video",
				} as const)
			: ({
					provider,
					model: "happywan",
					route: "POST /v1/videos/generations",
					operation: "multimodal-reference-to-video",
				} as const);
		const row = derivedVideoRows.row(operationKey);
		if (!row) throw Error("Missing shared row");
		const [first, second] = happyLinks.map((link) => link.replace("http:", "https:"));
		const references = [first, first, second];
		const draft = createDerivedVideoDraft(row, "Moonlight", undefined, references);
		const request = parseDerivedVideoRequest({
			operationKey,
			draft: { ...draft, referenceAudio: happyAudio.replace("https:", "http:") },
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		});
		if (!request) throw Error("Missing shared request");
		const jobs = imageJobStore(f.db);
		const queue = await createDerivedVideoQueue(
			f.db,
			createVideoAccess(f.db, providerStore(f.db)),
			async (id, key, target, proof) => {
				const check = videoDispatchCheck(id, key, target, now, undefined, proof);
				await jobs.beginDispatch(id, provider, now, check);
				await jobs.recordSubmission(
					id,
					{ kind: "accepted", taskId: "shared-task" },
					now + 500,
					0,
					undefined,
					undefined,
					check,
				);
			},
			{ now: () => now, feeds: async () => ({}) },
		);
		const review = await queue.review("owner", request);
		if (!("token" in review)) throw Error("Missing shared Review");
		const id = review.token.split(".")[0];
		expect(
			await queue.submit("owner", {
				...request,
				token: review.token,
				acceptUnknown: true,
				...(poyo ? { acknowledgeD4: true } : { acceptTerms: true }),
			}),
		).toEqual({ jobId: id });
		const clock = () => now + 1000;
		const links = resultLinkStore(f.db, clock);
		const result = first.replace("secret-link", "different");
		const slot = { position: 1, role: "primary" } as const;
		await f.db.use((db) =>
			db.transaction(
				async (tx) => {
					const job = await tx.get<ImageJob>(
						sql`UPDATE image_job SET state='completed', completion_seen=1, save_due=${clock()}, billing='{}' WHERE id=${id} RETURNING *`,
					);
					if (!job?.contract) throw Error("Missing shared job");
					expect(job.contract).not.toMatch(/secret-link|example\.org|example\.com/);
					expect(JSON.parse(job.contract).inputTags).toHaveLength(4);
					const record = (primary: string, alternate: string, firstCompletion = false) =>
						links.record(tx, {
							job,
							origin: poyo ? "https://api.poyo.ai" : "https://api.toapis.com",
							firstCompletion,
							observedAt: clock(),
							links: [
								{ ...slot, url: primary },
								{ position: 1, role: "alternate", url: alternate },
							],
						});
					await record(first.split("#")[0], result, true);
					await record(second.replace("#two", "#changed"), result);
					expect(await tx.all(sql`SELECT * FROM job_result_link WHERE job_id=${id}`)).toBeEmpty();
					await record(result, happyAudio.replace("#track", "#new"));
					expect(await tx.all(sql`SELECT role FROM job_result_link WHERE job_id=${id}`)).toEqual([
						{ role: "primary" },
					]);
				},
				{ behavior: "immediate" },
			),
		);
		await f.restart();
		const disclose = () =>
			f.db.use((db) => db.transaction((tx) => resultLinkStore(f.db, clock).disclose(tx, id, slot)));
		expect(await disclose()).toMatchObject({ url: result, watch: true });
		await f.db.use((db) => db.run(sql`UPDATE image_review_key SET secret=${"c".repeat(64)}`));
		expect(await disclose()).toBeNull();
	},
);
