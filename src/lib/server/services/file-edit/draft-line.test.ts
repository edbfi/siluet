import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { klingSeriesSave, klingSetKey } from "../../../shared/gallery/kling-image-set";
import { slotLabel } from "../../../shared/image-studio/references";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { flashEditOperation } from "../../../shared/media-catalog/registry";
import type { ProviderId } from "../../../shared/providers/connections";
import { draftAssignments } from "../../db/draft-batch";
import { imageJobStore } from "../../db/image-job-store";
import { nanoBindingPrefix } from "../../db/nano-continuation";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import type { UploadOutcome } from "../../providers/file-upload";
import type { RecordInput } from "../diagnostics/redaction";
import { createScratchPool } from "../media-staging/scratch";
import { createStages } from "../media-staging/stages";
import { failSubmitHoldUntilReceipt } from "../queue/submit-hold.fixture";
import { createDraftBatches, type DraftScope } from "./draft-batches";
import { createDraftClaims } from "./draft-claim";
import { createDraftDispatch } from "./draft-dispatch";
import { draftIdentity, type ResolvedDraft } from "./draft-identity";
import { createDraftLine } from "./draft-line";
import { flashMp4Profile } from "./local-mp4";
import type { FileDispatch } from "./request";
import { orderedBody, parsedRequest } from "./request.fixture";

const owner = "runtime";
const now = () => time;
let time: number;
let db: RuntimeInstallation;
let stages: ReturnType<typeof createStages>;
let imageDirectory: string;
let clipDirectory: string;
let pauseRead: (() => Promise<void>) | undefined;
let posts: string[];
let claims: ReturnType<typeof createDraftClaims>;
let batches: ReturnType<typeof createDraftBatches>;
let line: ReturnType<typeof createDraftLine>;
let events: RecordInput[];
let uploads: string[];
let submissions: string[];
let balances: string[];
let scheduled: string[];
let loseAcknowledgement: boolean;
let afterRead: (() => void) | undefined;
let response: (key: string) => Promise<UploadOutcome>;

const ready = (name: string) =>
	({
		kind: "ready",
		url: `https://storage.example.org/${name}`,
		expiresAt: time + 60_000,
	}) as const;
const job = (id: string) => imageJobStore(db).get(id);
const assignments = (id: string) => db.use((tx) => draftAssignments(tx, id));
const live = () =>
	db.use(async (tx) =>
		(
			await tx.all<{ job_id: string }>(
				sql`SELECT job_id FROM draft_member WHERE live=1 ORDER BY job_id`,
			)
		).map((m) => m.job_id),
	);
async function until(done: () => boolean | Promise<boolean>) {
	for (let i = 0; i < 500; i++) {
		if (await done()) return;
		await Bun.sleep(2);
	}
	throw new Error("Dispatch did not settle");
}
const idle = () => until(async () => !(await live()).length);
const gate = (provider: ProviderId, until: number) =>
	db.use((tx) =>
		tx.run(sql`UPDATE provider_gate SET submit_after=${until} WHERE provider=${provider}`),
	);

beforeEach(async () => {
	time = 100;
	db = await openRuntimeInstallation(await createOwnerDirectory());
	const pool = createScratchPool(db);
	await pool.reclaim();
	const image = await pool.scope("image");
	const streamed = await pool.streamed();
	imageDirectory = image.directory;
	clipDirectory = streamed.directory;
	pauseRead = undefined;
	stages = createStages(image, { buffers: 6, streamed, pace: async () => pauseRead?.() });
	batches = createDraftBatches(10, now);
	claims = createDraftClaims(db, stages, owner, batches, now);
	await db.use((tx) =>
		tx.run(
			sql`UPDATE provider_credential SET revision=1,ciphertext='fixture',verified_at=1,seedream=1`,
		),
	);
	loseAcknowledgement = false;
	afterRead = undefined;
	events = [];
	posts = [];
	uploads = [];
	submissions = [];
	balances = [];
	scheduled = [];
	response = async () => ready(String(uploads.length));
	line = createDraftLine(db, owner, batches, claims, (j) => scheduled.push(j.id), {
		now,
		pin: async () => async (url) => {
			posts.push(url);
			throw new Error("Unexpected transport");
		},
		record: (event) => events.push(event),
		balance: async (key) => {
			balances.push(key);
			if (balances.length > 1) afterRead?.();
			return String(100 - balances.length);
		},
		upload: async (_provider, key) => {
			uploads.push(key);
			return response(key);
		},
		edit: async (_provider, key) => {
			submissions.push(key);
			if (loseAcknowledgement) throw new Error("Lost acknowledgement");
			return { kind: "accepted", taskId: key };
		},
		sleep: async (ms) => {
			time += ms;
		},
	});
});
afterEach(async () => {
	await line.close();
	await stages.close();
	await db.close();
	await rm(db.directory, { recursive: true, force: true });
});

