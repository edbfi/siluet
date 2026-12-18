import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { happyWanRequest } from "../../../../../tests/fixtures/video/poyo-happywan";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { claimDraftMember, DraftContractChanged } from "../../db/draft-batch";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { type DeliveryFixture, now, openDelivery } from "../gallery/original-delivery.fixture";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import { videoDispatchCheck } from "./contracts/video-dispatch";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import { unstatedCountDisclosure } from "./derived-video/review/toapis/disclosures";
import { isSharedOriginal } from "./review-signature";

function queue(f: DeliveryFixture, trial: boolean) {
	return createDerivedVideoQueue(
		f.db,
		createVideoAccess(f.db, providerStore(f.db)),
		async () => {
			f.calls.push("dispatch");
		},
		{ now: () => now, feeds: async () => ({}), ...(trial && { testOnlySharedOriginals: true }) },
	);
}

test("only the guarded HappyWan Review uses the shared ID and original disclosure", async () => {
	await using f = await openDelivery();
	const { request } = happyWanRequest("happywan", "text-to-video");
	const plain = await (await queue(f, false)).review("owner", request);
	const guarded = await (await queue(f, true)).review("owner", request);
	if (!("token" in plain) || !("token" in guarded)) throw Error("Missing Review");
	expect(plain.blockers).toEqual([]);
	expect(guarded.blockers).toEqual([]);
	expect(plain.token[14]).toBe("4");
	expect(isSharedOriginal(guarded.token.split(".")[0])).toBe(true);
	expect(guarded.wording.save).toContain("512 MiB");
	expect(guarded.quote).toEqual(plain.quote);
	expect(f.calls).toBeEmpty();
});

test("an unused earlier approval cannot dispatch under a new delivery agreement", async () => {
	await using f = await openDelivery();
	const { request } = happyWanRequest("happywan", "text-to-video");
	const old = await (await queue(f, false)).review("owner", request);
	if (!("token" in old)) throw Error("Missing earlier Review");
	const guarded = await queue(f, true);
	const response = await guarded.submit("owner", {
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

test("guarded ToAPIs Review preserves count and consent for fixed and Smart durations", async () => {
	await using f = await openDelivery();
	await listHappyWan(f);
	const guarded = await queue(f, true);
	const plain = await queue(f, false);
	for (const model of ["happywan", "happywan-prime"]) {
		for (const duration of [5, -1]) {
			const request = toapisHappyWan(model, duration);
			const reviewed = await guarded.review("owner", request);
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

test.each(["poyo", "toapis"] as const)(
	"the %s guarded HappyWan dispatch and acknowledged task stay bound through replay",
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
			{ now: () => now, feeds: async () => ({}), testOnlySharedOriginals: true },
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
			sql`quote='{}'`,
			sql`save_seconds=5`,
			sql`contract=json_set(contract,'$.delivery.kind','layer')`,
		]) {
			await f.db.use((tx) => tx.run(sql`UPDATE image_job SET ${change} WHERE id=${id}`));
			expect(await replay.submit("owner", click)).toEqual({ error: "invalid" });
			if (!issued) throw Error("Missing job");
			await f.db.use((tx) =>
				tx.run(
					sql`UPDATE image_job SET task_id=${issued.task_id},submission_recorded_at=${issued.submission_recorded_at},poll_deadline=${issued.poll_deadline},contract=${issued.contract},quote=${issued.quote},save_seconds=${issued.save_seconds} WHERE id=${id}`,
				),
			);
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
	const guarded = await queue(f, true);
	expect(await guarded.submit("owner", click)).toEqual({ jobId: id });
	await f.db.use((tx) =>
		tx.run(
			sql`UPDATE image_job SET contract=json_set(contract,'$.delivery',json('{}')) WHERE id=${id}`,
		),
	);
	expect(await guarded.submit("owner", click)).toEqual({ error: "invalid" });
	expect(f.calls).toEqual(["dispatch"]);
});

test("shared draft members can have independent seals but must agree on delivery settings", async () => {
	await using f = await openDelivery();
	await listHappyWan(f);
	const guarded = await queue(f, true);
	async function add(duration: number) {
		const request = toapisHappyWan("happywan", duration);
		const review = await guarded.review("owner", request);
		if (!("token" in review)) throw Error("Missing guarded Review");
		const id = review.token.split(".")[0];
		expect(
			await guarded.submit("owner", {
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
