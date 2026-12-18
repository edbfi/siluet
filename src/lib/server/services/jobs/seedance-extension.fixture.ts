import { expect } from "bun:test";
import { rm } from "node:fs/promises";
import { type SQL, sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { openExtensionFixture } from "../../db/extension-trial.fixture";
import { imageJobStore } from "../../db/image-job-store";
import { resultLinkStore } from "../../db/job-result-links";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import { extensionEvidence } from "../../providers/toapis/video/extension-evidence";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { extensionClaim, sealExtensionReceipt } from "../queue/contracts/seedance-extension";
import { reviewSigner } from "../queue/review-signature";
import { createJobTracking, type ResultDelivery } from "./tracking";

export const models = ["seedance-2-5", "seedance-2-5-flash"] as const;
export const receipt = "https://uploads.example.net/assigned?receipt=private";
export const primary = "https://93.184.216.34/main.mp4";
export const fallback = "https://93.184.216.34/backup.mp4";
export const endpoint = "https://api.toapis.com/v1/videos/generations/";
const credential = "private-fixture-key";
export const sent = Date.parse("2026-12-15T00:00:00Z");
export const taskId = "task_extension";
export const item = { url: primary, fallback_url: fallback };
export const complete = {
	status: "completed",
	result: { type: "video", data: [item] },
	billing: { status: "settled", credits: "13", cost_usd: "0.1" },
	usage: { total_tokens: 127 },
};
type Model = (typeof models)[number];

export async function fixture(model: Model, { ack = true, rotateBeforeAck = false } = {}) {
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
		VALUES(${id},${binding},1,'toapis',${claim.quote},1,'submitting',${now},${now},${model},'video-extension',${file_owner},'uploaded',${contract},${claim.video_terms},${save_seconds},${business},1)`);
	const uploaded = await imageJobStore(db).get(id);
	const sealed = uploaded && sealExtensionReceipt(sign, uploaded, receipt);
	if (!sealed) throw new Error("Missing extension handoff");
	await run(sql`UPDATE image_job SET file_phase='editing', contract=${sealed} WHERE id=${id}`);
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
	const resolved: string[] = [];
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
				resolve: async (host) => {
					resolved.push(host);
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
		get installation() {
			return db;
		},
		resolved,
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
