import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { RuntimeInstallation } from "../../../src/lib/server/db/runtime-installation";
import type { Transport } from "../../../src/lib/server/services/gallery/download";
import { imageJobContract } from "../../../src/lib/server/services/queue/contract";
import { type Concurrency, counter, MiB, timed } from "./instrumentation";
import { due, outcome, seriesJob } from "./jobs";
import type { Modules } from "./runtime";

/** The `backoff` scenario's sets: two at the Kling series' most, three that wait in backoff. */
export const backoffSets = { running: 2, members: 10, waiting: 3, waitingMembers: 3 } as const;
/** The Save disk budget D9 states: two 8K series of ten staged at once, plus 1,200 MiB retained. */
export const saveDiskMiB = 6340;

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
 * D9's combined scenario through one production Save worker. Each
 * member serves the one file; a waiting set's last member fails once with a 503, and its backoff
 * outlasts the run. Resolves with the five sets' outcomes and the staged-disk peaks.
 */
export async function backoffSaves(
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
