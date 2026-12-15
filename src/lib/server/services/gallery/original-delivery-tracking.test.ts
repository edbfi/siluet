import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { h3MaxShape } from "../../../../../tests/fixtures/video/real-clips";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { createJobTracking, type ResultDelivery } from "../jobs/tracking";
import { createAutoSave } from "./auto-save";
import { completedSet, pair } from "./kling-images-delivery.fixture";
import { delivery, now, openDelivery, trial } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { completedSeedream, completedVideo } from "./single-delivery.fixture";
import { galleryStorage } from "./storage";

for (const kind of ["image", "video"])
	test.each(["status", "terms", "handoff", "retry", "unchanged"])(
		`Jobs completion and Save share the ${kind} task (%s)`,
		async (phase) => {
			await using fixture = await openDelivery();
			const { id } =
				kind === "video" ? await completedVideo(fixture) : await completedSeedream(fixture);
			let clock = now + 10_000;
			await fixture.db.use((tx) =>
				tx.run(sql`UPDATE image_job SET state='running',save_due=NULL WHERE id=${id}`),
			);
			const replace = () =>
				fixture.db.use((tx) =>
					tx.run(sql`UPDATE image_job SET task_id='replacement' WHERE id=${id}`),
				);
			const links: ResultDelivery[] = [];
			const jobs = createJobTracking(fixture.db, providerStore(fixture.db), {
				now: () => clock,
				captureLimits: trial,
				fetch: async () => {
					fixture.calls.push("refresh");
					if (phase === "status") await replace();
					if (phase === "terms")
						await fixture.db.use((tx) =>
							tx.run(sql`UPDATE image_job SET contract=NULL WHERE id=${id}`),
						);
					return Response.json({
						code: 200,
						data: {
							task_id: "task",
							status: "finished",
							files: [{ file_type: kind, file_url: delivery.url }],
						},
					});
				},
				onDelivery: (_, link) => {
					if (link) links.push(link);
				},
			});
			try {
				await jobs.refresh(id);
			} finally {
				await jobs.close();
			}
			expect(fixture.calls).toEqual(["refresh"]);
			if (phase === "status" || phase === "terms") {
				expect(await imageJobStore(fixture.db).get(id)).toMatchObject({
					state: "running",
					task_id: phase === "status" ? "replacement" : "task",
					save_due: null,
				});
				expect(links).toBeEmpty();
				return;
			}
			expect(links).toHaveLength(1);
			if (phase === "handoff") await replace();
			if (phase === "retry")
				fixture.interrupt = async (at) => {
					if (at === "download") throw new Error("Interrupted transfer");
				};
			fixture.start(
				id,
				undefined,
				trial,
				kind === "video" ? h3MaxShape() : referencePng,
				() => links[0],
				() => clock,
			);
			await fixture.worker?.idle();
			if (phase === "retry") {
				expect(fixture.calls).toEqual(["refresh", "download"]);
				const deferred = await imageJobStore(fixture.db).get(id);
				if (!deferred?.save_due) throw new Error("Expected a deferred download");
				clock = deferred.save_due;
				fixture.interrupt = undefined;
				await replace();
				fixture.worker?.recheck();
				await fixture.worker?.idle();
				expect(fixture.calls).toEqual(["refresh", "download"]);
				expect((await imageJobStore(fixture.db).get(id))?.save_hold).toBe("unsupported");
				return;
			}
			expect(fixture.calls).toEqual(
				phase === "unchanged"
					? ["refresh", "download", ...(kind === "image" ? ["preview"] : [])]
					: ["refresh"],
			);
			expect(!!(await originalStorage(fixture.db).get(id, 1))).toBe(phase === "unchanged");
		},
	);

for (const kind of ["video", "set"])
	test.each(["concurrent", "later"])(
		`Remove during a ${kind} Save credential lookup cancels its read but allows a %s Refresh`,
		async (when) => {
			await using fixture = await openDelivery();
			const { id } = kind === "video" ? await completedVideo(fixture) : await completedSet(fixture);
			if (kind === "video") fixture.start(id, undefined, trial, h3MaxShape().slice(0, 100));
			else {
				fixture.interrupt = async (at) => {
					if (at === "download" && fixture.calls.length === 2) throw new Error("interrupted");
				};
				fixture.start(id, undefined, trial, referencePng, pair);
			}
			await fixture.worker?.idle();
			await fixture.worker?.close();
			expect(await originalStorage(fixture.db).get(id, 1)).toMatchObject({
				classification: kind === "video" ? "damaged" : "verified",
			});
			fixture.calls.length = 0;
			const clock = (await imageJobStore(fixture.db).get(id))?.save_due ?? 0;
			expect(clock).toBeGreaterThan(now);
			const credentials = providerStore(fixture.db);
			let remove = true;
			let refresh: Promise<void> | undefined;
			const jobs = createJobTracking(
				fixture.db,
				{
					...credentials,
					credential: async (...args) => {
						const key = await credentials.credential(...args);
						if (remove) {
							remove = false;
							await galleryStorage(fixture.db).remove(id, fixture.worker?.discard, "remove");
							if (when === "concurrent") refresh = jobs.refresh(id);
						}
						return key;
					},
				},
				{
					now: () => clock,
					captureLimits: trial,
					fetch: async () => {
						fixture.calls.push("status");
						return new Response(null, { status: 503 });
					},
				},
			);
			try {
				fixture.worker = createAutoSave(fixture.db, {
					now: () => clock,
					captureLimits: trial,
					readability: credentials.jobReadability,
					readForSave: jobs.readForSave,
				});
				fixture.worker.start();
				await fixture.worker.idle();
				expect((await imageJobStore(fixture.db).get(id))?.save_hold).toBe("removed");
				if (when === "later") {
					expect(fixture.calls).toBeEmpty();
					refresh = jobs.refresh(id);
				}
				await refresh;
				expect(fixture.calls).toEqual(["status"]);
			} finally {
				await jobs.close();
			}
		},
	);
