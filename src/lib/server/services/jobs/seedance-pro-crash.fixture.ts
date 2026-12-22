// Runs one build of the Save worker in its own process, so a test can kill it for real and
// restart the same files under another build stamp. Started by seedance-pro-recovery tests.
import { existsSync, readFileSync, realpathSync, writeSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { plugin } from "bun";
import { type SQL, sql } from "drizzle-orm";
import { task } from "../../../../../tests/fixtures/poyo-video";
import type { ImageJob } from "../../db/image-job-store";
import type { StudioDatabase } from "../../db/installation";
import type { RuntimeInstallation } from "../../db/runtime-installation";
import type { OriginalDelivery } from "./tracking";

/** Which file operation or transaction a crash follows. */
const points = {
	"reservation uncommitted": [
		"uncommitted",
		sql`SELECT 1 FROM gallery_staging s JOIN image_job j ON j.id=s.job_id
		WHERE j.save_attempt=s.attempt AND s.bytes>0`,
	],
	"reservation committed": [
		"committed",
		sql`SELECT 1 FROM gallery_staging s JOIN image_job j ON j.id=s.job_id
		WHERE j.save_attempt=s.attempt AND s.bytes>0`,
	],
	"status read reserved": [
		"committed",
		sql`SELECT 1 FROM image_job WHERE save_attempt IS NOT NULL AND read_token IS NOT NULL`,
	],
	"part of the body written": ["body"],
	"whole body written": ["before", "link", /^original-/],
	"original linked": ["after", "link", /^original-/],
	"capture uncommitted": [
		"uncommitted",
		sql`SELECT 1 FROM gallery_original WHERE classification='pending'`,
	],
	"capture committed": [
		"committed",
		sql`SELECT 1 FROM gallery_original WHERE classification='pending'`,
	],
	"preview linked": ["after", "link", /^gallery-/],
	"publication uncommitted": ["uncommitted", sql`SELECT 1 FROM gallery_image WHERE state='saved'`],
	"publication committed": ["committed", sql`SELECT 1 FROM gallery_image WHERE state='saved'`],
	"refusal uncommitted": [
		"uncommitted",
		sql`SELECT 1 FROM gallery_original WHERE classification='unsupported'`,
	],
	"refusal committed": [
		"committed",
		sql`SELECT 1 FROM gallery_original WHERE classification='unsupported'`,
	],
	"replacement uncommitted": ["uncommitted", sql`SELECT 1 FROM gallery_original WHERE candidate=1`],
	"replacement committed": ["committed", sql`SELECT 1 FROM gallery_original WHERE candidate=1`],
	"promotion uncommitted": ["uncommitted", sql`SELECT 1 FROM gallery_original_removal`],
	"promotion committed": ["committed", sql`SELECT 1 FROM gallery_original_removal`],
	"replaced file deleted": ["after", "rm", /^original-/],
	"removal uncommitted": ["uncommitted", sql`SELECT 1 FROM image_job WHERE save_hold='removed'`],
	"removal committed": ["committed", sql`SELECT 1 FROM image_job WHERE save_hold='removed'`],
	"removed original deleted": ["after", "rm", /^original-/],
	"removed preview deleted": ["after", "rm", /^gallery-/],
	"removal finish uncommitted": [
		"uncommitted",
		sql`SELECT 1 FROM image_job j WHERE save_hold='removed'
		AND NOT EXISTS (SELECT 1 FROM gallery_image) AND NOT EXISTS (SELECT 1 FROM gallery_original_removal)`,
	],
} as const satisfies Record<
	string,
	["body"] | ["committed" | "uncommitted", SQL] | ["before" | "after", "link" | "rm", RegExp]
>;
export type CrashPoint = keyof typeof points;
export const crashPoints = Object.keys(points) as CrashPoint[];

/** The parent test writes this file, so a mistaken start never opens a real data directory. */
export const marker = "seedance-pro-crash-fixture";

export type Command = {
	directory: string;
	/** The build that runs. Null is an ordinary build. */
	stamp: string | null;
	now: number;
	/** Files served in order. The last one repeats. */
	media: string[];
	link?: OriginalDelivery;
	crash?: CrashPoint;
	/** Remove the saved files once the worker has finished. */
	remove?: boolean;
	/** File operations that fail with this code, by the start of the name they touch. */
	fail?: { operation: "rm" | "link"; name: string; code: string }[];
	retry?: "download" | "preview";
};
export type Report = {
	/** Straight after startup recovery, before the worker starts. */
	recovered: Snapshot;
	/** When the worker first has nothing left to do. */
	settled: Snapshot;
	/** After the longest backoff. */
	finished: Snapshot;
	retried?: boolean;
	requests: string[];
};
export type Snapshot = {
	job: Pick<ImageJob, "save_due" | "save_hold" | "save_tries" | "save_outcome"> & {
		claimed: boolean;
	};
	charges: { attempt: number; bytes: number }[];
	originals: { classification: string; candidate: number; available: number; size: number }[];
	removals: number;
	gallery: string[];
	/** What is left on disk, whether or not a row owns it. */
	files: { kind: string; bytes: string }[];
};

export const digest = (bytes: Uint8Array) =>
	new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

async function run({
	directory,
	stamp,
	now,
	media,
	link,
	crash,
	remove,
	fail = [],
	retry,
}: Command) {
	if (realpathSync(directory) !== realpathSync(tmpdir()) || !existsSync(join(directory, marker)))
		throw Error("Not a crash fixture directory.");
	plugin({
		name: "build-stamp",
		setup(build) {
			build.onLoad({ filter: /contracts\/shared-video-binding\.ts$/ }, ({ path }) => {
				const declared = /^export const activeSeedanceStamp: string \| null = .*;$/m;
				const source = readFileSync(path, "utf8");
				if (!declared.test(source)) throw Error("Missing the build stamp.");
				const line = `export const activeSeedanceStamp: string | null = ${JSON.stringify(stamp)};`;
				return { contents: source.replace(declared, line), loader: "ts" };
			});
		},
	});
	const say = (type: string, value: unknown) =>
		writeSync(1, `${JSON.stringify({ type, value })}\n`);
	const point = crash && points[crash];
	let armed = !remove;
	function die(): never {
		say("crash", crash);
		process.kill(process.pid, "SIGKILL");
		throw Error("Still running after SIGKILL.");
	}

	// Patch the builtin module before any application module binds it.
	const fs = createRequire(import.meta.url)("node:fs/promises");
	for (const operation of ["link", "rm"] as const) {
		const original = fs[operation];
		fs[operation] = async (...args: unknown[]) => {
			const target = basename(String(operation === "link" ? args[1] : args[0]));
			const hit = armed && point && point[1] === operation && point[2]?.test(target);
			if (hit && point[0] === "before") die();
			for (const fault of fail)
				if (fault.operation === operation && target.startsWith(fault.name))
					throw Object.assign(Error("Injected failure"), { code: fault.code });
			const result = await original(...args);
			if (hit && point[0] === "after") die();
			return result;
		};
	}
	syncBuiltinESMExports();

	const { openRuntimeInstallation } = await import("../../db/runtime-installation");
	const { providerStore } = await import("../../db/provider-store");
	const { saveIntentStore } = await import("../../db/save-intent");
	const { createAutoSave } = await import("../gallery/auto-save");
	const { createGallery } = await import("../gallery/gallery");
	const { createJobTracking } = await import("./tracking");
	const { activeSeedanceStamp } = await import("../queue/contracts/shared-video-binding");
	if (activeSeedanceStamp !== stamp) throw Error("The build stamp was not replaced.");

	const opened = await openRuntimeInstallation(directory);
	const observed = async (db: Pick<StudioDatabase, "get">, when: string) => {
		if (armed && point?.[0] === when && typeof point[1] === "object" && (await db.get(point[1])))
			die();
	};
	const installation: RuntimeInstallation = {
		...opened,
		use: (work) =>
			opened.use((db) => {
				const watched: StudioDatabase = Object.create(db);
				watched.transaction = async (fn, options) => {
					const result = await db.transaction(async (tx) => {
						const value = await fn(tx);
						await observed(tx, "uncommitted");
						return value;
					}, options);
					await observed(db, "committed");
					return result;
				};
				return work(watched);
			}),
	};
	let time = now;
	const requests: string[] = [];
	const request = (name: string) => {
		requests.push(name);
		say("request", name);
	};
	const creds = providerStore(installation);
	const jobs = createJobTracking(installation, creds, {
		now: () => time,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async (url) => {
			if (!url.endsWith(`/api/generate/status/${task}`)) throw Error("Unexpected request");
			request("status");
			const files = [{ file_type: "video", file_url: "https://media.example.org/clip.mov" }];
			return Response.json({
				code: 200,
				data: { task_id: task, status: "finished", credits_amount: 43, files },
			});
		},
		onDelivery: (id, delivery) => worker.deliver(id, delivery),
	});
	const worker = createAutoSave(installation, {
		now: () => time,
		settleRetryDelay: 20,
		readability: creds.jobReadability,
		readForSave: jobs.readForSave,
		transport: {
			resolve: async () => "93.184.216.34",
			request: async () => {
				request("download");
				const path = media.length > 1 ? media.shift() : media[0];
				if (!path) throw Error("Missing media");
				if (point?.[0] !== "body") return new Response(Bun.file(path));
				const bytes = await Bun.file(path).bytes();
				let chunk = 0;
				return new Response(
					new ReadableStream({
						async pull(controller) {
							// Several pulls later, the first chunk has reached the disk.
							if (chunk === 8) die();
							controller.enqueue(bytes.subarray(chunk * 1000, ++chunk * 1000));
							await Bun.sleep(5);
						},
					}),
				);
			},
		},
	});
	const gallery = createGallery(installation, { onRemovalCommitted: worker.discard });
	const read = <T extends object>(query: SQL) => opened.use((db) => db.all<T>(query));
	async function snapshot(): Promise<Snapshot> {
		const [job] = await read<ImageJob>(sql`SELECT * FROM image_job`);
		const { save_due, save_hold, save_tries, save_outcome, save_attempt } = job;
		const files: Snapshot["files"] = [];
		for (const name of ((await fs.readdir(directory)) as string[]).sort()) {
			const kind = /^(capture|original|gallery)(?=-)/.exec(name)?.[0];
			if (kind) files.push({ kind, bytes: digest(await Bun.file(join(directory, name)).bytes()) });
		}
		return {
			job: { save_due, save_hold, save_tries, save_outcome, claimed: save_attempt !== null },
			charges: await read(sql`SELECT attempt IS NOT NULL AS attempt,bytes FROM gallery_staging`),
			originals: await read(
				sql`SELECT classification,candidate,available,size FROM gallery_original ORDER BY candidate`,
			),
			removals: (await read(sql`SELECT 1 FROM gallery_original_removal`)).length,
			gallery: (await read<{ state: string }>(sql`SELECT state FROM gallery_image`)).map(
				(row) => row.state,
			),
			files,
		};
	}
	const [{ id }] = await read<{ id: string }>(sql`SELECT id FROM image_job`);

	// The order of owner/runtime.ts.
	await gallery.recover();
	await saveIntentStore(installation).recoverCrashed(time);
	const recovered = await snapshot();
	await jobs.resume();
	if (link) worker.deliver(id, link);
	worker.start();
	await worker.idle();
	const settled = await snapshot();
	for (let i = 0; i < 3; i++) {
		time += 3_600_000;
		worker.recheck();
		await worker.idle();
	}
	if (remove) {
		armed = true;
		await gallery.removeOriginals(id, "remove").catch(() => say("failed", "remove"));
	}
	let retried: boolean | undefined;
	if (retry === "download") retried = await worker.retry(id);
	// The page passes the revision it offers for a lost Gallery file.
	if (retry === "preview")
		retried = await worker.retryPreview(id, (await jobs.detail(id))?.job.previewRevision);
	await worker.idle();
	const report: Report = { recovered, settled, finished: await snapshot(), retried, requests };
	await worker.close();
	await jobs.close();
	await opened.close();
	say("report", report);
}

if (import.meta.main) await run(JSON.parse(Bun.argv[2]));