async function staged(sizes: number[]) {
	const scope = { owner: "owner", session: "session", composer: crypto.randomUUID(), revision: 1 };
	const mode = { revision: 1, rotated: false, width: 10, height: 20 };
	const slots = [];
	for (const [index, size] of sizes.entries()) {
		const bytes = new Uint8Array(size).fill(index + 1);
		const stage = await stages.put(
			{ ...scope, draft: crypto.randomUUID() },
			{
				...mode,
				bytes,
				digest: createHash("sha256").update(bytes).digest("hex"),
				size,
				mime: "image/png",
				transform: "none",
			},
		);
		slots.push({
			kind: "file",
			role: "reference",
			attachment: String(index),
			stage,
			mode,
			profile: "still",
			uploadContract: "image",
		} as const);
	}
	return { scope, slots };
}
async function request(provider: ProviderId = "poyo", sizes = [3]) {
	const { scope, slots } = await staged(sizes);
	const prompt = "a garden";
	const live = parsedRequest(
		orderedBody(
			{ ...createSeedreamDraft(provider, "edit"), prompt },
			slots.map((s) => s.stage),
		),
	);
	const draft: ResolvedDraft = {
		...live.entry.key,
		credentialRevision: 1,
		contract: null,
		prompt,
		options: {},
		cleaning: { enabled: true, revision: 1 },
		slots,
	};
	return prepareClaim(scope, draft, live);
}

