import { expect, test } from "bun:test";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { happyWanClips } from "../../../../../tests/fixtures/video/happywan";
import {
	fileIdentity,
	writeTextFrameClip,
} from "../../../../../tests/fixtures/video/text-frame-mp4";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { imageJobStore } from "../../db/image-job-store";
import { resultLinkStore } from "../../db/job-result-links";
import { providerStore } from "../../db/provider-store";
import { reviewSignerIn } from "../../db/review-signature";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { now, openDelivery } from "../gallery/original-delivery.fixture";
import { originalStorage } from "../gallery/original-storage";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "../queue/derived-video";
import { isSharedOriginal } from "../queue/review-signature";
import { reseal } from "../queue/shared-issuer.fixture";
import { createJobTracking } from "./tracking";

const model = "happywan";
const queued = { object: "generation.task", model, id: "tsk_happywan", status: "queued" };
const task = queued.id;
const url = "https://93.184.216.34/clip.mp4?sig=private";
const balance = "https://api.poyo.ai/api/user/balance";

function videoRequest(provider: "poyo" | "toapis", ratio = "16:9", frame?: string) {
	const poyo = provider === "poyo";
	const key = { model, operation: frame ? "first-frame-to-video" : "text-to-video" } as const;
	const operationKey = poyo
		? ({ ...key, provider, route: "POST /api/generate/submit" } as const)
		: ({ ...key, provider, route: "POST /v1/videos/generations" } as const);
	const row = derivedVideoRows.row(operationKey);
	if (!row) throw Error("Missing HappyWan row");
	const draft = createDerivedVideoDraft(row, "Moonlit lake", frame ? [frame] : undefined);
	const options = {
		...draft.options,
		resolution: "1080p",
		duration: 5,
		[poyo ? "aspect_ratio" : "ratio"]: ratio,
	};
	const request = parseDerivedVideoRequest({
		operationKey,
		draft: { ...draft, options },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!request) throw Error("Invalid HappyWan request");
	return request;
}

function completion(poyo: boolean, fileTask: string | null, link: string, expiry?: number) {
	return Response.json(
		poyo
			? {
					code: 200,
					data: {
						model,
						task_id: task,
						status: "finished",
						credits_amount: 5,
						files: [{ file_type: "video", file_url: link, task_id: fileTask }],
					},
				}
			: {
					...queued,
					status: "completed",
					expires_at: expiry === undefined ? undefined : expiry / 1000,
					result: { type: "video", data: fileTask ? [{ url: link, task_id: fileTask }] : [] },
					billing: { status: "settled", credits: "5", cost_usd: "0.025" },
				},
	);
}

const priorVersions = [2, 3, 7] as const;
const scenarios = [
	"directly",
	...priorVersions.map((version) => `with v${version} terms` as const),
	"after removal and explicit Download again",
	"after a conflicting file",
	"with a redirect to the input",
] as const;
for (const provider of ["poyo", "toapis"] as const)
	test.each(scenarios)(
		`${provider} HappyWan tracks its signed original delivery %s`,
		async (scenario) => {
			await using f = await openDelivery();
			const { db, calls } = f;
			const store = providerStore(db);
			const poyo = provider === "poyo";
			if (!poyo) {
				await store.save("toapis", "offline", now, false, 0);
				await db.use((tx) =>
					tx.run(sql`INSERT INTO provider_inventory VALUES
				('toapis','https://api.toapis.com','video',1,1,${now},'succeeded','["happywan"]')`),
				);
			}
			const frame =
				scenario === "with a redirect to the input" ? "https://93.184.216.34/frame.png" : undefined;
			const source = join(db.directory, "fixture.mp4");
			const clip = await writeTextFrameClip(
				source,
				{
					...happyWanClips["16:9"],
					seconds: 5,
					...(scenario !== "after a conflicting file"
						? { width: 2206, height: 946 }
						: { width: 2048, height: 1000 }),
				},
				{ bytes: 64 * 1024 },
			);
			let time = now;
			let expiry: number | undefined;
			let fileTask: string | null = scenario !== "after a conflicting file" ? task : "tsk_other";
			const clock = () => time;

			const dispatch = poyo
				? "https://api.poyo.ai/api/generate/submit"
				: "https://api.toapis.com/v1/videos/generations";
			const status = poyo
				? `https://api.poyo.ai/api/generate/status/${task}`
				: `${dispatch}/${task}`;
			let resultUrl = url;
			function services() {
				const db = f.db;
				const store = providerStore(db);
				const tracking = createJobTracking(db, store, {
					now: clock,
					random: () => 0,
					scheduleRead: () => () => {},
					onDelivery: (id, link) => f.worker?.deliver(id, link),
					fetch: async (target, init) => {
						calls.push(`${init.method} ${target}`);
						if (target === balance)
							return Response.json({
								code: 200,
								data: { credits_amount: time === now ? 100 : 95 },
							});
						if (target === dispatch)
							return Response.json(poyo ? { code: 200, data: { task_id: task, model } } : queued);
						if (target !== status) throw Error("Unexpected provider request");
						return completion(poyo, fileTask, resultUrl, expiry);
					},
				});
				const saves = createAutoSave(db, {
					now: clock,
					readability: store.jobReadability,
					readForSave: tracking.readForSave,
					transport: {
						resolve: async () => "93.184.216.34",
						request: async (address) => {
							calls.push(`download ${address.href}`);
							if (frame) return new Response(null, { status: 302, headers: { Location: frame } });
							return new Response(Bun.file(source));
						},
					},
				});
				f.worker = saves;
				return { tracking, saves };
			}
			let { tracking, saves } = services();
			try {
				const refreshBeforeSave = !poyo && scenario === "directly";
				if (!refreshBeforeSave) saves.start();
				const queue = await createDerivedVideoQueue(
					db,
					createVideoAccess(db, store),
					tracking.dispatchVideo,
					{ now: clock, feeds: async () => ({}) },
				);
				const request = videoRequest(
					provider,
					scenario === "after a conflicting file" ? "adaptive" : "21:9",
					frame,
				);
				const review = await queue.review("owner", request);
				if (!("token" in review)) throw Error("Missing Review");
				expect(review.blockers).toEqual([]);
				expect(review.wording.framing).toContain(
					scenario !== "after a conflicting file"
						? "2,206 × 946"
						: "The provider chooses the frame based on your inputs and prompt.",
				);
				if (scenario === "after a conflicting file")
					expect(review.wording.framing).not.toContain("×");
				const id = review.token.split(".")[0];
				expect(isSharedOriginal(id)).toBe(true);
				expect(
					await queue.submit("owner", {
						...request,
						token: review.token,
						acceptUnknown: true,
						...(poyo ? { acknowledgeD4: true } : { acceptTerms: true }),
					}),
				).toEqual({ jobId: id });
				const issued = await imageJobStore(db).get(id);
				expect(issued).toMatchObject({ state: "waiting", task_id: task });
				const historicalVersion = priorVersions.find((v) => scenario === `with v${v} terms`);
				if (historicalVersion) {
					if (!issued) throw Error("Missing shared job");
					const historical = reseal(issued, await db.use(reviewSignerIn), historicalVersion, true);
					await db.use((tx) =>
						tx.run(
							sql`UPDATE image_job SET binding=${historical.binding}, contract=${historical.contract} WHERE id=${id}`,
						),
					);
					await tracking.close();
					await f.restart();
					({ tracking, saves } = services());
					saves.start();
				}
				if (fileTask !== task) {
					time += 5000;
					await tracking.refresh(id);
					await saves.idle();
					expect(calls).not.toContain(`download ${url}`);
					expect(await imageJobStore(db).get(id)).toMatchObject({
						state: "waiting",
						task_id: task,
						pause_reason: "unknown-status",
						billing: null,
						save_due: null,
					});
					expect(await originalStorage(db).get(id, 1)).toBeNull();
					fileTask = task;
				}
				time += 5000;
				await tracking.refresh(id);
				if (refreshBeforeSave) {
					// Only a valid clip can tighten the queued Save deadline. An empty
					// response cannot expire it, and a later reply cannot extend it.
					for (const interval of [30_000, 10_000, 60_000]) {
						time += 6000;
						expiry = now + interval;
						fileTask = interval === 10_000 ? null : task;
						await tracking.refresh(id, "status");
						expect(await imageJobStore(db).get(id)).toMatchObject({
							expires_at: now + 30_000,
							save_due: expect.any(Number),
							save_hold: null,
						});
					}
					saves.start();
				}
				await saves.idle();
				expect(calls.filter((call) => call === `GET ${balance}`)).toHaveLength(poyo ? 2 : 0);
				expect(calls.filter((call) => call !== `GET ${balance}`)).toEqual([
					`POST ${dispatch}`,
					...(scenario === "after a conflicting file" ? [`GET ${status}`] : []),
					`GET ${status}`,
					...(refreshBeforeSave ? Array(3).fill(`GET ${status}`) : []),
					`download ${url}`,
				]);
				if (frame) {
					await tracking.close();
					await f.restart();
					const links = resultLinkStore(f.db, clock);
					const disclosed = await f.db.use((tx) =>
						tx.transaction((t) => links.disclose(t, id, { position: 1, role: "primary" })),
					);
					expect(disclosed).toBeNull();
					return;
				}
				expect((await tracking.list())[0]).toMatchObject({ state: "completed", library: "saved" });
				if (historicalVersion) {
					const links = resultLinkStore(f.db, clock);
					const disclosed = await f.db.use((tx) =>
						tx.transaction((t) => links.disclose(t, id, { position: 1, role: "primary" })),
					);
					expect(disclosed).toMatchObject({ url });
				}
				if (scenario === "after removal and explicit Download again") {
					const before = calls.length;
					const gallery = createGallery(db, { onRemovalCommitted: saves.discard });
					await gallery.remove(id);
					await tracking.close();
					await f.restart();
					time += 40_000;
					resultUrl = "https://93.184.216.34/renewed.mp4";
					({ tracking, saves } = services());
					saves.start();
					await saves.idle();
					expect((await tracking.list())[0]).toMatchObject({ library: "removed", retryable: true });
					expect(await originalStorage(f.db).get(id, 1)).toBeNull();
					expect(calls).toHaveLength(before);
					expect(await saves.retry(id)).toBe(true);
					await saves.idle();
					expect(calls.slice(before)).toEqual([`GET ${status}`, `download ${resultUrl}`]);
					expect((await tracking.list())[0].library).toBe("saved");
				}
				const original = await originalStorage(f.db).get(id, 1);
				if (!original) throw Error("Missing captured original");
				expect(original).toMatchObject({ kind: "video", classification: "verified", available: 1 });
				expect(await fileIdentity(original.path)).toEqual({
					bytes: clip.bytes,
					sha256: clip.sha256,
				});
			} finally {
				await tracking.close();
			}
		},
	);

test("a credential change between shared claim and dispatch blocks the Poyo.ai balance read", async () => {
	await using f = await openDelivery();
	const store = providerStore(f.db);
	const tracking = createJobTracking(f.db, store, {
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async (target) => {
			f.calls.push(target);
			return new Response(null, { status: 401 });
		},
	});
	try {
		const queue = await createDerivedVideoQueue(
			f.db,
			createVideoAccess(f.db, store),
			async (...args) => {
				await store.remove("poyo");
				await tracking.dispatchVideo(...args);
			},
			{ now: () => now, feeds: async () => ({}) },
		);
		const request = videoRequest("poyo");
		const review = await queue.review("owner", request);
		if (!("token" in review)) throw Error("Missing Review");
		const id = review.token.split(".")[0];
		expect(
			await queue.submit("owner", {
				...request,
				token: review.token,
				acceptUnknown: true,
				acknowledgeD4: true,
			}),
		).toEqual({ jobId: id });
		expect(f.calls).toBeEmpty();
	} finally {
		await tracking.close();
	}
});
