import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { type SQL, sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import {
	h264Aac,
	payload,
	replaceBox,
	retimeClip,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { openExtensionFixture } from "../../db/extension-trial.fixture";
import { imageJobStore } from "../../db/image-job-store";
import { resultLinkStore } from "../../db/job-result-links";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import { extensionEvidence } from "../../providers/toapis/video/extension-evidence";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { contractReader, toapisVideoJobContract } from "../queue/contract";
import { extensionClaim, isExtensionClaim } from "../queue/contracts/seedance-extension";
import { reviewSigner } from "../queue/review-signature";
import { createJobTracking, type ResultDelivery } from "./tracking";

const models = ["seedance-2-5", "seedance-2-5-flash"] as const;
test("a missing contract never selects shipped tracking for an extension", () => {
	expect(
		contractReader(null, "video", "toapis", { model: models[0], operation: "video-extension" }),
	).toBe("held");
});

const primary = "https://93.184.216.34/main.mp4";
const fallback = "https://93.184.216.34/backup.mp4";
const endpoint = "https://api.toapis.com/v1/videos/generations/";
const credential = "private-fixture-key";
const sent = Date.parse("2026-12-15T00:00:00Z");
const taskId = "task_extension";
const item = { url: primary, fallback_url: fallback };
const complete = {
	status: "completed",
	result: { type: "video", data: [item] },
	billing: { status: "settled", credits: "13", cost_usd: "0.1" },
	usage: { total_tokens: 127 },
};
type Model = (typeof models)[number];

async function fixture(model: Model, { ack = true, rotateBeforeAck = false } = {}) {
	const directory = await createOwnerDirectory();
	let db = await openExtensionFixture(directory);
	const id = crypto.randomUUID();
	const file_owner = "fixture-dispatch";
	const key = {
		provider: "toapis",
		model,
		route: "POST /v1/videos/generations",
		operation: "video-extension",
	} as const;
	let now = sent;
	const advance = () => {
		now += 15000;
	};
	await providerStore(db).save("toapis", credential, now, false, 0, false, []);
	const sign = await reviewSigner(db);
	const claim = {
		id,
		revision: 1,
		binding: sign("fixture", id, key, { duration: 4 }),
		file_owner,
		quote: '{"status":"unknown"}',
		video_terms: '["fixture"]',
	};
	const evidence = extensionEvidence(model);
	const issued = extensionClaim(sign, key, evidence, claim);
	if (!issued) throw new Error("Missing extension contract");
	const { business_id: business, save_seconds, contract, binding } = issued;
	const run = (statement: SQL) => db.use((c) => c.run(statement));
	await run(sql`INSERT INTO image_job(id,binding,revision,provider,quote,accepted_unknown,state,created_at,dispatch_started_at,model,operation,file_owner,file_phase,contract,video_terms,save_seconds,business_id,file_references)
		VALUES(${id},${binding},1,'toapis',${claim.quote},1,'submitting',${now},${now},${model},'video-extension',${file_owner},'editing',${contract},${claim.video_terms},${save_seconds},${business},1)`);
	await run(
		sql`INSERT INTO draft_member(job_id,batch_id,position,owner,handoff_at) VALUES(${id},'draft',1,${file_owner},${now})`,
	);
	if (rotateBeforeAck) {
		expect(
			await providerStore(db).save(
				"toapis",
				"replacement-fixture-key",
				now + 1,
				false,
				1,
				false,
				[],
			),
		).toBeTrue();
		now += 2;
	}
	await imageJobStore(db).recordSubmission(
		id,
		ack ? { kind: "accepted", taskId } : { kind: "unknown" },
		now,
		5000,
		0,
		file_owner,
	);
	await run(sql`UPDATE draft_member SET live=0`);
	const task = { object: "generation.task", id: taskId, model, client_business_id: business };
	const reads: string[] = [];
	const transfers: string[] = [];
	const deliveries: ResultDelivery[] = [];
	let status: unknown = { ...task, ...complete };
	let duringRead: (() => Promise<unknown>) | undefined;
	let media = (_url: URL): Response | Promise<Response> => new Response(new Uint8Array(h264Aac()));
	let saves: ReturnType<typeof createAutoSave>;
	function start() {
		const store = providerStore(db);
		const tracking = createJobTracking(db, store, {
			now: () => now,
			random: () => 0,
			scheduleRead: () => () => {},
			fetch: async (url, init) => {
				reads.push(url);
				expect(init.method ?? "GET").toBe("GET");
				expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${credential}`);
				await duringRead?.();
				return Response.json(status);
			},
			onDelivery: (job, delivery) => {
				if (delivery) deliveries.push(delivery);
				saves.deliver(job, delivery);
			},
		});
		saves = createAutoSave(db, {
			now: () => now,
			readForSave: tracking.readForSave,
			readability: store.jobReadability,
			transport: {
				resolve: async () => {
					throw new Error("Unexpected DNS");
				},
				request: async (url, init) => {
					transfers.push(url.href);
					expect(new Headers(init.headers).has("authorization")).toBe(false);
					return media(url);
				},
			},
		});
		return tracking;
	}
	let tracking = start();
	async function close() {
		await saves.close();
		await tracking.close();
		await db.close();
	}
	return {
		id,
		business,
		task,
		key,
		claim,
		issued,
		evidence,
		sign,
		reads,
		transfers,
		deliveries,
		run,
		advance,
		onRead: (change: () => Promise<unknown>) => {
			duringRead = change;
		},
		async restart(trial = true) {
			await close();
			db = await (trial ? openExtensionFixture : openRuntimeInstallation)(directory);
			tracking = start();
		},
		async [Symbol.asyncDispose]() {
			await close();
			await rm(directory, { recursive: true, force: true });
		},
		job: () => imageJobStore(db).get(id),
		needsKey: () => imageJobStore(db).needsCredential("toapis", now),
		readForSave: () => tracking.readForSave(id),
		retry: () => saves.retry(id),
		retryPaused: () => {
			advance();
			return tracking.refreshPausedSave(id);
		},
		claimSave: () => saveIntentStore(db).claim(id, "test-attempt", now),
		link: (role: "primary" | "alternate") =>
			db.use((database) =>
				database.transaction((tx) =>
					resultLinkStore(db, () => now).disclose(tx, id, { position: 1, role }),
				),
			),
		refreshDuringSave: async (purpose?: "status") => {
			advance();
			await tracking.refresh(id, purpose);
		},
		refresh: async () => {
			advance();
			await tracking.refresh(id);
			await saves.idle();
		},
		lookup: async () => {
			advance();
			await tracking.lookup(id);
			await saves.idle();
		},
		start: async () => {
			saves.start();
			await saves.idle();
		},
		media: (respond: typeof media) => {
			media = respond;
		},
		status: (value: unknown) => {
			status = value;
		},
		async bytes() {
			const video = await createGallery(db).openVideo(id);
			try {
				return await video?.handle.readFile();
			} finally {
				await video?.handle.close();
			}
		},
	};
}

test("extension status Refresh after restart replaces only the Jobs links", async () => {
	await using f = await fixture(models[0]);
	await f.refresh();
	expect((await f.link("primary"))?.url).toBe(primary);
	expect((await f.link("alternate"))?.url).toBe(fallback);
	await f.restart();
	const before = await f.job();
	if (!before) throw new Error("Missing completed extension");
	const url = "https://cdn.example.net/replacement.mp4";
	f.status({ ...f.task, ...complete, result: { type: "video", data: [{ url }] } });
	await f.refreshDuringSave("status");
	expect((await f.link("primary"))?.url).toBe(url);
	expect(await f.job()).toEqual({ ...before, next_read_at: expect.any(Number) });
	expect(f.transfers).toEqual([]);
});

for (const model of models) {
	test(`${model} lookup attaches only a matching business task after dispatch ends and survives restart`, async () => {
		await using f = await fixture(model, { ack: false });
		expect(await f.job()).toMatchObject({
			state: "unknown",
			file_phase: "edit-unknown",
			save_seconds: 30,
		});
		await f.restart();
		await f.run(sql`UPDATE draft_member SET live=1`);
		await f.lookup();
		await f.run(sql`UPDATE draft_member SET live=0,handoff_at=NULL`);
		await f.lookup();
		expect(f.reads).toEqual([]);
		await f.run(sql`UPDATE draft_member SET handoff_at=${sent}`);
		const queued = { ...f.task, status: "queued" };
		for (const changed of [
			{ model: "other" },
			{ client_business_id: undefined },
			{ object: "video" },
			{ task_id: "foreign" },
			{ id: "bad id" },
		]) {
			f.status({ ...queued, ...changed });
			await f.lookup();
			expect((await f.job())?.task_id).toBeNull();
		}
		f.status(queued);
		await f.lookup();
		expect(await f.job()).toMatchObject({
			state: "waiting",
			task_id: taskId,
			file_phase: "edit-recorded",
		});
		expect(f.reads).toEqual(Array(6).fill(endpoint + f.business));
		await f.restart();
		f.status({ ...f.task, ...complete, id: "other" });
		await f.refresh();
		expect(await f.job()).toMatchObject({ state: "waiting", pause_reason: "unknown-status" });
		f.status({ ...f.task, ...complete });
		await f.start();
		await f.refresh();
		expect(f.reads.slice(-2)).toEqual([endpoint + taskId, endpoint + taskId]);
		expect(f.transfers).toEqual([primary]);
		expect(await f.bytes()).toEqual(h264Aac());
	});
	test(`${model} acknowledges one signed extension and uses its historical evidence across restart`, async () => {
		await using f = await fixture(model);
		expect(await f.job()).toMatchObject({
			state: "waiting",
			task_id: taskId,
			file_phase: "edit-recorded",
			save_seconds: 30,
		});
		const repin = { ...f.evidence, page: "0".repeat(64) };
		for (const change of [
			{ operation: "video-edit" },
			{ route: "POST /v1/videos" },
			{ provider: "poyo" },
			{ extra: "unexpected" },
		]) {
			const foreign = { ...f.key, ...change } as typeof f.key;
			expect(extensionClaim(f.sign, foreign, f.evidence, f.claim)).toBeNull();
		}
		expect(extensionClaim(f.sign, f.key, repin, f.claim)).toBeNull();
		expect(
			extensionClaim(
				f.sign,
				f.key,
				extensionEvidence(model === models[0] ? models[1] : models[0]),
				f.claim,
			),
		).toBeNull();
		expect(JSON.parse(f.issued.contract)).toMatchObject({
			operationKey: f.key,
			revision: "m8a-v1",
			save: { seconds: 30, basis: "provider" },
			recovery: "business-id",
		});
		await f.restart();
		await f.start();
		f.media((url) =>
			url.href === primary
				? new Response(null, { status: 404 })
				: new Response(new Uint8Array(h264Aac())),
		);
		await f.refresh();
		expect(f.reads).toEqual([endpoint + taskId]);
		expect(f.transfers).toEqual([primary, fallback]);
		expect(await f.bytes()).toEqual(h264Aac());
		await f.restart();
		expect(await f.bytes()).toEqual(h264Aac());
		expect(f.reads).toHaveLength(1);
	});
}

for (const model of models) {
	test(`${model} holds a missing or foreign claim on either side of task attachment`, async () => {
		for (const ack of [false, true]) {
			await using f = await fixture(model, { ack });
			const job = await f.job();
			if (!job?.contract) throw new Error("Missing test contract");
			const wrong = JSON.parse(job.contract);
			const foreign = extensionClaim(f.sign, f.key, f.evidence, {
				...f.claim,
				id: crypto.randomUUID(),
			});
			const altered = [
				null,
				"{",
				"{}",
				foreign?.contract ?? null,
				toapisVideoJobContract(f.key, "b".repeat(64), "generic", "mp4"),
				...[
					{ revision: "g11d-v1" },
					{ origin: "https://toapis.com" },
					{ operationKey: { ...f.key, operation: "video-edit" } },
					{ rowDigest: "a".repeat(64) },
					{ recovery: "uncorrelated" },
					{ save: { seconds: 15, basis: "provider" } },
					{ formats: { sent: null, expected: "video/mp4" } },
					{ result: { ...wrong.result, count: 2 } },
					{ c2: { profile: "hlg" } },
					{ frameAllowance: "h3-max-1080p-21x9-v1" },
					{ taskSeal: "a".repeat(64) },
				].map((part) => JSON.stringify({ ...wrong, ...part })),
			];
			for (const contract of altered) {
				await f.run(sql`UPDATE image_job SET contract=${contract}`);
				if (ack) await f.refresh();
				else await f.lookup();
				expect(f.reads).toEqual([]);
				expect((await f.job())?.pause_reason).toBe("held-contract");
			}
			await f.run(sql`UPDATE image_job SET contract=${job.contract}`);
			for (const [damage, restore] of [
				[sql`save_seconds=15`, sql`save_seconds=30`],
				[sql`file_owner='different'`, sql`file_owner=${f.claim.file_owner}`],
				[sql`business_id='different'`, sql`business_id=${f.business}`],
				[sql`binding='damaged'`, sql`binding=${f.issued.binding}`],
				[sql`file_references=2`, sql`file_references=1`],
				[sql`model='other'`, sql`model=${model}`],
				[sql`operation='text-to-video'`, sql`operation='video-extension'`],
				[sql`video_terms='[]'`, sql`video_terms=${f.claim.video_terms}`],
				[sql`accepted_unknown=0`, sql`accepted_unknown=1`],
				[sql`revision=2`, sql`revision=1`],
				[sql`provider='poyo'`, sql`provider='toapis'`],
			]) {
				await f.run(sql`UPDATE image_job SET ${damage}`);
				if (ack) await f.refresh();
				else await f.lookup();
				expect(f.reads).toEqual([]);
				await f.run(sql`UPDATE image_job SET ${restore}`);
			}
			if (ack) {
				await f.run(sql`UPDATE image_job SET task_id='swapped'`);
				await f.refresh();
			}
			expect(f.reads).toEqual([]);
			expect(f.transfers).toEqual([]);
		}
	});
	test(`${model} checks count, role, outcome, primary and format before Save while keeping billing`, async () => {
		// Save needs a usable primary MP4. Jobs can still show an identified alternate
		// or a provider result whose format we cannot save.
		for (const [result, main, backup] of [
			[null],
			[{ type: "video", data: [] }],
			[{ data: [item] }],
			[{ type: "image", data: [item] }],
			[{ type: "video", data: [item, null] }],
			[{ type: "video", data: [item, item] }],
			[{ type: "video", data: [{ fallback_url: fallback }] }, undefined, fallback],
			[{ type: "video", data: [{ ...item, role: "reference_video" }] }],
			[{ type: "video", data: [{ ...item, status: "failed" }] }],
			[{ type: "video", success: false, data: [item] }],
			...["mov", " MP4", false].map(
				(format) => [{ type: "video", data: [{ ...item, format }] }, primary, fallback] as const,
			),
		] as const) {
			await using f = await fixture(model);
			f.status({ ...f.task, ...complete, result, billing: { status: "pending" } });
			await f.start();
			await f.refresh();
			expect((await f.job())?.save_hold).toBe("unsupported");
			f.status({ ...f.task, ...complete, result });
			await f.refreshDuringSave("status");
			const row = await f.job();
			expect(row).toMatchObject({
				state: "completed",
				save_hold: "unsupported",
				pause_reason: "unsupported-video-result",
			});
			expect(JSON.parse(row?.billing ?? "null")).toEqual({
				status: "settled",
				credits: "13",
				usd: "0.1",
				totalTokens: 127,
			});
			expect(f.transfers).toEqual([]);
			expect(await f.bytes()).toBeFalsy();
			expect((await f.link("primary"))?.url).toBe(main);
			expect((await f.link("alternate"))?.url).toBe(backup);
		}
	});
	test(`${model} keeps ordinary D6 at a four-second total with and without audio`, async () => {
		for (const audio of [true, false]) {
			const edge = retimeClip(
				audio ? h264Aac() : replaceBox(h264Aac(), "moov/trak#1", null),
				31,
				2,
			);
			const path = "moov/trak#0/edts/elst";
			for (const over of [true, false]) {
				await using f = await fixture(model);
				const bytes = over
					? setField(edge, path, 8, payload(edge, path).readUInt32BE(8) + 1)
					: edge;
				f.media(() => new Response(new Uint8Array(bytes)));
				f.status({
					...f.task,
					...complete,
					result: { type: "video", data: [{ ...item, format: audio ? "mP4" : null }] },
				});
				await f.start();
				await f.refresh();
				expect(f.transfers).toEqual([primary]);
				if (over) expect((await f.job())?.save_hold).toBe("unsupported");
				else expect(await f.bytes()).toEqual(edge);
			}
		}
	});
	test(`${model} holds expired and policy-refused media without fallback`, async () => {
		for (const expired of [true, false]) {
			await using f = await fixture(model);
			f.status({
				...f.task,
				...complete,
				...(expired
					? { expires_at: sent / 1000 }
					: {
							result: {
								type: "video",
								data: [{ ...item, url: "https://127.0.0.1/forbidden.mp4" }],
							},
						}),
			});
			await f.start();
			await f.refresh();
			expect(f.transfers).toEqual([]);
			expect(await f.bytes()).toBeFalsy();
		}
	});
	test(`${model} Save checks a queued handoff again before transfer`, async () => {
		await using f = await fixture(model);
		await f.refresh();
		expect(f.deliveries).toHaveLength(1);
		await f.run(sql`UPDATE image_job SET contract=NULL`);
		await f.start();
		expect(f.reads).toHaveLength(1);
		expect(f.transfers).toEqual([]);
		expect((await f.job())?.save_hold).toBe("unsupported");
	});
	test(`${model} failed source evidence belongs only to a matching task`, async () => {
		await using f = await fixture(model);
		const failure = {
			...f.task,
			status: "failed",
			error: { reason: "reference_media_unreadable" },
			billing: { status: "refunded", credits: "0", cost_usd: "0" },
		};
		f.status({ ...failure, task_id: "other" });
		await f.refresh();
		expect((await f.job())?.failure_reason).toBeNull();
		f.status(failure);
		await f.refresh();
		expect(await f.job()).toMatchObject({
			state: "failed",
			failure_reason: "reference_media_unreadable",
		});
		expect(f.transfers).toEqual([]);
	});
}

test.each(["completed", "failed"])(
	"extension %s evidence cannot cross a nested task or model boundary",
	async (status) => {
		await using f = await fixture(models[0]);
		await f.start();
		const before = await f.job();
		for (const result of [
			{ type: "video", data: [{ ...item, task_id: "other" }] },
			{ ...complete.result, model_id: "other" },
			{ type: "video", data: [{ ...item, client_business_id: "other" }] },
			{ type: "video", data: [item, { model: "other" }] },
		]) {
			f.status({
				...f.task,
				...complete,
				status,
				result,
				...(status === "failed" && { error: { reason: "reference_media_unreadable" } }),
			});
			await f.refresh();
			expect(await f.job()).toMatchObject({
				state: "waiting",
				pause_reason: "unknown-status",
				billing: before?.billing,
				save_due: null,
				failure_reason: null,
			});
			expect(await f.link("primary")).toBeNull();
			expect(f.transfers).toEqual([]);
		}
	},
);

test("changing the extension binding during lookup discards task, billing and Save intent", async () => {
	await using f = await fixture(models[0], { ack: false });
	f.onRead(() => f.run(sql`UPDATE image_job SET binding='different'`));
	await f.start();
	await f.lookup();
	expect(f.reads).toEqual([endpoint + f.business]);
	expect(await f.job()).toMatchObject({
		state: "unknown",
		task_id: null,
		billing: null,
		save_due: null,
	});
	expect(f.transfers).toEqual([]);
});

test.each([200, 404])(
	"changing the extension task during the primary response (%i) fences publication and fallback",
	async (status) => {
		await using f = await fixture(models[1]);
		f.media(async () => {
			await f.run(sql`UPDATE image_job SET task_id='swapped'`);
			return new Response(new Uint8Array(h264Aac()), { status });
		});
		await f.start();
		await f.refresh();
		expect(f.transfers).toEqual([primary]);
		expect(await f.bytes()).toBeFalsy();
	},
);

test("restarted extension Save recovers only by authenticated task and keeps the original expiry", async () => {
	await using f = await fixture(models[1]);
	f.status({ ...f.task, ...complete, expires_at: (sent + 120000) / 1000 });
	await f.refresh();
	await f.restart();
	f.status({ ...f.task, ...complete, expires_at: (sent + 300000) / 1000 });
	// The earlier completion reserved the read cooldown.
	f.advance();
	await f.start();
	expect((await f.job())?.expires_at).toBe(sent + 120000);
	expect(f.reads).toEqual([endpoint + taskId, endpoint + taskId]);
	expect(f.transfers).toEqual([primary]);
	expect(await f.bytes()).toEqual(h264Aac());
});

test("an ordinary reopen hides trial links and leaves the first download for the offline fixture", async () => {
	await using f = await fixture(models[0]);
	await f.refresh();
	expect((await f.link("primary"))?.url).toBe(primary);
	expect(await f.needsKey()).toBeTrue();
	const pending = await f.job();
	expect(pending?.save_due).toBeNumber();

	await f.restart(false);
	f.advance();
	await f.start();
	await f.refresh();
	expect(await f.link("primary")).toBeNull();
	expect(await f.link("alternate")).toBeNull();
	expect(await f.needsKey()).toBeFalse();
	expect(await f.readForSave()).toEqual({ kind: "paused", note: "held-contract" });
	expect(await f.retry()).toBeFalse();
	expect(await f.job()).toEqual(pending);
	expect(f.reads).toEqual([endpoint + taskId]);
	expect(f.transfers).toEqual([]);

	await f.restart();
	await f.start();
	expect(f.transfers).toEqual([primary]);
	await f.restart(false);
	expect(await f.bytes()).toEqual(h264Aac());
});

test("the stored extension contract alone guards a job whose operation and binding went missing", async () => {
	await using f = await fixture(models[0]);
	expect(contractReader(f.issued.contract, "video", "toapis")).toBe("held");
	const contract = JSON.stringify(JSON.parse(f.issued.contract), null, 2);
	expect(isExtensionClaim({ operation: null, contract })).toBeTrue();
	await f.run(sql`UPDATE image_job SET operation=NULL, binding='missing'`);
	await f.refresh();
	expect(f.reads).toEqual([]);
	expect((await f.job())?.pause_reason).toBe("held-contract");
});

test.each([200, 404])(
	"a conflicting Refresh stops the pending primary (%i) before publication or fallback",
	async (status) => {
		await using f = await fixture(models[0]);
		await f.refresh();
		const due = (await f.job())?.save_due;
		let revoked = false;
		f.media(async (url) => {
			if (url.href === primary) {
				f.status({ ...f.task, ...complete, id: "different" });
				await f.refreshDuringSave();
				revoked = (await f.job())?.save_attempt === null;
				return new Response(new Uint8Array(h264Aac()), { status });
			}
			return new Response(new Uint8Array(h264Aac()));
		});
		await f.start();
		expect(f.transfers).toEqual([primary]);
		expect(await f.bytes()).toBeFalsy();
		expect(revoked).toBeTrue();
		expect(await f.job()).toMatchObject({
			pause_reason: "unknown-status",
			save_due: due,
			save_attempt: null,
			save_claimed_at: null,
			save_hold: null,
			save_tries: 0,
		});
		f.status({ ...f.task, ...complete });
		f.media(() => new Response(new Uint8Array(h264Aac())));
		await f.refresh();
		expect(f.transfers).toEqual([primary, primary]);
		expect(await f.bytes()).toEqual(h264Aac());
	},
);

test("clearing the extension contract during a pull cancels the stream before another pull", async () => {
	await using f = await fixture(models[1]);
	const bytes = new Uint8Array(h264Aac());
	let pulls = 0;
	let cancelled = false;
	f.media(
		() =>
			new Response(
				new ReadableStream<Uint8Array>(
					{
						async pull(controller) {
							if (++pulls === 1) {
								await f.run(sql`UPDATE image_job SET contract=NULL`);
								controller.enqueue(bytes.subarray(0, 128));
							} else {
								controller.enqueue(bytes.subarray(128));
								controller.close();
							}
						},
						cancel() {
							cancelled = true;
						},
					},
					{ highWaterMark: 0 },
				),
			),
	);
	await f.start();
	await f.refresh();
	expect(pulls).toBe(1);
	expect(cancelled).toBeTrue();
	expect(f.transfers).toEqual([primary]);
	expect(await f.bytes()).toBeFalsy();
	expect(await f.job()).toMatchObject({ save_attempt: null, save_tries: 0 });
});

test("a key rotation after handoff retains the signed acknowledgement without authorizing a read", async () => {
	await using f = await fixture(models[1], { rotateBeforeAck: true });
	await f.restart();
	const row = await f.job();
	expect(row).toMatchObject({
		state: "waiting",
		revision: 1,
		task_id: taskId,
		file_phase: "edit-recorded",
	});
	expect(JSON.parse(row?.contract ?? "null")?.taskSeal).toMatch(/^[a-f0-9]{64}$/u);
	await f.lookup();
	await f.refresh();
	expect(f.reads).toEqual([]);
	expect(f.transfers).toEqual([]);
	expect((await f.job())?.pause_reason).toBe("credential-changed");
});

test("a paused extension cannot acquire a Save attempt from a stale eligibility scan", async () => {
	await using f = await fixture(models[0]);
	await f.refresh();
	f.status({ ...f.task, ...complete, id: "changed" });
	await f.refresh();
	expect(await f.claimSave()).toBeFalsy();
	expect((await f.job())?.save_attempt).toBeNull();
});

test("only Retry can resume an interrupted extension and it keeps the original expiry", async () => {
	await using f = await fixture(models[1]);
	f.status({ ...f.task, ...complete, expires_at: (sent + 120000) / 1000 });
	await f.refresh();
	const next = "https://93.184.216.34/new.mp4";
	f.media(async (url) => {
		if (url.href === primary) {
			f.status({ ...f.task, ...complete, id: "different" });
			await f.refreshDuringSave("status");
			f.status({
				...f.task,
				...complete,
				expires_at: (sent + 300000) / 1000,
				result: { type: "video", data: [{ url: next }] },
			});
			await f.refreshDuringSave("status");
			expect((await f.job())?.pause_reason).toBe("unknown-status");
			expect(await f.retryPaused()).toBeTrue();
		}
		return new Response(new Uint8Array(h264Aac()));
	});
	await f.start();
	expect((await f.job())?.expires_at).toBe(sent + 120000);
	expect(f.transfers).toEqual([primary, next]);
	expect(await f.bytes()).toEqual(h264Aac());
	expect((await f.job())?.save_tries).toBe(0);
});

test.each(["Refresh", "handoff"])(
	"revocation by %s releases the extension Save slot while a pull is pending",
	async (cause) => {
		await using f = await fixture(models[0]);
		await f.refresh();
		const pulled = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		let cancelled = false;
		f.media(
			() =>
				new Response(
					new ReadableStream<Uint8Array>(
						{
							pull() {
								pulled.resolve();
								return release.promise;
							},
							cancel() {
								cancelled = true;
								return release.promise;
							},
						},
						{ highWaterMark: 0 },
					),
				),
		);
		const saving = f.start();
		try {
			await pulled.promise;
			if (cause === "Refresh") {
				f.status({ ...f.task, ...complete, id: "different" });
				await f.refreshDuringSave("status");
			} else await f.run(sql`UPDATE draft_member SET handoff_at=NULL`);
			expect(
				await Promise.race([saving.then(() => true), Bun.sleep(1500).then(() => false)]),
			).toBeTrue();
			expect(cancelled).toBeTrue();
			expect(f.transfers).toEqual([primary]);
			expect(await f.bytes()).toBeFalsy();
			expect(await f.job()).toMatchObject({
				save_attempt: null,
				save_claimed_at: null,
				save_tries: 0,
			});
		} finally {
			release.resolve();
		}
	},
);

test.each([0, 2])(
	"a read failure after handoff loss preserves %i prior Save tries",
	async (tries) => {
		await using f = await fixture(models[1]);
		await f.refresh();
		await f.run(sql`UPDATE image_job SET save_tries=${tries}`);
		f.media(
			() =>
				new Response(
					new ReadableStream<Uint8Array>(
						{
							async pull(controller) {
								await f.run(sql`UPDATE draft_member SET handoff_at=NULL`);
								controller.error(new Error("broken stream"));
							},
						},
						{ highWaterMark: 0 },
					),
				),
		);
		await f.start();
		expect(f.transfers).toEqual([primary]);
		expect(await f.job()).toMatchObject({
			save_attempt: null,
			save_claimed_at: null,
			save_tries: tries,
		});
		expect(await f.bytes()).toBeFalsy();
	},
);

test("an authorized extension read failure still schedules one retry", async () => {
	await using f = await fixture(models[1]);
	await f.refresh();
	f.media(() => new Response("short", { headers: { "content-length": "12" } }));
	await f.start();
	expect(f.transfers).toEqual([primary]);
	expect(await f.job()).toMatchObject({
		save_attempt: null,
		save_hold: null,
		save_tries: 1,
		save_due: sent + 45_000,
	});
});

test.each([
	["failed", sql`UPDATE draft_member SET handoff_at=NULL`],
	["removed", sql`UPDATE image_job SET task_id='swapped'`],
] as const)("extension retry preserves a %s hold after losing authority", async (hold, change) => {
	await using f = await fixture(models[0]);
	await f.refresh();
	await f.run(sql`UPDATE image_job SET save_due=NULL, save_hold=${hold}, save_tries=3`);
	await f.run(change);
	f.advance();
	const before = await f.job();
	expect(await f.retry()).toBeFalse();
	await f.start();
	expect(await f.job()).toEqual(before);
	expect(f.reads).toEqual([endpoint + taskId]);
	expect(f.transfers).toEqual([]);
});

test("extension retry with an intact handoff reads the same task and saves its clip", async () => {
	await using f = await fixture(models[1]);
	await f.refresh();
	await f.run(sql`UPDATE image_job SET save_due=NULL, save_hold='failed', save_tries=3`);
	f.advance();
	expect(await f.retry()).toBeTrue();
	await f.start();
	expect(f.reads).toEqual([endpoint + taskId, endpoint + taskId]);
	expect(f.transfers).toEqual([primary]);
	expect(await f.bytes()).toEqual(h264Aac());
});
