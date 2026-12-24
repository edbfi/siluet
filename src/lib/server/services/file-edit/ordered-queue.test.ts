import { afterEach, expect, spyOn, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SQL, StringChunk, sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { filePlaceholder } from "../../../shared/image-studio/file-edit";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import type { SeedreamProvider } from "../../../shared/image-studio/seedream-options";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import type { MediaDescriptor } from "../../../shared/media-staging/descriptor";
import { draftAssignments } from "../../db/draft-batch";
import { draftQueue, eligibleDraftGrant } from "../../db/draft-dispatch";
import { fileAttemptStore, type PreGrantStop } from "../../db/file-attempt";
import { imageJobStore } from "../../db/image-job-store";
import type { Installation } from "../../db/installation";
import { claimOwner, revokeSession } from "../../db/owner-session.fixture";
import * as promptStorage from "../../db/prompt-storage";
import { readUploadHold } from "../../db/provider-gate";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { interpretPoyoUpload } from "../../providers/poyo/upload";
import { UploadTransportError } from "../../providers/upload-post";
import { createActivity } from "../activity/activity";
import { readLog } from "../diagnostics/log";
import { createDiagnostics } from "../diagnostics/recorder";
import type { RecordInput } from "../diagnostics/redaction";
import { createJobTracking } from "../jobs/tracking";
import { type StageOptions, stageIdleMs } from "../media-staging/stages";
import type { PromptClaims } from "../prompts/claims";
import { failSubmitHoldUntilReceipt } from "../queue/submit-hold.fixture";
import { acceptedFileBinding, r1bReviewSignature, signedSlots } from "./accepted-binding";
import { fileDispatcher } from "./dispatch";
import { createDraftBatches } from "./draft-batches";
import { inClaim } from "./in-claim.fixture";
import { projectPending } from "./pending";
import { createFileQueue } from "./queue";
import { type FileRequest, parseFileRequest } from "./request";
import { bodyOf, clickFor, orderedBody, parsedRequest } from "./request.fixture";
import { openTestStages } from "./stages.fixture";
import { sendFileEdit } from "./submission";
import { uploadFile } from "./transfer";
import { createUploadProgress } from "./upload-progress";
import { recordUploadLine } from "./waiting-line";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const step of cleanup.splice(0).reverse()) await step();
});
const owner = { owner: "creator", session: "session-digest" };
const url = "https://images.example.com/middle.png";

type Harness = Awaited<ReturnType<typeof harness>>;
async function harness(
	provider: SeedreamProvider,
	{
		stages: stageOptions,
		wrap = (db) => db,
		hold,
		readCleaning,
		shutdown,
		prompts,
		record,
		drafts = false,
		advanceUploadWaits = false,
		dispatch,
	}: {
		stages?: StageOptions;
		wrap?: (db: Installation) => Installation;
		hold?: Promise<void> | ((bytes: Uint8Array) => Promise<void> | undefined);
		readCleaning?: () => Promise<{ enabled: boolean; revision: number }>;
		shutdown?: AbortSignal;
		prompts?: PromptClaims;
		record?: (event: RecordInput) => void;
		drafts?: boolean;
		advanceUploadWaits?: boolean;
		dispatch?: Parameters<typeof fileDispatcher>[3];
	} = {},
) {
	const root = await createOwnerDirectory();
	cleanup.push(() => rm(root, { recursive: true, force: true }));
	const db = await openRuntimeInstallation(root);
	cleanup.push(() => db.close());
	const stages = await openTestStages(db, stageOptions);
	cleanup.push(() => stages.close());
	let clock = Date.now();
	const credentials = providerStore(db);
	await claimOwner(db, owner.owner, owner.session, clock);
	await credentials.save("poyo", "reviewed-key", clock, true, 0);
	await credentials.save("toapis", "reviewed-key", clock, true, 0, false, ["doubao-seedream-5-5"]);
	const uploads: number[][] = [];
	const edits: string[][] = [];
	const settled: Promise<unknown>[] = [];
	const options: NonNullable<Parameters<typeof fileDispatcher>[3]> = {
		now: () => clock,
		...(advanceUploadWaits && {
			sleep: async (ms: number) => {
				clock += ms;
			},
		}),
		pin: async () => async () => {
			throw new Error("unexpected transport");
		},
		balance: async () => "10",
		async upload(_provider, _key, _stage, bytes) {
			if (!(bytes instanceof Uint8Array)) throw new Error("Expected a buffered image.");
			uploads.push([...bytes]);
			await (typeof hold === "function" ? hold(bytes) : hold);
			return { kind: "ready", url: `https://storage.example.org/${uploads.length}` };
		},
		async edit(_provider, _key, wire) {
			const body = wire.body as { image_urls?: string[]; input?: { image_urls: string[] } };
			edits.push(body.input?.image_urls ?? body.image_urls ?? []);
			return { kind: "accepted", taskId: "task" };
		},
		...(record && { record }),
		...dispatch,
	};
	const dispatcher = fileDispatcher(db, "runtime", () => {}, options);
	const open = async (installation: Installation, signal?: AbortSignal) => {
		const opened = await createFileQueue(
			installation,
			"runtime",
			stages,
			credentials.credential,
			drafts
				? { batches: createDraftBatches(8, () => clock), schedule: () => {}, options }
				: (...args) => {
						const work = dispatcher(...args);
						settled.push(work);
						return work;
					},
			{
				loadFeeds: async () => ({}),
				now: () => clock,
				...(readCleaning && { readCleaning }),
				...(signal && { shutdown: signal }),
				...(prompts && { prompts }),
				...(record && { record }),
			},
		);
		cleanup.push(() => opened.close());
		return opened;
	};
	const queue = await open(wrap(db), shutdown);
	const stage = (...values: number[]) => {
		const bytes = new Uint8Array(values);
		return stages.put(
			{ ...owner, draft: crypto.randomUUID() },
			{
				bytes,
				digest: createHash("sha256").update(bytes).digest("hex"),
				size: bytes.length,
				mime: "image/png",
				transform: "none",
				revision: 0,
				rotated: false,
				width: 1,
				height: 1,
			},
			drafts ? { generation: 1 } : {},
		);
	};
	const request = (references: (MediaDescriptor | string)[], target = provider) =>
		parsedRequest(
			orderedBody({ ...createSeedreamDraft(target, "edit"), prompt: "Blend them" }, references),
		);
	const review = async (live: FileRequest) => {
		const terms = await queue.review(owner, live);
		if (!("token" in terms)) throw new Error(`Review refused: ${JSON.stringify(terms)}`);
		return { terms, click: clickFor(live, terms) };
	};
	return {
		db,
		stages,
		queue,
		uploads,
		edits,
		settled,
		stage,
		request,
		review,
		/** A new admission over the same storage and staged copies, as after a restart. */
		reopen: () => open(db),
		advance: (ms: number) => {
			clock += ms;
		},
		now: () => clock,
	};
}
const jobs = (h: Harness) => imageJobStore(h.db).list();

function draftReviews(
	h: Harness,
	references: (MediaDescriptor | string)[],
	provider?: SeedreamProvider,
) {
	const editor = {
		composer: crypto.randomUUID(),
		revision: 1,
		attachments: references.flatMap((reference) =>
			typeof reference === "string" ? [] : [crypto.randomUUID()],
		),
	};
	const scope = { ...owner, batch: editor };
	return async () => {
		const live = h.request(references, provider);
		const result = await h.queue.review(scope, live);
		if (!("token" in result) || !result.batch) throw new Error("Missing draft Review");
		const click = clickFor(live, result);
		return {
			click,
			disclosure: result.editDisclosure.join(" "),
			batch: result.batch,
			accepted: {
				...owner,
				batch: {
					...editor,
					terms: result.batch.terms,
					acceptUploadCost: result.batch.terms.requiresUploadConsent,
				},
			},
		};
	};
}

function trackFailure(h: Harness, task = "task") {
	const tracking = createJobTracking(h.db, providerStore(h.db), {
		now: h.now,
		random: () => 0,
		commitUnreadable: h.queue.commitUnreadable,
		fetch: async () =>
			Response.json({
				id: task,
				status: "failed",
				error: { reason: "reference_media_unreadable", message: url },
			}),
		scheduleRead: () => () => {},
	});
	cleanup.push(async () => {
		await tracking.close();
	});
	h.advance(5000);
	return tracking;
}

async function submittedDraft(h: Harness, references?: MediaDescriptor[]) {
	const store = imageJobStore(h.db);
	const review = draftReviews(h, references ?? [await h.stage(1)]);
	const first = await review();
	const claimed = await h.queue.submit(first.accepted, first.click);
	if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));
	const id = claimed.jobId;
	await until(async () => (await store.get(id))?.state === "waiting");
	return { id, store, review, first, claimed };
}

test("a task failure naming no position leaves both distinct uploaded references eligible", async () => {
	const h = await harness("toapis", { drafts: true });
	const { id, store, review } = await submittedDraft(h, [await h.stage(1), await h.stage(2)]);
	await trackFailure(h).refresh(id);
	expect(await store.get(id)).toMatchObject({
		state: "failed",
		failure_reason: "reference_media_unreadable",
	});
	expect((await review()).batch.status).toEqual(["no-expiry", "no-expiry"]);
	expect(h.uploads).toEqual([[1], [2]]);
	expect(h.edits).toHaveLength(1);
});

test("a verified unreadable reference invalidates reuse and needs signed replacement consent", async () => {
	const h = await harness("toapis", { drafts: true });
	const { review, first, claimed, id } = await submittedDraft(h);
	const stale = await review();
	expect(stale.batch.status).toEqual(["no-expiry"]);
	await trackFailure(h).refresh(id);
	expect(await imageJobStore(h.db).get(id)).toMatchObject({
		state: "failed",
		failure_reason: "reference_media_unreadable",
	});
	expect(await h.db.use((tx) => draftAssignments(tx, id))).toMatchObject([
		{ used: 1, retired: "unreadable" },
	]);
	expect(await h.queue.submit(stale.accepted, stale.click)).toEqual({
		error: "changed",
		categories: ["batch"],
	});
	expect(await h.queue.submit(first.accepted, first.click)).toEqual(claimed);
	const replacement = await review();
	expect(replacement.batch).toMatchObject({
		position: 2,
		status: ["replace"],
		terms: {
			batch: first.batch.terms.batch,
			requiresUploadConsent: true,
			slots: [{ position: 1, copy: 2, transfer: "unreadable" }],
		},
	});
	const { batch } = replacement.accepted;
	expect(
		await h.queue.submit(
			{ ...owner, batch: { ...batch, acceptUploadCost: false } },
			replacement.click,
		),
	).toEqual({ error: "stale" });
	expect(await h.queue.submit(replacement.accepted, stale.click)).toEqual({ error: "invalid" });
	expect(await jobs(h)).toHaveLength(1);
	expect(h.uploads).toEqual([[1]]);
	expect(h.edits).toHaveLength(1);
	expect(await h.queue.submit(replacement.accepted, replacement.click)).toHaveProperty("jobId");
	await until(() => h.edits.length === 2);
	expect(h.uploads).toEqual([[1], [1]]);
	expect(h.edits).toEqual([["https://storage.example.org/1"], ["https://storage.example.org/2"]]);
});

