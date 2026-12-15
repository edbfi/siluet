import { expect } from "bun:test";
import { rm } from "node:fs/promises";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { recordSnapshot } from "../../db/inventory-store";
import { claimOwner } from "../../db/owner-session.fixture";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createSubmissionQueue, type DerivedQueueOptions } from "./submission";

export async function nanoHarness(model: string, rejection?: string) {
	const directory = await createOwnerDirectory();
	let db = await openRuntimeInstallation(directory);
	let now = Date.parse("2026-12-12T12:00:00Z");
	const posts: unknown[] = [];
	const downloads: string[] = [];
	const clock = () => now;
	const feeds: PricingFeeds = {};
	const loadFeeds = async () => feeds;
	const scope = { owner: "creator", session: "owner-session", draft: crypto.randomUUID() };
	await claimOwner(db, scope.owner, scope.session, now);
	await providerStore(db).save("toapis", "offline-official-nano-key", now, false, 0);
	await db.use((conn) =>
		recordSnapshot(conn, {
			origin: "https://api.toapis.com",
			scope: "image",
			revision: 1,
			generation: 1,
			checkedAt: now,
			result: { outcome: "succeeded", models: [model] },
		}),
	);
	let count: number | "malformed" = 1;
	async function open() {
		const store = providerStore(db);
		const jobs = createJobTracking(db, store, {
			now: clock,
			random: () => 0,
			scheduleRead: () => () => {},
			onDelivery: (id, delivery) => saves.deliver(id, delivery),
			fetch: async (url, init) => {
				if (init.method === "POST") {
					posts.push(JSON.parse(String(init.body)));
					if (rejection)
						return Response.json(
							{ error: { code: "invalid_request", message: rejection } },
							{ status: 400 },
						);
					return Response.json({
						id: `tsk_img_kite_${posts.length}`,
						model,
						object: "generation.task",
						status: "queued",
					});
				}
				const id = String(url).split("/").at(-1);
				expect(url).toBe(`https://api.toapis.com/v1/images/generations/${id}`);
				return Response.json({
					id,
					model,
					object: "generation.task",
					status: "completed",
					progress: 100,
					expires_at: Math.floor(now / 1000) + 86400,
					billing: { status: "settled", credits: "6", cost_usd: "0.03" },
					result: {
						type: "image",
						data:
							count === "malformed"
								? [{ url: 42 }]
								: Array.from({ length: count }, (_, i) => ({
										url: `https://cdn.example.net/kite-${i}.png`,
									})),
					},
				});
			},
		});
		const saves = createAutoSave(db, {
			readForSave: jobs.readForSave,
			readability: store.jobReadability,
			now: clock,
			transferImage: async (url) => {
				downloads.push(String(url));
				return Buffer.from(referencePng);
			},
		});
		await createGallery(db).recover();
		await jobs.resume();
		saves.start();
		return {
			jobs,
			saves,
			async close() {
				jobs.close();
				await saves.close();
				await db.close();
			},
		};
	}
	let runtime = await open();
	return {
		get db() {
			return db;
		},
		clock,
		advance: (ms: number) => {
			now += ms;
		},
		feeds,
		loadFeeds,
		overview: () => runtime.jobs.overview(),
		scope,
		posts,
		downloads,
		summaries: () => runtime.jobs.list(),
		queue: (options?: DerivedQueueOptions) =>
			createSubmissionQueue(
				db,
				providerStore(db).credential,
				runtime.jobs,
				loadFeeds,
				clock,
				undefined,
				undefined,
				options,
			),
		async restart() {
			await runtime.close();
			db = await openRuntimeInstallation(directory);
			runtime = await open();
		},
		async finish(id: string, images: typeof count = 1) {
			count = images;
			now += 10_000;
			await runtime.jobs.refresh(id);
			await runtime.saves.idle();
			return (await runtime.jobs.list()).find((job) => job.id === id);
		},
		async close() {
			await runtime.close();
			await rm(directory, { recursive: true, force: true });
		},
	};
}
