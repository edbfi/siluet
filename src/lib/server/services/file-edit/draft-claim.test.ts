import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { draftAssignments, draftMembers } from "../../db/draft-batch";
import { startDraftUpload } from "../../db/draft-copy";
import type { InstallationTransaction } from "../../db/installation";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { UploadTransportError } from "../../providers/upload-post";
import { createScratchPool } from "../media-staging/scratch";
import { createStages } from "../media-staging/stages";
import { draftAttempts } from "./draft-attempts";
import { createDraftBatches } from "./draft-batches";
import { createDraftClaims } from "./draft-claim";
import { createDraftDispatch } from "./draft-dispatch";
import type { ResolvedDraft } from "./draft-identity";
import { draftIdentity } from "./draft-identity";
import { createDraftSender } from "./draft-sender";
import { uploadWithRetries } from "./upload-attempts";
import { createUploadProgress } from "./upload-progress";

async function fixture() {
	const root = await createOwnerDirectory();
	const db = await openRuntimeInstallation(root);
	const pool = createScratchPool(db, { bytes: 4 });
	await pool.reclaim();
	const stages = createStages(await pool.scope("image"));
	const runtime = "runtime";
	const scope = { owner: "owner", session: "session", composer: "image", revision: 1 };
	const batches = createDraftBatches(4);
	const claims = createDraftClaims(db, stages, runtime, batches);
	const dispatch = createDraftDispatch(db, runtime, batches, claims);
	await db.use(async (tx) => {
		await tx.run(
			sql`UPDATE provider_credential SET revision=1,ciphertext='fixture',verified_at=1,seedream=1`,
		);
	});
	try {
		const bytes = new Uint8Array([1, 2, 3, 4]);
		const mode = { revision: 1, rotated: false, width: 1, height: 1 };
		const stage = await stages.put(
			{ ...scope, draft: crypto.randomUUID() },
			{
				...mode,
				bytes,
				digest: createHash("sha256").update(bytes).digest("hex"),
				size: bytes.length,
				mime: "image/png",
				transform: "none",
			},
		);
		const file = {
			kind: "file",
			role: "guide",
			attachment: "attachment",
			stage,
			mode,
			profile: "still",
			uploadContract: "image",
		} as const;
		const draft: ResolvedDraft = {
			provider: "toapis",
			credentialRevision: 1,
			model: "fixture",
			operation: "edit",
			route: "/submit",
			contract: null,
			prompt: "same",
			options: {},
			cleaning: { enabled: true, revision: 1 },
			slots: [{ kind: "url", role: "guide", url: "https://example.org/a" }, file, file],
		};
		const review = batches.review(scope, draft);
		if (typeof review === "string") throw new Error(review);
		const { terms } = review;
		const insert = (id: string) => async (tx: InstallationTransaction) => {
			await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,file_phase,file_owner,file_references)
 VALUES (${id},${id},'toapis',1,'{}','submitting','fixture',10,'waiting',${runtime},3)`);
			return true;
		};
		const submit = (job: string, write = insert(job)) =>
			claims.claim({ scope, draft, terms, job, binding: job, acceptUploadCost: true }, write);
		return {
			db,
			scope,
			terms,
			insert,
			submit,
			draft,
			stages,
			runtime,
			batches,
			claims,
			dispatch,
			pool,
			bytes,
			close,
		};
	} catch (error) {
		await close();
		throw error;
	}
	async function close() {
		await claims.close();
		batches.shutdown();
		await stages.close();
		await db.close();
		await rm(root, { recursive: true, force: true });
	}
}
test("the next authorized job inherits the reserved transfer after Leave, even after attachment removal", async () => {
	const {
		db,
		scope,
		terms,
		insert,
		submit,
		draft,
		stages,
		runtime,
		batches,
		claims,
		dispatch,
		pool,
		bytes,
		close,
	} = await fixture();
	try {
		await expect(
			submit("rolled-back", async (tx) => {
				await insert("rolled-back")(tx);
				throw new Error("storage");
			}),
		).rejects.toThrow("storage");
		expect(await db.use((tx) => draftMembers(tx, terms.batch))).toEqual([]);
		const key = { batch: terms.batch, file: 2, copy: 1 };
		expect(await claims.transfer(key)).toBeUndefined();
		expect(await submit("a")).toEqual({ position: 1, reservations: [key] });
		expect(await submit("b")).toEqual({ position: 2, reservations: [] });
		expect(
			(await db.use((tx) => draftAssignments(tx, "b"))).map((s) => [
				s.position,
				s.file,
				s.authorized,
			]),
		).toEqual([
			[2, 2, 1],
			[3, 2, 1],
		]);
		expect(stages.buffered).toBe(0);
		expect(
			(await dispatch.reconcile({ kind: "stop", job: "a", reason: "cancelled" })).stopped,
		).toEqual(["a"]);
		expect(await dispatch.release("a")).toBeTrue();
		expect((await dispatch.reconcile({ kind: "grant", key })).grantedTo).toBe("b");
		const reuse = batches.review(scope, draft);
		if (typeof reuse === "string") throw new Error(reuse);
		expect(reuse.terms.requiresUploadConsent).toBeFalse();
		expect(
			await claims.claim(
				{ scope, draft, terms: reuse.terms, job: "c", binding: "c", acceptUploadCost: false },
				insert("c"),
			),
		).toEqual({ position: 3, reservations: [] });
		await stages.revoke(scope.session);
		const transfer = await claims.transfer(key);
		if (!transfer) throw new Error("Lost transfer");
		expect(transfer.held.tryBuffer()).toBeTrue();
		expect(stages.buffered).toBe(4);
		expect(await transfer.held.check?.()).toBeNull();
		expect(await transfer.held.next(transfer.index)).toEqual(bytes);
		expect(pool.used).toBe(4);
		const marker = await db.use((c) =>
			c.transaction((tx) => startDraftUpload(tx, runtime, key, 101), { behavior: "immediate" }),
		);
		if (!marker) throw new Error("Missing attempt");
		const receipt = {
			kind: "ready",
			url: "https://example.org/stored",
			invalidExpiry: true,
		} as const;
		expect((await dispatch.finish(marker, receipt))?.stopped).toEqual(["c"]);
		expect(await dispatch.finish(marker, receipt)).toBeUndefined();
		expect(batches.read("b", key)).toEqual(receipt);
		expect(batches.read("c", key)).toBeNull();
		expect(await dispatch.release("c")).toBeTrue();
		const replacement = batches.review(scope, draft);
		if (typeof replacement === "string") throw new Error(replacement);
		expect(replacement.terms).toMatchObject({
			requiresUploadConsent: true,
			slots: [
				{ copy: 2, transfer: "first-use-only" },
				{ copy: 2, transfer: "first-use-only" },
			],
		});
		expect(pool.used).toBe(0);
		expect(stages.buffered).toBe(0);
		expect(await claims.transfer(key)).toBeUndefined();
	} finally {
		await close();
	}
});

test("Leave between durable commit and receipt of the stage handle releases the cancelled pin", async () => {
	const { db, scope, terms, submit, stages, claims, dispatch, pool, close } = await fixture();
	const committed = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const original = stages.claimAll;
	stages.claimAll = async (...args) => {
		const result = await original(...args);
		committed.resolve();
		await resume.promise;
		return result;
	};
	try {
		const key = { batch: terms.batch, file: 2, copy: 1 };
		const pending = submit("leaving");
		await committed.promise;
		await stages.revoke(scope.session);
		expect(pool.used).toBe(4);
		const leaving = dispatch.reconcile({ kind: "stop", job: "leaving", reason: "cancelled" });
		await db.use(async () => {});
		resume.resolve();
		expect((await leaving).cancelled).toEqual([key]);
		await pending;
		expect(await claims.transfer(key)).toBeUndefined();
		expect(pool.used).toBe(0);
	} finally {
		resume.resolve();
		await close();
	}
});

test("one granted copy keeps its retry budget and captured sender for a remaining share-only member", async () => {
	const {
		submit,
		db,
		runtime,
		bytes,
		scope,
		draft,
		terms,
		dispatch,
		batches,
		claims,
		insert,
		close,
	} = await fixture();
	try {
		const key = { batch: terms.batch, file: 2, copy: 1 };
		await submit("a");
		expect((await dispatch.reconcile({ kind: "grant", key })).grantedTo).toBe("a");
		const review = batches.review(scope, draft);
		if (typeof review === "string") throw Error(review);
		await claims.claim(
			{ scope, draft, terms: review.terms, job: "b", binding: "b", acceptUploadCost: false },
			insert("b"),
		);
		const slot = draft.slots[1];
		if (slot.kind !== "file") throw Error("Missing file");
		let clock = 100,
			pins = 0,
			posts = 0;
		const copy = draftAttempts(db, runtime, key, "a", dispatch);
		const result = await uploadWithRetries(
			{
				db,
				owner: runtime,
				id: "a",
				provider: "toapis",
				key: "fixture",
				model: null,
				operation: null,
				files: 1,
				copy,
				pin: async () => {
					if (++pins === 1) throw new UploadTransportError("dns");
					return async () => Response.json({});
				},
				upload: async () => {
					posts++;
					if (posts === 1) return { kind: "unknown", retry: true, sent: false };
					if (posts === 2) return { kind: "unknown", retry: true };
					return { kind: "ready", url: "https://example.org/shared" };
				},
				progress: createUploadProgress(),
				record: () => {},
				now: () => clock,
				random: () => 0,
				sleep: async (ms) => {
					clock += ms;
					if (posts === 2) {
						await dispatch.reconcile({ kind: "stop", job: "a", reason: "expired-link" });
						expect(await dispatch.release("a")).toBeFalse();
					}
				},
				closing: () => false,
				expired: () => undefined,
				expiredLink: () => {},
				urls: () => [],
			},
			{ position: 2, stage: slot.stage, source: bytes },
		);
		if (result.kind !== "ready") throw Error("No receipt");
		expect(await copy.finish(result)).toBeDefined();
		expect(pins).toBe(4);
		expect((await db.use((tx) => draftAssignments(tx, "b")))[0]).toMatchObject({
			outcome: "stored",
			attempts: 2,
			uncertain: 1,
			retries_used: 2,
			granted_to: "a",
			first_try_at: 100,
			authorized: 0,
		});
		expect(batches.read("b", key)?.url).toBe(result.url);
		expect(await dispatch.release("a")).toBeTrue();
		expect(await claims.transfer(key)).toBeUndefined();
	} finally {
		await close();
	}
});

test.each(["rollback", "unsent", "dns"] as const)(
	"a shared transfer that ends at %s records only its actual retry cost",
	async (failure) => {
		const { submit, db, runtime, bytes, draft, terms, dispatch, claims, close } = await fixture();
		try {
			const key = { batch: terms.batch, file: 2, copy: 1 };
			await submit("a");
			expect((await dispatch.reconcile({ kind: "grant", key })).grantedTo).toBe("a");
			const slot = draft.slots[1];
			if (slot.kind !== "file") throw Error("Missing file");
			let clock = 100,
				closing = false,
				pins = 0;
			const copy = draftAttempts(db, runtime, key, "a", dispatch);
			const begin = copy.begin;
			copy.begin = async (...args) => {
				const won = await begin(...args);
				if (failure === "rollback") closing = true;
				return won;
			};
			const result = await uploadWithRetries(
				{
					db,
					owner: runtime,
					id: "a",
					provider: "toapis",
					key: "fixture",
					model: null,
					operation: null,
					files: 1,
					copy,
					pin: async () => {
						pins++;
						if (failure === "dns") throw new UploadTransportError("dns");
						return async () => Response.json({});
					},
					upload: async () => ({ kind: "unknown", retry: true, sent: false }),
					progress: createUploadProgress(),
					record: () => {},
					now: () => clock,
					random: () => 0,
					sleep: async (ms) => {
						clock += Math.max(ms, 600000);
					},
					closing: () => closing,
					expired: () => undefined,
					expiredLink: () => {},
					urls: () => [],
				},
				{ position: 2, stage: slot.stage, source: bytes },
			);
			expect(result.kind).toBe("stop");
			expect(await copy.finish(result)).toBeDefined();
			expect((await db.use((tx) => draftAssignments(tx, "a")))[0]).toMatchObject({
				outcome: "unsent",
				attempts: 0,
				uncertain: 0,
				retries_used: failure === "rollback" ? 0 : 5,
			});
			expect(pins).toBe(failure === "rollback" ? 1 : 6);
			expect(await claims.transfer(key)).toBeUndefined();
		} finally {
			await close();
		}
	},
);

test.each(["stored", "slot-refused", "collision", "lost-dependency"] as const)(
	"a numbered transfer validates every assigned position before publication: %s",
	async (kind) => {
		const { submit, db, runtime, draft, terms, dispatch, claims, batches, bytes, close } =
			await fixture();
		try {
			const key = { batch: terms.batch, file: 2, copy: 1 };
			await submit("a");
			await submit("b");
			const transfer = await claims.transfer(key);
			if (!transfer?.held.tryBuffer()) throw Error("No buffer");
			expect((await dispatch.reconcile({ kind: "grant", key })).grantedTo).toBe("a");
			const slot = draft.slots[1];
			if (slot.kind !== "file") throw Error("Missing file");
			let sends = 0;
			const url =
				kind === "collision" ? "https://example.org/a" : "https://storage.example.org/result";
			const events: string[] = [];
			const sender = createDraftSender(db, runtime, dispatch, batches, {
				progress: createUploadProgress(),
				record: (e) => {
					if (e.detail?.copy === 1) events.push(e.type);
				},
				pin: async () => {
					if (kind === "lost-dependency") {
						await dispatch.reconcile({ kind: "stop", job: "a", reason: "expired-link" });
						await dispatch.reconcile({ kind: "stop", job: "b", reason: "cancelled" });
					}
					return async (_url, init) => {
						sends++;
						const body = await new Response(init.body as ReadableStream).bytes();
						expect(Buffer.from(body).includes(bytes)).toBeTrue();
						return Response.json({
							success: true,
							data: { id: "file", url, size: bytes.length, mime_type: "image/png" },
						});
					};
				},
			});
			await sender(
				{
					job: "a",
					batch: key.batch,
					key: "fixture",
					draft,
					fingerprint: draftIdentity(draft).fingerprint,
					live: {
						input: { provider: "toapis" },
						slots: draft.slots,
						files: [
							{ position: 2, stage: slot.stage },
							{ position: 3, stage: slot.stage },
						],
						build: () => null,
						accepts: (i) => !(kind === "slot-refused" && i === 3),
					},
				},
				key,
				transfer,
			);
			const outcome =
				kind === "stored" ? "stored" : kind === "lost-dependency" ? "unsent" : "unusable";
			expect(sends).toBe(kind === "lost-dependency" ? 0 : 1);
			expect(events.at(-1)).toBe(kind === "stored" ? "upload.succeeded" : "upload.failed");
			expect((await db.use((tx) => draftAssignments(tx, "b")))[0].outcome).toBe(outcome);
			expect(batches.read("b", key)?.url).toBe(kind === "stored" ? url : undefined);
			expect(await claims.transfer(key)).toBeUndefined();
		} finally {
			await close();
		}
	},
);

test.each(["hold-write", "long-throttle"] as const)(
	"a usable receipt survives %s without releasing dependent jobs to submit",
	async (kind) => {
		const { db, submit, terms, dispatch, batches, runtime, close } = await fixture();
		try {
			const key = { batch: terms.batch, file: 2, copy: 1 };
			await submit("a");
			await submit("b");
			await dispatch.reconcile({ kind: "grant", key });
			const copy = draftAttempts(db, runtime, key, "a", dispatch);
			expect(
				await db.use((c) =>
					c.transaction((tx) => copy.begin(tx, 100, 100, false), { behavior: "immediate" }),
				),
			).toBeTrue();
			const until = Date.now() + 720000;
			const result = await copy.finish({
				kind: "ready",
				url: "https://storage.example.org/ready",
				unsafe: false,
				verdict: { succeeded() {}, failed() {} },
				...(kind === "hold-write" ? { pendingHold: until } : { throttledUntil: until }),
			});
			expect(result?.stopped).toEqual(["a", "b"]);
			expect((await db.use((tx) => draftAssignments(tx, "b")))[0]).toMatchObject({
				outcome: "stored",
				attempts: 1,
				uncertain: 0,
			});
			expect(batches.read("b", key)?.url).toBe("https://storage.example.org/ready");
			expect(
				await db.use((tx) =>
					tx.get(sql`SELECT file_phase,file_stop,retry_at FROM image_job WHERE id='b'`),
				),
			).toEqual({
				file_phase: "stored",
				file_stop: kind === "hold-write" ? "interrupted" : "cooldown",
				retry_at: until,
			});
			if (kind === "hold-write")
				expect(
					await db.use((tx) =>
						tx.get(sql`SELECT upload_after FROM provider_gate WHERE provider='toapis'`),
					),
				).toEqual({ upload_after: until });
		} finally {
			await close();
		}
	},
);