test.each([true, false])(
	"tracked retirement races a second handoff (sent first %j)",
	async (sent) => {
		const blocked = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		let posts = 0;
		async function pause() {
			blocked.resolve();
			await release.promise;
		}
		const h = await harness("toapis", {
			drafts: true,
			dispatch: {
				pin: async () => {
					if (!sent && posts === 1) await pause();
					return async () => {
						throw new Error("Unexpected transport");
					};
				},
				edit: async () => {
					if (++posts === 2 && sent) await pause();
					return { kind: "accepted", taskId: posts === 1 ? "task" : "second" };
				},
			},
		});
		const { review, store, id } = await submittedDraft(h);
		const reuse = await review();
		const next = await h.queue.submit(reuse.accepted, reuse.click);
		if (!("jobId" in next)) throw new Error(JSON.stringify(next));
		try {
			await blocked.promise;
			await trackFailure(h).refresh(id);
			expect(await h.db.use((tx) => draftAssignments(tx, next.jobId))).toMatchObject([
				{ used: Number(sent), retired: "unreadable" },
			]);
		} finally {
			release.resolve();
		}
		await until(async () => (await store.get(next.jobId))?.state !== "submitting");
		expect(await store.get(next.jobId)).toMatchObject(
			sent
				? { state: "waiting", task_id: "second" }
				: { state: "rejected", file_phase: "unsent", file_stop: "unusable" },
		);
		expect(posts).toBe(sent ? 2 : 1);
		expect(h.uploads).toEqual([[1]]);
	},
);

test("a failed retirement transaction rolls back task status and leaves the open receipt intact", async () => {
	const h = await harness("toapis", { drafts: true });
	const { review, store, id } = await submittedDraft(h);
	await trackFailure(h, "other-task").refresh(id);
	expect(await store.get(id)).toMatchObject({ state: "waiting", failure_reason: null });
	expect((await review()).batch.status).toEqual(["no-expiry"]);
	await h.db.use((tx) =>
		tx.run(sql`CREATE TRIGGER lose_retirement BEFORE UPDATE OF retired ON draft_copy
		WHEN NEW.retired='unreadable' BEGIN SELECT RAISE(ABORT,'storage'); END`),
	);
	h.advance(5000);
	await expect(trackFailure(h).refresh(id)).rejects.toThrow();
	expect(await store.get(id)).toMatchObject({ state: "waiting", failure_reason: null });
	expect((await review()).batch.status).toEqual(["no-expiry"]);
	expect(h.uploads).toEqual([[1]]);
	expect(h.edits).toHaveLength(1);
});

test("a late failed task keeps the expiry reason of a receipt already due for replacement", async () => {
	let expiry = 0;
	const h = await harness("toapis", {
		drafts: true,
		dispatch: {
			upload: async () => ({
				kind: "ready",
				url: "https://storage.example.org/1",
				expiresAt: expiry,
			}),
		},
	});
	expiry = h.now() + 1000;
	const { review, id } = await submittedDraft(h);
	const tracker = trackFailure(h);
	const replacement = await review();
	expect(replacement.batch.terms.slots[0].transfer).toBe("expired");
	await tracker.refresh(id);
	expect(await h.queue.submit(replacement.accepted, replacement.click)).toHaveProperty("jobId");
});

test("ToAPIs rotation closes the batch and stops waiters while a granted retry keeps its host and key", async () => {
	const release = Promise.withResolvers<void>();
	const upload = "https://api.toapis.com/v1/uploads/images";
	const edit = "https://api.toapis.com/v1/images/generations";
	const calls: unknown[] = [];
	const h = await harness("toapis", {
		drafts: true,
		advanceUploadWaits: true,
		dispatch: {
			upload: uploadFile,
			edit: sendFileEdit,
			pin: async (endpoint) => async (url, init) => {
				calls.push([endpoint, url, new Headers(init.headers).get("authorization"), init.redirect]);
				if (url === edit) return Response.json({ id: "approved" });
				await new Response(init.body).arrayBuffer();
				if (calls.length === 1) {
					await release.promise;
					return new Response(null, { status: 503 });
				}
				return Response.json({
					success: true,
					data: {
						id: "stored",
						url: "https://storage.example.org/ref",
						mime_type: "image/png",
						size: 1,
					},
				});
			},
		},
	});
	const review = draftReviews(h, [url, await h.stage(1)]);
	const first = await review();
	const claimed = await h.queue.submit(first.accepted, first.click);
	if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));
	try {
		await until(() => calls.length === 1);
		const sharing = await review();
		const waiter = await h.queue.submit(sharing.accepted, sharing.click);
		if (!("jobId" in waiter)) throw new Error(JSON.stringify(waiter));
		expect(
			await providerStore(h.db).save("toapis", "replacement", h.now(), true, 1, false, [
				"doubao-seedream-5-5",
			]),
		).toBe(true);
		await h.queue.credentialsChanged();
		expect(await imageJobStore(h.db).get(waiter.jobId)).toMatchObject({
			file_stop: "key-changed",
			file_phase: "unsent",
		});
	} finally {
		release.resolve();
	}
	await until(async () => (await imageJobStore(h.db).get(claimed.jobId))?.task_id === "approved");
	const fresh = await review();
	expect(fresh.batch.terms.batch).not.toBe(first.batch.terms.batch);
	expect(fresh.batch.terms.requiresUploadConsent).toBeTrue();
	expect(await h.queue.submit(first.accepted, first.click)).toEqual(claimed);
	expect(calls).toEqual(
		[upload, upload, edit].map((endpoint) => [endpoint, endpoint, "Bearer reviewed-key", "error"]),
	);
});

test("two signed ToAPIs Reviews reuse one upload, recheck consent and replay the first claim", async () => {
	const grant = Promise.withResolvers<void>();
	const h = await harness("toapis", { drafts: true, hold: grant.promise });
	const stage = await h.stage(1, 2);
	const review = draftReviews(h, [url, stage]);
	expect(stage.generation).toBe(1);
	expect(signedSlots(h.request([url, stage]).slots)[1]).toHaveProperty("generation", 1);
	const first = await review();
	expect(first.batch).toMatchObject({
		position: 1,
		status: ["upload"],
		terms: { requiresUploadConsent: true, slots: [{ position: 2, copy: 1, transfer: "first" }] },
	});
	expect(await h.queue.submit(owner, first.click)).toEqual({ error: "invalid" });
	expect(
		await h.queue.submit(
			{ ...owner, batch: { ...first.accepted.batch, acceptUploadCost: false } },
			first.click,
		),
	).toEqual({ error: "stale" });
	expect(h.uploads).toEqual([]);
	const claimed = await h.queue.submit(first.accepted, first.click);
	if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));
	try {
		for (let n = 0; n < 100 && !h.uploads.length; n++) await Bun.sleep(5);
		expect(h.uploads).toEqual([[1, 2]]);
		const sharing = await review();
		expect(sharing.batch.status).toEqual(["in-progress"]);
		const waiter = await h.queue.submit(sharing.accepted, sharing.click);
		if (!("jobId" in waiter)) throw new Error(JSON.stringify(waiter));
		expect(await h.queue.leave(waiter.jobId)).toBe("left");
		expect(await h.queue.leave(claimed.jobId)).toBe("started");
		expect(h.edits).toHaveLength(0);
	} finally {
		grant.resolve();
	}
	for (let n = 0; n < 100 && !h.edits.length; n++) await Bun.sleep(5);
	expect(h.edits).toHaveLength(1);
	// A confirmed failure could refer to the public link or the uploaded file.
	const store = imageJobStore(h.db);
	await until(async () => (await store.get(claimed.jobId))?.state === "waiting");
	await trackFailure(h).refresh(claimed.jobId);
	expect(await store.get(claimed.jobId)).toMatchObject({
		state: "failed",
		failure_reason: "reference_media_unreadable",
	});
	const second = await review();
	expect(second.batch).toMatchObject({
		position: 3,
		status: ["no-expiry"],
		terms: {
			batch: first.batch.terms.batch,
			requiresUploadConsent: false,
			slots: [{ position: 2, copy: 1, transfer: "share" }],
		},
	});
	expect(second.disclosure).toContain("reuses");
	expect(second.disclosure).not.toContain("Queue first uploads");
	expect(second.disclosure).not.toContain("releases its copy after the transfer");
	expect(await h.queue.review(owner, h.request([url, stage]))).toMatchObject({ error: "stale" });
	const next = await h.queue.submit(second.accepted, second.click);
	expect(next).toHaveProperty("jobId");
	expect(next).not.toEqual(claimed);
	for (let n = 0; n < 100 && h.edits.length < 2; n++) await Bun.sleep(5);
	expect(h.uploads).toEqual([[1, 2]]);
	expect(h.edits).toEqual(Array(2).fill([url, "https://storage.example.org/1"]));
	await h.queue.close();
	const restarted = await h.reopen();
	expect(await restarted.submit(first.accepted, first.click)).toEqual(claimed);
	expect(
		await restarted.submit(
			{ ...owner, batch: { ...first.accepted.batch, acceptUploadCost: false } },
			first.click,
		),
	).toEqual({ error: "invalid" });
	expect(h.edits).toHaveLength(2);
});

for (const provider of ["poyo", "toapis"] as const)
	test(`${provider}: file, URL, file uploads each file once in order, then one edit`, async () => {
		const h = await harness(provider);
		const live = h.request([await h.stage(1, 2), url, await h.stage(3, 4, 5)]);
		const { terms, click } = await h.review(live);
		expect(terms.files.map(({ position }) => position)).toEqual([1, 3]);
		expect(terms.token.startsWith("file3.")).toBeTrue();
		const queued = await h.queue.submit(owner, click);
		if (!("jobId" in queued)) throw new Error(JSON.stringify(queued));
		await Promise.all(h.settled);
		expect(h.uploads).toEqual([
			[1, 2],
			[3, 4, 5],
		]);
		expect(h.edits).toEqual([
			["https://storage.example.org/1", url, "https://storage.example.org/2"],
		]);
		expect(await imageJobStore(h.db).get(queued.jobId)).toMatchObject({
			file_phase: "edit-recorded",
			file_references: 3,
		});
		expect(
			await h.db.use((db) =>
				db.all(sql`SELECT position,outcome FROM file_slot WHERE job_id=${queued.jobId}`),
			),
		).toEqual([
			{ position: 1, outcome: "stored" },
			{ position: 3, outcome: "stored" },
		]);
		// The exact Retry replays the job with nothing sent.
		expect(await h.queue.submit(owner, click)).toEqual(queued);
		expect(h.uploads).toHaveLength(2);
	});

for (const [provider, window] of [
	["poyo", 300_000],
	["toapis", 300_000],
] as const)
	test(`${provider}: a file claim and its acknowledgement record the ${window / 1000} s image window`, async () => {
		const release = Promise.withResolvers<void>();
		const h = await harness(provider, { hold: release.promise });
		const { click } = await h.review(h.request([await h.stage(1)]));
		const queued = await h.queue.submit(owner, click);
		if (!("jobId" in queued)) throw new Error(JSON.stringify(queued));
		const windows = () =>
			h.db.use((db) =>
				db.get(sql`SELECT poll_deadline-created_at AS claim,
					poll_deadline-submission_recorded_at AS acknowledged FROM image_job WHERE id=${queued.jobId}`),
			);
		const claimed = await windows();
		h.advance(3_000);
		release.resolve();
		await Promise.all(h.settled);
		expect(claimed).toEqual({ claim: window, acknowledged: null });
		expect(await imageJobStore(h.db).get(queued.jobId)).toMatchObject({ state: "waiting" });
		expect(await windows()).toMatchObject({ acknowledged: window });
	});

test("a file over Poyo.ai's limit is refused at Review and Queue with its position and no call", async () => {
	const h = await harness("poyo");
	const big = new Uint8Array(10_000_001);
	const small = await h.stage(1);
	const large = await h.stages.put(
		{ ...owner, draft: crypto.randomUUID() },
		{
			bytes: big,
			digest: createHash("sha256").update(big).digest("hex"),
			size: big.length,
			mime: "image/png",
			transform: "none",
			revision: 0,
			rotated: false,
			width: 1,
			height: 1,
		},
	);
	const live = h.request([small, url, large]);
	const refused = {
		error: "limit",
		provider: "poyo",
		limit: 10_000_000,
		size: 10_000_001,
		position: 3,
	} as const;
	expect(await h.queue.review(owner, live)).toEqual(refused);
	expect(
		await h.queue.submit(owner, {
			...live,
			token: `file3.${crypto.randomUUID()}.${"a".repeat(64)}.${"b".repeat(64)}`,
			acceptUnknown: true,
		}),
	).toEqual({ error: "invalid" });
	expect(h.uploads).toEqual([]);
});

