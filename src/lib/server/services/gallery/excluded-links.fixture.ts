import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import poyo from "../../../../../pricing/v1/poyo.json";
import poyoBasis from "../../../../../pricing/v1/poyo-basis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import type { VideoQueueOperation } from "../../../shared/media-catalog/queue-row";
import { seedanceEditOperation } from "../../../shared/media-catalog/registry";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import {
	createDerivedVideoDraft,
	type DerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import { parseVideo } from "../../../shared/video-studio/request";
import { resultLinkStore } from "../../db/job-result-links";
import { providerKeyFilename } from "../../db/provider-key";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "../queue/derived-video";
import { seedVideoAccess } from "../queue/toapis-video.fixture";
import { createVideoQueue } from "../queue/video";
import { createAutoSave } from "./auto-save";
import { createGallery } from "./gallery";

const toapis = (model: string, operation: VideoQueueOperation) =>
	({ provider: "toapis", model, route: "POST /v1/videos/generations", operation }) as const;
const poyoKey = (model: string, operation: VideoQueueOperation) =>
	({ provider: "poyo", model, route: "POST /api/generate/submit", operation }) as const;

/** One operation on each path that records redirect exclusions, apart from extensions. */
export const guardedOperations = {
	"ToAPIs Ext images": toapis("seedance-2.5-ext", "image-reference-to-video"),
	"ToAPIs Wan 2.6 frame": toapis("wan2.6", "first-frame-to-video"),
	"Poyo.ai H3 Max images": poyoKey("h3-max", "reference-to-video"),
	"Poyo.ai Omni frame": poyoKey("gemini-omni-1.2-flash", "first-frame-to-video"),
	"Poyo.ai Kling 3.0 pair": poyoKey("kling-3.0/standard", "first-and-last-frame-to-video"),
	"ToAPIs Wan 2.6 text": toapis("wan2.6", "text-to-video"),
	"ToAPIs HappyWan frame": toapis("happywan", "first-frame-to-video"),
	"Poyo.ai HappyWan frame": poyoKey("happywan", "first-frame-to-video"),
	"ToAPIs HappyWan text": toapis("happywan", "text-to-video"),
	"ToAPIs Mini clips": toapis("seedance-2-mini", "video-reference-to-video"),
	"ToAPIs Mini images and audio": toapis("seedance-2-mini", "multimodal-reference-to-video"),
	"ToAPIs edit": seedanceEditOperation.key,
} as const;
export type GuardedOperation = keyof typeof guardedOperations;
export type VideoKey =
	Parameters<typeof derivedVideoRows.row>[0] | typeof seedanceEditOperation.key;
/** These share the records above but send no input, so no result can lead back to one. */
export const textOperations = ["ToAPIs Wan 2.6 text", "ToAPIs HappyWan text"] as const;

/** These name a returned clip or sound by its file, whatever its signature. */
export const clipOperations = [
	"ToAPIs Mini clips",
	"ToAPIs Mini images and audio",
	"ToAPIs edit",
] as const;

export const input = "https://inputs.example.com/a.png?sig=input";
const secondFrame = "https://inputs.example.com/end.png?sig=input";
/** The links each clip operation sends. The last one is a clip, or a file sent as a sound. */
export const clipInputs = {
	"ToAPIs Mini clips": [
		"http://inputs.example.com/first.mp4?sig=1",
		"https://inputs.example.com/take.mp4?sig=input#t=2",
	],
	"ToAPIs Mini images and audio": [input, "https://inputs.example.com/take.mp4?sig=input"],
	"ToAPIs edit": ["https://inputs.example.com/take.mp4?sig=input#t=2"],
} as const;
const taskId = "tsk_vid_guarded";
export const mp4 = () => new Response(h264Aac(), { headers: { "content-type": "video/mp4" } });
export const gone = () => new Response(null, { status: 404 });
export const redirect = (to: string) => Response.redirect(to, 302);
/** Every write that could record an exclusion, or close the job's links in its place. */
const exclusionWrites = {
	refuse_window: "BEFORE UPDATE ON job_result_window",
	refuse_cutoff: "BEFORE INSERT ON job_result_cutoff",
	refuse_job: "BEFORE UPDATE OF link_expires_at ON image_job",
};

/** A claimed job whose provider and result host are scripted. Restart keeps the installation. */
export async function guardedJob(
	/** A named operation, or the key of any other one people can queue by link. */
	name: GuardedOperation | VideoKey,
	backoff: readonly [number, number] = [0, 0],
	/**
	 * SQL to run between Review and Queue, before the claimed request is sent, or while it is. A
	 * refused claim throws its answer with what it left behind.
	 */
	{
		beforeClaim,
		beforeSend,
		duringSend,
	}: { beforeClaim?: string; beforeSend?: string; duringSend?: string } = {},
	/** Media beyond the operation's own frames or references. */
	extra: Partial<DerivedVideoDraft> = {},
) {
	const key: VideoKey = typeof name === "string" ? guardedOperations[name] : name;
	let now = Date.parse(poyo.confirmedAt);
	const directory = await createOwnerDirectory();
	let installation = await openRuntimeInstallation(directory);
	const posts: Record<string, unknown>[] = [];
	const transfers: string[] = [];
	let links: { url: string; fallback_url?: string } = {
		url: "https://cdn.example.net/unset.mp4",
	};
	let answer: (url: string) => Response | Promise<Response> = gone;
	let admitted: (() => Promise<unknown>) | undefined;
	await providerStore(installation).save("poyo", "fixture-key", now, false, 0);
	await seedVideoAccess(installation, "fixture-key", now, [
		"seedance-2.5-ext",
		"wan2.6",
		"happywan",
		"seedance-2-mini",
		"seedance-2-5",
		...(key.provider === "toapis" ? [key.model] : []),
	]);

	async function open() {
		const store = providerStore(installation);
		const jobs = createJobTracking(installation, store, {
			now: () => now,
			random: () => 0,
			scheduleRead: () => () => {},
			fetch: async (url, init) => {
				if (url.endsWith("/api/user/balance"))
					return Response.json({ code: 200, data: { credits_amount: 10 } });
				const post = init.method === "POST";
				if (post) posts.push(JSON.parse(String(init.body)));
				if (post && duringSend) await installation.use((db) => db.run(sql.raw(duringSend)));
				const { model, client_business_id } = posts[0];
				if (key.provider === "poyo")
					return Response.json({
						code: 200,
						data: {
							task_id: taskId,
							model,
							...(!post && {
								status: "finished",
								credits_amount: 5,
								files: [{ file_type: "video", file_url: links.url }],
							}),
						},
					});
				return Response.json({
					id: taskId,
					// Gemini Omni acknowledges a request as a video.
					object: post && String(model).startsWith("gemini-omni") ? "video" : "generation.task",
					model,
					...(client_business_id !== undefined && { client_business_id }),
					status: post ? "queued" : "completed",
					...(!post && {
						expires_at: Math.floor(now / 1000) + 36_000,
						billing: { status: "settled", credits: "5", cost_usd: "0.025" },
						result: { type: "video", data: [{ ...links, format: "mp4" }] },
					}),
				});
			},
			onDelivery: (id, delivery) => autoSave.deliver(id, delivery),
		});
		const autoSave = createAutoSave(installation, {
			readForSave: jobs.readForSave,
			readability: async () => {
				const readable = await store.jobReadability();
				await admitted?.();
				return readable;
			},
			now: () => now,
			backoff,
			transport: {
				resolve: async () => "93.184.216.34",
				request: async (url, init) => {
					const link = `https://${new Headers(init.headers).get("host")}${url.pathname}${url.search}`;
					transfers.push(link);
					return answer(link);
				},
			},
		});
		await jobs.resume();
		autoSave.start();
		return { jobs, autoSave };
	}
	let runtime = await open();
	async function idle() {
		for (let i = 0; i < 6; i++) {
			await Bun.sleep(5);
			await runtime.autoSave.idle();
		}
	}
	async function closeRuntime() {
		runtime.jobs.close();
		await runtime.autoSave.close();
	}

	const send = async (...sent: Parameters<typeof runtime.jobs.dispatchVideo>) => {
		if (beforeSend) await installation.use((db) => db.run(sql.raw(beforeSend)));
		await runtime.jobs.dispatchVideo(...sent);
	};
	const change = async () => {
		if (beforeClaim) await installation.use((db) => db.run(sql.raw(beforeClaim)));
	};
	async function refused(claim: object | null | undefined): Promise<never> {
		const jobs = (await runtime.jobs.list()).length;
		await closeRuntime();
		await installation.close();
		await rm(directory, { recursive: true, force: true });
		throw new Error(JSON.stringify({ ...claim, posts: posts.length, jobs }));
	}
	async function claimLinks() {
		const row = derivedVideoRows.row(key as Parameters<typeof derivedVideoRows.row>[0]);
		if (!row) throw new Error("Missing row.");
		const openQueue = (rows = derivedVideoRows) =>
			createDerivedVideoQueue(
				installation,
				createVideoAccess(installation, providerStore(installation)),
				send,
				{
					now: () => now,
					rows,
					feeds: async () => ({ poyo: decodePoyoPricingFeed(poyo), poyoBasis }),
				},
			);
		const queue = await openQueue();
		const sent =
			typeof name === "string" && name in clipInputs
				? clipInputs[name as keyof typeof clipInputs]
				: [input];
		const sound = key.operation === "multimodal-reference-to-video";
		const value = {
			operationKey: key,
			draft: {
				...createDerivedVideoDraft(
					row,
					// Kling v3 Omni requires a prompt that names each image.
					key.model === "kling-v3-omni"
						? row.frames?.length === 2
							? "From <<<image_1>>> to <<<image_2>>>"
							: "Follow <<<image_1>>>"
						: "A calm sea",
					row.frames?.map((_, i) => (i ? secondFrame : input)),
					row.references && sent.slice(0, sound ? -1 : undefined),
				),
				...(sound && { referenceAudio: sent.at(-1) }),
				...extra,
			},
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		};
		const parsed = parseDerivedVideoRequest(value);
		const review = parsed && (await queue.review("owner", parsed));
		if (!review || !("token" in review)) throw new Error(JSON.stringify(review));
		const click = parseDerivedVideoRequest(
			{
				...value,
				token: review.token,
				acceptUnknown: review.requiresConsent,
				...("requiresTerms" in review && { acceptTerms: true }),
				...(review.requiresAcknowledgement && { acknowledgeD4: true }),
			},
			"submit",
		);
		await change();
		const claim = click && (await queue.submit("owner", click));
		if (!claim || !("jobId" in claim)) return refused(claim);
		return {
			id: claim.jobId,
			replay: async (withdrawn = false) =>
				(
					await openQueue(withdrawn ? { ...derivedVideoRows, row: () => undefined } : undefined)
				).submit("owner", click),
			review,
			/** The terms digest a fresh Review of the same draft signs. */
			async reviewAgain() {
				const again = await queue.review("owner", parsed);
				return again && "token" in again ? again.token.split(".")[1] : undefined;
			},
		};
	}

	/** The source-clip edit has its own Queue. */
	async function claimEdit() {
		const openQueue = () =>
			createVideoQueue(
				installation,
				createVideoAccess(installation, providerStore(installation)),
				send,
				async () => ({}),
				() => now,
			);
		const live = parseVideo({
			operationKey: key,
			draft: {
				prompt: "Make it dusk",
				resolution: "720p",
				generate_audio: true,
				frames: [{ role: "reference_video", url: clipInputs["ToAPIs edit"][0] }],
			},
			count: 1,
			retryLimit: 0,
			acceptTerms: false,
		});
		if (!live) throw new Error("Missing edit.");
		const queue = await openQueue();
		const review = await queue.review("owner", live);
		const click = { ...live, token: review.token, acceptTerms: true };
		await change();
		const claim = await queue.submit("owner", click);
		if (!("jobId" in claim)) return refused(claim);
		return { id: claim.jobId, replay: async () => (await openQueue()).submit("owner", click) };
	}
	const claimed = await (name === "ToAPIs edit" ? claimEdit() : claimLinks());
	const { id, replay } = claimed;

	const keyPath = join(directory, providerKeyFilename);
	const cleanup = () => resultLinkStore(installation, () => now).sweep();
	const run = (statement: string) => installation.use((db) => db.run(sql.raw(statement)));

	return {
		id,
		/** The task that every accepted request gets. */
		taskId,
		/** Generation requests that were sent. */
		posts,
		transfers,
		/** What the Queue for links reviewed. The edit has another Review. */
		get reviewed() {
			if (!("reviewAgain" in claimed)) throw new Error("No such review.");
			return claimed;
		},
		job: async () => (await runtime.jobs.list()).find((entry) => entry.id === id),
		get installation() {
			return installation;
		},
		/** Send the accepted Queue click again, also once the catalog no longer has the row. */
		replay,
		/** What the provider returns, and what each address then serves. */
		serve(next: typeof links, respond: typeof answer) {
			links = next;
			answer = respond;
			transfers.length = 0;
		},
		async refresh(purpose?: "status") {
			now += 10_000;
			await runtime.jobs.refresh(id, purpose);
			await idle();
		},
		/** The next try of a pending Save, without a status read. */
		async nextTry() {
			now += 60_000;
			runtime.autoSave.deliver(id, null);
			await idle();
		},
		/** The next try, with a change just after it was admitted. */
		async changeDuringTry(change: () => Promise<unknown>) {
			admitted = async () => {
				admitted = undefined;
				await change();
			};
			await this.nextTry();
		},
		/** Retry download on a paused Save, as Jobs does it. */
		async resumePaused() {
			now += 60_000;
			const accepted = await runtime.jobs.refreshPausedSave(id);
			await idle();
			return accepted;
		},
		/** Retry download, with every try it leads to. */
		async retry() {
			now += 60_000;
			const accepted = await runtime.autoSave.retry(id);
			await idle();
			return accepted;
		},
		/** Pass the link's expiry, then clean up as Jobs does. */
		async sweep() {
			// ToAPIs states an expiry here. Poyo.ai links are kept for three days.
			now += key.provider === "poyo" ? 260_000_000 : 40_000_000;
			await cleanup();
		},
		/** A later cleanup, without passing another expiry. */
		cleanup,
		async refuseWrites() {
			for (const [name, when] of Object.entries(exclusionWrites))
				await run(`CREATE TRIGGER ${name} ${when} BEGIN SELECT RAISE(ABORT,'refused'); END`);
		},
		async allowWrites() {
			for (const name of Object.keys(exclusionWrites)) await run(`DROP TRIGGER ${name}`);
		},
		/** Take the installation key away, or put it back. */
		async loseKey() {
			await rename(keyPath, `${keyPath}.away`);
			return () => rename(`${keyPath}.away`, keyPath);
		},
		changeKey: () => Bun.write(keyPath, new Uint8Array(32).fill(7)),
		/** Replace the provider key in Settings. */
		replaceCredential: () =>
			providerStore(installation).save(key.provider, "another-fixture-key", now, false, 1),
		/** Link histories left in storage. */
		windows: async () =>
			(
				await installation.use((db) =>
					db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM job_result_window`),
				)
			)?.n,
		/** Encrypted links left in storage. */
		links: async () =>
			(
				await installation.use((db) =>
					db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM job_result_link`),
				)
			)?.n,
		/** Remove, as the Gallery does it. */
		remove: () =>
			createGallery(installation, { onRemovalCommitted: runtime.autoSave.discard }).remove(id),
		async restart() {
			await closeRuntime();
			await installation.close();
			installation = await openRuntimeInstallation(directory);
			runtime = await open();
			await idle();
		},
		async state() {
			const job = (await runtime.jobs.list()).find((entry) => entry.id === id);
			if (!job) throw new Error("Missing job.");
			const { library, message, retryable, billing, inputUnverified } = job;
			return { library, message, retryable, billing, ...(inputUnverified && { inputUnverified }) };
		},
		shown: async (role: "primary" | "alternate" = "primary") =>
			(
				await installation.use((db) =>
					db.transaction((tx) =>
						resultLinkStore(installation, () => now).disclose(tx, id, { position: 1, role }),
					),
				)
			)?.url ?? null,
		saved: async () =>
			!!(await installation.use((db) =>
				db.get(sql`SELECT 1 FROM gallery_image WHERE job_id=${id} AND state='saved'`),
			)),
		row: () =>
			installation.use((db) =>
				db.get<Record<string, unknown>>(sql`SELECT * FROM image_job WHERE id=${id}`),
			),
		run,
		async [Symbol.asyncDispose]() {
			await closeRuntime();
			await installation.close();
			await rm(directory, { recursive: true, force: true });
		},
	};
}
