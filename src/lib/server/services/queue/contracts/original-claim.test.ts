import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { h3MaxShape } from "../../../../../../tests/fixtures/video/real-clips";
import { createSeedreamDraft } from "../../../../shared/image-studio/seedream";
import { type ImageJob, imageJobStore } from "../../../db/image-job-store";
import { deliveryIdentity } from "../../../db/job-delivery";
import { providerStore } from "../../../db/provider-store";
import { imageQueue } from "../../gallery/kling-images-delivery.fixture";
import { delivery, now, openDelivery, trial } from "../../gallery/original-delivery.fixture";
import { originalStorage } from "../../gallery/original-storage";
import { handoff } from "../../gallery/seedream-save.fixture";
import { videoInput, videoQueue } from "../../gallery/single-delivery.fixture";
import { parseQueueRequest } from "../request";
import { h3ReviewId, productionReviewId, reviewSigner } from "../review-signature";
import { h3Disclosures, productionH3, qualifiedH3 } from "./h3-delivery";
import { dispatchProof, imageDispatchCheck } from "./image-dispatch";
import { qualifiedKlingImages } from "./kling-images-delivery";
import { qualifiedLayers } from "./layer-delivery";
import { permitsCapture, permitsProductionOriginal, permitsTrialDispatch } from "./original-claim";
import { productionSeedream, qualifiedSeedream } from "./seedream-delivery";
import { authenticProductionClaim } from "./single-claim";
import { videoDispatchCheck, videoDispatchProof } from "./video-dispatch";

const current = "51e1b3557cb54ff486c8781af96f687e151aa3b3";

// SHA-256 of exact signed JSON, including field order and notices.
const history = [
	{
		earlier: "ecfa1803c30eb12678cc86fac18a51e5ce5fd697",
		rowDigest: "745fc8d520a9aaede0b9a700e1e42a9073a0ea4e0c1ab0a956a9269ceae3c601",
		evidence: "50803a86cbcabf206583cae0027f5385d617351971cfbbcc0ba4364de5a12a6c",
		fingerprints: {
			seedream: "76b3d947f2ef354249924be6dfe4f9d7401e453ff2b0517cbd4f7d63642f6239",
			seedreamTrial: "e7861f06bb762f3b9b48c9e6144bb2f9ecf2acdead3297e5742ed8c2c580992b",
			h3: "fd83be798824e6b2681439df99bb5ef04e6675365dfbbe1bd1ba13510407282a",
			h3Trial: "fdc6318d43e7e5ec5ba925e8e1f95ee8625ddbb8e09c2c91bcbeea1187aab1f0",
			pair: "edfec003b39f9ce7b017f6cd5379f90399502456fd4f2ea6f8e2b3c008122e37",
			triple: "9f866f0482130e3333570eed5f0927dd0909378ebd3346b300c1aa2f38b109c8",
			layers: "fd62ad63fd14392513b51ee8851190e574c7882986a36314abd146369099d306",
		},
	},
	{
		earlier: "0460d4a05d59ca95e0b82b8c4d84cbfe0c76c41e",
		rowDigest: "501d8b827df3a811478bee2eefe546caa6d2f4beabb054cb1815dc3a1ac72ab3",
		evidence: "6d6b3d3653cb6999d86cba47bbf51b2a2cb3e001871958ee41b4b1afc3bbddae",
		fingerprints: {
			seedream: "43d69a5bffb1fe00a7206472c4162c4b1aed0b250a452612f7539843f9b63bce",
			seedreamTrial: "304fa573917b75a33510cfb7d434391cac5186e323f9a2bb0c321ca868dc1348",
			h3: "5d0cf0f5935f36675080e8c63e486319262a2b18c8c6718b876171670e7061fb",
			h3Trial: "f5408b940b74a6bf692442701aa1d2a76b7ce67afb934978dd8a67d4d2836b38",
			pair: "2a7ca8c92135b891e53aa23f9cc18636a7c9110ba0a20af3bc4c1af3c426d35c",
			triple: "fa025bc146f52333f14b42eb25649b8da1c2690ecb14bf25b59c93d5a8ed9e00",
			layers: "aba44bf28eadb547542544cbe496ecd9e0ad93e25d6c28456e40fb199be6d573",
		},
	},
	{
		earlier: "695a32515d1b52cfe63fbdee6c81f557e9e06205",
		rowDigest: "032604dacf06329b3b36008dd743246171d8561801841a3abdec943ec1eb00e5",
		evidence: "7ee7dba69c52100ba98339d55b54286c64c52f17257b9b35fc402ff7e4eedfed",
		fingerprints: {
			seedream: "0ffa47340becd88a29f3d334e2b2a8ce17bfde144e873f5d87d13d9a9e69e718",
			seedreamTrial: "ae4a021ba84ee8a54edd7f991a3292a31ca22f10e317c5413f4d1a066cf6b270",
			h3: "7dbc67aea93268993ae436cf26366d348abe808ed49c9465b933b75709c555ea",
			h3Trial: "0e9a7a701cc042853a0b12fc14aca2cb4d850bcc2eee9a543a66f91b1c384b75",
			pair: "46b9e1c4cc1e14d4bb5bd6499278a9e2b9871d7dcc0fafd51b126edaeed659a7",
			triple: "5b9afa9295f75334e4435b88641f8e2104d6ee41028be580c2ffceed7a13e091",
			layers: "bd198a93205f0054713dff7c9d94c09395d7d981dad68b13535059aba6cd5533",
		},
	},
] as const;