test("Review extends nothing when one slot is stale, and Queue names an expired slot", async () => {
	const h = await harness("toapis");
	const [a, b, c] = [await h.stage(1), await h.stage(2), await h.stage(3)];
	await h.stages.discardDraft({ ...owner, draft: b.draft });
	expect(await h.queue.review(owner, h.request([a, b, c]))).toEqual({
		error: "stale",
		positions: [2],
	});
	const d = await h.stage(4);
	const live = h.request([a, d, c]);
	const { click } = await h.review(live);
	// Slot 2 expires between Review and Queue.
	await h.stages.discardDraft({ ...owner, draft: d.draft });
	expect(await h.queue.submit(owner, click)).toEqual({ error: "stale", positions: [2] });
	expect(await jobs(h)).toEqual([]);
});

test("a corrupt scratch copy at claim answers stale with its position", async () => {
	const h = await harness("toapis");
	const [a, b, c] = [await h.stage(1), await h.stage(2), await h.stage(3)];
	const { click } = await h.review(h.request([a, b, c]));
	await writeFile(join(h.stages.directory, c.handle), new Uint8Array([9]));
	expect(await h.queue.submit(owner, click)).toEqual({ error: "stale", positions: [3] });
	expect(await jobs(h)).toEqual([]);
	expect(h.uploads).toEqual([]);
});

test.each(["stage", "consent", "shutdown"])(
	"a late %s change during draft slot writes rolls back the claim",
	async (boundary) => {
		let stageClock = Date.now();
		const stopping = new AbortController();
		let writing = false;
		const h = await harness("poyo", {
			drafts: true,
			shutdown: stopping.signal,
			stages: { now: () => stageClock },
			wrap: inClaim("run", () => {
				if (!writing) return;
				writing = false;
				if (boundary === "shutdown") stopping.abort();
				else if (boundary === "stage") stageClock += stageIdleMs + 1;
				else h.advance(1);
			}),
		});
		const stage = await h.stage(1);
		const editor = {
			composer: crypto.randomUUID(),
			revision: 1,
			attachments: [crypto.randomUUID()],
		};
		const scope = { ...owner, batch: editor };
		const live = h.request([stage]);
		const pending = {
			...bodyOf(live),
			draft: {
				...live.draft,
				references: [{ kind: "pending", draft: stage.draft, generation: 1 }],
			},
			ratioChosen: true,
		};
		const provisional = { ...scope };
		expect(projectPending(pending, provisional)).toBeTrue();
		const consent = await h.queue.review(provisional, parsedRequest(pending));
		if (!("deadline" in consent)) throw new Error("Missing provisional Review");
		h.advance(consent.deadline - h.now() - 1);
		const final = await h.queue.review(scope, live);
		if (!("token" in final) || !final.batch) throw new Error("Missing final Review");
		writing = true;
		const answer = await h.queue.submit(
			{
				...scope,
				whenReady: consent.token,
				batch: { ...editor, terms: final.batch.terms, acceptUploadCost: false },
			},
			clickFor(live, final),
		);
		expect(writing).toBeFalse();
		expect(answer).toEqual(
			boundary === "shutdown"
				? { error: "closing" }
				: boundary === "stage"
					? { error: "stale", positions: [1] }
					: { error: "stale" },
		);
		expect(await jobs(h)).toEqual([]);
		expect(h.uploads).toEqual([]);
	},
);

test("receipt expiry during a claim rolls back the job and asks for replacement consent", async () => {
	let expiry = 0;
	let expire = false;
	const h = await harness("toapis", {
		drafts: true,
		dispatch: {
			upload: async () => ({
				kind: "ready",
				url: "https://storage.example.org/1",
				expiresAt: expiry,
			}),
		},
		wrap: inClaim("get", (row) => {
			if (expire && row && typeof row === "object" && "expires_at" in row) h.advance(60_000);
		}),
	});
	expiry = h.now() + 60_000;
	const { review } = await submittedDraft(h);
	const reuse = await review();
	expect(reuse.batch.terms.requiresUploadConsent).toBeFalse();
	expire = true;
	expect(await h.queue.submit(reuse.accepted, reuse.click)).toEqual({
		error: "changed",
		categories: ["batch"],
	});
	expect(await jobs(h)).toHaveLength(1);
	expect((await review()).batch.terms.slots[0].transfer).toBe("expired");
	expect(h.edits).toHaveLength(1);
});

test("a slot that expires after the job row is written answers stale with its position", async () => {
	let stageClock = Date.now();
	let expireAfterInsert = false;
	const h = await harness("toapis", {
		stages: { now: () => stageClock },
		// The job row's INSERT is the only statement in the claim that returns an id.
		wrap: inClaim("get", (row) => {
			if (expireAfterInsert && row && typeof row === "object" && "id" in row)
				stageClock += stageIdleMs + 1;
		}),
	});
	const { click } = await h.review(h.request([url, await h.stage(2)]));
	expireAfterInsert = true;
	expect(await h.queue.submit(owner, click)).toEqual({ error: "stale", positions: [2] });
	expect(await jobs(h)).toEqual([]);
	expect(h.uploads).toEqual([]);
});

test("a slot that expires during the slot writes answers stale with its position", async () => {
	let stageClock = Date.now();
	let expire = false;
	const h = await harness("toapis", {
		stages: { now: () => stageClock },
		// The claim's only writes are its file slots and their reference count.
		wrap: inClaim("run", () => {
			if (expire) stageClock += stageIdleMs + 1;
		}),
	});
	const { click } = await h.review(h.request([url, await h.stage(2)]));
	expire = true;
	expect(await h.queue.submit(owner, click)).toEqual({ error: "stale", positions: [2] });
	expect(await jobs(h)).toEqual([]);
	expect(h.uploads).toEqual([]);
});

test("siluet:stopping closes file admission before storage closes", async () => {
	const stopping = new AbortController();
	const h = await harness("toapis", { shutdown: stopping.signal });
	const live = h.request([await h.stage(1), url]);
	const { click } = await h.review(live);
	stopping.abort();
	expect(await h.queue.review(owner, live)).toEqual({ error: "closing" });
	expect(await h.queue.submit(owner, click)).toEqual({ error: "closing" });
	expect(await jobs(h)).toEqual([]);
	expect(h.uploads).toEqual([]);
});

test("shutdown during the final prompt setting read rolls the file claim back", async () => {
	const stopping = new AbortController();
	const h = await harness("toapis", {
		shutdown: stopping.signal,
		prompts: { enter: () => ({ leave() {} }), save() {} },
	});
	const { click } = await h.review(h.request([await h.stage(1), url]));
	const read = promptStorage.readPromptStorageIn;
	const spy = spyOn(promptStorage, "readPromptStorageIn").mockImplementationOnce(async (tx) => {
		const result = await read(tx);
		stopping.abort();
		return result;
	});
	try {
		expect(await h.queue.submit(owner, click)).toEqual({ error: "closing" });
		expect(await jobs(h)).toEqual([]);
		expect(h.uploads).toEqual([]);
		expect(await (await h.reopen()).submit(owner, click)).toHaveProperty("jobId");
		await Promise.all(h.settled);
	} finally {
		spy.mockRestore();
	}
});

test("shutdown during the slot writes answers closing and leaves the claim unconsumed", async () => {
	const stopping = new AbortController();
	let stopDuringWrites = false;
	const h = await harness("toapis", {
		shutdown: stopping.signal,
		// The claim's only writes are its file slots and their reference count.
		wrap: inClaim("run", () => {
			if (stopDuringWrites) stopping.abort();
		}),
	});
	const { click } = await h.review(h.request([await h.stage(1), url]));
	stopDuringWrites = true;
	expect(await h.queue.submit(owner, click)).toEqual({ error: "closing" });
	expect(await jobs(h)).toEqual([]);
	expect(h.uploads).toEqual([]);
	// The rollback consumed nothing: a queue over the same stages admits the same click.
	// A real restart retires unclaimed stages, so the creator reviews again.
	const restarted = await h.reopen();
	expect(await restarted.submit(owner, click)).toHaveProperty("jobId");
	await Promise.all(h.settled);
	expect(h.uploads).toEqual([[1]]);
});

test("shutdown and an expiry together during the slot writes answer closing", async () => {
	const stopping = new AbortController();
	let stageClock = Date.now();
	let both = false;
	const h = await harness("toapis", {
		shutdown: stopping.signal,
		stages: { now: () => stageClock },
		wrap: inClaim("run", () => {
			if (!both) return;
			stageClock += stageIdleMs + 1;
			stopping.abort();
		}),
	});
	const { click } = await h.review(h.request([url, await h.stage(2)]));
	both = true;
	// Closing keeps a lost request's Retry; stale would clear it.
	expect(await h.queue.submit(owner, click)).toEqual({ error: "closing" });
	expect(await jobs(h)).toEqual([]);
	expect(h.uploads).toEqual([]);
});

test("an unreadable setting answers unavailable before and inside the claim", async () => {
	let broken = true;
	const h = await harness("toapis", {
		readCleaning: async () => {
			if (broken) throw new Error("unreadable");
			return { enabled: true, revision: 0 };
		},
	});
	const live = h.request([await h.stage(1), await h.stage(2)]);
	expect(await h.queue.review(owner, live)).toEqual({ error: "unavailable" });
	broken = false;
	const { click } = await h.review(live);
	broken = true;
	expect(await h.queue.submit(owner, click)).toEqual({ error: "unavailable" });
	broken = false;
	await h.db.use((db) => db.run(sql`DELETE FROM media_cleaning`));
	expect(await h.queue.submit(owner, click)).toEqual({ error: "unavailable" });
	expect(await jobs(h)).toEqual([]);
	expect(h.uploads).toEqual([]);
});

test("a claim progresses through the rolling upload window without another Queue", async () => {
	const h = await harness("poyo", { advanceUploadWaits: true });
	const { click } = await h.review(
		h.request([await h.stage(1), await h.stage(2), await h.stage(3)]),
	);
	const started = h.now();
	await h.db.use((db) =>
		db.run(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<8)
			INSERT INTO poyo_upload_start SELECT ${started} FROM n`),
	);
	const claim = await h.queue.submit(owner, click);
	expect(claim).toHaveProperty("jobId");
	await until(() => h.edits.length === 1);
	expect(h.now()).toBe(started + 60_000);
	expect(h.uploads).toEqual([[1], [2], [3]]);
});

test("a full window holds the grant without a send and shutdown wakes both jobs", async () => {
	const progress = createUploadProgress();
	const h = await harness("poyo", { dispatch: { progress } });
	await h.db.use((db) =>
		db.run(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10)
			INSERT INTO poyo_upload_start SELECT ${h.now()} FROM n`),
	);
	const one = await submitOne(h, 1);
	await until(() => progress.read(one)?.wait === "window");
	const two = await submitOne(h, 2);
	const activity = createActivity(h.db, progress, async () => () => true);
	const { items } = await activity.read();
	expect(items).toContainEqual(
		expect.objectContaining({ job: one, wait: "window", waitUntil: h.now() + 60_000, attempt: 1 }),
	);
	expect(items).toContainEqual(expect.objectContaining({ job: two, phase: "queued", ahead: 1 }));
	expect(await h.queue.leave(one)).toBe("started");
	await h.queue.close();
	for (const job of [one, two])
		expect(await imageJobStore(h.db).get(job)).toMatchObject({
			file_phase: "unsent",
			file_stop: "interrupted",
			file_dispatch_place: 0,
		});
	expect(h.uploads).toEqual([]);
	expect(h.edits).toEqual([]);
});

