// Measures one Gallery scenario's peak memory in this fresh Bun process (D5, catalog engine spec
// "Gallery size limits"). Usage: bun scripts/gallery/measure-save.ts <scenario> <profile> <paths…>
// The profile is `standard` or `8k` (G13b): its saves run as a job that takes that profile, a
// Seedream job or Poyo.ai kling-4.0-image. It takes file paths only: each file streams from
// disk through an injected transport into the production download, verification and
// publication, in a temporary data directory. It prints
// one line, `GALLERY-BUDGET ` and its JSON figures, also appended to $GITHUB_STEP_SUMMARY when
// set. The combined Qwen measurement also requires two native pixel pipelines to be in
// flight while both Gallery read buffers are held.
//
// - save <file>: one download, verification and publication.
// - saves <file> <file>: two saves through the Save worker, with its two transfers and one
//   verification slot. Each verification's time is recorded as verify1, verify2… in order.
// - reads <file>: four concurrent Gallery reads of one saved file through the route's two read
//   permits and its streamed response.
// - prepare <file>: one local preparation, in isolation.
// - sets <file>: two ordered sets of three members each, all served from the one file, through
//   the Save worker: each set holds one transfer slot and downloads its members one at a time, so
//   the peak should stay that of two single saves (multi-output image sets spec, S3).
// - backoff <file>: D9's combined scenario (multi-output image sets spec, "Concurrency and
//   bounds"), at full size. Three Kling series of three members each fail their last member once
//   and wait in backoff, keeping verified members within the 1,200 MiB retention cap; then two
//   series of ten 257 MiB 8K members run at once while the waiting set that kept the most
//   finalizes on expiry. Staged disk (every `.part` member file) is sampled throughout against
//   the 6,340 MiB Save disk budget.
// - combined <file> <file> <saved file> <cleanup image>: two reads finish and leave their buffers
//   to the collector, then the two saves run while two more reads hold their buffers and the D7
//   cleanup slot prepares the image during a verification. Nothing forces a collection between.
// - combined-wav <file> <file> <saved file> <WAV>: W1 uses that same preparation slot.
import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { appendFile, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { RuntimeInstallation } from "../../src/lib/server/db/runtime-installation";
import type { Transport } from "../../src/lib/server/services/gallery/download";
import { imageJobContract } from "../../src/lib/server/services/queue/contract";
import { galleryProfile, largeImageKeys } from "../../src/lib/shared/gallery/limits";
import { qwenWebpProfile } from "../../src/lib/shared/image-studio/local-webp";
import type { WavPreparationMeasurement } from "../media-cleanup/wav-preparation";
import { trackDecodeOverlap } from "./decode-overlap";

// The calibration runs before the database, sharp and the Gallery modules load, because their
// start-up peak would otherwise hide it; they load afterwards.
const load = async () => ({
	...(await import("drizzle-orm")),
	sharp: (await import("sharp")).default,
	...(await import("../../src/lib/server/db/provider-store")),
	...(await import("../../src/lib/server/db/runtime-installation")),
	...(await import("../../src/lib/server/db/save-intent")),
	...(await import("../../src/lib/server/services/gallery/auto-save")),
	...(await import("../../src/lib/server/services/gallery/download")),
	...(await import("../../src/lib/server/services/gallery/gallery")),
	...(await import("../../src/lib/server/services/gallery/image-response")),
	...(await import("../../src/lib/server/services/gallery/storage")),
	...(await import("../../src/lib/server/services/gallery/verify-image")),
	...(await import("../../src/lib/server/services/media-cleanup/preparation")),
});
type Modules = Awaited<ReturnType<typeof load>>;

const MiB = 1024 * 1024;
export const calibrationBytes = 64 * MiB;
export const scenarios = [
	"save",
	"saves",
	"reads",
	"combined",
	"combined-wav",
	"prepare",
	"sets",
	"backoff",
] as const;
/** Members per set in the `sets` scenario. */
export const setMembers = 3;
/** The `backoff` scenario's sets: two at the Kling series' most, three that wait in backoff. */
export const backoffSets = { running: 2, members: 10, waiting: 3, waitingMembers: 3 } as const;
/** The Save disk budget D9 states: two 8K series of ten staged at once, plus 1,200 MiB retained. */
export const saveDiskMiB = 6340;
/** The job the `backoff` scenario's series run as: the Kling series, on the 8K profile (S9). */
const seriesJob = {
	provider: "poyo",
	model: "kling-4.0-image",
	operation: "sequential-image-set",
} as const;
export type Scenario = (typeof scenarios)[number];
/** The job each profile's saves run as: the standard profile's Seedream, or Kling's 8K (G13b). */
export const profileJobs = {
	standard: { provider: "poyo", model: "seedream-5.5", operation: null },
	"8k": largeImageKeys[0],
} as const;
export type ProfileName = keyof typeof profileJobs;
type ProfileJob = (typeof profileJobs)[ProfileName] | typeof seriesJob;
const savingProfile = ({ provider, model, operation }: ProfileJob) =>
	galleryProfile(provider, model, operation);

/** Peak resident set size so far, in the runtime's own unit. */
const peak = () => process.resourceUsage().maxRSS;

/**
 * Fill a 64 MiB buffer so every page is resident, and read the unit `maxRSS` reports in from
 * how far the peak moved: kibibytes, as documented, or bytes.
 */
export function calibrateGalleryRss() {
	const before = peak();
	const buffer = new Uint8Array(calibrationBytes);
	for (let offset = 0; offset < buffer.length; offset += 4096) buffer[offset] = 1;
	const after = peak();
	const unit = after - before > calibrationBytes / 2 ? 1 : 1024;
	return { before: before * unit, after: after * unit, unit, touched: buffer.length };
}

/** A transport that serves a file for each request, as a CDN would, read from disk. */
function fileTransport(pathFor: (url: URL) => string): Transport {
	return {
		resolve: async () => "93.184.216.34",
		request: async (url) => {
			const path = pathFor(url);
			const { size } = await stat(path);
			return new Response(Bun.file(path).stream(), {
				headers: { "content-length": String(size) },
			});
		},
	};
}

/** A completed job that is due to save, as the worker finds it after a completing read. */
async function due(
	{ sql }: Modules,
	installation: RuntimeInstallation,
	id: string,
	job: ProfileJob = profileJobs.standard,
	contract: string | null = null,
) {
	await installation.use((db) =>
		db.run(sql`INSERT INTO image_job
			(id,binding,provider,revision,quote,state,model,operation,created_at,poll_deadline,save_due,
				contract)
			VALUES (${id},${id},${job.provider},1,'{}','completed',${job.model},${job.operation},0,120000,0,
				${contract})`),
	);
}

/** A completed job whose save intent is claimed, as the worker would claim it. */
async function claim(
	modules: Modules,
	installation: RuntimeInstallation,
	id: string,
	job: ProfileJob = profileJobs.standard,
) {
	await due(modules, installation, id, job);
	const { saveIntentStore } = modules;
	const token = crypto.randomUUID();
	if (!(await saveIntentStore(installation).claim(id, token, Date.now())))
		throw new Error("The fixture job could not be claimed.");
	return token;
}

const timed = async <T>(stages: Record<string, number>, name: string, work: () => Promise<T>) => {
	const start = performance.now();
	try {
		return await work();
	} finally {
		stages[name] = Math.round(performance.now() - start);
	}
};

/** Download, verify and publish one file. Resolves with the outcome Save would record. */
async function save(
	modules: Modules,
	installation: RuntimeInstallation,
	path: string,
	stages: Record<string, number>,
	job: ProfileJob,
) {
	const id = crypto.randomUUID();
	const { downloadImage, verifyImage, UnsupportedGalleryImage, galleryStorage } = modules;
	const token = await claim(modules, installation, id, job);
	const profile = savingProfile(job);
	const bytes = await timed(stages, "download", () =>
		downloadImage(
			"https://images.example.org/result.png",
			fileTransport(() => path),
			undefined,
			profile,
		),
	);
	let info: Awaited<ReturnType<typeof verifyImage>>;
	try {
		info = await timed(stages, "verify", () => verifyImage(bytes, profile));
	} catch (error) {
		if (error instanceof UnsupportedGalleryImage) return "unsupported";
		throw error;
	}
	return timed(stages, "publish", () =>
		galleryStorage(installation).publish(id, token, bytes, info),
	);
}

/** Where Save left `id`: saved in the Gallery, held, or neither yet. */
async function outcome({ sql }: Modules, installation: RuntimeInstallation, id: string) {
	return installation.use(async (db) => {
		const saved = await db.get<{ state: string }>(
			sql`SELECT state FROM gallery_image WHERE job_id=${id}`,
		);
		if (saved) return saved.state;
		const job = await db.get<{ save_hold: string | null; save_tries: number }>(
			sql`SELECT save_hold, save_tries FROM image_job WHERE id=${id}`,
		);
		return job?.save_hold ?? (job?.save_tries ? "failed" : null);
	});
}

/** Peak counts of the stages that ran together. */
type Concurrency = Record<string, number | boolean>;
const counter = (concurrency: Concurrency, name: string) => {
	let running = 0;
	concurrency[name] = 0;
	return {
		get running() {
			return running;
		},
		/** Count one more running; the returned function, once, counts it finished. */
		enter() {
			concurrency[name] = Math.max(Number(concurrency[name]), ++running);
			let left = false;
			return () => {
				if (left) return;
				left = true;
				running--;
			};
		},
		async around<T>(work: () => Promise<T>) {
			const leave = this.enter();
			try {
				return await work();
			} finally {
				leave();
			}
		},
	};
};

/**
 * Save each file through the production Save worker, which runs two image transfers at once and
 * verifies one at a time, each with the profile its job takes. The hook runs inside the
 * verification slot, optionally for just one fixture. Timings follow verification order.
 */
async function workerSaves(
	modules: Modules,
	installation: RuntimeInstallation,
	paths: readonly string[],
	concurrency: Concurrency,
	stages: Record<string, number>,
	job: ProfileJob,
	verifying?: {
		path?: string;
		synchronize?: boolean;
		start: (isActive: () => boolean, order: number) => void;
	},
	members = 0,
) {
	const ids = paths.map(() => crypto.randomUUID());
	// A set's members are `/<id>/<position>`, and each serves its set's file.
	const files = new Map<string, string>(ids.map((id, i) => [id, paths[i] ?? ""]));
	const setOf = (url: string | URL) => new URL(url).pathname.split("/")[1] ?? "";
	const contract = members
		? imageJobContract(
				{ ...job, route: "POST /api/generate/submit", operation: job.operation ?? "" },
				null,
				undefined,
				undefined,
				members,
			)
		: null;
	for (const id of ids) await due(modules, installation, id, job, contract);
	const transfers = counter(concurrency, "transfers");
	// The most members of one set in transfer at once: one, when they download serially.
	const perSet = members
		? new Map<string, ReturnType<typeof counter>>(
				ids.map((id) => [id, counter(concurrency, "memberTransfers")]),
			)
		: undefined;
	const verifications = counter(concurrency, "verifications");
	// Follow the selected transfer's buffer into verification without retaining it for sampling.
	const target = verifying?.path === undefined ? undefined : new WeakSet<Buffer>();
	// In the S2 fixture both transfer buffers must be resident before the Adam7 decode.
	// Publishing the other image first would hold a database write during HTTP authentication.
	const pair = verifying?.synchronize
		? { downloaded: Promise.withResolvers<void>(), verifying: Promise.withResolvers<void>() }
		: undefined;
	const deadlineSignal = pair && AbortSignal.timeout(15_000);
	const releasePair = () => {
		pair?.downloaded.resolve();
		pair?.verifying.resolve();
	};
	deadlineSignal?.addEventListener("abort", releasePair, { once: true });
	let verified = 0;
	const autoSave = modules.createAutoSave(installation, {
		readForSave: async () => {
			throw new Error("The harness delivers every link.");
		},
		readability: modules.providerStore(installation).jobReadability,
		transport: fileTransport((url) => files.get(setOf(url)) ?? ""),
		transferImage: (...args) => {
			const transfer = () => transfers.around(() => modules.downloadImage(...args));
			const downloaded = perSet?.get(setOf(args[0]))?.around(transfer) ?? transfer();
			if (!target) return downloaded;
			const selected = files.get(setOf(args[0])) === verifying?.path;
			return downloaded.then(async (bytes) => {
				if (selected) target.add(bytes);
				if (pair) {
					if (selected) await pair.downloaded.promise;
					else {
						pair.downloaded.resolve();
						await pair.verifying.promise;
					}
					deadlineSignal?.throwIfAborted();
				}
				return bytes;
			});
		},
		verify: (...args) =>
			verifications.around(() => {
				const number = ++verified;
				pair?.verifying.resolve();
				if (!target || target.has(args[0]))
					verifying?.start(() => verifications.running === 1 && verified === number, number);
				return timed(stages, `verify${number}`, () => modules.verifyImage(...args));
			}),
	});
	for (const id of ids)
		autoSave.deliver(
			id,
			members
				? {
						set: Array.from({ length: members }, (_, position) => ({
							url: `https://images.example.org/${id}/${position + 1}`,
						})),
					}
				: { url: `https://images.example.org/${id}`, fallback: null },
		);
	autoSave.start();
	// Under budget.qualification.test.ts's 60 s a test, so a slow run fails with this message (G13b).
	const deadline = performance.now() + 55_000;
	let outcomes: (string | null)[] = [];
	try {
		for (;;) {
			await Bun.sleep(10);
			await autoSave.idle();
			outcomes = await Promise.all(ids.map((id) => outcome(modules, installation, id)));
			if (outcomes.every(Boolean)) return outcomes;
			if (performance.now() > deadline) throw new Error("The saves did not finish in time.");
		}
	} finally {
		await autoSave.close();
		deadlineSignal?.removeEventListener("abort", releasePair);
	}
}

/** Staged member bytes in `directory` by job hash: every `.part` file a set's try or retention holds. */
function stagedBytes(directory: string) {
	const byJob = new Map<string, number>();
	for (const name of readdirSync(directory)) {
		const match = /^gallery-set-([a-f0-9]{64})-.*\.part$/.exec(name);
		if (!match) continue;
		try {
			const { size } = statSync(join(directory, name));
			byJob.set(match[1], (byJob.get(match[1]) ?? 0) + size);
		} catch {
			// Renamed or unlinked between the listing and the stat.
		}
	}
	return byJob;
}

/**
 * D9's combined scenario through one production Save worker (the `backoff` scenario above). Each
 * member serves the one file; a waiting set's last member fails once with a 503, and its backoff
 * outlasts the run. Resolves with the five sets' outcomes and the staged-disk peaks.
 */
async function backoffSaves(
	modules: Modules,
	installation: RuntimeInstallation,
	directory: string,
	path: string,
	concurrency: Concurrency,
	stages: Record<string, number>,
) {
	const { sql } = modules;
	const contract = (members: number) =>
		imageJobContract(
			{ ...seriesJob, route: "POST /api/generate/submit" },
			null,
			undefined,
			undefined,
			members,
		);
	const waiting: string[] = Array.from({ length: backoffSets.waiting }, () => crypto.randomUUID());
	const running: string[] = Array.from({ length: backoffSets.running }, () => crypto.randomUUID());
	const members = new Map<string, number>([
		...waiting.map((id) => [id, backoffSets.waitingMembers] as const),
		...running.map((id) => [id, backoffSets.members] as const),
	]);
	const hash = new Map(
		[...members.keys()].map((id) => [createHash("sha256").update(id).digest("hex"), id]),
	);
	for (const id of waiting) await due(modules, installation, id, seriesJob, contract(3));
	const setOf = (url: string | URL) => new URL(url).pathname.split("/")[1] ?? "";
	const positionOf = (url: string | URL) => Number(new URL(url).pathname.split("/")[2]);
	// Each waiting set's last member fails once; the next try never comes within the run.
	const failed = new Set<string>();
	const requests = new Map<string, number>();
	const transfers = counter(concurrency, "transfers");
	const perSet = new Map(
		[...members.keys()].map((id) => [id, counter(concurrency, "memberTransfers")]),
	);
	const verifications = counter(concurrency, "verifications");
	let verified = 0;
	const transport: Transport = {
		resolve: async () => "93.184.216.34",
		request: async (url) => {
			const id = setOf(url);
			requests.set(id, (requests.get(id) ?? 0) + 1);
			if (
				waiting.includes(id) &&
				positionOf(url) === backoffSets.waitingMembers &&
				!failed.has(id)
			) {
				failed.add(id);
				return new Response(null, { status: 503 });
			}
			const { size } = await stat(path);
			return new Response(Bun.file(path).stream(), {
				headers: { "content-length": String(size) },
			});
		},
	};
	// Staged disk, sampled on a timer and at each member's transfer and verification. In phase 1
	// the waiting sets are still running; from phase 2 their staged files are retained.
	let phase: 1 | 2 = 1;
	const disk = {
		peakStagedMiB: 0,
		peakRetainedMiB: 0,
		peakRunningMiB: 0,
		atPeak: { runningMiB: 0, retainedMiB: 0 },
		firstPhasePeakMiB: 0,
		samples: 0,
	};
	// Once both series hold all but one member each, the expiring set's links lapse.
	const nearlyFull = (2 * backoffSets.members - 2) * 257 * MiB;
	let lapse: (() => void) | undefined;
	const sample = () => {
		let staged = 0;
		let retained = 0;
		let runningBytes = 0;
		for (const [job, bytes] of stagedBytes(directory)) {
			staged += bytes;
			const id = hash.get(job);
			if (id && waiting.includes(id)) retained += bytes;
			if (id && running.includes(id)) runningBytes += bytes;
		}
		disk.samples++;
		if (staged / MiB > disk.peakStagedMiB) {
			disk.peakStagedMiB = staged / MiB;
			disk.atPeak = {
				runningMiB: runningBytes / MiB,
				retainedMiB: phase === 2 ? retained / MiB : 0,
			};
		}
		if (phase === 1) disk.firstPhasePeakMiB = Math.max(disk.firstPhasePeakMiB, staged / MiB);
		else {
			disk.peakRetainedMiB = Math.max(disk.peakRetainedMiB, retained / MiB);
			disk.peakRunningMiB = Math.max(disk.peakRunningMiB, runningBytes / MiB);
			if (runningBytes >= nearlyFull) lapse?.();
		}
	};
	const sampler = setInterval(sample, 5);
	// Each series' last member waits until the expiring set has published, so its finalization
	// overlaps both series mid-attempt with nine members staged each.
	const finalized = Promise.withResolvers<void>();
	const autoSave = modules.createAutoSave(installation, {
		readForSave: async () => {
			throw new Error("The harness delivers every link.");
		},
		readability: modules.providerStore(installation).jobReadability,
		transport,
		// Backoff outlasts the run, so the waiting sets keep their members until it ends.
		backoff: [600_000, 600_000],
		transferImage: (...args) => {
			const transfer = async () => {
				sample();
				try {
					return await transfers.around(() => modules.downloadImage(...args));
				} finally {
					sample();
				}
			};
			const set = setOf(args[0]);
			// Shutdown releases the gate as it does a transfer, so a missed deadline cannot hang close.
			const released = (signal?: AbortSignal) =>
				new Promise<void>((resolve, reject) => {
					if (signal?.aborted) return reject(signal.reason);
					signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
					finalized.promise.then(resolve);
				});
			const gated =
				running.includes(set) && positionOf(args[0]) === backoffSets.members
					? released(args[2]).then(transfer)
					: transfer();
			return perSet.get(set)?.around(() => gated) ?? gated;
		},
		verify: (...args) =>
			verifications.around(() => {
				sample();
				return timed(stages, `verify${++verified}`, () => modules.verifyImage(...args));
			}),
	});
	const deliver = (id: string) =>
		autoSave.deliver(id, {
			set: Array.from({ length: members.get(id) ?? 0 }, (_, position) => ({
				url: `https://images.example.org/${id}/${position + 1}`,
			})),
		});
	const deadline = performance.now() + 110_000;
	const job = (id: string) =>
		installation.use((db) =>
			db.get<{ save_tries: number; save_due: number | null; save_hold: string | null }>(
				sql`SELECT save_tries, save_due, save_hold FROM image_job WHERE id=${id}`,
			),
		);
	// Phase 2 polls without waiting for the worker to go idle: the gated series hold it busy.
	const wait = async (done: () => Promise<boolean>, idle = true) => {
		for (;;) {
			await Bun.sleep(10);
			if (idle) await autoSave.idle();
			if (await done()) return;
			if (performance.now() > deadline) throw new Error("The backoff scenario did not finish.");
		}
	};
	try {
		autoSave.start();
		// Phase 1: three sets fail once and wait, keeping what retention admits.
		await timed(stages, "waiting", async () => {
			for (const id of waiting) deliver(id);
			await wait(async () =>
				(await Promise.all(waiting.map(job))).every(
					(row) => row?.save_tries === 1 && (row.save_due ?? 0) > Date.now(),
				),
			);
		});
		sample();
		const kept = stagedBytes(directory);
		const keptBy = (id: string) => kept.get(createHash("sha256").update(id).digest("hex")) ?? 0;
		const retainedMiB = Object.fromEntries(
			waiting.map((id, index) => [`w${index + 1}`, keptBy(id) / MiB]),
		);
		// The set that kept the most finalizes on expiry while the two series run.
		const expiring = waiting.reduce((best, id) => (keptBy(id) > keptBy(best) ? id : best));
		const expiringRequests = requests.get(expiring) ?? 0;
		// Phase 2: two series of ten run at once, and the expiring set's links lapse meanwhile.
		for (const id of running) await due(modules, installation, id, seriesJob, contract(10));
		let lapsed: Promise<void> | undefined;
		let lapsedAtMiB = 0;
		lapse = () => {
			lapse = undefined;
			lapsedAtMiB = Math.ceil(
				[...stagedBytes(directory).values()].reduce((sum, bytes) => sum + bytes, 0) / MiB,
			);
			lapsed = installation
				.use((db) =>
					db.run(sql`UPDATE image_job SET expires_at=${Date.now()} WHERE id=${expiring}`),
				)
				.then(() => autoSave.start());
		};
		phase = 2;
		// Both series' staged bytes when the expiring set had published, still mid-attempt.
		let runningAtExpiryMiB = 0;
		await timed(stages, "running", async () => {
			for (const id of running) deliver(id);
			await wait(async () => {
				await lapsed;
				if (lapsed && !runningAtExpiryMiB) {
					if ((await outcome(modules, installation, expiring)) !== "saved") return false;
					let bytes = 0;
					for (const [job, size] of stagedBytes(directory))
						if (running.includes(hash.get(job) ?? "")) bytes += size;
					runningAtExpiryMiB = Math.ceil(bytes / MiB);
					finalized.resolve();
				}
				const states = await Promise.all(running.map((id) => outcome(modules, installation, id)));
				return states.every((state) => state === "saved");
			}, false);
			await autoSave.idle();
		});
		sample();
		// The two series, the set that finalized on expiry, then the two still waiting.
		const order = [...running, expiring, ...waiting.filter((id) => id !== expiring)];
		const outcomes = await Promise.all(
			order.map(async (id) => {
				const state = await outcome(modules, installation, id);
				if (state === "saved") return state;
				const row = await job(id);
				return row?.save_hold ?? ((row?.save_due ?? 0) > Date.now() ? "waiting" : state);
			}),
		);
		return {
			outcomes,
			disk: {
				...disk,
				peakStagedMiB: Math.ceil(disk.peakStagedMiB),
				peakRetainedMiB: Math.ceil(disk.peakRetainedMiB),
				peakRunningMiB: Math.ceil(disk.peakRunningMiB),
				budgetMiB: saveDiskMiB,
				retainedMiB,
				atPeak: {
					runningMiB: Math.ceil(disk.atPeak.runningMiB),
					retainedMiB: Math.ceil(disk.atPeak.retainedMiB),
				},
				firstPhasePeakMiB: Math.ceil(disk.firstPhasePeakMiB),
				runningAtExpiryMiB,
				// What the expiring set published: its retained members, the rest unavailable.
				expiredSaved: await installation.use(
					async (db) =>
						(
							await db.get<{ saved: number }>(
								sql`SELECT COUNT(*) AS saved FROM gallery_member WHERE job_id=${expiring} AND state='saved'`,
							)
						)?.saved ?? 0,
				),
				lapsedAtMiB,
				// The expiring set published with no further request.
				expiryRequests: (requests.get(expiring) ?? 0) - expiringRequests,
			},
		};
	} finally {
		clearInterval(sampler);
		await autoSave.close();
	}
}

/** Publish `path` as a saved image without decoding it, so seeding costs only its bytes. */
async function seedSaved(modules: Modules, installation: RuntimeInstallation, path: string) {
	const id = crypto.randomUUID();
	const token = await claim(modules, installation, id);
	const { format, width = 0, height = 0 } = await modules.sharp(path).metadata();
	const mimes = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" } as const;
	const mime = mimes[format as keyof typeof mimes];
	if (!mime) throw new Error("The read fixture is not a Gallery image.");
	const seed = await Bun.file(path).arrayBuffer();
	const bytes = Buffer.from(seed);
	const digest = createHash("sha256").update(bytes).digest("hex");
	if (
		(await modules.galleryStorage(installation).publish(id, token, bytes, {
			mime,
			width,
			height,
		})) !== "saved"
	)
		throw new Error("The read fixture was not saved.");
	// Publication owns the file now. Release the setup copy before the four
	// measured reads, whose buffers follow the normal response lifetime.
	seed.transfer(0);
	return { id, digest };
}

/** Open one saved image under a read permit, as the route's GET does. */
async function openRead(
	modules: Modules,
	gallery: ReturnType<Modules["createGallery"]>,
	id: string,
	reads: ReturnType<typeof counter>,
) {
	const image = await gallery.openImage(id, new AbortController().signal);
	if (!image) throw new Error("The saved image is unavailable.");
	// The buffer counts as held from its read until its response releases the permit.
	const leave = reads.enter();
	const release = image.release;
	image.release = () => {
		leave();
		release();
	};
	const url = new URL(`http://127.0.0.1/gallery/${id}/media`);
	return modules.imageResponse(image, url, "siluet-image.png");
}

/** Read a response body as a client would, keeping only its digest. */
async function drain(response: Response) {
	const hash = createHash("sha256");
	if (response.body) for await (const chunk of response.body) hash.update(chunk);
	return hash.digest("hex");
}

/** Prepare `path` through the D7 cleanup slot, as a staged reference upload would. */
async function prepare(modules: Modules, installation: RuntimeInstallation, path: string) {
	const prepareMedia = modules.createMediaPreparation(installation);
	const bytes = new Uint8Array(await Bun.file(path).arrayBuffer());
	return prepareMedia(bytes, new AbortController().signal, async () => "prepared");
}

type StagedInput = { enabled: boolean; gif?: true };

/** Set up the stage before timing preparation or opening the Gallery reads. */
async function createStagedPreparation(
	modules: Modules,
	installation: RuntimeInstallation,
	{ enabled, gif }: StagedInput,
) {
	const [{ createScratchPool }, { createStages }] = await Promise.all([
		import("../../src/lib/server/services/media-staging/scratch"),
		import("../../src/lib/server/services/media-staging/stages"),
	]);
	const scratch = createScratchPool(installation);
	await scratch.reclaim();
	const stages = createStages(await scratch.scope("image"));
	const scope = { owner: "fixture", session: "fixture", draft: crypto.randomUUID() };
	const prepareMedia = modules.createMediaPreparation(installation, {
		readCleaning: async () => ({ enabled, revision: 0 }),
	});
	return {
		async prepare(path: string) {
			const stage = await prepareMedia(
				Bun.file(path).stream(),
				new AbortController().signal,
				(media, stop) => stages.put(scope, media, stop),
				undefined,
				gif ? undefined : qwenWebpProfile,
			);
			if (
				stage.mime !== (gif ? "image/gif" : "image/webp") ||
				stage.transform !== (enabled ? "none" : "original") ||
				scratch.used !== stage.size
			)
				throw new Error("Preparation produced an unexpected stage.");
			if (gif) {
				await stages.discardDraft(scope);
				if (scratch.used !== 0) throw new Error("GIF stage retained a scratch reservation.");
			}
			return "prepared";
		},
		async close() {
			await stages.close();
			if (scratch.used !== 0) throw new Error("Preparation left a scratch reservation.");
		},
	};
}

type StagedPreparation = Awaited<ReturnType<typeof createStagedPreparation>>;

type Run = {
	outcomes: (string | null)[];
	concurrency?: Concurrency;
	decodeOverlap?: ReturnType<ReturnType<typeof trackDecodeOverlap>["evidence"]>;
	disk?: Awaited<ReturnType<typeof backoffSaves>>["disk"];
	wav?: WavPreparationMeasurement;
};

async function run(
	scenario: Scenario,
	job: ProfileJob,
	modules: Modules,
	installation: RuntimeInstallation,
	paths: readonly string[],
	stages: Record<string, number>,
	setup: () => Promise<void>,
	directory: string,
	staged?: StagedPreparation,
): Promise<Run> {
	const concurrency: Concurrency = {};
	if (scenario === "backoff") {
		const [path] = paths;
		if (!path || paths.length !== 1) throw new Error("The backoff scenario takes one file.");
		await setup();
		const { outcomes, disk } = await backoffSaves(
			modules,
			installation,
			directory,
			path,
			concurrency,
			stages,
		);
		return { outcomes, concurrency, disk };
	}
	if (scenario === "prepare") {
		const [path] = paths;
		if (!path || paths.length !== 1) throw new Error("Preparation takes one file.");
		await setup();
		return {
			outcomes: [
				await timed(stages, "cleanup", () =>
					staged ? staged.prepare(path) : prepare(modules, installation, path),
				),
			],
		};
	}
	if (scenario === "save") {
		const [path] = paths;
		if (!path || paths.length !== 1) throw new Error("The save scenario takes one file.");
		await setup();
		return { outcomes: [await save(modules, installation, path, stages, job)] };
	}
	if (scenario === "sets") {
		const [path] = paths;
		if (!path || paths.length !== 1) throw new Error("The sets scenario takes one file.");
		await setup();
		const outcomes = await timed(stages, "sets", () =>
			workerSaves(
				modules,
				installation,
				[path, path],
				concurrency,
				stages,
				job,
				undefined,
				setMembers,
			),
		);
		return { outcomes, concurrency };
	}
	if (scenario === "saves") {
		if (paths.length !== 2) throw new Error("The saves scenario takes two files.");
		await setup();
		const outcomes = await timed(stages, "saves", () =>
			workerSaves(modules, installation, paths, concurrency, stages, job),
		);
		return { outcomes, concurrency };
	}
	const gallery = modules.createGallery(installation);
	if (scenario === "reads") {
		const [path] = paths;
		if (!path || paths.length !== 1) throw new Error("The reads scenario takes one file.");
		const saved = await seedSaved(modules, installation, path);
		await setup();
		const reads = counter(concurrency, "reads");
		const outcomes = await timed(stages, "reads", async () => {
			// All four ask at once; the permits admit them in arrival order, two at a time. Each pair
			// is drained only once both its buffers are read, so the route holds two at its peak.
			const opened = Array.from({ length: 4 }, () => openRead(modules, gallery, saved.id, reads));
			const digests: string[] = [];
			for (let pair = 0; pair < opened.length; pair += 2)
				digests.push(
					...(await Promise.all((await Promise.all(opened.slice(pair, pair + 2))).map(drain))),
				);
			return digests.map((digest) => (digest === saved.digest ? "read" : "mismatch"));
		});
		return { outcomes, concurrency };
	}
	const [first, second, readPath, cleanupPath] = paths;
	if (!first || !second || !readPath || !cleanupPath || paths.length !== 4)
		throw new Error("The combined scenario takes two saves, a saved file and a file to prepare.");
	const wavPreparation =
		scenario === "combined-wav" ? await import("../media-cleanup/wav-preparation") : undefined;
	let wav: WavPreparationMeasurement | undefined;
	let wavDuringVerify: boolean | undefined;
	const result = await combinedGallery(
		modules,
		installation,
		gallery,
		[first, second, readPath],
		job,
		stages,
		setup,
		async (isOverlapping) => {
			if (!wavPreparation)
				return staged ? staged.prepare(cleanupPath) : prepare(modules, installation, cleanupPath);
			using slot = modules.acquirePreparation(installation);
			wav = await slot.track(wavPreparation.measureWavPreparation(cleanupPath, 32_000_000, true));
			wavDuringVerify = isOverlapping();
			return wav.outcome;
		},
		{ checkDecodeOverlap: !!staged },
	);
	if (wavDuringVerify !== undefined) result.concurrency.wavDuringVerify = wavDuringVerify;
	return { ...result, wav };
}

/** Run D5 in the listening fixture process, against its open installation and Gallery. */
export async function measureGalleryContention(
	installation: RuntimeInstallation,
	gallery: ReturnType<Modules["createGallery"]>,
	[png, adam7, saved]: [png: string, adam7: string, saved: string],
	prepareCleanup: () => Promise<string>,
	{ synchronize = false } = {},
) {
	let preparationVerification = 0;
	let preparedDuringVerify = false;
	const result = await combinedGallery(
		await load(),
		installation,
		gallery,
		[png, adam7, saved],
		profileJobs["8k"],
		{},
		async () => {
			Bun.gc(true);
		},
		async (isOverlapping, verification) => {
			preparationVerification = verification;
			const outcome = await prepareCleanup();
			preparedDuringVerify = isOverlapping();
			return outcome;
		},
		// The upload and commit need the longer Adam7 verification even if PNG verifies first.
		{ prepareDuring: { path: adam7, synchronize } },
	);
	const concurrency: Concurrency = {
		...result.concurrency,
		preparationVerification,
		preparedDuringVerify,
	};
	return { ...result, concurrency };
}

async function combinedGallery(
	modules: Modules,
	installation: RuntimeInstallation,
	gallery: ReturnType<Modules["createGallery"]>,
	paths: [string, string, string],
	job: ProfileJob,
	stages: Record<string, number>,
	setup: () => Promise<void>,
	prepareCleanup: (isOverlapping: () => boolean, verification: number) => Promise<string>,
	{
		checkDecodeOverlap = false,
		prepareDuring,
	}: { checkDecodeOverlap?: boolean; prepareDuring?: { path: string; synchronize: boolean } } = {},
) {
	const readPath = paths[2];
	const concurrency: Concurrency = {};
	const saved = await seedSaved(modules, installation, readPath);
	await setup();
	const reads = counter(concurrency, "reads");
	// The permits bound reads in flight, not the buffers they leave: as with the four-read
	// pattern, one pair finishes first and its buffers stay resident until a collection.
	const finished = await Promise.all(
		(await Promise.all([0, 1].map(() => openRead(modules, gallery, saved.id, reads)))).map(drain),
	);
	// The next pair holds its buffers until the saves and the cleanup finish.
	const held = await Promise.all([0, 1].map(() => openRead(modules, gallery, saved.id, reads)));
	using trace = checkDecodeOverlap
		? trackDecodeOverlap(modules.sharp, () => reads.running)
		: undefined;
	const saveModules = trace
		? {
				...modules,
				verifyImage: (...args: Parameters<Modules["verifyImage"]>) =>
					trace.during("gallery", () => modules.verifyImage(...args)),
			}
		: modules;
	let cleaning: Promise<string> | undefined;
	concurrency.overlapped = false;
	try {
		const outcomes = await timed(stages, "combined", async () => {
			const saveOutcomes = await workerSaves(
				saveModules,
				installation,
				paths.slice(0, 2),
				concurrency,
				stages,
				job,
				{
					...prepareDuring,
					start: (isVerifying, verification) => {
						if (cleaning) return;
						const isOverlapping = () => isVerifying() && reads.running === 2;
						if (!trace) concurrency.overlapped = isOverlapping();
						const work = () => prepareCleanup(isOverlapping, verification);
						cleaning = timed(stages, "cleanup", () =>
							trace ? trace.during("preparation", work) : work(),
						);
						void cleaning.catch(() => {}); // The saves settle before preparation is checked.
					},
				},
			);
			if (!cleaning) throw new Error("No Save verification started the preparation.");
			const prepared = await cleaning;
			const digests = [...finished, ...(await Promise.all(held.map(drain)))];
			return [
				...saveOutcomes,
				...digests.map((digest) => (digest === saved.digest ? "read" : "mismatch")),
				prepared,
			];
		});
		const decodeOverlap = trace?.evidence();
		if (decodeOverlap) {
			concurrency.overlapped = decodeOverlap.sample !== null;
			if (!concurrency.overlapped)
				throw new Error(
					`No paired native pixel pipelines were observed in flight while both Gallery read buffers were held. ${JSON.stringify(decodeOverlap)}`,
				);
		}
		return { outcomes, concurrency, decodeOverlap, stagesMs: stages };
	} finally {
		await Promise.allSettled(held.map((response) => response.body?.cancel()));
		await cleaning?.catch(() => {});
	}
}

export async function measure(
	scenario: Scenario,
	profile: ProfileName,
	paths: readonly string[],
	input?: StagedInput,
) {
	const calibration = calibrateGalleryRss();
	// Release the calibration buffer before the scenario, so it reuses those pages.
	Bun.gc(true);
	const modules = await load();
	const directory = await mkdtemp(join(tmpdir(), "siluet-measure-"));
	const installation = await modules.openRuntimeInstallation(directory);
	let staged: StagedPreparation | undefined;
	try {
		if (input) staged = await createStagedPreparation(modules, installation, input);
		await modules.providerStore(installation).save("poyo", "fixture-key", Date.now(), true, 0);
		const stages: Record<string, number> = {};
		let before = 0;
		let start = 0;
		// Seeding a saved file happens before `before`; the peak still includes it, as it is
		// below a scenario's own.
		const setup = async () => {
			Bun.gc(true);
			before = peak() * calibration.unit;
			start = performance.now();
		};
		const { outcomes, concurrency, decodeOverlap, disk, wav } = await run(
			scenario,
			profileJobs[profile],
			modules,
			installation,
			paths,
			stages,
			setup,
			directory,
			staged,
		);
		stages.total = Math.round(performance.now() - start);
		const after = peak() * calibration.unit;
		return {
			scenario,
			profile,
			// Each file by name, so a job summary says which fixture a figure measured.
			files: paths.map((path) => basename(path)),
			outcomes,
			...(concurrency && { concurrency }),
			...(decodeOverlap && { decodeOverlap }),
			...(disk && { disk }),
			...(wav && { wav }),
			runner: { platform: process.platform, arch: process.arch, bun: Bun.version },
			calibration,
			maxRSS: { before, after },
			peakMiB: Math.ceil(after / MiB),
			stagesMs: stages,
		};
	} finally {
		try {
			await staged?.close();
		} finally {
			await installation.close();
			await rm(directory, { recursive: true, force: true });
		}
	}
}

if (import.meta.main) {
	const [scenario, profile, ...paths] = Bun.argv.slice(2);
	const mode = paths.at(-1);
	const input: StagedInput | undefined =
		mode === "--qwen-cleaned" || mode === "--qwen-original"
			? { enabled: paths.pop() === "--qwen-cleaned" }
			: paths[0] === "--gif-cleaned" || paths[0] === "--gif-original"
				? { enabled: paths.shift() === "--gif-cleaned", gif: true }
				: undefined;
	if (!scenarios.includes(scenario as Scenario))
		throw new Error(`Unknown scenario: ${scenario ?? "none"}.`);
	if (!profile || !Object.hasOwn(profileJobs, profile))
		throw new Error(`Unknown profile: ${profile ?? "none"}.`);
	const line = `GALLERY-BUDGET ${JSON.stringify(await measure(scenario as Scenario, profile as ProfileName, paths, input))}`;
	console.log(line);
	if (process.env.GITHUB_STEP_SUMMARY)
		await appendFile(process.env.GITHUB_STEP_SUMMARY, `\n\`\`\`\n${line}\n\`\`\`\n`);
}
