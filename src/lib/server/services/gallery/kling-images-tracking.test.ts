import { expect, test } from "bun:test";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { imageJobStore } from "../../db/image-job-store";
import { providerKeyFilename } from "../../db/provider-key";
import { providerStore } from "../../db/provider-store";
import { saveIntentStore } from "../../db/save-intent";
import { setCaptureStore } from "../../db/set-capture";
import { klingImagesFiles, klingImagesStatus } from "../../providers/poyo/kling-images.fixture";
import { poyoResultWindowMs } from "../jobs/result-window";
import { createJobTracking, type ResultDelivery } from "../jobs/tracking";
import { createGallery } from "./gallery";
import { completedSet, pair } from "./kling-images-delivery.fixture";
import { delivery, now, openDelivery, trial } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { galleryStorage } from "./storage";

test.each([
	"refresh",
	"retry",
	"key removed",
	"key lost",
	"expired",
	"changed task",
	"lost credential",
	"restart",
	"empty retry",
	"malformed recovery",
	"malformed during transfer",
])("a checked Kling handoff survives an interrupted second transfer (%s)", async (phase) => {
	await using fixture = await openDelivery();
	const { id } = await completedSet(fixture);
	let time = now + 10000;
	const keys = providerStore(fixture.db);
	await fixture.db.use((tx) =>
		tx.run(sql`UPDATE image_job SET state='running',save_due=NULL WHERE id=${id}`),
	);
	const links: ResultDelivery[] = [];
	const jobs = createJobTracking(fixture.db, keys, {
		now: () => time,
		captureLimits: trial,
		fetch: async () => {
			fixture.calls.push("refresh");
			if (phase === "lost credential") await keys.remove("poyo");
			return klingImagesStatus("finished", klingImagesFiles.slice(0, 2), "task", 64);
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
	if (phase === "lost credential") {
		expect(links).toBeEmpty();
		expect(await imageJobStore(fixture.db).get(id)).toMatchObject({
			state: "running",
			save_due: null,
		});
		return;
	}
	expect(links).toEqual([
		{ taskId: "task", set: klingImagesFiles.slice(0, 2).map((file) => ({ url: file.file_url })) },
	]);
	fixture.interrupt = async (at) => {
		if (at === "download" && fixture.calls.length === 3) throw new Error("interrupted");
	};
	fixture.start(
		id,
		undefined,
		trial,
		referencePng,
		() => links[0],
		() => time,
	);
	await fixture.worker?.idle();
	expect(fixture.calls).toEqual(["refresh", "download", "download", "preview"]);
	const deferred = await imageJobStore(fixture.db).get(id);
	if (!deferred?.save_due) throw Error("No deferred set");
	const first = await originalStorage(fixture.db).get(id, 1);
	if (!first) throw Error("Missing first image");
	fixture.calls.length = 0;
	fixture.interrupt = undefined;
	const emptyRetry = phase === "empty retry";
	if (phase === "refresh") {
		fixture.worker?.deliver(id, { taskId: "task", set: [delivery] });
	} else if (phase === "key removed" || phase === "key lost" || phase === "restart") {
		if (phase === "key lost") await rm(join(fixture.db.directory, providerKeyFilename));
		if (phase === "key removed") await keys.remove("poyo");
		await fixture.restart();
	} else if (emptyRetry || phase.startsWith("malformed")) {
		await fixture.restart();
		time = deferred.save_due;
		const token = crypto.randomUUID();
		const sets = setCaptureStore(fixture.db);
		const work = { ...JSON.parse(deferred.save_outcome ?? "null"), captureSet: token };
		const claimed = emptyRetry ? null : await saveIntentStore(fixture.db).claim(id, token, time);
		if (emptyRetry) {
			await fixture.db.use((tx) =>
				tx.run(sql`UPDATE image_job SET pause_reason='status-size' WHERE id=${id}`),
			);
		} else {
			if (!claimed) throw Error("Missing retry claim");
			if (phase === "malformed during transfer")
				expect(await sets.begin(claimed, work, () => time)).toBeTruthy();
		}
		const handoffs: (ResultDelivery | null)[] = [];
		const recovery = createJobTracking(fixture.db, providerStore(fixture.db), {
			now: () => time,
			captureLimits: trial,
			onDelivery: (_, result) => {
				handoffs.push(result);
			},
			fetch: async () => {
				fixture.calls.push("status");
				return klingImagesStatus(
					"finished",
					emptyRetry ? [] : klingImagesFiles.slice(0, 3),
					"task",
					64,
				);
			},
		});
		try {
			if (emptyRetry) await recovery.refreshPausedSave(id);
			else await recovery.refresh(id);
		} finally {
			await recovery.close();
		}
		expect(await imageJobStore(fixture.db).get(id)).toMatchObject({
			pause_reason: emptyRetry ? "result-unavailable" : "unsupported-image-set",
			save_hold: null,
			save_attempt: null,
			save_claimed_at: null,
		});
		if (claimed) expect(await sets.begin(claimed, work, () => time)).toBeFalsy();
		// Dropping the due time must wake a worker that already scanned this set.
		expect(handoffs).toEqual([null]);
	} else if (phase === "changed task") {
		await fixture.db.use((tx) => tx.run(sql`UPDATE image_job SET task_id='other' WHERE id=${id}`));
	}
	time = phase === "expired" ? now + poyoResultWindowMs : deferred.save_due;
	if (!fixture.worker) fixture.start(undefined, undefined, trial, referencePng, pair, () => time);
	else fixture.worker.recheck();
	await fixture.worker?.idle();
	const current = await originalStorage(fixture.db).get(id, 1);
	expect(current?.revision).toBe(first.revision);
	expect(await readFile(first.path)).toEqual(referencePng);
	const gallery = await createGallery(fixture.db).get(id);
	if (emptyRetry || phase.startsWith("malformed")) {
		expect(fixture.calls).toEqual(["status", "preview"]);
		expect(gallery?.set?.saved).toBe(1);
		expect(await imageJobStore(fixture.db).get(id)).toMatchObject({
			save_hold: null,
			save_due: null,
			save_outcome: null,
		});
	} else if (phase === "changed task") {
		expect(fixture.calls).toBeEmpty();
		expect(gallery).toBeNull();
		expect((await imageJobStore(fixture.db).get(id))?.save_hold).toBe("unsupported");
	} else {
		const local = phase === "key removed" || phase === "key lost" || phase === "expired";
		expect(fixture.calls).toEqual(
			local
				? ["preview"]
				: [...(phase === "restart" ? ["status"] : []), "download", "preview", "preview"],
		);
		expect(gallery?.set?.saved).toBe(local ? 1 : 2);
	}
});

test.each(["other", "absent"])(
	"a Kling handoff cannot supply a different or missing task (%s)",
	async (phase) => {
		await using fixture = await openDelivery();
		const { id } = await completedSet(fixture);
		fixture.start(id, undefined, trial, referencePng, () => ({
			...(phase === "other" ? { taskId: "other" } : {}),
			set: [delivery, delivery],
		}));
		await fixture.worker?.idle();
		expect(fixture.calls).toBeEmpty();
		expect(await imageJobStore(fixture.db).get(id)).toMatchObject({
			save_hold: "unsupported",
			save_tries: 0,
		});
	},
);

test("Kling capture uses the admitted limits throughout the transfer", async () => {
	await using fixture = await openDelivery();
	const { id } = await completedSet(fixture);
	const limits = { ...trial };
	fixture.interrupt = async (at) => {
		if (at === "status") limits.bytes = 1;
	};
	fixture.start(undefined, undefined, limits, referencePng, pair);
	await fixture.worker?.idle();
	expect(fixture.calls).toEqual(["status", "download", "download", "preview", "preview"]);
	expect((await createGallery(fixture.db).get(id))?.set?.saved).toBe(2);
});

test.each(["resolve", "second resolve", "preview"])(
	"malformed Refresh during a Kling missing-position retry keeps the saved revision (%s)",
	async (phase) => {
		await using fixture = await openDelivery();
		const { id } = await completedSet(fixture, 3);
		let retry = false;
		fixture.start(id, undefined, trial, referencePng, () => ({
			taskId: "task",
			set: retry ? [delivery, delivery, delivery] : [delivery, { url: null }, { url: null }],
		}));
		await fixture.worker?.idle();
		const storage = galleryStorage(fixture.db);
		const before = await storage.setHeader(id);
		if (!before) throw Error("Missing partial set");
		retry = true;
		fixture.calls.length = 0;
		const jobs = createJobTracking(fixture.db, providerStore(fixture.db), {
			now: () => now + 10000,
			captureLimits: trial,
			fetch: async () => {
				fixture.calls.push("refresh");
				return klingImagesStatus("finished", klingImagesFiles, "task", 96);
			},
		});
		fixture.interrupt = async (at) => {
			if (
				at === phase ||
				(phase === "second resolve" && at === "resolve" && fixture.calls.includes("download"))
			) {
				fixture.interrupt = undefined;
				await jobs.refresh(id);
			}
		};
		try {
			expect(await fixture.worker?.retryMissing(id)).toBe(true);
			await fixture.worker?.idle();
		} finally {
			await jobs.close();
		}
		expect(fixture.calls).toContain("refresh");
		expect(await storage.setHeader(id)).toEqual(before);
		if (phase === "resolve") expect(fixture.calls).not.toContain("download");
		if (phase === "second resolve") {
			expect(fixture.calls.filter((call) => call === "download")).toHaveLength(1);
			expect((await originalStorage(fixture.db).get(id, 2))?.classification).toBe("verified");
		}
		if (phase === "preview") {
			// The verifier lost its work marker mid-decode. Recover locally
			// before the scheduled retry, even without the provider key.
			await fixture.restart();
			await providerStore(fixture.db).remove("poyo");
			fixture.calls.length = 0;
			fixture.start();
			await fixture.worker?.idle();
			expect(fixture.calls).not.toContain("status");
			expect(fixture.calls).not.toContain("download");
			expect(await galleryStorage(fixture.db).setHeader(id)).toEqual(before);
			for (const position of [2, 3])
				expect((await originalStorage(fixture.db).get(id, position))?.classification).toBe(
					"verified",
				);
		}
		expect(await imageJobStore(fixture.db).get(id)).toMatchObject({
			pause_reason: "unsupported-image-set",
			save_attempt: null,
			save_outcome: null,
		});
	},
);