test("two identical first uses share one admission and one answer", async () => {
	const h = await harness("poyo");
	const live = h.request([await h.stage(1)]);
	const { click } = await h.review(live);
	// The winner's first upload start would fill the window for a second admission.
	await h.db.use((db) =>
		db.run(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<9)
			INSERT INTO poyo_upload_start SELECT ${h.now()} FROM n`),
	);
	const [one, two] = await Promise.all([
		h.queue.submit(owner, click),
		h.queue.submit(owner, click),
	]);
	expect(one).toHaveProperty("jobId");
	expect(two).toEqual(one);
	await Promise.all(h.settled);
	expect(h.uploads).toHaveLength(1);
});

test("a contender whose lookup missed the winner's commit replays the winner, not a refusal", async () => {
	let holdNext = false;
	const gate = Promise.withResolvers<void>();
	const looked = Promise.withResolvers<void>();
	const h = await harness("toapis", {
		wrap: (db) => ({
			...db,
			use: async (work) => {
				const held = holdNext;
				holdNext = false;
				const result = await db.use(work);
				if (held) {
					looked.resolve();
					await gate.promise;
				}
				return result;
			},
		}),
	});
	const live = h.request([await h.stage(1), url]);
	const { click } = await h.review(live);
	holdNext = true;
	const late = h.queue.submit(owner, click);
	// The late contender has looked up and found no job yet.
	await looked.promise;
	const winner = await h.queue.submit(owner, click);
	expect(winner).toHaveProperty("jobId");
	gate.resolve();
	expect(await late).toEqual(winner);
	expect(await jobs(h)).toHaveLength(1);
});

test("reversed overlapping Reviews: one claims, the other is busy, then stale for the claimed copy", async () => {
	const release = Promise.withResolvers<void>();
	const h = await harness("toapis", { hold: release.promise });
	const [a, b] = [await h.stage(1), await h.stage(2)];
	const first = await h.review(h.request([a, b]));
	const second = await h.review(h.request([b, a]));
	const winner = await h.queue.submit(owner, first.click);
	expect(winner).toHaveProperty("jobId");
	expect(await h.queue.submit(owner, second.click)).toEqual({ error: "stale", positions: [1, 2] });
	release.resolve();
	await Promise.all(h.settled);
});

test("standalone claims wait durably in provider order and use free buffer across providers", async () => {
	const release = Promise.withResolvers<void>();
	const h = await harness("poyo", { stages: { buffers: 4 }, hold: release.promise });
	const first = await h.review(h.request([await h.stage(1, 2)]));
	const second = await h.review(h.request([await h.stage(3, 4)]));
	const parallel = await h.review(h.request([await h.stage(5, 6)], "toapis"));
	try {
		const one = await h.queue.submit(owner, first.click);
		const two = await h.queue.submit(owner, second.click);
		const three = await h.queue.submit(owner, parallel.click);
		if (!("jobId" in one && "jobId" in two && "jobId" in three))
			throw new Error(JSON.stringify({ one, two, three }));
		expect(await h.queue.submit(owner, second.click)).toEqual(two);
		expect(await imageJobStore(h.db).get(two.jobId)).toMatchObject({
			file_phase: "waiting",
			dispatch_started_at: null,
		});
		const activity = createActivity(h.db, { read: () => undefined }, async () => () => true);
		expect((await activity.read()).items).toContainEqual(
			expect.objectContaining({ job: two.jobId, phase: "queued", ahead: 1 }),
		);
		await until(() => h.uploads.length === 2);
		expect(h.uploads).toEqual([
			[1, 2],
			[5, 6],
		]);
	} finally {
		release.resolve();
	}
	await until(() => h.edits.length === 3);
	expect(h.uploads).toEqual([
		[1, 2],
		[5, 6],
		[3, 4],
	]);
});

test("Jobs history gives waiting positions beyond the 20 active groups", async () => {
	const active = Promise.withResolvers<void>();
	const h = await harness("poyo", { hold: active.promise });
	const credentials = providerStore(h.db);
	const tracker = createJobTracking(h.db, credentials);
	cleanup.push(async () => void (await tracker.close()));
	await h.db.use((tx) =>
		tx.run(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<20)
			INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
			SELECT 'older-'||i,'binding','toapis',1,'{}','submitting','doubao-seedream-5-5',${h.now() - 1} FROM n`),
	);
	try {
		const submit = async (value: number, provider: SeedreamProvider = "poyo") => {
			const { click } = await h.review(h.request([await h.stage(value)], provider));
			const answer = await h.queue.submit(owner, click);
			if (!("jobId" in answer)) throw new Error(JSON.stringify(answer));
			return answer.jobId;
		};
		const poyo = await submit(1);
		const toapis = await submit(2, "toapis");
		const first = await submit(3);
		const second = await submit(4);
		await until(() => h.uploads.length === 2);
		const activity = await createActivity(
			h.db,
			{ read: () => undefined },
			async () => () => true,
		).read();
		expect(activity.items).toHaveLength(20);
		expect(activity.overflow).toBe(4);
		expect(activity.items.some((item) => "job" in item && item.job === first)).toBeFalse();
		const history = await tracker.history();
		expect(history.jobs.find(({ id }) => id === poyo)?.ahead).toBeUndefined();
		expect(history.jobs.find(({ id }) => id === toapis)?.ahead).toBeUndefined();
		expect(history.jobs.find(({ id }) => id === first)).toMatchObject({
			filePhase: "waiting",
			ahead: 1,
		});
		expect(history.jobs.find(({ id }) => id === second)).toMatchObject({
			filePhase: "waiting",
			ahead: 2,
		});
	} finally {
		active.resolve();
	}
});

test.each([
	["Leave", "cancelled"],
	["late pair marker", "interrupted"],
	["key rotation", "key-changed"],
	["shutdown", "interrupted"],
] as const)("%s records exact pre-grant facts without a provider report", verifyPreGrantStop);

async function verifyPreGrantStop(
	stop: "Leave" | "late pair marker" | "key rotation" | "shutdown",
	fileStop: PreGrantStop,
) {
	const active = Promise.withResolvers<void>();
	const committed = Promise.withResolvers<void>();
	const handoff = Promise.withResolvers<void>();
	const shutdown = new AbortController();
	let pauseHandoff = false;
	const record = (event: RecordInput) => diagnostics.record(event);
	const h = await harness("poyo", {
		hold: active.promise,
		record,
		shutdown: shutdown.signal,
		wrap: (db) => ({
			...db,
			use: async (work) => {
				const result = await db.use(work);
				if (pauseHandoff && result === true) {
					pauseHandoff = false;
					committed.resolve();
					await handoff.promise;
				}
				return result;
			},
		}),
	});
	let pruneCancelled: (() => Promise<void>) | undefined;
	const diagnostics = await createDiagnostics(h.db.directory, {
		interval: null,
		wrap: (connection) => {
			pruneCancelled = () =>
				connection.run(
					"prune",
					sql`DELETE FROM event WHERE type='upload.failed'
				AND json_extract(body, '$.detail.reason')='cancelled'`,
				);
			return connection;
		},
	});
	cleanup.push(() => diagnostics.close());
	try {
		const first = await h.review(h.request([await h.stage(1)]));
		const stage = await h.stage(2);
		const second = await h.review(h.request([url, stage, await h.stage(3)]));
		const one = await h.queue.submit(owner, first.click);
		if (!("jobId" in one)) throw new Error("Missing first claim.");
		await until(() => h.uploads.length === 1);
		pauseHandoff = true;
		const submit = h.queue.submit(owner, second.click);
		await committed.promise;
		const two = (await jobs(h)).find(({ id }) => id !== one.jobId);
		if (!two) throw new Error("Missing waiting claim.");
		const log = (report = "latest") =>
			readLog(diagnostics, new URLSearchParams({ job: two.id, report }));
		await diagnostics.flush();
		const waiting = (await log()).events;
		expect(waiting.map(({ summary }) => summary)).toEqual([
			"File in slot 3 · waiting in line",
			"File in slot 2 · waiting in line",
		]);
		expect(waiting.map(({ type, detail }) => ({ type, detail }))).toEqual([
			{ type: "upload.waiting", detail: { position: 3, files: 2, wait: "line" } },
			{ type: "upload.waiting", detail: { position: 2, files: 2, wait: "line" } },
		]);
		expect((await log()).reportIds).toEqual({});
		if (stop === "Leave") {
			expect(await Promise.all([h.queue.leave(two.id), h.queue.leave(two.id)])).toEqual([
				"left",
				"unavailable",
			]);
			expect(await h.queue.leave(one.jobId)).toBe("started");
		} else if (stop === "late pair marker") {
			await h.db.use((tx) =>
				tx.run(
					sql`UPDATE image_job SET contract='{"kind":"video-and-last-frame"}' WHERE id=${two.id}`,
				),
			);
			await h.queue.credentialsChanged();
		} else if (stop === "key rotation") {
			await providerStore(h.db).save("poyo", "replacement", h.now(), true, 1);
			await h.queue.credentialsChanged();
		} else {
			shutdown.abort();
			await h.queue.credentialsChanged();
			expect(await h.queue.leave(two.id)).toBe("closing");
		}
		handoff.resolve();
		expect(await submit).toEqual({ jobId: two.id });
		expect(await imageJobStore(h.db).get(two.id)).toMatchObject({
			file_phase: "unsent",
			file_stop: fileStop,
			dispatch_started_at: null,
			file_dispatch_place: 0,
		});
		if (stop !== "shutdown")
			expect(await h.queue.submit(owner, second.click)).toEqual({ jobId: two.id });
		expect(await Bun.file(join(h.stages.directory, stage.handle)).exists()).toBeFalse();
		await diagnostics.flush();
		const cancelled = await log();
		expect(cancelled.events.slice(0, 2).map(({ summary }) => summary)).toEqual([
			"File in slot 3 · cancelled before upload",
			"File in slot 2 · cancelled before upload",
		]);
		expect(cancelled.events.map(({ type, detail }) => ({ type, detail }))).toEqual([
			...[3, 2].map((position) => ({
				type: "upload.failed",
				detail: {
					position,
					files: 2,
					outcome: "unsent",
					reason: "cancelled",
					sent: false,
					retriesUsed: 0,
				},
			})),
			...waiting.map(({ type, detail }) => ({ type, detail })),
		]);
		for (const { id, ids, attempt, http } of cancelled.events) {
			expect(ids).toMatchObject({ job: two.id, request: null, providerRequest: null });
			expect(attempt).toBeNull();
			expect(http).toBeNull();
			expect((await log(`${diagnostics.generation}.${id}`)).report).toBe("unavailable");
		}
		expect(cancelled.reportIds).toEqual({});
		expect(cancelled.report).toBe("no-problem");
		expect(await diagnostics.jobsWithReports([two.id])).toEqual([]);
		expect(h.uploads).toEqual([[1]]);
		if (stop !== "Leave") return;
		if (!pruneCancelled) throw new Error("Missing diagnostics connection.");
		await pruneCancelled();
		const pruned = await log();
		expect(pruned.events).toEqual(waiting);
		expect(pruned.reportIds).toEqual({});
		expect((await log(`${diagnostics.generation}.${waiting[0].id}`)).report).toBe("unavailable");
		record({
			type: "upload.failed",
			provider: "poyo",
			ids: { job: two.id },
			detail: { position: 2, reason: "quota" },
		});
		await diagnostics.flush();
		expect(await diagnostics.jobsWithReports([two.id])).toEqual([two.id]);
		const separate = await log();
		expect(separate.report).toMatchObject({ text: expect.stringContaining("quota") });
		expect(JSON.stringify(separate.report)).not.toMatch(/cancelled|upload\.waiting/u);
	} finally {
		handoff.resolve();
		active.resolve();
	}
}

