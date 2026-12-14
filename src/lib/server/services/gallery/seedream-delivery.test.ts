import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { orderedSetSave } from "../../../shared/gallery/image-set";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { createJobTracking, type ResultDelivery } from "../jobs/tracking";
import { parseQueueRequest } from "../queue/request";
import { reviewSigner } from "../queue/review-signature";
import { createSubmissionQueue } from "../queue/submission";
import { createAutoSave } from "./auto-save";
import { createGallery } from "./gallery";
import { originalStorage } from "./original-storage";
import { createSlots } from "./slots";
import { galleryStorage } from "./storage";
import { verifyImage } from "./verify-image";

const trial = { bytes: 512 * 1024 * 1024, headersMs: 60_000, stallMs: 30_000, totalMs: 600_000 };
const now = 1_800_000_000_000;
const delivery = { taskId: "task", url: "https://cdn.example.net/image", fallback: null };
let db: RuntimeInstallation;
let worker: ReturnType<typeof createAutoSave> | undefined;
let clock: number;
let calls: string[];
let interrupt: ((phase: string) => Promise<void>) | undefined;
beforeEach(async () => {
	db = await openRuntimeInstallation(await createOwnerDirectory("g18-seedream-"));
	await providerStore(db).save("poyo", "fixture-key", now, true, 0);
	calls = [];
	clock = now;
	interrupt = undefined;
});
afterEach(async () => {
	await worker?.close();
	worker = undefined;
	await db.close();
	await rm(db.directory, { recursive: true, force: true });
});

