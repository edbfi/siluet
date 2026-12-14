import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { h3MaxShape } from "../../../../../tests/fixtures/video/real-clips";
import { orderedSetSave } from "../../../shared/gallery/image-set";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { h3MaxOperation } from "../../../shared/media-catalog/registry";
import type { PricingFeeds } from "../../../shared/pricing/feeds";
import { poyoFeedExpiryMs } from "../../../shared/pricing/poyo-feed";
import { parseVideo } from "../../../shared/video-studio/request";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import { createJobTracking, type ResultDelivery } from "../jobs/tracking";
import { loadBundledPricing } from "../pricing/studio-feeds";
import { createVideoAccess } from "../providers/video-access";
import { imageJobContract } from "../queue/contract";
import { parseQueueRequest } from "../queue/request";
import { reviewSigner } from "../queue/review-signature";
import { createSubmissionQueue } from "../queue/submission";
import { createVideoQueue } from "../queue/video";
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
	db = await openRuntimeInstallation(await createOwnerDirectory("original-delivery-"));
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
	return complete(queued.jobId);
}
async function complete(id: string) {
	const store = imageJobStore(db);
	await store.beginDispatch(id, "poyo", now);
	await store.recordSubmission(id, { kind: "accepted", taskId: "task" }, now, 0);
	const job = await db.use((tx) =>
		tx.get<{ binding: string; revision: number; contract: string }>(
			sql`UPDATE image_job SET state='completed',save_due=${now},wallet_open=0 WHERE id=${id} RETURNING binding,revision,contract`,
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
	bytes = referencePng,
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
			resolve: async () => {
				await interrupt?.("resolve");
				return "93.184.216.34";
			},
			request: async () => {
				calls.push("download");
				await interrupt?.("download");
				return new Response(bytes);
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

function videoQueue(
	limits?: typeof trial,
	feeds: () => Promise<PricingFeeds> = async () => ({}),
	time = () => now,
) {
	return createVideoQueue(
		db,
		createVideoAccess(db, providerStore(db)),
		async () => {
			calls.push("submit");
		},
		feeds,
		time,
		undefined,
		undefined,
		undefined,
		undefined,
		limits,
	);
}

function videoInput(duration = 5, resolution = "768p", aspect_ratio = "16:9") {
	const request = parseVideo({
		operationKey: h3MaxOperation.key,
		draft: { prompt: "Birds over a quiet lake.", duration, resolution, aspect_ratio },
		count: 1,
		retryLimit: 0,
		acceptTerms: false,
	});
	if (!request) throw new Error("Missing H3 Max request");
	return request;
}

async function videoTicket(limits?: typeof trial) {
	const queue = await videoQueue(limits);
	const input = videoInput();
	const review = await queue.review("owner", input);
	return { queue, review, click: { ...input, token: review.token, acceptTerms: true } };
}

test("the guarded H3 price must remain current through the final claim write", async () => {
	const poyo = await loadBundledPricing("poyo");
	if (poyo?.provider !== "poyo") throw new Error("Missing Poyo rates");
	let time = poyoFeedExpiryMs(poyo) - 4;
	const queue = await videoQueue(
		trial,
		async () => ({ poyo }),
		() => time++,
	);
	const input = videoInput();
	const review = await queue.review("owner", input);
	expect(review.quote.status).toBe("known");
	expect(
		await queue.submit("owner", { ...input, token: review.token, acceptTerms: true }),
	).toMatchObject({ error: "stale", review: { quote: { reason: "expired-feed" } } });
	expect(calls).toBeEmpty();
	expect(await imageJobStore(db).list()).toBeEmpty();
});

test("only the qualified H3 Max request changes Review and stale tickets cannot claim", async () => {
	const ordinary = await videoTicket();
	const guarded = await videoTicket(trial);
	const notice = guarded.review.disclosures.join(" ");
	for (const term of [
		"one 5-second 768p video at 16:9",
		"may charge even if Save fails",
		"512 MiB for each local export",
		"additional 512 MiB free",
		"64 MiB",
		"15 seconds",
		"plus 1 second",
	])
		expect(notice).toContain(term);
	expect(notice).not.toContain("stays with the provider");
	expect(guarded.review.disclosures[0]).toBe("Selected output · 768p · 16:9");
	expect(guarded.review.disclosures.slice(0, -1)).toEqual(ordinary.review.disclosures.slice(0, -1));
	expect(guarded.review.quote).toEqual(ordinary.review.quote);
	for (const input of [
		videoInput(6),
		videoInput(5, "1080p"),
		videoInput(5, "768p", "21:9"),
		videoInput(5, "1080p", "21:9"),
	]) {
		const prior = await ordinary.queue.review("owner", input);
		const current = await guarded.queue.review("owner", input);
		expect(current.disclosures).toEqual(prior.disclosures);
		expect(current.token.split(".")[1]).toBe(prior.token.split(".")[1]);
	}
	expect(await guarded.queue.submit("owner", ordinary.click)).toMatchObject({ error: "stale" });
	expect(await ordinary.queue.submit("owner", guarded.click)).toMatchObject({ error: "stale" });
	const changed = await videoQueue({ ...trial, bytes: trial.bytes - 1 });
	expect(await changed.submit("owner", guarded.click)).toMatchObject({ error: "stale" });
	expect(calls).toEqual([]);
	expect(await imageJobStore(db).list()).toHaveLength(0);
	for (const [first, other] of [
		[ordinary, guarded],
		[guarded, ordinary],
	]) {
		const claimed = await first.queue.submit("owner", first.click);
		expect(claimed).toHaveProperty("jobId");
		expect(await other.queue.submit("owner", first.click)).toEqual(claimed);
	}
	expect(calls).toEqual(["submit", "submit"]);
});

test("the sealed H3 claim keeps the exact reviewed terms without the prompt or credential", async () => {
	const { contract, binding, id, revision, review, click } = await completedVideo();
	expect(contract).not.toContain("Birds over a quiet lake.");
	expect(contract).not.toContain("fixture-key");
	expect(binding).toMatch(/^original-v1:[0-9a-f]{64}$/);
	const { seal, taskSeal, ...terms } = JSON.parse(contract);
	expect(terms).toMatchObject({
		operationKey: h3MaxOperation.key,
		adapter: "poyo-video-v1",
		revision: "ecfa1803c30eb12678cc86fac18a51e5ce5fd697",
		manual: "eeb89cf4bd940e772cd1f6286d34d9028eb5f79f88e47ccd905d2b3d4193b646",
		delivery: {
			revision: "h3-max-original-v1",
			settings: click.options,
			outputs: 1,
			capture: trial,
			exportBytes: trial.bytes,
			freeBytes: trial.bytes,
			preview: {
				seconds: 15,
				saveAllowanceSeconds: 1,
				bytes: 64 * 1024 * 1024,
				edgeLimit: 1920,
				areaLimit: 2073600,
			},
			notice: review.disclosures.at(-1),
		},
	});
	const sign = await reviewSigner(db);
	expect(review.token.split(".")[1]).toBe(
		sign(
			"video-terms-v1",
			revision,
			"eligible",
			now,
			review.quote,
			review.disclosures,
			[],
			click.operation.save,
			terms.manual,
			terms,
		),
	);
	expect(seal).toBe(sign("original-claim-v1", id, revision, binding, terms));
	expect(taskSeal).toBe(sign("original-task-v1", seal, "task"));
});

async function completedVideo() {
	const { queue, click, review } = await videoTicket(trial);
	const result = await queue.submit("owner", click);
	if (!("jobId" in result)) throw new Error("Missing video claim");
	calls = [];
	return { ...(await complete(result.jobId)), review, click };
}

test.each(["resolve", "download"])(
	"a changed H3 task during %s refuses the next request",
	async (at) => {
		const { id } = await completedVideo();
		interrupt = async (phase) => {
			if (phase !== at) return;
			await db.use((tx) => tx.run(sql`UPDATE image_job SET task_id='replacement' WHERE id=${id}`));
			if (phase === "download") throw new Error("primary unavailable");
		};
		start(
			id,
			undefined,
			trial,
			{ ...delivery, fallback: "https://cdn.example.net/other" },
			h3MaxShape(),
		);
		await worker?.idle();
		expect(calls).toEqual(at === "resolve" ? [] : ["download"]);
		expect(await originalStorage(db).get(id, 1)).toBeNull();
		expect(await imageJobStore(db).get(id)).toMatchObject({
			save_hold: "unsupported",
			save_tries: 0,
		});
	},
);

test.each(["current", "status", "download"])(
	"H3 Max recovery rechecks the reviewed Save seconds (%s)",
	async (state) => {
		const { id } = await completedVideo();
		interrupt = async (phase) => {
			if (phase === state)
				await db.use((tx) => tx.run(sql`UPDATE image_job SET save_seconds=30 WHERE id=${id}`));
		};
		await restart();
		start(undefined, undefined, trial, delivery, h3MaxShape());
		await worker?.idle();
		expect(calls).toEqual(state === "status" ? ["status"] : ["status", "download"]);
		const original = await originalStorage(db).get(id, 1);
		if (state === "current")
			expect(original).toMatchObject({ classification: "verified", kind: "video" });
		else expect(original).toBeNull();
	},
);

test.each(["current", "missing", "replaced task"])(
	"pending H3 Max preview rechecks the sealed claim offline (%s)",
	async (state) => {
		const valid = state === "current";
		const { id } = await completedVideo();
		const attempt = crypto.randomUUID();
		const reviewed = await saveIntentStore(db).claim(id, attempt, now);
		if (!reviewed) throw new Error("Missing claim");
		const bytes = h3MaxShape();
		const path = join(db.directory, `capture-${attempt}.part`);
		await writeFile(path, bytes, { mode: 0o600 });
		expect(
			await originalStorage(db).publish(
				{ jobId: id, attempt, position: 1, kind: "video", single: true, reviewed },
				{ path, size: bytes.length, digest: createHash("sha256").update(bytes).digest("hex") },
			),
		).toBe("saved");
		if (state === "replaced task")
			await db.use((tx) => tx.run(sql`UPDATE image_job SET task_id='other' WHERE id=${id}`));
		if (state === "missing")
			await db.use((tx) => tx.run(sql`UPDATE image_job SET contract=NULL WHERE id=${id}`));
		await providerStore(db).remove("poyo");
		await restart();
		start();
		await worker?.idle();
		expect(calls).toEqual([]);
		expect(await originalStorage(db).get(id, 1)).toMatchObject({
			available: 1,
			classification: valid ? "verified" : "unsupported",
			reason: valid ? null : "profile",
		});
		const video = await createGallery(db).openVideo(id);
		try {
			expect(await video?.handle.readFile()).toEqual(valid ? bytes : undefined);
		} finally {
			await video?.handle.close();
		}
	},
);

test.each([
	"H3 settings",
	"H3 seconds",
	"H3 disclosures",
	"stripped",
	"missing",
	"copied",
	"settings",
	"revision",
	"catalog",
	"limits",
	"preview",
	"H3 preview",
	"H3 task",
	"task",
	"guard off",
	"seal",
	"binding",
	"unmarked",
	"runtime",
] as const)(
	"Save refuses an unqualified single-result claim before provider contact (%s)",
	async (change) => {
		const job = change.startsWith("H3") ? await completedVideo() : await completed();
		const { seal, taskSeal, ...terms } = JSON.parse(job.contract);
		let binding = job.binding;
		if (change === "H3 settings") terms.delivery.settings.duration++;
		if (change === "H3 seconds")
			await db.use((tx) => tx.run(sql`UPDATE image_job SET save_seconds=30 WHERE id=${job.id}`));
		if (change === "H3 disclosures")
			await db.use((tx) => tx.run(sql`UPDATE image_job SET video_terms='[]' WHERE id=${job.id}`));
		if (change === "settings") terms.delivery.settings.size = "16:9";
		if (change === "revision") terms.delivery.revision = "unknown";
		if (change === "catalog") terms.revision = "a".repeat(40);
		if (change === "limits") terms.delivery.capture.bytes++;
		if (change === "preview" || change === "H3 preview") terms.delivery.preview.bytes++;
		if (change === "task" || change === "H3 task")
			await db.use((tx) =>
				tx.run(sql`UPDATE image_job SET task_id='replacement' WHERE id=${job.id}`),
			);
		if (change === "unmarked") binding = binding.slice(binding.indexOf(":") + 1);
		const sign = await reviewSigner(db);
		// Even a correctly signed profile must be one this build qualifies.
		const signed = sign("original-claim-v1", job.id, job.revision, binding, terms);
		let contract: string | null = JSON.stringify({
			...terms,
			seal: signed,
			taskSeal: sign("original-task-v1", signed, "task"),
		});
		if (change === "seal") contract = JSON.stringify({ ...terms, seal: "f".repeat(64), taskSeal });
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

test.each(["stripped claim", "changed H3 task"])(
	"Jobs refuses a %s before refreshing after restart",
	async (change) => {
		const { id } = change === "stripped claim" ? await completed() : await completedVideo();
		const field = change === "stripped claim" ? sql`contract=NULL` : sql`task_id='replacement'`;
		await db.use((tx) => tx.run(sql`UPDATE image_job SET ${field} WHERE id=${id}`));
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
	},
);
test.each(["image", "video"])(
	"an invalid expired %s in backoff settles without its key",
	async (kind) => {
		const { id } = kind === "video" ? await completedVideo() : await completed();
		await db.use((tx) =>
			tx.run(
				sql`UPDATE image_job SET contract=NULL,save_due=${now + 30000},expires_at=${now} WHERE id=${id}`,
			),
		);
		await providerStore(db).remove("poyo");
		expect(await saveIntentStore(db).nextDue(now - 1)).toBe(now);
		start();
		await worker?.idle();
		expect(calls).toEqual([]);
		expect(await imageJobStore(db).get(id)).toMatchObject({
			save_due: null,
			save_hold: null,
			save_attempt: null,
			save_tries: 0,
		});
	},
);

test.each(["save seconds", "disclosures"])(
	"a failed transfer cannot charge the changed H3 claim (%s)",
	async (change) => {
		const { id } = await completedVideo();
		const tries = change === "save seconds" ? 0 : 2;
		await db.use((tx) => tx.run(sql`UPDATE image_job SET save_tries=${tries} WHERE id=${id}`));
		interrupt = async (phase) => {
			if (phase !== "download") return;
			const changed = change === "save seconds" ? sql`save_seconds=30` : sql`video_terms='[]'`;
			await db.use((tx) => tx.run(sql`UPDATE image_job SET ${changed} WHERE id=${id}`));
			throw new Error("CDN reset");
		};
		start(id);
		await worker?.idle();
		expect(calls).toEqual(["download"]);
		expect(await imageJobStore(db).get(id)).toMatchObject({
			save_due: null,
			save_hold: "unsupported",
			save_attempt: null,
			save_tries: tries,
		});
	},
);

test.each(["due", "expired"])(
	"a marked single cannot become a set before Save (%s)",
	async (state) => {
		const { id, contract } = await completed();
		const key = { ...JSON.parse(contract).operationKey, model: "seedream-4" };
		const set = imageJobContract(key, null, "png", undefined, 2);
		await db.use((tx) =>
			tx.run(
				sql`UPDATE image_job SET model=${key.model},contract=${set},expires_at=${state === "expired" ? now : null} WHERE id=${id}`,
			),
		);
		start();
		await worker?.idle();
		expect(calls).toEqual([]);
		expect(await imageJobStore(db).get(id)).toMatchObject({
			save_due: null,
			save_hold: state === "expired" ? null : "unsupported",
			save_tries: 0,
		});
	},
);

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

for (const kind of ["image", "video"])
	test.each(["status", "terms", "handoff", "retry", "unchanged"])(
		`Jobs completion and Save share the ${kind} task (%s)`,
		async (phase) => {
			const { id } = kind === "video" ? await completedVideo() : await completed();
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
					if (phase === "terms")
						await db.use((tx) => tx.run(sql`UPDATE image_job SET contract=NULL WHERE id=${id}`));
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
			expect(calls).toEqual(["refresh"]);
			if (phase === "status" || phase === "terms") {
				expect(await imageJobStore(db).get(id)).toMatchObject({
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
				interrupt = async (at) => {
					if (at === "download") throw new Error("Interrupted transfer");
				};
			start(id, undefined, trial, links[0], kind === "video" ? h3MaxShape() : referencePng);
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
			expect(calls).toEqual(
				phase === "unchanged"
					? ["refresh", "download", ...(kind === "image" ? ["preview"] : [])]
					: ["refresh"],
			);
			expect(!!(await originalStorage(db).get(id, 1))).toBe(phase === "unchanged");
		},
	);

test.each(["concurrent", "later"])(
	"Remove during a Save credential lookup cancels its read but allows a %s Refresh",
	async (when) => {
		const { id } = await completedVideo();
		start(id, undefined, trial, delivery, h3MaxShape().slice(0, 100));
		await worker?.idle();
		await worker?.close();
		expect(await originalStorage(db).get(id, 1)).toMatchObject({ classification: "damaged" });
		calls = [];
		clock = (await imageJobStore(db).get(id))?.save_due ?? 0;
		expect(clock).toBeGreaterThan(now);
		const credentials = providerStore(db);
		let remove = true;
		let refresh: Promise<void> | undefined;
		const jobs = createJobTracking(
			db,
			{
				...credentials,
				credential: async (...args) => {
					const key = await credentials.credential(...args);
					if (remove) {
						remove = false;
						await galleryStorage(db).remove(id, worker?.discard, "remove");
						if (when === "concurrent") refresh = jobs.refresh(id);
					}
					return key;
				},
			},
			{
				now: () => clock,
				captureLimits: trial,
				fetch: async () => {
					calls.push("status");
					return new Response(null, { status: 503 });
				},
			},
		);
		try {
			worker = createAutoSave(db, {
				now: () => clock,
				captureLimits: trial,
				readability: credentials.jobReadability,
				readForSave: jobs.readForSave,
			});
			worker.start();
			await worker.idle();
			expect((await imageJobStore(db).get(id))?.save_hold).toBe("removed");
			if (when === "later") {
				expect(calls).toBeEmpty();
				refresh = jobs.refresh(id);
			}
			await refresh;
			expect(calls).toEqual(["status"]);
		} finally {
			await jobs.close();
		}
	},
);