test.each(["Leave", "dispatch"] as const)(
	"%s settles a dispatch place after its first release write fails",
	async (ending) => {
		const active = Promise.withResolvers<void>();
		const removed: string[] = [];
		let rejectRelease = true;
		const h = await harness("poyo", {
			hold: (bytes) => (bytes[0] === 1 ? active.promise : undefined),
			stages: {
				removeFile: async (path) => {
					removed.push(path);
					await unlink(path);
				},
			},
			wrap: (db) => ({
				...db,
				use: (work) =>
					db.use((tx) =>
						work(
							new Proxy(tx, {
								get(target, key) {
									if (key !== "run") return Reflect.get(target, key);
									return async (query: Parameters<typeof target.run>[0]) => {
										const first = query instanceof SQL ? query.queryChunks[0] : null;
										if (
											rejectRelease &&
											first instanceof StringChunk &&
											String(first.value).includes("UPDATE image_job SET file_dispatch_place=0")
										) {
											rejectRelease = false;
											throw new Error("Transient dispatch place write failure");
										}
										return target.run(query);
									};
								},
							}),
						),
					),
			}),
		});
		const firstStage = await h.stage(1);
		const first = await h.review(h.request([firstStage]));
		try {
			const one = await h.queue.submit(owner, first.click);
			if (!("jobId" in one)) throw new Error("Missing first claim.");
			await until(() => h.uploads.length === 1);
			const place = (id: string) =>
				h.db.use((tx) => tx.get(sql`SELECT file_dispatch_place FROM image_job WHERE id=${id}`));
			if (ending === "Leave") {
				const stage = await h.stage(2);
				const second = await h.review(h.request([stage]));
				const two = await h.queue.submit(owner, second.click);
				if (!("jobId" in two)) throw new Error("Missing waiting claim.");
				const outcomes = await Promise.allSettled([
					h.queue.leave(two.jobId),
					h.queue.leave(two.jobId),
				]);
				await until(() => !rejectRelease);
				expect(await place(two.jobId)).toEqual({ file_dispatch_place: 1 });
				await h.queue.credentialsChanged();
				expect(await place(two.jobId)).toEqual({ file_dispatch_place: 0 });
				expect(await place(one.jobId)).toEqual({ file_dispatch_place: 1 });
				expect(await h.queue.submit(owner, second.click)).toEqual(two);
				expect(outcomes).toEqual([
					{ status: "fulfilled", value: "left" },
					{ status: "fulfilled", value: "unavailable" },
				]);
				expect(
					removed.filter((path) => path === join(h.stages.directory, stage.handle)),
				).toHaveLength(1);
			} else {
				active.resolve();
				await until(() => !rejectRelease);
				await h.queue.close();
				expect(await place(one.jobId)).toEqual({ file_dispatch_place: 0 });
				expect(h.edits).toHaveLength(1);
				expect(
					removed.filter((path) => path === join(h.stages.directory, firstStage.handle)),
				).toHaveLength(1);
			}
			expect(h.uploads).toEqual([[1]]);
		} finally {
			active.resolve();
		}
	},
);

test("a newer small upload cannot overtake the other provider's head when buffer frees", async () => {
	const active = Promise.withResolvers<void>();
	const large = Promise.withResolvers<void>();
	const h = await harness("poyo", {
		stages: { buffers: 4 },
		hold: (bytes) => (bytes[0] === 1 ? active.promise : bytes[0] === 2 ? large.promise : undefined),
	});
	const first = await h.review(h.request([await h.stage(1, 1, 1)]));
	const older = await h.review(h.request([await h.stage(2, 2, 2, 2)], "toapis"));
	const newer = await h.review(h.request([await h.stage(3)]));
	try {
		expect(await h.queue.submit(owner, first.click)).toHaveProperty("jobId");
		expect(await h.queue.submit(owner, older.click)).toHaveProperty("jobId");
		const small = await h.queue.submit(owner, newer.click);
		if (!("jobId" in small)) throw new Error("Missing file claim.");
		expect(h.stages.buffered).toBe(3);
		active.resolve();
		await until(() => h.uploads.length === 2);
		expect(h.uploads).toEqual([
			[1, 1, 1],
			[2, 2, 2, 2],
		]);
		expect(await imageJobStore(h.db).get(small.jobId)).toMatchObject({ file_phase: "waiting" });
	} finally {
		active.resolve();
		large.resolve();
	}
	await until(() => h.uploads.length === 3);
	expect(h.uploads[2]).toEqual([3]);
});

test("a pending submit cooldown lets ToAPIs pass a standalone head on the same queue pass", async () => {
	const h = await harness("poyo", { stages: { buffers: 1 } });
	const busy = await h.stages.claimAll(owner, [await h.stage(0)], "busy", async () => true);
	if (!("held" in busy)) throw new Error("Missing buffer claim.");
	cleanup.push(() => busy.held.release());
	expect(busy.held.tryBuffer()).toBeTrue();
	const head = await submitOne(h, 1);
	await failSubmitHoldUntilReceipt(h.db);
	cleanup.push(async () => {
		await h.db.use((tx) => tx.run(sql`DROP TRIGGER refused_hold`));
	});
	await h.db.recordSubmitCooldown("poyo", h.now() + 60_000);
	busy.held.releaseBuffer();

	await submitOne(h, 2, "toapis");
	expect(await imageJobStore(h.db).get(head)).toMatchObject({
		file_phase: "waiting",
		dispatch_started_at: null,
	});
	expect(h.settled).toHaveLength(1);
	await Promise.all(h.settled);
	expect(h.uploads).toEqual([[2]]);
});

test("a cooled-down head leaves the buffer to the other provider and rechecks its stage at grant", async () => {
	const active = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const h = await harness("poyo", {
		stages: { buffers: 3 },
		hold: (bytes) => (bytes[0] === 0 ? active.promise : release.promise),
	});
	const head = await h.review(h.request([await h.stage(0)]));
	const stage = await h.stage(1, 2, 3);
	const first = await h.review(h.request([stage]));
	const parallel = await h.review(h.request([await h.stage(4, 5, 6)], "toapis"));
	try {
		expect(await h.queue.submit(owner, head.click)).toHaveProperty("jobId");
		await until(() => h.uploads.length === 1);
		const poyo = await h.queue.submit(owner, first.click);
		await h.db.use((tx) =>
			tx.run(sql`UPDATE provider_gate SET submit_after=${h.now() + 60_000} WHERE provider='poyo'`),
		);
		const toapis = await h.queue.submit(owner, parallel.click);
		if (!("jobId" in poyo && "jobId" in toapis)) throw new Error("Missing file claims.");
		expect(await h.queue.submit(owner, first.click)).toEqual(poyo);
		active.resolve();
		await until(() => h.uploads.length === 2);
		expect(h.uploads).toEqual([[0], [4, 5, 6]]);
		expect(h.stages.buffered).toBe(3);
		expect(await imageJobStore(h.db).get(poyo.jobId)).toMatchObject({ file_phase: "waiting" });
		const activity = createActivity(h.db, { read: () => undefined }, async () => () => true);
		expect((await activity.read()).items).toContainEqual(
			expect.objectContaining({
				job: poyo.jobId,
				phase: "queued",
				ahead: 0,
				position: null,
				sent: null,
				total: null,
				attempt: null,
				wait: null,
				waitUntil: null,
				confirming: null,
			}),
		);
		await writeFile(join(h.stages.directory, stage.handle), new Uint8Array([9, 9, 9]));
		h.advance(60_001);
		release.resolve();
		await h.queue.credentialsChanged();
		await until(() => h.settled.length === 3);
		await Promise.all(h.settled);
		expect(await imageJobStore(h.db).get(poyo.jobId)).toMatchObject({
			file_phase: "unsent",
			file_stop: "stage-changed",
			file_stop_slot: 1,
		});
		expect(await h.queue.leave(poyo.jobId)).toBe("started");
		expect(h.uploads).toEqual([[0], [4, 5, 6]]);
	} finally {
		active.resolve();
		release.resolve();
	}
});

test.each(["poyo", "toapis"] as const)(
	"%s refuses a new ordered claim during cooldown, preserves the stages, and replays a winner",
	async (provider) => {
		let afterStageRead: (() => Promise<void>) | undefined;
		const h = await harness(provider, { stages: { pace: async () => afterStageRead?.() } });
		const first = await h.review(h.request([await h.stage(1)]));
		const stage = await h.stage(2);
		const second = await h.review(h.request([url, stage]));
		const one = await h.queue.submit(owner, first.click);
		if (!("jobId" in one)) throw new Error("Missing first claim.");
		await Promise.all(h.settled);
		const until = h.now() + 5000;
		const cool = async () => {
			afterStageRead = undefined;
			await h.db.use((tx) =>
				tx.run(sql`UPDATE provider_gate SET submit_after=${until} WHERE provider=${provider}`),
			);
		};
		if (provider === "poyo") await cool();
		else afterStageRead = cool;
		expect(await h.queue.submit(owner, second.click)).toEqual({ error: "cooldown", until });
		expect(await h.queue.submit(owner, first.click)).toEqual(one);
		expect(await jobs(h)).toHaveLength(1);
		expect(h.uploads).toEqual([[1]]);
		expect(await Bun.file(join(h.stages.directory, stage.handle)).exists()).toBeTrue();
		h.advance(5000);
		expect(await h.queue.submit(owner, second.click)).toHaveProperty("jobId");
		await Promise.all(h.settled);
		expect(h.uploads).toEqual([[1], [2]]);
	},
);

test("a later file changed during an upload stops the job and preserves the earlier receipt", async () => {
	const held = Promise.withResolvers<void>();
	const events: RecordInput[] = [];
	const h = await harness("poyo", { hold: held.promise, record: (event) => events.push(event) });
	const second = await h.stage(2);
	const { click } = await h.review(h.request([await h.stage(1), second]));
	const claim = await h.queue.submit(owner, click);
	if (!("jobId" in claim)) throw new Error("Missing file claim.");
	try {
		await until(() => h.uploads.length === 1);
		await writeFile(join(h.stages.directory, second.handle), new Uint8Array([9]));
	} finally {
		held.resolve();
	}
	await Promise.all(h.settled);
	expect(await imageJobStore(h.db).get(claim.jobId)).toMatchObject({
		file_phase: "stored",
		file_stop: "stage-changed",
		file_stop_slot: 2,
	});
	expect(events.filter(({ type }) => type === "upload.failed")).toEqual([
		expect.objectContaining({
			detail: expect.objectContaining({ position: 2, reason: "stage-changed", sent: false }),
		}),
	]);
	expect(h.uploads).toEqual([[1]]);
	expect(h.edits).toEqual([]);
});

test("a replacement-key job grants while the retired head is still handing off its stages", async () => {
	const committed = Promise.withResolvers<void>();
	const handoff = Promise.withResolvers<void>();
	let pauseHandoff = true;
	let missedGrants = 0;
	const h = await harness("poyo", {
		wrap: (db) => ({
			...db,
			use: async (work) => {
				const result = await db.use(work);
				if (pauseHandoff && result === true) {
					pauseHandoff = false;
					committed.resolve();
					await handoff.promise;
				}
				// Bound the reproduction of a repeated grant against the same stale head.
				if (result === false && ++missedGrants > 2) throw new Error("Repeated missed grant");
				return result;
			},
		}),
	});
	const original = await h.stage(1);
	const first = await h.review(h.request([original]));
	const retired = h.queue.submit(owner, first.click);
	try {
		await committed.promise;
		const [head] = await jobs(h);
		await providerStore(h.db).save("poyo", "replacement", h.now(), true, 1);
		const next = await h.review(h.request([await h.stage(2)]));
		const replacement = await h.queue.submit(owner, next.click);
		expect(replacement).toHaveProperty("jobId");
		expect(missedGrants).toBe(0);
		await until(() => h.uploads.length === 1);
		await Promise.all(h.settled);
		expect(await imageJobStore(h.db).get(head.id)).toMatchObject({
			file_phase: "unsent",
			file_stop: "key-changed",
			file_dispatch_place: 1,
		});
		expect(await Bun.file(join(h.stages.directory, original.handle)).exists()).toBeTrue();
		expect(await h.queue.submit(owner, next.click)).toEqual(replacement);
		handoff.resolve();
		expect(await retired).toEqual({ jobId: head.id });
		expect(await h.queue.submit(owner, first.click)).toEqual({ jobId: head.id });
		expect(await imageJobStore(h.db).get(head.id)).toMatchObject({ file_dispatch_place: 0 });
		expect(await Bun.file(join(h.stages.directory, original.handle)).exists()).toBeFalse();
		expect(h.uploads).toEqual([[2]]);
		expect(h.edits).toHaveLength(1);
	} finally {
		handoff.resolve();
		await retired;
	}
});

