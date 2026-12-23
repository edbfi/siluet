import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import {
	linkSentinel,
	positionedImages,
	sourceLink,
} from "../../../../../tests/fixtures/positioned-layers";
import { poyoLayerKey } from "../../../shared/gallery/positioned-layers";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { poyoLayerRow } from "../../../shared/media-catalog/poyo-layer";
import { galleryStagingStore } from "../../db/gallery-staging";
import { imageJobStore } from "../../db/image-job-store";
import { deliveryIdentity } from "../../db/job-delivery";
import { providerStore } from "../../db/provider-store";
import { signingKeyChanges } from "../../db/review-signature.fixture";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { poyoLayerContractDigest } from "../../providers/poyo/layer-admission";
import { createJobTracking, type DeliveryHandoff } from "../jobs/tracking";
import { signingKeyRefusals } from "../queue/contracts/sealed-input";
import { parseDerivedRequest } from "../queue/derived";
import { reviewSigner } from "../queue/review-signature";
import { createSubmissionQueue, type DerivedQueueOptions } from "../queue/submission";
import { createAutoSave } from "./auto-save";
import { originalStorage } from "./original-storage";
import { createSlots } from "./slots";
import { galleryStorage } from "./storage";

const trial = { bytes: 512 * 1024 * 1024, headersMs: 60000, stallMs: 30000, totalMs: 600000 };
const now = 1_800_000_000_000;
let db: RuntimeInstallation;
let worker: ReturnType<typeof createAutoSave> | undefined;
let calls: string[];
beforeEach(async () => {
	db = await openRuntimeInstallation(await createOwnerDirectory("layer-delivery-"));
	await providerStore(db).save("poyo", "fixture-key", now, true, 0);
	calls = [];
});
afterEach(async () => {
	await worker?.close();
	worker = undefined;
	await db.close();
	await rm(db.directory, { recursive: true, force: true });
});