const singles = {
	seedream: productionSeedream,
	seedreamTrial: qualifiedSeedream,
	h3: productionH3,
	h3Trial: qualifiedH3,
};

test.each(
	history.flatMap((_, index) =>
		(["seedream", "seedreamTrial", "h3", "h3Trial"] as const).map((kind) => [kind, index] as const),
	),
)(
	"an earlier %s Review can replay its signed job but cannot start new work (issuer %d)",
	async (kind, index) => {
		const pin = history[index];
		const { earlier, fingerprints } = pin;
		await using f = await openDelivery();
		const sign = await reviewSigner(f.db);
		const profile = { ...singles[kind](), revision: earlier };
		const video = "manual" in profile;
		const production = "issuer" in profile;
		const id = !production ? crypto.randomUUID() : video ? h3ReviewId() : productionReviewId();
		expect(createHash("sha256").update(JSON.stringify(profile)).digest("hex")).toBe(
			fingerprints[kind],
		);
		const { model, operation } = profile.operationKey;
		const image = parseQueueRequest({
			draft: { ...createSeedreamDraft("poyo"), prompt: "Birds over a quiet lake." },
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		});
		if (!image) throw Error("Missing Seedream request");
		const input = videoInput();
		const limits = production ? undefined : trial;
		const images = () => imageQueue(f, { captureLimits: limits });
		const videos = () => videoQueue(f, limits, undefined, undefined, production);
		const review = video
			? await (await videos()).review("owner", input)
			: await (await images()).review("owner", image);
		if (!("token" in review)) throw Error("Missing Review");
		const disclosures = video ? h3Disclosures(profile.delivery.notice) : null;
		const terms = video
			? sign(
					"video-terms-v1",
					1,
					"eligible",
					now,
					review.quote,
					disclosures,
					[],
					input.operation.save,
					profile.manual,
					profile,
				)
			: sign("review-terms-v1", 1, review.quote, true, null, profile);
		const signed = video
			? sign("video-review-v1", id, terms, "owner", input.operation.key, input.body, 1, 0)
			: production
				? sign("seedream-production-v1", id, terms, "owner", "poyo", image.request, 1, 0)
				: sign("review-v1", id, terms, "owner", "poyo", image.request.body, 1, 0);
		const token = [id, terms, signed].join(".");
		const submit = async () =>
			video
				? (await videos()).submit("owner", { ...input, token, acceptTerms: true })
				: (await images()).submit("owner", { ...image, token, acceptUnknown: true });
		expect(await submit()).toMatchObject({ error: "stale" });
		expect(await imageJobStore(f.db).list()).toBeEmpty();
		const binding = `original-v1:${sign(video ? "video-accepted-v1" : "accepted-v1", signed, true)}`;
		const contract = JSON.stringify({
			...profile,
			seal: sign("original-claim-v1", id, 1, binding, profile),
		});
		const job = await f.db.use((tx) =>
			tx.get<ImageJob>(sql`INSERT INTO image_job
			(id,binding,contract,provider,model,operation,revision,quote,accepted_unknown,state,created_at,video_terms,save_seconds)
			VALUES (${id},${binding},${contract},'poyo',${model},${operation},1,${JSON.stringify(review.quote)},1,'submitting',${now},
				${disclosures && JSON.stringify(disclosures)},${video ? 15 : null}) RETURNING *`),
		);
		if (!job) throw Error("Missing earlier claim");
		const signer = () => reviewSigner(f.db);
		expect(await authenticProductionClaim(job, signer)).toBe(production);
		expect(await permitsTrialDispatch(job, trial, signer)).toBe(!production);
		expect(await submit()).toEqual({ jobId: id });
		if (!("input" in input.body)) throw Error("Missing Poyo video");
		const target = { provider: "poyo", body: input.body } as const;
		const proofJob = { id, revision: 1, binding, quote: job.quote, accepted_unknown: 1 };
		const key = "fixture-key";
		const check = video
			? videoDispatchCheck(
					id,
					key,
					target,
					now,
					limits,
					production ? videoDispatchProof(sign, proofJob, key, target) : undefined,
				)
			: imageDispatchCheck(
					id,
					"poyo",
					key,
					image.request,
					now,
					limits,
					production ? dispatchProof(sign, proofJob, key, image.request) : undefined,
				);
		const store = imageJobStore(f.db);
		await store.beginDispatch(id, "poyo", now, check);
		await store.recordSubmission(
			id,
			{ kind: "accepted", taskId: "task" },
			now,
			0,
			undefined,
			undefined,
			check,
		);
		expect(await store.get(id)).toMatchObject({ state: "waiting", task_id: "task" });
		await f.complete(id);
		await f.restart();
		f.start(undefined, undefined, limits ?? null, video ? h3MaxShape() : undefined, () =>
			production ? handoff(id) : delivery,
		);
		await f.worker?.idle();
		expect(await originalStorage(f.db).get(id, 1)).toMatchObject({ classification: "verified" });
		expect(f.calls).toEqual(video ? ["status", "download"] : ["status", "download", "preview"]);
		f.calls.length = 0;
		await providerStore(f.db).remove("poyo");
		await f.restart();
		const accepted = await imageJobStore(f.db).get(id);
		if (!accepted?.task_id) throw Error("Missing earlier task");
		expect(await permitsProductionOriginal(accepted, signer)).toBe(production);
		expect(await permitsCapture(accepted, trial, signer)).toBe(!production);
		expect(await permitsCapture(accepted, undefined, signer)).toBe(false);
		expect(await submit()).toEqual({ jobId: id });
		await f.db.use((tx) =>
			tx.run(sql`UPDATE image_job SET contract=replace(contract,${earlier},${current})`),
		);
		expect(await submit()).toEqual({ error: "invalid" });
		expect(f.calls).toBeEmpty();
	},
);