test("a thrown upload receipt write retries local recovery before releasing its dispatch place", async () => {
	const active = Promise.withResolvers<void>();
	const events: RecordInput[] = [];
	const h = await harness("poyo", {
		hold: (bytes) => (bytes[0] === 1 ? active.promise : undefined),
		record: (event) => events.push(event),
	});
	try {
		const first = await h.review(h.request([await h.stage(1)]));
		const answer = await h.queue.submit(owner, first.click);
		if (!("jobId" in answer)) throw new Error("Missing file claim.");
		const { jobId } = answer;
		await until(() => h.uploads.length === 1);
		const started = h.now();
		await h.db.use(async (db) => {
			await db.run(sql`CREATE TRIGGER fail_upload_receipt BEFORE UPDATE OF outcome ON file_slot
				WHEN NEW.outcome='stored'
				BEGIN SELECT RAISE(ABORT, 'Receipt write failed'); END`);
			await db.run(sql`CREATE TRIGGER fail_upload_recovery BEFORE UPDATE OF outcome ON file_slot
				WHEN NEW.outcome='unknown'
				BEGIN SELECT RAISE(ABORT, 'Recovery write failed'); END`);
			await db.run(sql`CREATE TRIGGER fail_recovered_place BEFORE UPDATE OF file_dispatch_place ON image_job
				WHEN NEW.file_dispatch_place=0 AND OLD.file_phase='upload-unknown'
				BEGIN SELECT RAISE(ABORT, 'Place release failed'); END`);
		});
		h.advance(1000);
		active.resolve();
		await Promise.allSettled(h.settled);
		await h.queue.credentialsChanged().catch(() => {});
		const read = () => imageJobStore(h.db).get(jobId);
		expect(await read()).toMatchObject({
			file_phase: "uploading",
			file_dispatch_place: 1,
		});
		// The provider returned a valid receipt. Only the local write failed.
		expect(events.map(({ type }) => type)).toEqual([
			"upload.waiting",
			"upload.started",
			"upload.succeeded",
		]);
		expect(await h.queue.submit(owner, first.click)).toEqual(answer);
		await h.db.use((db) => db.run(sql`DROP TRIGGER fail_upload_receipt`));
		const next = await submitOne(h, 2);
		expect(await imageJobStore(h.db).get(next)).toMatchObject({
			file_phase: "waiting",
			dispatch_started_at: null,
		});
		expect(h.uploads).toEqual([[1]]);
		expect(h.stages.buffered).toBe(0);
		await h.db.use((db) => db.run(sql`DROP TRIGGER fail_upload_recovery`));
		await fileAttemptStore(h.db, "different-runtime").recoverDispatch(jobId, h.now());
		expect(await read()).toMatchObject({ file_phase: "uploading" });
		await expect(h.queue.credentialsChanged()).rejects.toThrow(
			"File dispatch places did not settle.",
		);
		expect(await read()).toMatchObject({
			state: "unknown",
			file_phase: "upload-unknown",
			file_dispatch_place: 1,
			wallet_open: 0,
			uncertain_from: started,
			uncertain_until: h.now() + 600_000,
		});
		// A failed place release alone no longer blocks the provider slot.
		await until(() => h.uploads.length === 2);
		await Promise.allSettled(h.settled);
		expect(h.edits).toHaveLength(1);
		await h.db.use((db) => db.run(sql`DROP TRIGGER fail_recovered_place`));
		await h.queue.credentialsChanged();
		expect(await read()).toMatchObject({ file_phase: "upload-unknown", file_dispatch_place: 0 });
		expect(
			await h.db.use((db) =>
				db.get(sql`SELECT outcome,attempts,uncertain FROM file_slot WHERE job_id=${jobId}`),
			),
		).toEqual({ outcome: "unknown", attempts: 1, uncertain: 1 });
		expect(await h.queue.submit(owner, first.click)).toEqual(answer);
		expect(h.uploads).toEqual([[1], [2]]);
		expect(h.edits).toHaveLength(1);
	} finally {
		active.resolve();
	}
});

test("the last dispatch place admits one contender and exact replay still works at capacity", async () => {
	const active = Promise.withResolvers<void>();
	const h = await harness("poyo", { stages: { buffers: 1 }, hold: active.promise });
	const reviews = [];
	for (let index = 0; index < 21; index++) {
		const provider = index === 20 ? "toapis" : "poyo";
		reviews.push(await h.review(h.request([await h.stage(index)], provider)));
	}
	try {
		const first = await h.queue.submit(owner, reviews[0].click);
		const second = await h.queue.submit(owner, reviews[1].click);
		if (!("jobId" in first && "jobId" in second)) throw new Error("Missing file claims.");
		await until(() => h.uploads.length === 1);
		for (const { click } of reviews.slice(2, 19))
			expect(await h.queue.submit(owner, click)).toHaveProperty("jobId");
		const answers = await Promise.all(
			reviews.slice(19).map(({ click }) => h.queue.submit(owner, click)),
		);
		expect(answers.filter((answer) => "jobId" in answer)).toHaveLength(1);
		expect(answers).toContainEqual({ error: "dispatch-full" });
		expect(await jobs(h)).toHaveLength(20);
		expect(h.uploads).toEqual([[0]]);
		expect(h.edits).toEqual([]);
		expect(await h.queue.submit(owner, reviews[0].click)).toEqual(first);
		expect(await h.queue.leave(second.jobId)).toBe("left");
		const refused = answers.findIndex((answer) => "error" in answer);
		expect(await h.queue.submit(owner, reviews[19 + refused].click)).toHaveProperty("jobId");
		const closing = h.queue.close();
		active.resolve();
		await closing;
		expect((await jobs(h)).filter((job) => job.file_phase === "unsent")).toHaveLength(20);
		expect(h.uploads).toEqual([[0]]);
	} finally {
		active.resolve();
	}
});

async function until(ready: () => boolean | Promise<boolean>) {
	for (let attempt = 0; attempt < 100; attempt++) {
		if (await ready()) return;
		await Bun.sleep(5);
	}
	throw new Error("File dispatch did not reach the expected state.");
}

async function reviewMac(h: Harness) {
	const secret = await h.db.use((db) =>
		db.get<{ secret: string }>(sql`SELECT secret FROM image_review_key`),
	);
	if (!secret) throw new Error("Missing file Review signing key.");
	return (...parts: unknown[]) =>
		createHmac("sha256", Buffer.from(secret.secret, "hex"))
			.update(JSON.stringify(parts))
			.digest("hex");
}

test("a pre-origin provisional approval cannot authorize a new ToAPIs upload", async () => {
	const h = await harness("toapis", { drafts: true });
	const stage = await h.stage(1);
	const { click, accepted } = await draftReviews(h, [stage])();
	const mac = await reviewMac(h);
	const digests = JSON.parse(
		Buffer.from(String(click.token).split(".")[3], "base64url").toString(),
	);
	// Reproduce the old provider category, leaving every other signed term identical.
	digests.provider = mac(
		"file-acceptance-v1",
		"provider",
		canonicalJson({
			...click.entry.key,
			revision: 1,
			contract: null,
		}),
	);
	const payload = Buffer.from(
		JSON.stringify({
			deadline: stage.deadline,
			unresolved: [],
			digests,
			bindings: [`p${mac("pending", 0, stage.draft, stage.generation)}`],
		}),
	).toString("base64url");
	const whenReady = [
		"pending1",
		payload,
		mac("pending-review-v1", owner.owner, owner.session, payload),
	].join(".");
	expect(await h.queue.submit({ ...accepted, whenReady }, click)).toEqual({
		error: "changed",
		categories: ["provider"],
	});
	expect(await jobs(h)).toBeEmpty();
	expect(h.uploads).toBeEmpty();
});

test("a previous file3 claim replays and unused signed terms need a fresh Review", async () => {
	const h = await harness("poyo");
	const live = h.request([await h.stage(2, 5), url]);
	const { click: reviewed } = await h.review(live);
	const mac = await reviewMac(h);
	// The prior wording is represented by its opaque terms digest. The signature and durable
	// accepted binding are the previous file3 format over the exact request and its consent.
	const oldTerms = "c".repeat(64);
	const olderClick = (id: string) => {
		const signed = mac(
			"file-review-v3",
			id,
			oldTerms,
			owner.owner,
			owner.session,
			signedSlots(reviewed.slots),
			reviewed.draft,
			reviewed.request,
			1,
			0,
		);
		return { ...reviewed, token: `file3.${id}.${oldTerms}.${signed}`, acceptUnknown: true };
	};
	const claimed = crypto.randomUUID();
	const claim = olderClick(claimed);
	const binding = acceptedFileBinding(mac, owner.owner, claim.token, claim);
	await h.db.use((db) =>
		db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,accepted_unknown,state,model,created_at,poll_deadline,file_owner,file_phase,file_references,task_id,submission_recorded_at)
			VALUES(${claimed},${binding},'poyo',1,'{}',1,'waiting','seedream-5.5',1,120003,'previous','edit-recorded',2,'task',3)`),
	);
	const reopened = await h.reopen();
	expect(await reopened.submit(owner, claim)).toEqual({ jobId: claimed });
	expect(await reopened.submit(owner, { ...claim, acceptUnknown: false })).toEqual({
		error: "invalid",
	});
	expect(await reopened.submit(owner, olderClick(crypto.randomUUID()))).toEqual({
		error: "stale",
	});
	expect(await jobs(h)).toHaveLength(1);
	expect(h.uploads).toEqual([]);
	expect(h.edits).toEqual([]);
});

test("R1b bodies: Review is invalid, an unused Queue is stale, a claimed one replays with its guards", async () => {
	const h = await harness("poyo");
	const stage = await h.stage(9);
	const r1bBody = (token: string, acceptUnknown = true) => ({
		draft: {
			...createSeedreamDraft("poyo", "edit"),
			prompt: "Draw a peaceful meadow",
			references: [{ kind: "upload", url: filePlaceholder }],
		},
		stage,
		count: 1,
		retryLimit: 0,
		acceptUnknown,
		token,
	});
	const mac = await reviewMac(h);
	const id = crypto.randomUUID();
	const terms = "c".repeat(64);
	const unsigned = parsedRequest(r1bBody(`file2.${id}.${terms}.${"0".repeat(64)}`));
	const signed = r1bReviewSignature(mac, id, terms, owner.owner, owner.session, unsigned);
	const token = `file2.${id}.${terms}.${signed}`;
	const live = parsedRequest(r1bBody(token));
	// R1b's Review body is gone; a file3 token never rides on it.
	expect(await h.queue.review(owner, live)).toEqual({ error: "invalid" });
	expect(await h.queue.submit(owner, unsigned)).toEqual({ error: "invalid" });
	expect(await h.queue.submit(owner, live)).toEqual({ error: "stale" });
	expect(await h.queue.submit(owner, { ...live, token: token.replace("file2", "file3") })).toEqual({
		error: "invalid",
	});
	const v3 = h.request([stage]);
	expect(await h.queue.submit(owner, { ...v3, token, acceptUnknown: true })).toEqual({
		error: "invalid",
	});
	expect(await h.queue.review(owner, { ...v3, token })).toEqual({ error: "invalid" });
	expect(h.uploads).toEqual([]);
	// A job R1b claimed for this exact body, as the upgrade left it.
	const binding = acceptedFileBinding(mac, owner.owner, token, live);
	await h.db.use((db) =>
		db.transaction(async (tx) => {
			await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,file_owner,file_phase,file_references,task_id,submission_recorded_at)
				VALUES(${id},${binding},'poyo',0,'{}','waiting','seedream-5.5',1,120003,'r1b','edit-recorded',1,'task',3)`);
			await tx.run(sql`INSERT INTO file_slot(job_id,position,outcome) VALUES(${id},1,'stored')`);
		}),
	);
	expect(await h.queue.submit(owner, live)).toEqual({ jobId: id });
	const altered = parsedRequest({
		...r1bBody(token),
		draft: { ...r1bBody(token).draft, prompt: "Changed" },
	});
	expect(await h.queue.submit(owner, altered)).toEqual({ error: "invalid" });
	expect(await h.queue.submit(owner, parsedRequest(r1bBody(token, false)))).toEqual({
		error: "invalid",
	});
	await revokeSession(h.db, owner.session);
	expect(await h.queue.submit(owner, live)).toEqual({ error: "invalid" });
	expect(h.uploads).toEqual([]);
});