function queueWith(options: DerivedQueueOptions = {}, feeds = async () => ({})) {
	return createSubmissionQueue(
		db,
		providerStore(db).credential,
		async () => {
			calls.push("submit");
		},
		feeds,
		() => now,
		undefined,
		undefined,
		options,
	);
}
async function ticket(
	options: DerivedQueueOptions = { captureLimits: trial },
	changes: Record<string, unknown> = {},
	prompt = "",
) {
	const queue = await queueWith(options);
	const draft = createDerivedDraft(poyoLayerRow);
	const input = parseDerivedRequest({
		operationKey: poyoLayerKey,
		draft: {
			...draft,
			prompt,
			options: { ...draft.options, max_images: 3, text_recognition: true, ...changes },
			references: [{ kind: "url", url: sourceLink }],
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!input) throw new Error("Missing layer request");
	const review = await queue.review("owner", input);
	if (!("token" in review)) throw new Error(JSON.stringify(review));
	return { queue, review, click: { ...input, token: review.token, acceptUnknown: true } };
}
test("a guarded linked Layerize Review signs a maximum, preserves price consent and replays without another POST", async () => {
	const { queue, review, click } = await ticket();
	const legacy = await ticket({});
	expect(review.quote).toEqual(legacy.review.quote);
	expect(review).not.toHaveProperty("original");
	expect(JSON.stringify(review)).not.toContain(linkSentinel);
	for (const part of [
		"up to 3",
		"512 MiB per file",
		"1536 MiB",
		"512 MiB for each local export",
		"512 MiB free",
		"may charge",
		"80 MiB",
		"240 MiB plus 256 KiB",
		"Jobs",
		"preview",
	])
		expect(review.wording.gallery).toContain(part);
	expect(await queue.submit("owner", { ...click, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	expect(await queue.submit("owner", legacy.click)).toMatchObject({ error: "stale" });
	for (const options of [
		{},
		{ captureLimits: { ...trial, bytes: trial.bytes - 1 } },
		{ captureLimits: trial, contracts: () => "0".repeat(64) },
	]) {
		const changed = await queueWith(options);
		expect(await changed.submit("owner", click)).toMatchObject({ error: "stale" });
	}
	expect(calls).toEqual([]);
	const result = await queue.submit("owner", click);
	if (!("jobId" in result)) throw new Error(JSON.stringify(result));
	const job = await db.use((tx) =>
		tx.get<{ binding: string; contract: string; revision: number }>(
			sql`SELECT binding,contract,revision FROM image_job WHERE id=${result.jobId}`,
		),
	);
	if (!job) throw new Error("Missing layer job");
	expect(job.binding).toMatch(/^original-layer-v1:[0-9a-f]{64}$/);
	expect(job.contract).not.toMatch(
		/fixture-source|fixture-key|image_urls|signature=|Siluet-Layers/,
	);
	const { seal, ...terms } = JSON.parse(job.contract);
	expect(terms).toMatchObject({
		operationKey: poyoLayerKey,
		revision: "51e1b3557cb54ff486c8781af96f687e151aa3b3",
		rowDigest: "0e74c3d2f1bd9639a343436ba7bb5e7c06fbad23d3c8a9758b019521086ea7c3",
		evidence: "a33cd3323d75f4d781daae6d35b77041d14639a136b08c46160ee9a440acf331",
		save: { count: 3, base: "image/png", ocr: true, limits: { statusBytes: 524288 } },
		delivery: {
			capture: trial,
			outputs: 3,
			totalBytes: trial.bytes * 3,
			notice: review.wording.gallery,
		},
	});
	expect(seal).toBe(
		(await reviewSigner(db))("original-claim-v1", result.jobId, job.revision, job.binding, terms),
	);
	expect(await legacy.queue.submit("owner", click)).toEqual(result);
	expect(calls).toEqual(["submit"]);
});

test.each(signingKeyChanges)(
	"a signing key %s since Review refuses a guarded layer request without a job",
	async (_, change, refusal) => {
		const { queue, click } = await ticket();
		await db.use((tx) => tx.run(change));
		expect(await queue.submit("owner", click)).toEqual(signingKeyRefusals[refusal]);
		expect(await imageJobStore(db).list()).toEqual([]);
		expect(calls).toEqual([]);
	},
);

test("a layer contract changed during the claim is stale even without the signing key", async () => {
	let reads = 0;
	let changed = false;
	const { queue, click } = await ticket({
		captureLimits: trial,
		contracts: () => {
			if (changed) reads++;
			return reads > 1 ? "0".repeat(64) : poyoLayerContractDigest;
		},
	});
	changed = true;
	await db.use((tx) => tx.run("DELETE FROM image_review_key"));
	expect(await queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(await imageJobStore(db).list()).toEqual([]);
});

test("nonmatching settings preserve the legacy layer Review", async () => {
	for (const changes of [
		{ resolution: "1K" },
		{ max_images: 2 },
		{ output_format: "jpeg" },
		{ text_recognition: false },
		{},
	]) {
		const prompt = Object.keys(changes).length ? "" : "Separate the boat";
		const ordinary = await ticket({}, changes, prompt);
		const guarded = await ticket({ captureLimits: trial }, changes, prompt);
		expect(guarded.review.token.split(".")[1]).toBe(ordinary.review.token.split(".")[1]);
		expect(guarded.review.wording).toEqual(ordinary.review.wording);
	}
});

async function acknowledged(options?: DerivedQueueOptions) {
	const { queue, click } = await ticket(options);
	const result = await queue.submit("owner", click);
	if (!("jobId" in result)) throw new Error(JSON.stringify(result));
	const id = result.jobId;
	const store = imageJobStore(db);
	await store.beginDispatch(id, "poyo", now);
	await store.recordSubmission(id, { kind: "accepted", taskId: "task" }, now, 0);
	return id;
}

async function completed() {
	const id = await acknowledged();
	await db.use((tx) =>
		tx.run(
			sql`UPDATE image_job SET state='completed',save_due=${now},wallet_open=0 WHERE id=${id}`,
		),
	);
	calls = [];
	return id;
}
async function start(
	guard = true,
	interrupt?: (phase: string) => Promise<void>,
	verification = createSlots(1),
	time: number | (() => number) = now,
	malformedMiddle = false,
) {
	const files = await positionedImages();
	const layers = files.map((file, index) => ({
		index,
		url: `https://cdn.example.net/${index}`,
		box: index ? ([0, 0, 20, 20] as const) : null,
		width: null,
		height: null,
		size: malformedMiddle && index === 1 ? file.length + 1 : file.length,
		contentType: "image/png",
		format: "png",
	}));
	worker = createAutoSave(db, {
		now: typeof time === "number" ? () => time : time,
		verification,
		captureLimits: guard ? trial : undefined,
		readability: providerStore(db).jobReadability,
		readForSave: async (id) => {
			const job = await imageJobStore(db).get(id);
			if (!job) throw new Error("Missing layer job");
			calls.push("status");
			await interrupt?.("status");
			return { kind: "delivered", delivery: { layers, owner: deliveryIdentity(job) } };
		},
		transport: {
			resolve: async () => {
				await interrupt?.("resolve");
				return "93.184.216.34";
			},
			request: async () => {
				const index = calls.length - 1;
				calls.push("download");
				await interrupt?.("download");
				return new Response(files[index]);
			},
		},
	});
	await worker.start();
	await worker.idle();
}
test.each(["guard off", "task", "task seal", "seal", "binding", "contract", "replaced profile"])(
	"a sealed layer with changed %s cannot use legacy Save",
	async (change) => {
		const id = await completed();
		if (change === "replaced profile") {
			const job = await db.use((tx) =>
				tx.get<{ binding: string; contract: string; revision: number }>(
					sql`SELECT binding,contract,revision FROM image_job WHERE id=${id}`,
				),
			);
			if (!job) throw new Error("Missing guarded job");
			const { seal: _seal, taskSeal: _taskSeal, ...terms } = JSON.parse(job.contract);
			terms.save.limits.statusBytes = 256 * 1024;
			const seal = (await reviewSigner(db))(
				"original-claim-v1",
				id,
				job.revision,
				job.binding,
				terms,
			);
			const taskSeal = (await reviewSigner(db))("original-task-v1", seal, "task");
			await db.use((tx) =>
				tx.run(
					sql`UPDATE image_job SET contract=${JSON.stringify({ ...terms, seal, taskSeal })} WHERE id=${id}`,
				),
			);
		}
		if (change === "task") await changeTask(id);
		if (change === "task seal")
			await db.use((tx) =>
				tx.run(
					sql`UPDATE image_job SET contract=json_remove(contract,'$.taskSeal') WHERE id=${id}`,
				),
			);
		if (change === "seal")
			await db.use((tx) =>
				tx.run(
					sql`UPDATE image_job SET contract=json_set(contract,'$.seal','invalid') WHERE id=${id}`,
				),
			);
		if (change === "binding")
			await db.use((tx) => tx.run(sql`UPDATE image_job SET binding=${id} WHERE id=${id}`));
		if (change === "contract")
			await db.use((tx) => tx.run(sql`UPDATE image_job SET contract=NULL WHERE id=${id}`));
		await start(change !== "guard off");
		expect(calls).toEqual([]);
		expect(await originalStorage(db).list(id)).toHaveLength(0);
		expect(await imageJobStore(db).get(id)).toMatchObject({
			save_hold: "unsupported",
			save_due: null,
		});
	},
);

test.each(["exact", "short", "competing"])(
	"the sealed layer staging charge covers all originals, copies and metadata (%s)",
	async (mode) => {
		const id = await completed();
		if (mode === "competing") await completed();
		const total = 3 * (trial.bytes + 80 * 1024 * 1024) + 256 * 1024;
		const charges: number[][] = [];
		worker = createAutoSave(db, {
			now: () => now,
			stagingBytes: mode === "competing" ? 2 * total - 1 : mode === "short" ? total - 1 : total,
			captureLimits: trial,
			readability: providerStore(db).jobReadability,
			readForSave: async () => {
				charges.push((await galleryStagingStore(db).charged()).map((row) => row.bytes));
				return { kind: "failed" };
			},
		});
		worker.start();
		await worker.idle();
		expect(charges).toEqual(
			mode === "short" ? [] : mode === "competing" ? [[total], [total]] : [[total]],
		);
		expect((await imageJobStore(db).get(id))?.save_hold).toBe(
			mode === "short" ? "unsupported" : "failed",
		);
		expect(await galleryStagingStore(db).charged()).toEqual([]);
	},
);

const statusAt = now + 10000;
function layerTracking(
	onDelivery?: DeliveryHandoff,
	duringStatus?: () => Promise<void>,
	fields: object = {},
	envelope: object = {},
) {
	return createJobTracking(db, providerStore(db), {
		now: () => statusAt,
		captureLimits: trial,
		onDelivery,
		fetch: async (url) => {
			calls.push(url);
			await duringStatus?.();
			return Response.json({
				code: 200,
				...envelope,
				data: {
					task_id: "task",
					status: "finished",
					...fields,
					files: [
						{ file_type: "image", file_url: "https://cdn.example.net/0", layer: { z_index: 0 } },
					],
				},
			});
		},
	});
}

async function rebindTask(id: string) {
	const job = await imageJobStore(db).get(id);
	if (!job?.contract) throw new Error("Missing guarded job");
	const { seal } = JSON.parse(job.contract);
	const taskSeal = (await reviewSigner(db))("original-task-v1", seal, "other");
	await db.use((tx) =>
		tx.run(
			sql`UPDATE image_job SET task_id='other',contract=json_set(contract,'$.taskSeal',${taskSeal}) WHERE id=${id}`,
		),
	);
}
async function changeTask(id: string) {
	await db.use((tx) => tx.run(sql`UPDATE image_job SET task_id='different-task' WHERE id=${id}`));
}

test.each([
	[{ task_id: "other" }, {}],
	[{}, { task_id: "other" }],
	[{}, { task_id: null }],
	[{ model: "other" }, {}],
	[{ model_id: null }, {}],
	[{ model: poyoLayerKey.model }, { model: "other" }],
	[{}, { model_id: null }],
])(
	"a contradictory task or model blocks guarded status and handoff (%j, %j)",
	async (fields, envelope) => {
		const id = await completed();
		const tracker = layerTracking(() => calls.push("handoff"), undefined, fields, envelope);
		try {
			await tracker.refresh(id);
			expect(calls).toHaveLength(1);
			expect(await imageJobStore(db).get(id)).toMatchObject({
				pause_reason: "unknown-status",
				completion_seen: 0,
				expires_at: null,
			});
		} finally {
			tracker.close();
		}
	},
);

test.each(["task", "seal", "credential", "reservation"])(
	"a changed %s fences the layer status commit and releases only its own reservation",
	async (change) => {
		const id = await completed();
		const tracker = layerTracking(
			() => calls.push("handoff"),
			async () => {
				if (change === "reservation")
					await db.use((tx) => tx.run(sql`UPDATE image_job SET read_token='newer' WHERE id=${id}`));
				if (change === "seal") await strip(id);
				if (change === "task") await changeTask(id);
				if (change === "credential") await providerStore(db).remove("poyo");
			},
		);
		try {
			await tracker.refresh(id);
			expect(await imageJobStore(db).get(id)).toMatchObject({
				read_token: change === "reservation" ? "newer" : null,
				expires_at: null,
				completion_seen: 0,
				save_due: now,
			});
			expect(calls).toHaveLength(1);
		} finally {
			tracker.close();
		}
	},
);

test.each(["current", "replaced"])(
	"a queued layer handoff belongs to the task that supplied it (%s)",
	async (task) => {
		const changed = task === "replaced";
		const id = await completed();
		const [file] = await positionedImages();
		worker = createAutoSave(db, {
			now: () => statusAt,
			captureLimits: trial,
			readability: providerStore(db).jobReadability,
			readForSave: async () => {
				calls.push("recover");
				return { kind: "cooldown", until: now + 30000 };
			},
			transport: {
				resolve: async () => "93.184.216.34",
				request: async () => {
					calls.push("download");
					return new Response(file);
				},
			},
		});
		const tracker = layerTracking(worker.deliver);
		try {
			await tracker.refresh(id);
			if (changed) await rebindTask(id);
			worker.start();
			await worker.idle();
			expect(calls.slice(1)).toEqual(changed ? ["recover"] : ["download"]);
			expect(await originalStorage(db).list(id)).toHaveLength(changed ? 0 : 1);
		} finally {
			tracker.close();
		}
	},
);

test("a sealed job cannot use or repeatedly request an unbound recovery result", async () => {
	const id = await completed();
	worker = createAutoSave(db, {
		now: () => now,
		captureLimits: trial,
		readability: providerStore(db).jobReadability,
		readForSave: async () => {
			calls.push("status");
			return calls.length === 1
				? { kind: "delivered", delivery: { layers: [] } }
				: { kind: "failed" };
		},
	});
	worker.start();
	await worker.idle();
	expect(calls).toEqual(["status"]);
	expect((await imageJobStore(db).get(id))?.save_hold).toBe("failed");
});

test("a layer Save rechecks expiry after reserving the status read", async () => {
	const id = await completed();
	await db.use((tx) =>
		tx.run(
			sql.raw(`CREATE TRIGGER expire_read AFTER UPDATE OF read_token ON image_job
			WHEN NEW.read_token IS NOT NULL BEGIN
			UPDATE image_job SET expires_at=${statusAt} WHERE id=NEW.id; END`),
		),
	);
	const tracker = layerTracking();
	try {
		const result = await tracker.readForSave(id);
		expect(calls).toEqual([]);
		expect(result.kind).toBe("expired");
		expect(await imageJobStore(db).get(id)).toMatchObject({ read_token: null, save_tries: 0 });
	} finally {
		await tracker.close();
	}
});

test("expiry shortened during the layer status request stops Save before media access", async () => {
	const id = await completed();
	const tracker = layerTracking(undefined, async () => {
		await db.use((tx) => tx.run(sql`UPDATE image_job SET expires_at=${statusAt} WHERE id=${id}`));
	});
	const [file] = await positionedImages();
	worker = createAutoSave(db, {
		now: () => statusAt,
		captureLimits: trial,
		readability: providerStore(db).jobReadability,
		readForSave: async (job, attempt) => {
			const result = await tracker.readForSave(job, attempt);
			calls.push(result.kind);
			return result;
		},
		transport: {
			resolve: async () => {
				calls.push("resolve");
				return "93.184.216.34";
			},
			request: async () => {
				calls.push("download");
				return new Response(file);
			},
		},
	});
	try {
		worker.start();
		await worker.idle();
		expect(calls).toEqual(["https://api.poyo.ai/api/generate/status/task", "expired"]);
		expect(await originalStorage(db).list(id)).toHaveLength(0);
		expect(await imageJobStore(db).get(id)).toMatchObject({
			expires_at: statusAt,
			save_due: null,
			save_attempt: null,
			save_tries: 0,
		});
	} finally {
		await tracker.close();
	}
});

test.each([0, 1])(
	"a tighter deadline learned during recovery permits only %i layer transfers",
	async (allowed) => {
		const id = await completed();
		let time = now;
		await start(
			true,
			async (phase) => {
				if (phase === "status") {
					await db.use((tx) =>
						tx.run(sql`UPDATE image_job SET expires_at=${now + 10} WHERE id=${id}`),
					);
					if (!allowed) time += 10;
				} else if (phase === "download") time += 10;
			},
			undefined,
			() => time,
		);
		expect(calls).toEqual(["status", ...Array(allowed).fill("download")]);
		expect(await originalStorage(db).list(id)).toHaveLength(allowed);
		expect(await imageJobStore(db).get(id)).toMatchObject({ save_due: null, save_attempt: null });
	},
);

test("expiry shortened during DNS stops the layer before its request", async () => {
	const id = await completed();
	await start(true, async (phase) => {
		if (phase === "resolve")
			await db.use((tx) => tx.run(sql`UPDATE image_job SET expires_at=${now} WHERE id=${id}`));
	});
	expect(calls).toEqual(["status"]);
	expect(await imageJobStore(db).get(id)).toMatchObject({
		save_tries: 0,
		save_due: null,
		save_attempt: null,
	});
});

test("a matching task still delivers the base within a shortened layer window", async () => {
	const id = await completed();
	const cutoff = statusAt + 1;
	const tracker = layerTracking(
		undefined,
		async () => {
			await db.use((tx) => tx.run(sql`UPDATE image_job SET expires_at=${cutoff} WHERE id=${id}`));
		},
		{},
		{ task_id: "task" },
	);
	try {
		expect(await tracker.readForSave(id)).toMatchObject({
			kind: "delivered",
			delivery: { layers: [{ index: 0 }] },
		});
		expect(calls).toHaveLength(1);
		expect((await imageJobStore(db).get(id))?.expires_at).toBe(cutoff);
	} finally {
		await tracker.close();
	}
});

test("capture all three reviewed files and publish one complete positioned manifest", async () => {
	const id = await completed();
	await start();
	expect(calls).toEqual(["status", "download", "download", "download"]);
	expect((await originalStorage(db).list(id)).map((row) => row.classification)).toEqual([
		"verified",
		"verified",
		"verified",
	]);
	expect(
		await db.use((tx) =>
			tx.get(sql`SELECT requested,delivered FROM gallery_positioned WHERE job_id=${id}`),
		),
	).toEqual({ requested: 3, delivered: 3 });
});
async function strip(id: string) {
	await db.use((tx) => tx.run(sql`UPDATE image_job SET contract=NULL WHERE id=${id}`));
}
test.each(["status", "resolve", "download"])(
	"a change during %s fences layer transfer and publication",
	async (phase) => {
		const id = await completed();
		await start(true, async (at) => {
			if (at === phase) await strip(id);
		});
		expect(calls).toEqual(phase === "download" ? ["status", "download"] : ["status"]);
		expect(await originalStorage(db).list(id)).toHaveLength(0);
	},
);

test.each(["current", "changed", "rebound"])(
	"keyless detached classification keeps placement private with a %s seal",
	async (phase) => {
		const id = await completed();
		const verification = createSlots(1);
		const waiting = Promise.withResolvers<void>();
		const run = verification.run;
		verification.run = (signal, work) => {
			waiting.resolve();
			return run(signal, work);
		};
		const release = await verification.take(new AbortController().signal);
		try {
			const active = start(true, undefined, verification);
			await Promise.race([waiting.promise, active]);
			expect(calls).toEqual(["status", "download", "download", "download"]);
			if (phase === "changed") await strip(id);
			if (phase === "rebound") await rebindTask(id);
			await worker?.close();
			await active;
		} finally {
			release();
		}
		await providerStore(db).remove("poyo");
		await db.close();
		db = await openRuntimeInstallation(db.directory);
		await start();
		expect((await originalStorage(db).list(id)).map((r) => r.classification)).toEqual(
			Array(3).fill(phase === "current" ? "verified" : "unsupported"),
		);
		expect(
			await db.use((tx) => tx.get(sql`SELECT 1 FROM gallery_positioned WHERE job_id=${id}`)),
		).toBeFalsy();
		expect(calls).toHaveLength(4);
	},
);

test("a layer re-pin during the claim's feed read makes the unused Review stale", async () => {
	const { click } = await ticket();
	let contract = poyoLayerContractDigest;
	const queue = await queueWith({ captureLimits: trial, contracts: () => contract }, async () => {
		contract = "0".repeat(64);
		return {};
	});
	expect(await queue.submit("owner", click)).toMatchObject({ error: "stale" });
	expect(calls).toEqual([]);
});

test.each(["terms", "credential", "task"])(
	"a change to the %s before manifest commit keeps placement private",
	async (change) => {
		const id = await completed();
		const attempt = crypto.randomUUID();
		await db.use((tx) =>
			tx.run(
				sql`UPDATE image_job SET save_attempt=${attempt},save_claimed_at=${now} WHERE id=${id}`,
			),
		);
		const job = await imageJobStore(db).get(id);
		if (!job) throw new Error("Missing claimed layer delivery");
		const save = galleryStorage(db).positionedAttempt(id, attempt, 3, job);
		const bytes = await positionedImages();
		await save.stage(bytes[0], { mime: "image/png", width: 240, height: 160 }, null, {});
		await save.stage(bytes[1], { mime: "image/png", width: 32, height: 16 }, [15, 20, 200, 125], {
			ocr: { text: "test OCR", lines: [] },
		});
		if (change === "terms") await strip(id);
		if (change === "credential") await providerStore(db).remove("poyo");
		if (change === "task")
			await db.use((tx) =>
				tx.run(sql`UPDATE image_job SET task_id='different-task' WHERE id=${id}`),
			);
		expect(await save.publish(() => {})).toBe("fenced");
		expect(
			await db.use((tx) => tx.get(sql`SELECT 1 FROM gallery_positioned WHERE job_id=${id}`)),
		).toBeFalsy();
	},
);

test("a sealed job past the Poyo result window cannot read or retry", async () => {
	const id = await completed();
	await start(true, undefined, undefined, now + 3 * 86400000);
	expect(calls).toEqual([]);
	expect(await worker?.retry(id)).toBe(false);
	expect(await imageJobStore(db).get(id)).toMatchObject({ save_due: null });
});

test("a held composition still classifies the later originals in Jobs", async () => {
	const id = await completed();
	await start(true, undefined, undefined, now, true);
	expect((await imageJobStore(db).get(id))?.save_hold).toBe("unsupported");
	expect((await originalStorage(db).list(id)).map((row) => row.classification)).toEqual([
		"verified",
		"unsupported",
		"verified",
	]);
	expect(await galleryStorage(db).get(id)).toBeNull();
});

test("expired layers settle without a key after guarded capture is disabled", async () => {
	const id = await completed();
	await providerStore(db).remove("poyo");
	await start(false, undefined, undefined, now + 3 * 86_400_000);
	expect(calls).toEqual([]);
	expect(await imageJobStore(db).get(id)).toMatchObject({
		save_due: null,
		save_attempt: null,
		save_tries: 0,
		save_hold: null,
	});
});

test("ordinary Layerize keeps a completion observed during key removal", async () => {
	const id = await acknowledged({});
	const tracker = layerTracking(undefined, async () => {
		await providerStore(db).remove("poyo");
	});
	try {
		await tracker.refresh(id);
		expect(await imageJobStore(db).get(id)).toMatchObject({
			state: "completed",
			completion_seen: 1,
			read_token: null,
			save_due: statusAt,
		});
	} finally {
		await tracker.close();
	}
});

test("Refresh records Layerize completion and cost after Save expires without forwarding links", async () => {
	const id = await acknowledged();
	await db.use((tx) =>
		tx.run(sql`UPDATE image_job SET expires_at=${statusAt},wallet_open=0 WHERE id=${id}`),
	);
	const deliveries: Parameters<DeliveryHandoff>[1][] = [];
	const tracker = layerTracking((_, result) => deliveries.push(result), undefined, {
		credits_amount: 7,
	});
	try {
		await tracker.refresh(id);
		const job = await imageJobStore(db).get(id);
		expect(job).toMatchObject({
			state: "completed",
			expires_at: statusAt,
			read_token: null,
		});
		expect(JSON.parse(job?.billing ?? "null")).toEqual({ status: "reported", credits: "7" });
		expect(deliveries).toEqual([null]);
	} finally {
		await tracker.close();
	}
});