async function completed() {
	const queue = await createSubmissionQueue(
		db,
		providerStore(db).credential,
		async () => {},
		async () => ({}),
		() => now,
		undefined,
		undefined,
		{ captureLimits: trial },
	);
	const input = parseQueueRequest({
		draft: { ...createSeedreamDraft("poyo"), prompt: "Birds over a quiet lake." },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!input) throw new Error("Missing Seedream request");
	const review = await queue.review("owner", input);
	if (!("token" in review)) throw new Error("Missing review");
	const queued = await queue.submit("owner", {
		...input,
		token: review.token,
		acceptUnknown: true,
	});
	if (!("jobId" in queued)) throw new Error("Missing claim");
	const id = queued.jobId;
	const job = await db.use((tx) =>
		tx.get<{ binding: string; revision: number; contract: string }>(
			sql`UPDATE image_job SET state='completed',save_due=${now},task_id='task',submission_recorded_at=${now} WHERE id=${id} RETURNING binding,revision,contract`,
		),
	);
	if (!job) throw new Error("Missing job");
	return { id, ...job };
}
async function restart() {
	await worker?.close();
	worker = undefined;
	await db.close();
	db = await openRuntimeInstallation(db.directory);
	await createGallery(db).recover();
}
function start(
	handoff?: string,
	verification = createSlots(1),
	captureLimits: typeof trial | null = trial,
	observed: ResultDelivery = delivery,
) {
	worker = createAutoSave(db, {
		now: () => clock,
		captureLimits: captureLimits ?? undefined,
		verification,
		readability: providerStore(db).jobReadability,
		readForSave: async () => {
			calls.push("status");
			await interrupt?.("status");
			return { kind: "delivered", delivery };
		},
		transport: {
			resolve: async () => "93.184.216.34",
			request: async () => {
				calls.push("download");
				await interrupt?.("download");
				return new Response(referencePng);
			},
		},
		verify: async (...args) => {
			await interrupt?.("preview");
			calls.push("preview");
			return verifyImage(...args);
		},
	});
	if (handoff) worker.deliver(handoff, observed);
	worker.start();
}

test.each([
	"stripped",
	"missing",
	"copied",
	"settings",
	"guard off",
	"seal",
	"binding",
	"unmarked",
	"runtime",
] as const)(
	"Seedream refuses an unqualified claim before provider contact (%s)",
	async (change) => {
		const job = await completed();
		const { seal, ...terms } = JSON.parse(job.contract);
		let binding = job.binding;
		if (change === "settings") terms.delivery.settings.size = "16:9";
		if (change === "unmarked") binding = binding.slice(binding.indexOf(":") + 1);
		const sign = await reviewSigner(db);
		// Even a correctly signed profile must be one this build qualifies.
		let contract: string | null = JSON.stringify({
			...terms,
			seal: sign("original-claim-v1", job.id, job.revision, binding, terms),
		});
		if (change === "seal") contract = JSON.stringify({ ...terms, seal: "f".repeat(64) });
		if (change === "binding") binding = "other";
		if (change === "stripped") {
			const { delivery, ...base } = terms;
			contract = JSON.stringify(base);
		}
		if (change === "missing") contract = null;
		if (change === "copied") {
			const other = await completed();
			contract = other.contract;
			binding = other.binding;
			await db.use((tx) => tx.run(sql`UPDATE image_job SET save_due=NULL WHERE id=${other.id}`));
		}
		await db.use((tx) =>
			tx.run(sql`UPDATE image_job SET contract=${contract}, binding=${binding} WHERE id=${job.id}`),
		);
		await restart();
		start(
			change === "copied" ? job.id : undefined,
			undefined,
			change === "guard off"
				? null
				: change === "runtime"
					? { ...trial, totalMs: trial.totalMs + 1 }
					: trial,
		);
		await worker?.idle();
		expect(calls).toEqual([]);
		expect(await imageJobStore(db).get(job.id)).toMatchObject({
			save_hold: "unsupported",
			save_due: null,
			save_attempt: null,
			save_tries: 0,
		});
		expect(await originalStorage(db).get(job.id, 1)).toBeNull();
	},
);

test("Jobs refuses a stripped trial claim before refreshing its task after restart", async () => {
	const { id } = await completed();
	await db.use((tx) => tx.run(sql`UPDATE image_job SET contract=NULL WHERE id=${id}`));
	await restart();
	const jobs = createJobTracking(db, providerStore(db), {
		now: () => now + 10_000,
		captureLimits: trial,
		fetch: async () => {
			calls.push("status");
			return new Response(null, { status: 503 });
		},
	});
	try {
		await jobs.refresh(id);
		expect(calls).toBeEmpty();
		expect((await imageJobStore(db).get(id))?.pause_reason).toBe("held-contract");
	} finally {
		await jobs.close();
	}
});

const phases = ["status", "download", "preview"];
test.each([...phases, "task"])("a change during %s fences the next step", async (phase) => {
	const { id } = await completed();
	const stop = phase === "task" ? "status" : phase;
	interrupt = async (at) => {
		if (at !== stop) return;
		const change = phase === "task" ? sql`task_id='other'` : sql`contract=NULL`;
		await db.use((tx) => tx.run(sql`UPDATE image_job SET ${change} WHERE id=${id}`));
	};
	start();
	await worker?.idle();
	expect((await galleryStorage(db).read(id))?.bytes).toBeUndefined();
	if (phase !== "preview") expect(await originalStorage(db).get(id, 1)).toBeNull();
	expect(calls).toEqual(phases.slice(0, phases.indexOf(stop) + 1));
});

test.each(["current", "injected set", "waiting", "replaced task"])(
	"pending Seedream capture rechecks its contract offline (%s)",
	async (state) => {
		const { id, contract } = await completed();
		const valid = state === "current";
		await restart();
		const verification = createSlots(1);
		const waiting = Promise.withResolvers<void>();
		const { run } = verification;
		verification.run = (signal, work) => {
			waiting.resolve();
			return run(signal, work);
		};
		const release = await verification.take(new AbortController().signal);
		try {
			start(undefined, verification);
			await waiting.promise;
			expect(await originalStorage(db).get(id, 1)).toMatchObject({ classification: "pending" });
			if (state === "waiting") {
				await db.use((tx) => tx.run(sql`UPDATE image_job SET contract=NULL WHERE id=${id}`));
				release();
				await worker?.idle();
				expect(calls).toEqual(["status", "download"]);
			}
			await worker?.close();
		} finally {
			release();
		}
		await providerStore(db).remove("poyo");
		if (state === "replaced task")
			await db.use((tx) => tx.run(sql`UPDATE image_job SET task_id='replacement' WHERE id=${id}`));
		if (state === "injected set") {
			const changed = JSON.stringify({
				...JSON.parse(contract),
				save: orderedSetSave(2, ["image/png"], "standard"),
			});
			await db.use((tx) => tx.run(sql`UPDATE image_job SET contract=${changed} WHERE id=${id}`));
		}
		await restart();
		start();
		await worker?.idle();
		const stored = await originalStorage(db).get(id, 1);
		expect(stored).toMatchObject({
			available: 1,
			classification: valid ? "verified" : "unsupported",
			reason: valid ? null : "profile",
		});
		expect(calls).toEqual(valid ? ["status", "download", "preview"] : ["status", "download"]);
		expect((await galleryStorage(db).read(id))?.bytes).toEqual(valid ? referencePng : undefined);
	},
);

test.each(["status", "handoff", "retry", "unchanged"])(
	"Jobs completion and Save share the Seedream task (%s)",
	async (phase) => {
		const { id } = await completed();
		clock = now + 10_000;
		await db.use((tx) =>
			tx.run(sql`UPDATE image_job SET state='running',save_due=NULL WHERE id=${id}`),
		);
		const replace = () =>
			db.use((tx) => tx.run(sql`UPDATE image_job SET task_id='replacement' WHERE id=${id}`));
		const links: ResultDelivery[] = [];
		const jobs = createJobTracking(db, providerStore(db), {
			now: () => clock,
			captureLimits: trial,
			fetch: async () => {
				calls.push("refresh");
				if (phase === "status") await replace();
				return Response.json({
					code: 200,
					data: {
						task_id: "task",
						status: "finished",
						files: [{ file_type: "image", file_url: delivery.url }],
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
		expect(calls).toEqual(["refresh"]);
		if (phase === "status") {
			expect(await imageJobStore(db).get(id)).toMatchObject({
				state: "running",
				task_id: "replacement",
				save_due: null,
			});
			expect(links).toBeEmpty();
			return;
		}
		expect(links).toHaveLength(1);
		if (phase === "handoff") await replace();
		if (phase === "retry")
			interrupt = async (at) => {
				if (at === "download") throw new Error("Interrupted transfer");
			};
		start(id, undefined, trial, links[0]);
		await worker?.idle();
		if (phase === "retry") {
			expect(calls).toEqual(["refresh", "download"]);
			const deferred = await imageJobStore(db).get(id);
			if (!deferred?.save_due) throw new Error("Expected a deferred download");
			clock = deferred.save_due;
			interrupt = undefined;
			await replace();
			worker?.recheck();
			await worker?.idle();
			expect(calls).toEqual(["refresh", "download"]);
			expect((await imageJobStore(db).get(id))?.save_hold).toBe("unsupported");
			return;
		}
		expect(calls).toEqual(phase === "unchanged" ? ["refresh", "download", "preview"] : ["refresh"]);
		expect(!!(await originalStorage(db).get(id, 1))).toBe(phase === "unchanged");
	},
);