test.each([
	[2, 5001],
	[3, 5001],
	[3, 5],
] as const)(
	"an old-origin file%d ToAPIs edit with a %d-character prompt only replays its exact claim",
	async (version, length) => {
		const h = await harness("toapis");
		const stage = await h.stage(1);
		const draft = createSeedreamDraft("toapis", "edit");
		draft.options.resolution = "2K";
		const prompt = "🌿".repeat(length);
		const body = (text: string) => ({
			draft: {
				...draft,
				prompt: text,
				references:
					version === 2 ? [{ kind: "upload", url: filePlaceholder }] : [{ kind: "file", stage }],
			},
			...(version === 2 && { stage }),
			count: 1,
			retryLimit: 0,
			acceptUnknown: true,
		});
		if (length > 5000) expect(parseFileRequest(body(prompt), "submit")).toBeNull();
		const mac = await reviewMac(h);
		const id = crypto.randomUUID();
		const terms = "c".repeat(64);
		const prefix = `file${version}.${id}.${terms}.`;
		const unsigned = parsedRequest({ ...body(prompt), token: prefix + "0".repeat(64) }, "submit");
		// The pre-transition signer and durable claim included the full URL. Reparse
		// the click below so only the stored fixture has the old request.
		Object.assign(unsigned.request, { url: "https://toapis.com/v1/images/generations" });
		const signature =
			version === 2
				? r1bReviewSignature(mac, id, terms, owner.owner, owner.session, unsigned)
				: mac(
						"file-review-v3",
						id,
						terms,
						owner.owner,
						owner.session,
						signedSlots(unsigned.slots),
						unsigned.draft,
						unsigned.request,
						1,
						0,
					);
		const token = prefix + signature;
		const click = (text: string) => parsedRequest({ ...body(text), token }, "submit");
		const live = click(prompt);
		expect(await h.queue.submit(owner, live)).toEqual({ error: "invalid" });
		if (length > 5000) expect(await h.queue.review(owner, live)).toEqual({ error: "invalid" });
		expect(await jobs(h)).toBeEmpty();
		const binding = acceptedFileBinding(mac, owner.owner, token, unsigned);
		await h.db.use((db) =>
			db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline,file_owner,file_phase,file_references,task_id,submission_recorded_at)
		VALUES(${id},${binding},'toapis',1,'{}','waiting','doubao-seedream-5-5',1,300003,'legacy','edit-recorded',1,'task',3)`),
		);
		await h.queue.close();
		await providerStore(h.db).save("toapis", "replacement", h.now(), true, 1, false, [
			"doubao-seedream-5-5",
		]);
		const reopened = await h.reopen();
		expect(await reopened.submit(owner, live)).toEqual({ jobId: id });
		expect(await reopened.submit({ ...owner, owner: "other" }, live)).toEqual({ error: "invalid" });
		expect(await reopened.submit(owner, click(`${prompt}!`))).toEqual({ error: "invalid" });
		await revokeSession(h.db, owner.session);
		expect(await reopened.submit(owner, live)).toEqual({ error: "invalid" });
		expect(h.uploads).toBeEmpty();
		expect(h.edits).toBeEmpty();
	},
);

test("terms drift answers stale without positions and keeps every staged copy", async () => {
	const h = await harness("toapis");
	const live = h.request([await h.stage(1), await h.stage(2)]);
	const { click } = await h.review(live);
	await providerStore(h.db).save("toapis", "replacement", h.now(), true, 1, false, [
		"doubao-seedream-5-5",
	]);
	expect(await h.queue.submit(owner, click)).toEqual({ error: "stale" });
	expect(await h.queue.review(owner, parsedRequest(bodyOf(live)))).toHaveProperty("token");
});

async function submitOne(h: Harness, value: number, provider: SeedreamProvider = "poyo") {
	const { click } = await h.review(h.request([await h.stage(value)], provider));
	const answer = await h.queue.submit(owner, click);
	if (!("jobId" in answer)) throw new Error(JSON.stringify(answer));
	return answer.jobId;
}

test("grant verification owns one upload slot; a pending submit charges a place but does not count ahead", async () => {
	const grant = Promise.withResolvers<void>();
	const submit = Promise.withResolvers<void>();
	const upload = Promise.withResolvers<void>();
	let verifying = false;
	let submitting = false;
	let balances = 0;
	const h: Harness = await harness("poyo", {
		stages: {
			buffers: 2,
			pace: async () => {
				if (h.settled.length === 1 && !verifying) {
					verifying = true;
					await grant.promise;
				}
			},
		},
		hold: (bytes) => (bytes[0] === 2 ? upload.promise : undefined),
		dispatch: {
			balance: async () => {
				balances++;
				return "10";
			},
			edit: async () => {
				submitting = true;
				await submit.promise;
				return { kind: "accepted", taskId: "task" };
			},
		},
	});
	const activity = createActivity(h.db, { read: () => undefined }, async () => () => true);
	const tracker = createJobTracking(h.db, providerStore(h.db));
	cleanup.push(async () => void (await tracker.close()));
	try {
		const one = await submitOne(h, 1);
		await until(() => verifying);
		const two = await submitOne(h, 2);
		const three = await submitOne(h, 3);
		expect(balances).toBe(0);
		expect(h.uploads).toEqual([]);
		expect(await h.queue.leave(one)).toBe("started");
		const check = async (active: string, next: string) => {
			const { items } = await activity.read();
			expect(items).toContainEqual(expect.objectContaining({ job: active, ahead: null }));
			expect(items).toContainEqual(
				expect.objectContaining({ job: next, phase: "queued", ahead: 1 }),
			);
			const { jobs } = await tracker.history();
			expect(jobs.find(({ id }) => id === active)?.ahead).toBeUndefined();
			expect(jobs.find(({ id }) => id === next)).toMatchObject({ filePhase: "waiting", ahead: 1 });
		};
		await check(one, two);
		grant.resolve();
		await until(() => submitting && h.uploads.length === 2);
		expect(h.stages.buffered).toBe(1);
		await check(two, three);
		for (const id of [one, two])
			expect(await imageJobStore(h.db).get(id)).toMatchObject({
				file_dispatch_place: 1,
				wallet_open: 1,
				wallet_overlap: 1,
			});
		// A late settlement of the first model request cannot release the second transfer's slot.
		submit.resolve();
		await h.settled[0];
		await h.queue.credentialsChanged();
		expect(await imageJobStore(h.db).get(three)).toMatchObject({ file_phase: "waiting" });
		expect(h.uploads).toEqual([[1], [2]]);
	} finally {
		grant.resolve();
		submit.resolve();
		upload.resolve();
	}
});

test("a post-grant digest mismatch closes its wallet with zero provider calls", async () => {
	let reads = 0;
	let rechecking = false;
	const verify = Promise.withResolvers<void>();
	const h: Harness = await harness("poyo", {
		stages: {
			pace: async () => {
				if (h.settled.length && !rechecking) {
					rechecking = true;
					await verify.promise;
				}
			},
		},
		dispatch: {
			balance: async () => {
				reads++;
				return "10";
			},
		},
		record: (event) => diagnostics.record(event),
	});
	const diagnostics = await createDiagnostics(h.db.directory, { interval: null });
	cleanup.push(() => diagnostics.close());
	const second = await h.stage(2);
	const { click } = await h.review(h.request([await h.stage(1), second]));
	const answer = await h.queue.submit(owner, click);
	if (!("jobId" in answer)) throw new Error(JSON.stringify(answer));
	const { jobId } = answer;
	try {
		await until(() => rechecking);
		await writeFile(join(h.stages.directory, second.handle), new Uint8Array([9]));
	} finally {
		verify.resolve();
	}
	await Promise.all(h.settled);
	expect(await imageJobStore(h.db).get(jobId)).toMatchObject({
		file_phase: "unsent",
		file_stop: "stage-changed",
		file_stop_slot: 2,
		wallet_open: 0,
		wallet_before: null,
		wallet_after: null,
	});
	expect(reads).toBe(0);
	expect(h.uploads).toEqual([]);
	expect(h.edits).toEqual([]);
	await diagnostics.flush();
	const log = await readLog(diagnostics, new URLSearchParams({ job: jobId, report: "latest" }));
	expect(log.report).toBe("no-problem");
	expect(await diagnostics.jobsWithReports([jobId])).toEqual([]);
	expect(log.events.map((event) => event.type)).toEqual([
		"upload.failed",
		"upload.waiting",
		"upload.waiting",
	]);
	expect(log.events[0]).toMatchObject({
		ids: { job: jobId, request: null, providerRequest: null },
		attempt: null,
		http: null,
		excerpt: null,
		detail: {
			position: 2,
			files: 2,
			outcome: "unsent",
			reason: "stage-changed",
			sent: false,
			retriesUsed: 0,
		},
	});
	expect(JSON.stringify(log.events)).not.toContain(second.handle);
	expect(log.reportIds).toEqual({});
	for (const row of log.events) {
		const selected = await readLog(
			diagnostics,
			new URLSearchParams({ job: jobId, report: `${diagnostics.generation}.${row.id}` }),
		);
		expect(selected.report).toBe("unavailable");
	}
});

const breakUploadGate = (db: Installation) =>
	db.use((tx) =>
		tx.run(sql`CREATE TRIGGER fail_upload_hold BEFORE UPDATE OF upload_after ON provider_gate
			WHEN OLD.provider='poyo' BEGIN SELECT RAISE(ABORT,'Hold write failed'); END`),
	);
const repairUploadGate = (db: Installation) =>
	db.use((tx) => tx.run(sql`DROP TRIGGER fail_upload_hold`));

test.each([false, true])(
	"a failed final 429 hold write fences only its provider (drafts %j)",
	async (drafts) => {
		const final = Promise.withResolvers<void>();
		const posts: number[] = [];
		const h: Harness = await harness("poyo", {
			drafts,
			stages: { buffers: 1 },
			advanceUploadWaits: true,
			record: (event) => diagnostics.record(event),
			dispatch: {
				pin: async (_endpoint, bound) => {
					if (typeof bound !== "number" && posts.length < 6) {
						const { facts } = bound;
						facts.status = 429;
						facts.ms = 17;
						facts.body = new TextEncoder().encode(
							JSON.stringify({
								code: 429,
								detail: posts.length === 5 ? "https://cdn.example.org/private-marker" : "busy",
							}),
						);
						if (posts.length === 5) {
							facts.headers.set("retry-after", "90");
							facts.headers.set("x-request-id", "private-marker");
						}
					}
					return async () => {
						throw new Error("unexpected transport");
					};
				},
				upload: async (_provider, _key, file, bytes, _read, progress) => {
					if (!(bytes instanceof Uint8Array)) throw new Error("Expected a buffered image.");
					progress.onSent?.(bytes.length);
					posts.push(bytes[0]);
					if (bytes[0] === 1) {
						if (posts.length === 6) await final.promise;
						return interpretPoyoUpload(429, { code: 429 }, file);
					}
					return { kind: "ready", url: `https://storage.example.org/${posts.length}` };
				},
			},
		});
		const send = async (value: number, provider: SeedreamProvider = "poyo") => {
			if (!drafts) return submitOne(h, value, provider);
			const { accepted, click } = await draftReviews(h, [await h.stage(value)], provider)();
			const result = await h.queue.submit(accepted, click);
			if (!("jobId" in result)) throw Error(JSON.stringify(result));
			return result.jobId;
		};
		const diagnostics = await createDiagnostics(h.db.directory, { interval: null });
		cleanup.push(() => diagnostics.close());
		try {
			const one = await send(1);
			await until(() => posts.length === 6);
			const untilAt = h.now() + 90_000;
			await breakUploadGate(h.db);
			const two = await send(2);
			const three = await send(3, "toapis");
			final.resolve();
			await until(() => posts.includes(3));
			expect(posts).toEqual([1, 1, 1, 1, 1, 1, 3]);
			expect(await imageJobStore(h.db).get(one)).toMatchObject({ file_dispatch_place: 1 });
			if (drafts) {
				// A pass that read holds before settlement can still see the next queued
				// copy. Recheck the provider in the same transaction that would grant it.
				const allowed = await h.db.use((db) =>
					db.transaction(async (tx) => {
						const head = (await draftQueue(tx, "runtime")).find((c) => c.provider === "poyo");
						if (!head) throw Error("Missing Poyo.ai waiter");
						return eligibleDraftGrant(tx, "runtime", head, h.now());
					}),
				);
				expect(allowed).toBeFalse();
			}
			expect(await imageJobStore(h.db).get(two)).toMatchObject({
				file_phase: "waiting",
				dispatch_started_at: null,
			});
			expect(await imageJobStore(h.db).get(three)).toMatchObject({
				dispatch_started_at: expect.any(Number),
			});
			await diagnostics.flush();
			const { events } = await readLog(diagnostics, new URLSearchParams({ job: one }));
			const failed = events.filter(({ type }) => type === "upload.failed");
			expect(failed).toHaveLength(1);
			expect(failed[0]).toMatchObject({
				attempt: { n: 6, of: 6 },
				http: { method: "POST", status: 429, ms: 17 },
				ids: { job: one, providerRequest: null },
				detail: {
					bytesRead: 1,
					outcome: "unknown",
					reason: "throttled",
					retriesUsed: 5,
					retryAfterMs: 90_000,
					providerTextWithheld: true,
				},
				excerpt: null,
				providerCode: null,
			});
			expect(JSON.stringify(events)).not.toContain("private-marker");
			h.advance(5000);
			await repairUploadGate(h.db);
			await h.queue.credentialsChanged();
			await until(() => posts.includes(2));
			expect(h.now()).toBe(untilAt);
			expect(await h.db.use((tx) => readUploadHold(tx, "poyo"))).toBe(untilAt);
			expect(posts).toEqual([1, 1, 1, 1, 1, 1, 3, 2]);
		} finally {
			final.resolve();
		}
	},
);