test.each(
	history.flatMap((_, index) =>
		(["pair", "triple", "layers"] as const).map((kind) => [kind, index] as const),
	),
)(
	"guarded %s accepts only complete issued catalog and evidence tuples (issuer %d)",
	async (kind, index) => {
		const pin = history[index];
		const { earlier, fingerprints } = pin;
		await using f = await openDelivery();
		const signer = () => reviewSigner(f.db);
		const sign = await signer();
		const id = crypto.randomUUID();
		const layer = kind === "layers";
		const binding = (layer ? "original-layer-v1:" : "original-set-v1:") + "a".repeat(64);
		const fresh = layer ? qualifiedLayers() : qualifiedKlingImages(kind === "pair" ? 2 : 3);
		if (!fresh) throw Error("Missing guarded profile");
		const profile = {
			...fresh,
			revision: earlier,
			...(layer && { rowDigest: pin.rowDigest, evidence: pin.evidence }),
		};
		expect(createHash("sha256").update(JSON.stringify(profile)).digest("hex")).toBe(
			fingerprints[kind],
		);
		const sealProfile = (terms: object) =>
			JSON.stringify({ ...terms, seal: sign("original-claim-v1", id, 1, binding, terms) });
		const { model, operation } = profile.operationKey;
		const job = await f.db.use((tx) =>
			tx.get<ImageJob>(sql`INSERT INTO image_job
			(id,binding,contract,provider,model,operation,revision,quote,state,created_at)
			VALUES (${id},${binding},${sealProfile(profile)},'poyo',${model},${operation},1,'{}','submitting',${now}) RETURNING *`),
		);
		if (!job) throw Error("Missing guarded claim");
		expect(await permitsTrialDispatch(job, trial, signer)).toBe(true);
		for (const terms of [
			{ ...profile, revision: "f".repeat(40) },
			{ ...profile, rowDigest: "b".repeat(64) },
			...("evidence" in fresh
				? [
						{ ...profile, revision: current },
						{ ...profile, revision: history.find((h) => h !== pin)?.earlier },
						{ ...profile, rowDigest: fresh.rowDigest },
						{ ...profile, evidence: fresh.evidence },
						{ ...fresh, revision: earlier },
						{ ...fresh, rowDigest: profile.rowDigest },
						{ ...fresh, evidence: profile.evidence },
					]
				: [{ ...profile, manual: "b".repeat(64) }]),
		])
			expect(
				await permitsTrialDispatch({ ...job, contract: sealProfile(terms) }, trial, signer),
			).toBe(false);
		await f.complete(id);
		await f.restart();
		const acknowledged = await imageJobStore(f.db).get(id);
		if (!acknowledged) throw Error("Missing guarded task");
		expect(await permitsCapture(acknowledged, trial, signer)).toBe(true);
		expect(await permitsCapture(acknowledged, undefined, signer)).toBe(false);
		expect(await permitsCapture({ ...acknowledged, task_id: "other" }, trial, signer)).toBe(false);
		// Layerize can deliver just a base image. Kling owes all reviewed positions.
		const count = layer ? 1 : kind === "pair" ? 2 : 3;
		f.start(undefined, undefined, trial, undefined, () =>
			layer
				? {
						owner: deliveryIdentity(acknowledged),
						layers: [
							{
								index: 0,
								url: delivery.url,
								box: null,
								width: 1,
								height: 1,
								format: "png",
								contentType: "image/png",
								size: null,
							},
						],
					}
				: { taskId: "task", set: Array(count).fill(delivery) },
		);
		await f.worker?.idle();
		expect((await originalStorage(f.db).list(id)).map((row) => row.classification)).toEqual(
			Array(count).fill("verified"),
		);
	},
);
