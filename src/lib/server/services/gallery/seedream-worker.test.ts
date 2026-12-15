import { expect, spyOn, test } from "bun:test";
import * as disk from "node:fs";
import { open, readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import { standardProfile } from "../../../shared/gallery/limits";
import { galleryStagingStore, imageStagingLimit } from "../../db/gallery-staging";
import { providerStore } from "../../db/provider-store";
import { runtimeEntry } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import { createJobTracking } from "../jobs/tracking";
import { freeSpaceFloor } from "../media-staging/disk-space";
import { seedreamCapture } from "../queue/contracts/seedream-delivery";
import { videoByteLimit } from "../video-media/limits";
import { createGallery } from "./gallery";
import { delivery, now, trial } from "./original-delivery.fixture";
import { originalStorage } from "./original-storage";
import { day, handoff, insert, productionSave } from "./seedream-save.fixture";
import { createSlots } from "./slots";
import { galleryStorage } from "./storage";

async function until(check: () => boolean | Promise<boolean>) {
	const end = Date.now() + 2500;
	while (!(await check())) {
		if (Date.now() > end) throw new Error("Missing worker transition.");
		await Bun.sleep(5);
	}
}

test("production and legacy twins share two image transfers and one decoder alongside legacy video", async () => {
	await using s = await productionSave();
	const { f, id } = s;
	const legacy = await insert(f, true);
	const next = await insert(f, true);
	for (const video of ["v1", "v2"])
		await f.db.use((tx) =>
			tx.run(sql`INSERT INTO image_job
			(id,binding,provider,model,revision,quote,state,created_at,submission_recorded_at,task_id,save_due,video_terms)
			VALUES(${video},'plain','poyo','h3-max',1,'{}','completed',${now},${now},${video},${now},'[]')`),
		);
	const verification = createSlots(1);
	const release = await verification.take(new AbortController().signal);
	const hold = Promise.withResolvers<void>();
	const transfer = Promise.withResolvers<void>();
	const staging = galleryStagingStore(f.db);
	s.state.response = async (url) => {
		if (url.pathname === "/image") await transfer.promise;
		else await hold.promise;
		return new Response(url.pathname.startsWith("/v") ? h264Aac() : referencePng);
	};
	const worker = s.start(handoff(id), { verification });
	for (const other of [legacy, next, "v1", "v2"])
		worker.deliver(other, { url: `https://cdn.example.net/${other}`, fallback: null });
	try {
		await until(() => s.calls.length >= 3);
		expect([...s.calls].sort()).toEqual(["/image", `/${legacy}`, "/v1"].sort());
		expect(await staging.charged()).toMatchObject([
			{ job_id: id, bytes: trial.bytes },
			{ job_id: legacy, bytes: standardProfile.bytes },
		]);
		expect(runtimeEntry(f.db).captureOnly).toBe(false);
		transfer.resolve();
		await until(() => s.calls.length >= 4);
		expect(s.calls[3]).toBe(`/${next}`);
		expect(await originalStorage(f.db).pending()).toMatchObject([{ job_id: id, candidate: 0 }]);
		expect(await staging.charged()).toMatchObject([
			{ job_id: legacy, bytes: standardProfile.bytes },
			{ job_id: next, bytes: standardProfile.bytes },
		]);
		hold.resolve();
		await until(() => s.calls.includes("/v2"));
		for (const image of [id, legacy, next])
			expect(await galleryStorage(f.db).get(image)).toBeFalsy();
	} finally {
		transfer.resolve();
		hold.resolve();
		release();
	}
	await worker.idle();
	expect(await staging.charged()).toBeEmpty();
	for (const job of [id, legacy, next]) {
		expect((await galleryStorage(f.db).read(job))?.bytes).toEqual(referencePng);
		expect(!!(await originalStorage(f.db).get(job, 1))).toBe(job === id);
	}
});

test("marked reservations under the staging limit block smaller waiters in order", async () => {
	await using s = await productionSave();
	const { f, id } = s;
	const other = await insert(f, true);
	const later = await insert(f, true);
	const hold = Promise.withResolvers<void>();
	s.state.response = async () => {
		await hold.promise;
		return new Response(referencePng);
	};
	const worker = s.start(handoff(id), { stagingBytes: trial.bytes + standardProfile.bytes - 1 });
	for (const item of [other, later])
		worker.deliver(item, { url: `https://cdn.example.net/${item}`, fallback: null });
	try {
		await until(() => s.calls.length > 0);
		expect(s.calls).toEqual(["/image"]);
		expect(await galleryStagingStore(f.db).charged()).toMatchObject([
			{ job_id: id, bytes: trial.bytes },
		]);
	} finally {
		hold.resolve();
	}
	await worker.idle();
	expect(s.calls).toEqual(["/image", `/${other}`, `/${later}`]);
});

test("the claim transaction refuses a changed route or an undersized reservation", async () => {
	await using s = await productionSave();
	const { f, id } = s;
	const saves = saveIntentStore(f.db);
	const expected = await s.job();
	const admit = (bytes: number) =>
		saves.claimStaged(id, crypto.randomUUID(), {
			bytes,
			expected,
			clock: () => now,
			canSchedule: () => true,
			limit: imageStagingLimit,
		});
	expect(await admit(standardProfile.bytes)).toBeUndefined();
	await s.change(sql`contract=NULL,binding='plain'`);
	expect(await admit(trial.bytes)).toBe("refresh");
	expect(await galleryStagingStore(f.db).charged()).toBeEmpty();
	expect((await s.job())?.save_attempt).toBeNull();
	await s.start(null).idle();
	expect(s.calls).toBeEmpty();
	expect((await s.job())?.save_hold).toBe("unsupported");
});

test("the original charge is separate from physical growth and the export's video allowance", async () => {
	await using s = await productionSave();
	const { f, id } = s;
	const worker = s.start();
	await worker.idle();
	const db = f.db;
	const marked = await insert(f);
	const hold = Promise.withResolvers<void>();
	s.state.response = async () => {
		await hold.promise;
		return new Response(referencePng);
	};
	worker.deliver(marked, handoff(marked));
	try {
		await until(() => s.calls.length === 2);
		expect(await galleryStagingStore(db).charged()).toMatchObject([
			{ bytes: trial.bytes, job_id: marked },
		]);
		const stat = disk.statfsSync(db.directory, { bigint: true });
		const fit = freeSpaceFloor + BigInt(videoByteLimit + referencePng.length);
		const exportFile = () => createGallery(db).exportOriginal(id, new AbortController().signal);
		using space = spyOn(disk, "statfsSync").mockReturnValue({
			...stat,
			bsize: 1n,
			bavail: fit - 1n,
		});
		await expect(exportFile()).rejects.toThrow();
		space.mockReturnValue({ ...stat, bsize: 1n, bavail: fit });
		expect(await readFile((await exportFile())?.path ?? "")).toEqual(referencePng);
	} finally {
		hold.resolve();
	}
	await worker.idle();
});

test.each(["primary", "candidate", "revoked", "changed", "set binding", "layer binding"])(
	"restart verifies a committed %s without provider access",
	async (kind) => {
		await using s = await productionSave();
		const { f, id } = s;
		const verification = createSlots(1);
		const release = await verification.take(new AbortController().signal);
		const damaged = referencePng.subarray(0, -1);
		const replacing = kind === "candidate" || kind === "revoked";
		let first = "";
		try {
			if (replacing) {
				s.state.response = async () => new Response(damaged);
				await s.start().idle();
				first = (await originalStorage(f.db).get(id, 1))?.revision ?? "";
				expect(first).not.toBe("");
				await f.worker?.close();
				s.state.time += 30_000;
				s.state.response = async () => new Response(referencePng);
			}
			const worker = s.start(handoff(id), { verification });
			await until(async () => !!(await originalStorage(f.db).pending()).length);
			await worker.close();
			expect((await galleryStagingStore(f.db).charged()).map((x) => x.bytes)).toEqual(
				replacing ? [trial.bytes] : [],
			);
		} finally {
			release();
		}
		if (kind !== "candidate") await providerStore(f.db).remove("poyo");
		if (kind === "layer binding") await s.change(sql`binding='original-layer-v1:invalid'`);
		if (kind === "set binding") await s.change(sql`binding='original-set-v1:invalid'`);
		if (kind === "changed") await s.change(sql`contract=NULL,binding='plain'`);
		await f.restart();
		s.state.time += 4 * day;
		await saveIntentStore(f.db).recoverCrashed(s.state.time);
		await s.start(null).idle();
		const current = await originalStorage(f.db).get(id, 1);
		expect(current?.classification).toBe(
			kind === "revoked"
				? "damaged"
				: kind === "changed" || kind === "set binding" || kind === "layer binding"
					? "unsupported"
					: "verified",
		);
		if (kind === "layer binding") expect((await s.job())?.phase_changed_at).toBe(s.state.time);
		if (replacing) expect(current?.revision === first).toBe(kind === "revoked");
		expect(await galleryStagingStore(f.db).charged()).toBeEmpty();
		expect(s.calls).toEqual(replacing ? ["/image", "/image"] : ["/image"]);
	},
);

test("a stopped transfer counts no try and resumes with one authenticated status read", async () => {
	await using s = await productionSave();
	const { f, id } = s;
	s.state.response = async () =>
		new Response(
			new ReadableStream({
				start(controller) {
					controller.enqueue(referencePng);
				},
			}),
		);
	const worker = s.start();
	await until(() => s.calls.length === 1);
	await worker.close();
	expect(await s.job()).toMatchObject({ save_attempt: null, save_tries: 0 });
	await f.restart();
	s.state.time += 5000;
	const jobs = createJobTracking(f.db, providerStore(f.db), {
		now: () => s.state.time,
		fetch: async (_, init) => {
			s.calls.push(init.method ?? "missing");
			return Response.json({
				code: 200,
				data: {
					task_id: "task",
					status: "finished",
					files: [{ file_type: "image", file_url: delivery.url }],
				},
			});
		},
	});
	try {
		s.state.response = async () => new Response(referencePng);
		await s.start(null, { readForSave: jobs.readForSave }).idle();
		expect(s.calls).toEqual(["/image", "GET", "/image"]);
		expect((await originalStorage(f.db).get(id, 1))?.classification).toBe("verified");
	} finally {
		await jobs.close();
	}
});

for (const [phase, deadline] of [
	["headers", trial.headersMs],
	["body", trial.stallMs],
	["sync", trial.totalMs],
] as const) {
	test.each([deadline - 1, deadline])(
		`production enforces the pinned ${phase} deadline at %i ms`,
		async (duration) => {
			await using s = await productionSave();
			expect(trial).toEqual(seedreamCapture);
			const file = await open(s.f.db.directory, "r");
			const proto = Object.getPrototypeOf(file) as typeof file;
			await file.close();
			let elapsed = 0;
			using _clock = spyOn(performance, "now").mockImplementation(() => elapsed);
			const sync = proto.sync;
			using _sync = spyOn(proto, "sync").mockImplementation(async function (this: typeof file) {
				if (phase === "sync") elapsed = duration;
				await sync.call(this);
			});
			s.state.response = async () => {
				if (phase === "headers") elapsed = duration;
				return new Response(
					new ReadableStream(
						{
							pull(controller) {
								if (phase === "body") elapsed = duration;
								controller.enqueue(referencePng);
								controller.close();
							},
						},
						{ highWaterMark: 0 },
					),
				);
			};
			await s.start().idle();
			expect(elapsed).toBe(duration);
			const originals = originalStorage(s.f.db);
			expect(await originals.pending()).toBeEmpty();
			if (duration === deadline) {
				expect(await s.job()).toMatchObject({ save_tries: 1, save_due: now + 30_000 });
				expect(await originals.list(s.id)).toBeEmpty();
			} else {
				expect(await s.job()).toMatchObject({ save_tries: 0, save_due: null });
				expect((await originals.get(s.id, 1))?.classification).toBe("verified");
			}
		},
	);
}

test.each(["pending", "backoff", "transfer"])(
	"restart during %s keeps the original retry cutoff",
	async (phase) => {
		await using s = await productionSave();
		const { f, id } = s;
		s.state.time = now + day - 1;
		const verification = createSlots(1);
		const release = phase === "pending" && (await verification.take(new AbortController().signal));
		s.state.response = async () =>
			phase === "transfer"
				? new Response(null, { status: 503 })
				: new Response(referencePng.subarray(0, -1));
		try {
			const worker = s.start(handoff(id), { verification });
			if (release) await until(async () => !!(await originalStorage(f.db).pending()).length);
			else await worker.idle();
			await f.restart();
		} finally {
			if (release) release();
		}
		const resumed = s.start(null);
		await resumed.idle();
		expect(await s.job()).toMatchObject({ save_tries: 1, save_due: s.state.time + 30_000 });
		s.state.time += 30_000;
		resumed.recheck();
		await resumed.idle();
		expect(s.calls).toEqual(["/image"]);
		expect(await s.job()).toMatchObject({ save_tries: 1, save_due: null, save_hold: "failed" });
	},
);

test.each(["primary", "candidate", "restart"])(
	"a damaged capture crossing the link cutoff waits for explicit Retry (%s)",
	async (kind) => {
		await using s = await productionSave();
		const { f, id } = s;
		const verification = createSlots(1);
		s.state.time = now + day - 1 - (kind === "candidate" ? 30_000 : 0);
		s.state.response = async () => {
			if (s.state.time === now + day - 1) s.state.time++;
			return new Response(referencePng.subarray(0, -1));
		};
		const release = kind === "restart" && (await verification.take(new AbortController().signal));
		let worker = s.start(handoff(id), { verification });
		if (release) {
			try {
				await until(async () => !!(await originalStorage(f.db).pending()).length);
				await f.restart();
			} finally {
				release();
			}
			worker = s.start(null);
		}
		await worker.idle();
		if (kind === "candidate") {
			s.state.time += 30_000;
			worker.recheck();
			await worker.idle();
		}
		const tries = kind === "candidate" ? 2 : 1;
		expect(s.state.time).toBe(now + day);
		s.state.time += 120_000;
		worker.recheck();
		await worker.idle();
		expect(s.calls).toEqual(Array(tries).fill("/image"));
		expect(await s.job()).toMatchObject({ save_hold: "failed", save_due: null, save_tries: tries });
		expect(await originalStorage(f.db).get(id, 1)).toMatchObject({
			classification: "damaged",
			available: 1,
		});
		s.state.response = async () => new Response(referencePng);
		expect(await worker.retry(id)).toBe(true);
		await worker.idle();
		expect(s.calls.slice(tries)).toEqual(["status", "/image"]);
		expect((await galleryStorage(f.db).read(id))?.bytes).toEqual(referencePng);
	},
);

test("later handoffs cannot renew or replace the URL during D9 retries", async () => {
	await using s = await productionSave();
	s.state.time = now + day - 60_000;
	s.state.response = async () => new Response(null, { status: 503 });
	const worker = s.start();
	await worker.idle();
	s.state.time += 30_000;
	worker.deliver(s.id, { ...handoff(s.id, s.state.time), url: "https://cdn.example.net/replaced" });
	await worker.idle();
	expect(s.calls).toEqual(["/image", "/image"]);
	s.state.time += 30_000;
	worker.recheck();
	await worker.idle();
	expect(await s.job()).toMatchObject({ save_hold: "failed", save_due: null, save_tries: 2 });
});
test("D9 preserves a damaged original and the same link for three tries before explicit retry", async () => {
	await using s = await productionSave();
	s.state.response = async () => new Response(referencePng.subarray(0, -1));
	const worker = s.start();
	await worker.idle();
	const original = await originalStorage(s.f.db).get(s.id, 1);
	for (const delay of [30_000, 120_000]) {
		s.state.time += delay;
		worker.recheck();
		await worker.idle();
	}
	expect(s.calls).toEqual(["/image", "/image", "/image"]);
	expect(await s.job()).toMatchObject({ save_hold: "failed", save_tries: 3, save_due: null });
	expect(await originalStorage(s.f.db).get(s.id, 1)).toMatchObject({
		revision: original?.revision,
		classification: "damaged",
	});
	s.state.response = async () => new Response(referencePng);
	expect(await worker.retry(s.id)).toBe(true);
	await worker.idle();
	expect(s.calls.slice(3)).toEqual(["status", "/image"]);
	expect(await originalStorage(s.f.db).get(s.id, 1)).toMatchObject({ classification: "verified" });
});
test("a legacy v4 job refuses a production URL, even with the same task", async () => {
	await using s = await productionSave();
	const twin = await insert(s.f, true);
	const worker = s.start();
	worker.deliver(twin, handoff(s.id));
	await worker.idle();
	expect(s.calls).toEqual(["/image"]);
	expect(await galleryStorage(s.f.db).read(twin)).toBeFalsy();
});

test.each(["missing", "malformed"])(
	"a %s signing key holds only the marked job at admission",
	async (kind) => {
		await using s = await productionSave();
		const { f } = s;
		const twin = await insert(f, true);
		await f.db.use((db) =>
			db.run(
				kind === "missing"
					? sql`DELETE FROM image_review_key`
					: sql`UPDATE image_review_key SET secret='invalid'`,
			),
		);
		const worker = s.start();
		worker.deliver(twin, { url: "https://cdn.example.net/legacy", fallback: null });
		await worker.idle();
		expect(await worker.retry(s.id)).toBe(false);
		expect(s.calls).toEqual(["/legacy"]);
		expect((await galleryStorage(f.db).read(twin))?.bytes).toEqual(referencePng);
		expect(await s.job()).toMatchObject({
			save_hold: "unsupported",
			save_due: null,
			save_attempt: null,
			save_tries: 0,
		});
		expect(await galleryStagingStore(f.db).charged()).toBeEmpty();
	},
);

test("a signing key query error rolls back admission without holding the job", async () => {
	await using s = await productionSave();
	const { f, id } = s;
	await f.db.use((db) => db.run(sql`ALTER TABLE image_review_key RENAME TO unavailable`));
	await expect(
		saveIntentStore(f.db).claimStaged(id, crypto.randomUUID(), {
			expected: await s.job(),
			bytes: trial.bytes,
			limit: imageStagingLimit,
			clock: () => now,
			canSchedule: () => true,
		}),
	).rejects.toThrow(/image_review_key/);
	expect(await s.job()).toMatchObject({ save_hold: null, save_due: now, save_attempt: null });
	expect(await galleryStagingStore(f.db).charged()).toBeEmpty();
});

test("staging authenticates the signed route before reserving space", async () => {
	await using s = await productionSave();
	await s.change(sql`binding='plain',contract=NULL`);
	let reserved = false;
	const admitted = await saveIntentStore(s.f.db).claimStaged(s.id, crypto.randomUUID(), {
		expected: await s.job(),
		bytes: trial.bytes,
		limit: imageStagingLimit,
		clock: () => now,
		canSchedule: () => true,
		reserveWriter() {
			reserved = true;
			return true;
		},
	});
	expect(admitted).toBe("refused");
	expect(reserved).toBe(false);
	expect(await s.job()).toMatchObject({ save_hold: "unsupported", save_due: null, save_tries: 0 });
});
test.each([0, 1])(
	"Download again checks the clock inside the transaction after a %i ms wait",
	async (delay) => {
		await using s = await productionSave();
		const { f } = s;
		await s.change(sql`save_hold='removed',save_due=NULL,expires_at=${now + 1}`);
		const job = await s.job();
		if (!job) throw Error("Missing claim");
		const wait = Promise.withResolvers<void>();
		const blocked = f.db.use(async () => wait.promise);
		const retry = saveIntentStore(f.db).retry(
			job,
			() => s.state.time,
			async () => false,
		);
		s.state.time += delay;
		wait.resolve();
		await blocked;
		expect(await retry).toBe(delay === 0);
		expect((await s.job())?.save_hold).toBe(delay === 0 ? null : "removed");
	},
);

test.each(["live", "expired", "stripped"])(
	"restart counts a crashed transfer once (%s)",
	async (condition) => {
		await using s = await productionSave();
		const { f, id } = s;
		const claim = await saveIntentStore(f.db).claimStaged(id, crypto.randomUUID(), {
			expected: await s.job(),
			bytes: trial.bytes,
			limit: imageStagingLimit,
			clock: () => now,
			canSchedule: () => true,
		});
		expect(claim).toMatchObject({ id, save_due: now });
		if (condition === "stripped") await s.change(sql`binding='plain',contract=NULL`);
		if (condition === "expired") await s.change(sql`expires_at=${now + 1}`);
		await f.restart();
		await saveIntentStore(f.db).recoverCrashed(now);
		const worker = s.start(null);
		await worker.idle();
		expect(await s.job()).toMatchObject({
			save_tries: 1,
			save_due: now + 30_000,
			save_attempt: null,
		});
		expect(s.calls).toBeEmpty();
		s.state.time += 30_000;
		worker.recheck();
		await worker.idle();
		expect(s.calls).toEqual(condition === "live" ? ["status", "/image"] : []);
		expect(await s.job()).toMatchObject({
			save_due: null,
			save_hold: condition === "stripped" ? "unsupported" : null,
		});
		expect(await galleryStagingStore(f.db).charged()).toBeEmpty();
	},
);

test("an ended Save discards its expired handoff without changing the hold", async () => {
	await using s = await productionSave();
	s.state.response = async () => new Response(null, { status: 503 });
	const worker = s.start();
	await worker.idle();
	expect(await s.job()).toMatchObject({ save_tries: 1 });
	// Refresh ends the intent while its first link is waiting for a retry.
	await s.change(sql`save_hold='unsupported',save_due=NULL`);
	s.state.time += day;
	worker.recheck();
	await worker.idle();
	expect(await s.job()).toMatchObject({ save_hold: "unsupported", save_due: null });
	expect(s.calls).toEqual(["/image"]);
	// A later, separate intent can take a fresh handoff without a status lookup.
	await s.change(sql`save_hold=NULL,save_outcome=NULL,save_due=${s.state.time}`);
	s.state.response = async () => new Response(referencePng);
	worker.deliver(s.id, { ...handoff(s.id, s.state.time), url: "https://cdn.example.net/fresh" });
	await worker.idle();
	expect(s.calls).toEqual(["/image", "/fresh"]);
});

test("production classification keeps the preview limits signed before Gallery defaults changed", async () => {
	await using s = await productionSave();
	const { bytes } = standardProfile;
	try {
		Object.assign(standardProfile, { bytes: referencePng.byteLength - 1 });
		await s.start().idle();
		expect(await originalStorage(s.f.db).get(s.id, 1)).toMatchObject({
			classification: "verified",
		});
	} finally {
		Object.assign(standardProfile, { bytes });
	}
});