test("shutdown before the Leave transaction starts settles the waiter as interrupted", async () => {
	const release = Promise.withResolvers<void>();
	const busy = Promise.withResolvers<void>();
	const blocked = Promise.withResolvers<void>();
	const shutdown = new AbortController();
	const h = await harness("poyo", { hold: release.promise, shutdown: shutdown.signal });
	try {
		await submitOne(h, 1);
		await until(() => h.uploads.length === 1);
		const two = await submitOne(h, 2);
		const occupying = h.db.use(async () => {
			blocked.resolve();
			await busy.promise;
		});
		await blocked.promise;
		const leave = h.queue.leave(two);
		shutdown.abort();
		busy.resolve();
		await occupying;
		const outcome = await leave;
		await h.queue.credentialsChanged();
		expect({ outcome, stop: (await imageJobStore(h.db).get(two))?.file_stop }).toEqual({
			outcome: "closing",
			stop: "interrupted",
		});
	} finally {
		busy.resolve();
		release.resolve();
	}
});

test("recovery records a pre-grant stop even when its line never flushed, preserving post-grant reports", async () => {
	const release = Promise.withResolvers<void>();
	let retrying = false;
	let lost = false;
	const h = await harness("poyo", {
		record: (event) => {
			if (!lost) diagnostics.record(event);
		},
		dispatch: {
			pin: async () => {
				throw new UploadTransportError("dns", true);
			},
			sleep: async () => {
				retrying = true;
				await release.promise;
			},
		},
	});
	const diagnostics = await createDiagnostics(h.db.directory, { interval: null });
	cleanup.push(() => diagnostics.close());
	try {
		const one = await submitOne(h, 1);
		await until(() => retrying);
		// The crash loses the next job's queued line events, not the granted job's failures.
		lost = true;
		const { click } = await h.review(h.request([url, await h.stage(2), await h.stage(3)]));
		const answer = await h.queue.submit(owner, click);
		if (!("jobId" in answer)) throw new Error(JSON.stringify(answer));
		const { jobId } = answer;
		const recovery = fileAttemptStore(h.db, "fresh-runtime");
		const stopped = await recovery.recover(h.now());
		expect(stopped).toHaveLength(1);
		for (const { job, positions } of stopped)
			recordUploadLine(diagnostics.record, job, positions, "upload.failed");
		expect(await recovery.recover(h.now())).toEqual([]);
		await diagnostics.flush();
		for (const id of [one, jobId])
			expect(await imageJobStore(h.db).get(id)).toMatchObject({
				file_stop: "interrupted",
				file_phase: "unsent",
				file_dispatch_place: 0,
			});
		const log = (job: string, report = "latest") =>
			readLog(diagnostics, new URLSearchParams({ job, report }));
		const boot = await log(jobId);
		expect(boot.reportIds).toEqual({});
		expect(boot.report).toBe("no-problem");
		expect(boot.events).toHaveLength(2);
		for (const [index, event] of boot.events.entries()) {
			expect(event).toMatchObject({
				type: "upload.failed",
				ids: { job: jobId, request: null },
				attempt: null,
				http: null,
			});
			expect(event.detail).toEqual({
				position: 3 - index,
				files: 2,
				outcome: "unsent",
				reason: "cancelled",
				sent: false,
				retriesUsed: 0,
			});
			expect((await log(jobId, `${diagnostics.generation}.${event.id}`)).report).toBe(
				"unavailable",
			);
		}
		expect(await diagnostics.jobsWithReports([one, jobId])).toEqual([one]);
		const granted = await log(one);
		expect(granted.report).toMatchObject({ text: expect.stringContaining("dns") });
		expect(Object.keys(granted.reportIds)).toHaveLength(1);
		expect(JSON.stringify(granted.report)).not.toContain("waiting in line");
		const line = granted.events.find((event) => event.type === "upload.waiting");
		if (!line) throw new Error("Missing line entry");
		expect((await log(one, `${diagnostics.generation}.${line.id}`)).report).toBe("unavailable");
		expect(h.uploads).toEqual([]);
	} finally {
		const close = h.queue.close();
		release.resolve();
		await close;
	}
});

test.each(["grant", "Leave"] as const)(
	"shutdown after the %s mutation rolls it back and interrupts the waiter",
	async (operation) => {
		const shutdown = new AbortController();
		const active = Promise.withResolvers<void>();
		let armed = false;
		const h = await harness("poyo", {
			shutdown: shutdown.signal,
			hold: active.promise,
			wrap: inClaim(operation === "grant" ? "run" : "all", () => {
				if (armed) shutdown.abort();
			}),
		});
		try {
			await submitOne(h, 1);
			await until(() => h.uploads.length === 1);
			const waiting = await submitOne(h, 2);
			armed = true;
			if (operation === "grant") {
				active.resolve();
				await h.settled[0];
			} else expect(await h.queue.leave(waiting)).toBe("closing");
			await h.queue.credentialsChanged();
			expect(shutdown.signal.aborted).toBeTrue();
			expect(await imageJobStore(h.db).get(waiting)).toMatchObject({
				file_phase: "unsent",
				file_stop: "interrupted",
				file_dispatch_place: 0,
				dispatch_started_at: null,
				wallet_open: 0,
				wallet_overlap: 0,
			});
			expect(h.uploads).toEqual([[1]]);
		} finally {
			active.resolve();
		}
	},
);

test.each([
	[{ kind: "unknown", reason: "throttled" }, "unknown", "upload-unknown", null],
	[{ kind: "rejected", reason: "validation" }, "rejected", "upload-rejected", null],
	[{ kind: "stored", reason: "expired-link" }, "unusable", "stored", "expired-link"],
	[{ kind: "ready", url: "https://storage.example.org/file" }, "stored", "stored", "interrupted"],
	[{ kind: "ready", url }, "unusable", "stored", "duplicate"],
	[{ kind: "stage-changed" }, "unknown", "upload-unknown", "stage-changed"],
] as const)(
	"a failed hold retains the %j outcome and deadline through restart",
	async (outcome, slot, phase, stop) => {
		let uploads = 0;
		const events: RecordInput[] = [];
		const h = await harness("poyo", {
			record: (event) => events.push(event),
			dispatch: {
				pin: async (_endpoint, bound) => {
					if (typeof bound !== "number") {
						bound.facts.status =
							outcome.kind === "unknown" ? 429 : outcome.kind === "rejected" ? 400 : 200;
						bound.facts.headers.set("retry-after", "90");
					}
					return async () => {
						throw new Error("unexpected transport");
					};
				},
				upload: async () => {
					uploads++;
					return outcome;
				},
			},
		});
		await breakUploadGate(h.db);
		const untilAt = h.now() + 90_000;
		const { click } = await h.review(h.request([await h.stage(1), url]));
		const answer = await h.queue.submit(owner, click);
		if (!("jobId" in answer)) throw new Error("Missing file claim.");
		const id = answer.jobId;
		await Promise.allSettled(h.settled);
		expect(await imageJobStore(h.db).get(id)).toMatchObject({
			file_phase: phase,
			file_dispatch_place: 1,
			retry_at: untilAt,
			wallet_open: 0,
		});
		expect(events.map(({ type }) => type)).toEqual([
			"upload.waiting",
			"upload.started",
			slot === "stored" ? "upload.succeeded" : "upload.failed",
		]);
		expect(events.at(-1)?.detail).toMatchObject({ outcome: slot, retryAfterMs: 90_000 });
		await h.queue.close();
		// Drop the fault trigger for the exact schema check, then restore it before recovery.
		await repairUploadGate(h.db);
		await h.stages.close();
		await h.db.close();
		const db = await openRuntimeInstallation(h.db.directory);
		cleanup.push(() => db.close());
		await breakUploadGate(db);
		const next = fileAttemptStore(db, "reopened");
		await next.recover(h.now() + 5_000);
		expect(await next.restoreHolds(h.now() + 6_000)).toEqual(new Set(["poyo"]));
		const row = () => imageJobStore(db).get(id);
		expect(await row()).toMatchObject({
			file_phase: phase,
			file_dispatch_place: 1,
			wallet_open: 0,
			wallet_finish_by: null,
			rejection: outcome.kind === "rejected" ? "validation" : null,
			file_stop: stop,
			uncertain_from: slot === "unknown" ? h.now() : null,
			uncertain_until: slot === "unknown" ? h.now() + 600_000 : null,
		});
		expect(
			await db.use((tx) =>
				tx.get(sql`SELECT outcome,attempts,uncertain FROM file_slot WHERE job_id=${id}`),
			),
		).toEqual({ outcome: slot, attempts: 1, uncertain: slot === "unknown" ? 1 : 0 });
		await repairUploadGate(db);
		await next.recover(h.now() + 10_000);
		expect(await db.use((tx) => readUploadHold(tx, "poyo"))).toBe(untilAt);
		expect(await db.use((tx) => readUploadHold(tx, "toapis"))).toBe(0);
		expect(await row()).toMatchObject({
			file_phase: phase,
			file_dispatch_place: 0,
			retry_at: null,
		});
		expect({ uploads, edits: h.edits }).toEqual({ uploads: 1, edits: [] });
	},
);