function prepareClaim(scope: DraftScope, draft: ResolvedDraft, live: FileDispatch) {
	const { provider, slots } = draft;
	function review() {
		const result = batches.review(scope, draft);
		if (typeof result === "string") throw new Error(result);
		return result.terms;
	}
	const initial = review();
	return async (job: string, authorize = false) => {
		const terms = authorize ? initial : review();
		const result = await claims.claim(
			{ scope, draft, terms, job, binding: job, acceptUploadCost: true },
			async (tx) => {
				await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,operation,created_at,file_phase,file_owner,file_references,contract)
				VALUES (${job},${job},${provider},1,'{}','submitting',${draft.model},${draft.operation},${time},'waiting',${owner},${slots.length},${draft.contract})`);
				return true;
			},
		);
		if (typeof result === "string" || !("position" in result))
			throw new Error(JSON.stringify(result));
		return {
			job,
			batch: terms.batch,
			key: job,
			draft,
			live,
			fingerprint: draftIdentity(draft).fingerprint,
		};
	};
}

test("a shared Poyo request takes one balance per member, two grants and one model handoff each", async () => {
	const claim = await request("poyo", [2, 3]);
	const first = await claim("first");
	const share = await claim("share");
	await line.add(share);
	expect(uploads).toEqual([]);
	await line.add(first);
	await idle();
	expect(uploads).toEqual(["first", "first"]);
	expect(submissions.sort()).toEqual(["first", "share"]);
	expect(scheduled.sort()).toEqual(["first", "share"]);
	expect(balances.sort()).toEqual(["first", "share"]);
	expect((await job("share"))?.wallet_before).toBe("98");
	expect(
		events
			.filter((e) => e.type === "upload.succeeded")
			.map((e) => [e.ids?.job, e.detail?.position, e.detail?.copy]),
	).toEqual([
		["first", 1, 1],
		["first", 2, 1],
	]);
	expect(stages.buffered).toBe(0);
});

test("Leave before registration transfers authority and keeps cancellation attributed to the reserver", async () => {
	await gate("toapis", 10_000);
	const claim = await request("toapis");
	const first = await claim("first");
	const second = await claim("second", true);
	await line.add(second);
	expect(await line.leave("first")).toBe("left");
	await line.add(first);
	expect(await live()).toEqual(["second"]);
	await gate("toapis", 0);
	await line.wake();
	await idle();
	expect(uploads).toEqual(["second"]);
	expect(submissions).toEqual(["second"]);
	expect(balances).toEqual([]);
	expect(await assignments("first")).toMatchObject([
		{ granted_to: "second", reserved_by: "first", attempts: 1 },
	]);
	expect(events.find((e) => e.type === "upload.started")?.ids?.job).toBe("second");
});

test("the last authorizer leaves and every orphaned reservation gets one event under its original reserver", async () => {
	await gate("toapis", 10_000);
	const claim = await request("toapis", [2, 3]);
	const first = await claim("first");
	await line.add(first);
	await line.add(await claim("second", true));
	await line.add(await claim("share"));
	expect(await line.leave("first")).toBe("left");
	expect(await line.leave("second")).toBe("left");
	await idle();
	expect(await job("share")).toMatchObject({ state: "rejected", file_stop: "cancelled" });
	expect(
		events.map((e) => [e.type, e.ids?.job, e.detail?.position, e.detail?.reason, e.detail?.copy]),
	).toEqual([
		["upload.failed", "first", 1, "cancelled", 1],
		["upload.failed", "first", 2, "cancelled", 1],
	]);
	expect(await claims.transfer({ batch: first.batch, file: 1, copy: 1 })).toBeUndefined();
	expect(uploads).toEqual([]);
});

test("key rotation closes the old text batch even when no file entered the line", async () => {
	const scope = { owner: "owner", session: "session", composer: crypto.randomUUID(), revision: 1 };
	const draft: ResolvedDraft = {
		provider: "poyo",
		credentialRevision: 1,
		model: "model",
		route: "POST /submit",
		operation: "text",
		contract: null,
		prompt: "garden",
		options: {},
		slots: [],
		cleaning: { enabled: true, revision: 1 },
	};
	const plan = batches.review(scope, draft);
	if (typeof plan === "string") throw new Error(plan);
	const member = batches.prepare(scope, draft, plan.terms, "text");
	if (typeof member === "string") throw new Error(member);
	member.commit();
	expect(batches.preview(scope, plan.terms.batch)).not.toBeNull();
	await db.use((tx) =>
		tx.run(sql`UPDATE provider_credential SET revision=2 WHERE provider='poyo'`),
	);
	await line.credentialsChanged();
	expect(batches.preview(scope, plan.terms.batch)).toBeNull();
	expect(batches.prepare(scope, draft, plan.terms, "late")).toBe("changed");
});

test("rotation stops a sharing waiter and a queued job but preserves the granted key through retry", async () => {
	const held = Promise.withResolvers<void>();
	response = async () => {
		if (uploads.length === 1) {
			await held.promise;
			return { kind: "unknown", retry: true };
		}
		return ready("retried");
	};
	try {
		const claim = await request();
		await line.add(await claim("active"));
		await until(() => uploads.length === 1);
		await line.add(await claim("left"));
		await line.add(await claim("waiter"));
		await line.add(await (await request())("pending"));
		expect(await line.leave("active")).toBe("started");
		expect(await line.leave("left")).toBe("left");
		await db.use((tx) =>
			tx.run(sql`UPDATE provider_credential SET revision=2 WHERE provider='poyo'`),
		);
		await line.credentialsChanged();
		for (const id of ["waiter", "pending"])
			expect(await job(id)).toMatchObject({ file_stop: "key-changed" });
		expect(events.filter((e) => e.detail?.reason === "cancelled").map((e) => e.ids?.job)).toEqual([
			"pending",
		]);
	} finally {
		held.resolve();
	}
	await idle();
	expect(uploads).toEqual(["active", "active"]);
	expect(submissions).toEqual(["active"]);
	expect(balances).toEqual(["active"]);
	expect(await assignments("waiter")).toMatchObject([
		{ attempts: 2, uncertain: 1, retries_used: 1 },
	]);
});

test("a pending submit cooldown keeps the draft head waiting while ToAPIs uploads", async () => {
	const head = await (await request("poyo"))("head");
	await failSubmitHoldUntilReceipt(db);
	try {
		await db.recordSubmitCooldown("poyo", time + 60_000);
		await line.add(head);
		await line.add(await (await request("toapis"))("other"));
		expect(await job("head")).toMatchObject({ file_phase: "waiting", dispatch_started_at: null });
		await until(() => uploads.length === 1);
		expect(uploads).toEqual(["other"]);
	} finally {
		await db.use((tx) => tx.run(sql`DROP TRIGGER refused_hold`));
	}
});

test("a cooled head yields the buffer, then an older large head wins before a later small one", async () => {
	const held = Promise.withResolvers<void>();
	response = async (key) => {
		if (key === "busy") await held.promise;
		return ready(key);
	};
	try {
		await gate("poyo", 1000);
		await line.add(await (await request("poyo", [6]))("large"));
		await line.add(await (await request("toapis", [4]))("busy"));
		await until(() => uploads.length === 1);
		time = 1001;
		await line.add(await (await request("toapis", [1]))("small"));
		expect(uploads).toEqual(["busy"]);
		expect(stages.buffered).toBe(4);
	} finally {
		held.resolve();
	}
	await idle();
	expect(uploads).toEqual(["busy", "large", "small"]);
	expect(stages.buffered).toBe(0);
});

test.each([false, true])(
	"a stopped initiator gets one bounded after-read (late %j)",
	async (late) => {
		response = async () => ({ kind: "rejected", reason: "quota" });
		if (late)
			afterRead = () => {
				time += 10_001;
			};
		await line.add(await (await request())("job"));
		await idle();
		expect(balances).toEqual(["job", "job"]);
		expect(await job("job")).toMatchObject({
			wallet_open: 0,
			wallet_before: "99",
			wallet_after: late ? null : "98",
		});
		expect(submissions).toEqual([]);
	},
);

test.each([false, true])(
	"verify every stage at grant and on entry to the buffer, changed after first send %j",
	async (later) => {
		const input = await (await request("poyo", [2, 3]))("job");
		const path = join(imageDirectory, input.live.files[1].stage.handle);
		const change = () => writeFile(path, new Uint8Array([9, 9, 9]));
		if (later)
			response = async () => {
				await change();
				return ready("first");
			};
		else await change();
		await line.add(input);
		await idle();
		expect(uploads.length).toBe(Number(later));
		if (!later) expect(balances).toEqual([]);
		expect(submissions).toEqual([]);
		expect(await job("job")).toMatchObject({
			file_stop: "stage-changed",
			file_stop_slot: 2,
			file_phase: later ? "stored" : "unsent",
		});
	},
);

async function waitingFlash() {
	await gate("toapis", 10_000);
	const scope = { owner: "owner", session: "session", composer: "flash", revision: 1 };
	const mode = {
		revision: 1,
		rotated: false,
		width: 854,
		height: 480,
		mp4: { duration: 4, width: 854, height: 480, codec: "avc1", flash: true },
	} as const;
	const bytes = new Uint8Array(32).fill(7);
	const stage = await stages.put(
		{ ...scope, draft: crypto.randomUUID() },
		{
			...mode,
			mime: "video/mp4",
			transform: "none",
			size: bytes.length,
			async write(file) {
				await file.writeFile(bytes);
				return createHash("sha256").update(bytes).digest("hex");
			},
		},
	);
	const slot = {
		kind: "file",
		role: "reference_video",
		attachment: "source",
		stage,
		mode,
		profile: flashMp4Profile.id,
		uploadContract: flashMp4Profile.id,
	} as const;
	const draft: ResolvedDraft = {
		...flashEditOperation.key,
		credentialRevision: 1,
		contract: null,
		prompt: "Change the sky",
		options: { resolution: "720p", generate_audio: false },
		cleaning: { enabled: true, revision: 1 },
		slots: [slot],
	};
	const claim = prepareClaim(scope, draft, {
		input: { provider: "toapis" },
		video: "toapis",
		save: 15,
		slots: [slot],
		files: [{ position: 1, stage }],
		accepts: () => true,
		build: () => null,
	});
	const input = await claim("flash");
	await line.add(input);
	expect(await job("flash")).toMatchObject({ file_phase: "waiting" });
	return { stage, batch: input.batch, claim };
}

test("a Flash clip changed while waiting gets no upload grant or POST", async () => {
	const { stage, batch, claim } = await waitingFlash();
	await line.add(await claim("share"));
	await writeFile(join(clipDirectory, stage.handle), new Uint8Array(stage.size));
	await gate("toapis", 0);
	await line.wake();
	await idle();
	expect(posts).toEqual([]);
	expect(await assignments("flash")).toMatchObject([
		{ granted_to: null, granted_at: null, attempts: 0, outcome: "cancelled" },
	]);
	for (const id of ["flash", "share"])
		expect(await job(id)).toMatchObject({
			dispatch_started_at: null,
			file_phase: "unsent",
			file_stop: "stage-changed",
			file_stop_slot: 1,
		});
	expect(await claims.transfer({ batch, file: 1, copy: 1 })).toBeUndefined();
	expect(events.map((e) => e.type)).toEqual(["upload.failed"]);
});

async function pauseFlashCheck() {
	const reading = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	pauseRead = async () => {
		pauseRead = undefined;
		reading.resolve();
		await resume.promise;
	};
	await gate("toapis", 0);
	await line.wake();
	await reading.promise;
	return resume.resolve;
}

test("a failed Flash check releases its reservation even if the gate closed meanwhile", async () => {
	const { stage } = await waitingFlash();
	const resume = await pauseFlashCheck();
	try {
		await gate("toapis", 10_000);
		await writeFile(join(clipDirectory, stage.handle), new Uint8Array(stage.size));
	} finally {
		resume();
	}
	await idle();
	expect(await job("flash")).toMatchObject({
		file_stop: "stage-changed",
		dispatch_started_at: null,
	});
	expect(posts).toEqual([]);
});

test("a pending parent read holds no buffer and lets a Poyo upload finish", async () => {
	const id = `${nanoBindingPrefix}uploader`;
	const item = await (await request("toapis", [6]))(id);
	if (item.live.video !== undefined) throw new Error("Missing image draft");
	const hold = Promise.withResolvers<void>();
	let reading = false;
	try {
		await line.add({
			...item,
			live: {
				...item.live,
				nano: {
					id,
					canWait: () => true,
					valid: () => true,
					claim: async () => false,
					allowed: async () => false,
					request: async () => undefined,
					async preflight() {
						reading = true;
						await hold.promise;
						return { reason: "continuation-refused" as const };
					},
				},
			},
		});
		await until(() => reading);
		expect(stages.buffered).toBe(0);
		await line.add(await (await request("poyo", [6]))("image"));
		await until(() => scheduled.includes("image"));
		expect(await job(id)).toMatchObject({ file_phase: "waiting", dispatch_started_at: null });
	} finally {
		hold.resolve();
	}
	await idle();
	expect(uploads).toEqual(["image"]);
	expect(await job(id)).toMatchObject({ file_stop: "continuation-refused" });
});

test("a Flash check lets the other provider run and rechecks the credential before granting", async () => {
	const { batch } = await waitingFlash();
	const image = await (await request())("image");
	const resume = await pauseFlashCheck();
	try {
		await line.add(image);
		await until(() => scheduled.includes("image"));
		expect(await job("flash")).toMatchObject({ file_phase: "waiting", dispatch_started_at: null });
		await db.use((tx) =>
			tx.run(sql`UPDATE provider_credential SET revision=2 WHERE provider='toapis'`),
		);
	} finally {
		resume();
	}
	await idle();
	expect(await job("flash")).toMatchObject({ file_stop: "key-changed", dispatch_started_at: null });
	expect(await claims.transfer({ batch, file: 1, copy: 1 })).toBeUndefined();
	expect(posts).toEqual([]);
});

test("shutdown drains one active shared upload and interrupts a waiting reservation", async () => {
	const held = Promise.withResolvers<UploadOutcome>();
	response = () => held.promise;
	const claim = await request();
	await line.add(await claim("active"));
	await until(() => uploads.length === 1);
	await line.add(await claim("dependent"));
	await line.add(await (await request())("later"));
	const closing = line.close();
	held.resolve({ kind: "unknown", retry: true });
	await closing;
	expect(await live()).toEqual([]);
	expect(uploads).toEqual(["active"]);
	expect(submissions).toEqual([]);
	expect(await job("later")).toMatchObject({ file_stop: "interrupted", file_phase: "unsent" });
	for (const id of ["active", "dependent"]) {
		expect(await job(id)).toMatchObject({ file_phase: "upload-unknown", state: "unknown" });
		expect(await assignments(id)).toMatchObject([{ attempts: 1, uncertain: 1 }]);
	}
	expect(stages.buffered).toBe(0);
});

test("a lost model acknowledgement after an uncertain upload never resubmits", async () => {
	const claim = await request();
	const first = await claim("first");
	const share = await claim("share");
	response = async () =>
		uploads.length === 1 ? { kind: "unknown", retry: true } : ready("shared");
	loseAcknowledgement = true;
	await line.add(share);
	await line.add(first);
	await idle();
	await line.wake();
	expect(uploads).toEqual(["first", "first"]);
	expect(submissions.sort()).toEqual(["first", "share"]);
	expect(scheduled.sort()).toEqual(["first", "share"]);
	expect(await job("share")).toMatchObject({ state: "unknown", file_phase: "edit-unknown" });
	expect(await assignments("share")).toMatchObject([{ attempts: 2, uncertain: 1, used: 1 }]);
	expect(balances.sort()).toEqual(["first", "share"]);
});

test("expiry while queued for a later grant cancels it and reports the original receipt once", async () => {
	const claim = await request("poyo", [1, 2]);
	const first = await claim("first");
	const share = await claim("share");
	response = async () => {
		await gate("poyo", 100_000);
		return ready("first");
	};
	await line.add(share);
	await line.add(first);
	await until(async () => (await assignments("first"))[0]?.outcome === "stored");
	time += 60_001;
	await line.wake();
	await idle();
	expect(uploads).toEqual(["first"]);
	expect(submissions).toEqual([]);
	expect(await job("share")).toMatchObject({ file_stop: "expired-link" });
	expect(
		events
			.filter((e) => e.detail?.reason === "expired")
			.map((e) => [e.ids?.job, e.detail?.position, e.detail?.copy]),
	).toEqual([["first", 1, 1]]);
	expect(events.filter((e) => e.detail?.reason === "cancelled").length).toBe(1);
});

test("two reused receipts expiring after the initiator finishes each report once under their grant", async () => {
	const claim = await request("poyo", [1, 2]);
	const reserver = await claim("reserver");
	const first = await claim("first", true);
	expect(await line.leave("reserver")).toBe("left");
	await line.add(reserver);
	await line.add(first);
	await idle();
	const second = await claim("second");
	const third = await claim("third");
	expect(await assignments("second")).toMatchObject([
		{ granted_to: "first", reserved_by: "reserver" },
		{ granted_to: "first", reserved_by: "reserver" },
	]);
	time += 60_001;
	await line.add(second);
	await line.add(third);
	await idle();
	expect(uploads).toEqual(["first", "first"]);
	expect(submissions).toEqual(["first"]);
	for (const jobId of ["second", "third"])
		expect(await job(jobId)).toMatchObject({ file_stop: "expired-link" });
	expect(events.filter((e) => e.type === "upload.failed")).toMatchObject([
		{ ids: { job: "first" }, detail: { position: 1, copy: 1, reason: "expired" } },
		{ ids: { job: "first" }, detail: { position: 2, copy: 1, reason: "expired" } },
	]);
});

test("retirement of a different copy preserves a stopped owner's active grant for its share-only waiter", async () => {
	const claim = await request("poyo", [2, 3]);
	const first = await claim("first");
	const held = Promise.withResolvers<void>();
	response = async () => {
		if (uploads.length === 1) return ready("first");
		if (uploads.length === 2) {
			await held.promise;
			return { kind: "unknown", retry: true };
		}
		return ready(String(uploads.length));
	};
	try {
		await line.add(first);
		await until(() => uploads.length === 2);
		await createDraftDispatch(db, owner, batches, claims, now).reconcile({
			kind: "unreadable",
			key: { batch: first.batch, file: 1, copy: 1 },
		});
		expect(await job("first")).toMatchObject({ state: "rejected", file_stop: "unusable" });
		const replacement = await claim("replacement");
		await line.add(replacement);
		expect(await live()).toEqual(["first", "replacement"]);
	} finally {
		held.resolve();
	}
	await idle();
	expect(uploads).toEqual(["first", "first", "first", "replacement"]);
	expect(submissions).toEqual(["replacement"]);
	expect(await assignments("replacement")).toMatchObject([
		{ file: 1, copy: 2, used: 1 },
		{ file: 2, copy: 1, used: 1, granted_to: "first", attempts: 2, uncertain: 1 },
	]);
	expect(balances).toEqual(["first", "replacement"]);
});

test("a model-only member facing an existing cooldown stops without another wallet read or POST", async () => {
	const claim = await request();
	await line.add(await claim("first"));
	await idle();
	await gate("poyo", 60_000);
	await line.add(await claim("share"));
	await idle();
	expect(await job("share")).toMatchObject({ state: "rejected", file_stop: "cooldown" });
	expect(uploads).toEqual(["first"]);
	expect(submissions).toEqual(["first"]);
	expect(balances).toEqual(["first"]);
});

test("a local failure persisting the model acknowledgement recovers uncertainty without resending", async () => {
	await db.use((tx) =>
		tx.run(sql`CREATE TRIGGER lose_ack BEFORE UPDATE OF task_id ON image_job
		WHEN NEW.task_id IS NOT NULL BEGIN SELECT RAISE(ABORT,'storage'); END`),
	);
	await line.add(await (await request("toapis"))("job"));
	await idle();
	expect(uploads).toEqual(["job"]);
	expect(submissions).toEqual(["job"]);
	expect(await job("job")).toMatchObject({ state: "unknown", file_phase: "edit-unknown" });
	expect(scheduled).toEqual(["job"]);
});

test("a failed transfer settlement recovers its marker once and unblocks the next grant", async () => {
	await db.use((tx) =>
		tx.run(sql`CREATE TRIGGER lose_receipt BEFORE UPDATE OF outcome ON draft_copy
		WHEN NEW.outcome='stored' AND NEW.granted_to='lost' BEGIN SELECT RAISE(ABORT,'storage'); END`),
	);
	await line.add(await (await request("toapis"))("lost"));
	await line.add(await (await request("toapis"))("next"));
	await idle();
	expect(uploads).toEqual(["lost", "next"]);
	expect(submissions).toEqual(["next"]);
	expect(events.filter((e) => e.ids?.job === "lost").map((e) => e.type)).toEqual([
		"upload.started",
		"upload.succeeded",
	]);
	expect(await assignments("lost")).toMatchObject([
		{ outcome: "unknown", attempts: 1, uncertain: 1 },
	]);
	expect(stages.buffered).toBe(0);
});

test("a receipt already unusable at upload has only one terminal event", async () => {
	response = async () => ({ kind: "stored", reason: "expired-link" });
	await line.add(await (await request())("job"));
	await idle();
	expect(events.filter((e) => e.type === "upload.failed")).toHaveLength(1);
});

test("a committed reservation can shut down before the caller registers it", async () => {
	await (await request())("job");
	await line.close();
	expect(await job("job")).toMatchObject({ state: "rejected", file_stop: "interrupted" });
	expect(await live()).toEqual([]);
	expect(uploads).toEqual([]);
});

test("the two provider slots run in parallel within the shared buffer and reuse needs no slot", async () => {
	const held = Promise.withResolvers<void>();
	const reuse = await request();
	await line.add(await reuse("original"));
	await idle();
	response = async (key) => {
		await held.promise;
		return ready(key);
	};
	try {
		await line.add(await (await request())("one"));
		await line.add(await (await request("toapis"))("two"));
		await until(() => uploads.length === 3);
		expect(stages.buffered).toBe(6);
		await line.add(await reuse("reused"));
		await until(() => scheduled.includes("reused"));
		expect(uploads).toEqual(["original", "one", "two"]);
		expect(stages.buffered).toBe(6);
	} finally {
		held.resolve();
	}
	await idle();
	expect(stages.buffered).toBe(0);
});

test("a sharing-only Poyo member cannot use a receipt with missing expiry", async () => {
	const claim = await request();
	const first = await claim("first");
	const share = await claim("share");
	response = async () => ({ kind: "ready", url: "https://storage.example.org/first" });
	await line.add(share);
	await line.add(first);
	await idle();
	expect(uploads).toEqual(["first"]);
	expect(balances).toEqual(["first"]);
	expect(submissions).toEqual(["first"]);
	expect(await job("share")).toMatchObject({ state: "rejected", file_stop: "unusable" });
	expect(events.filter((e) => e.type === "upload.failed")).toHaveLength(0);
});

test("an unsuccessful wallet write does not repeat the closing read", async () => {
	await db.use((tx) =>
		tx.run(sql`CREATE TRIGGER lose_wallet BEFORE UPDATE OF wallet_after ON image_job
		WHEN NEW.wallet_after='98' BEGIN SELECT RAISE(ABORT,'storage'); END`),
	);
	response = async () => ({ kind: "rejected", reason: "quota" });
	await line.add(await (await request())("job"));
	await idle();
	expect(balances).toEqual(["job", "job"]);
	expect(await job("job")).toMatchObject({ wallet_open: 0, wallet_after: null });
});

for (const operation of ["reference-image-edit", klingSetKey.operation])
	test(`a shared element copy colliding with link 17 stops both members at 31 (${operation})`, async () => {
		const {
			scope,
			slots: [file],
		} = await staged([3]);
		const operationKey = { ...klingSetKey, operation };
		const elements = { references: 3, elementViews: [4, 4, 4, 4, 4, 4, 4] };
		const slots = Array.from({ length: 31 }, (_, i) => {
			const role = slotLabel(i + 1, elements);
			return i === 30
				? { ...file, role }
				: { kind: "url" as const, role, url: ready(String(i + 1)).url };
		});
		const draft = {
			...operationKey,
			credentialRevision: 1,
			prompt: "a garden",
			options: {},
			cleaning: { enabled: true, revision: 1 },
			slots,
			contract: JSON.stringify({
				v: 1,
				adapter: "poyo-image-v1",
				...(operation === klingSetKey.operation && { save: klingSeriesSave(2) }),
				operationKey,
				references: 31,
				sources: elements,
			}),
		};
		const claim = prepareClaim(scope, draft, {
			input: { provider: "poyo" },
			slots,
			files: [{ position: 31, stage: file.stage }],
			elements,
			accepts: () => false,
			build: () => null,
		});
		response = async () => ready("17");
		const first = await claim("first");
		await line.add(await claim("share"));
		await line.add(first);
		await idle();
		expect(uploads).toEqual(["first"]);
		expect(submissions).toEqual([]);
		for (const id of ["first", "share"])
			expect(await job(id)).toMatchObject({
				state: "rejected",
				file_references: 31,
				file_stop: "duplicate",
				file_stop_slot: 31,
				file_other_slot: 17,
			});
		expect(events.find((e) => e.type === "upload.failed")?.detail).toMatchObject({
			position: 31,
			role: "@Element7 angle 3",
		});
	});
