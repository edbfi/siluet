import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import type { RequestEvent } from "@sveltejs/kit";
import { sql } from "drizzle-orm";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import { imageJobStore } from "../../db/image-job-store";
import { mediaCleaning } from "../../db/media-cleaning";
import { nanoParentIn } from "../../db/nano-continuation";
import { providerStore } from "../../db/provider-store";
import { nanoOfficial } from "../../providers/toapis/image";
import * as evidence from "../../providers/toapis/nano-evidence";
import { UploadTransportError } from "../../providers/upload-post";
import { completedNano } from "../queue/nano-continuation.fixture";
import { createDraftBatches } from "./draft-batches";
import { fileAction } from "./http";
import { createFileQueue } from "./queue";
import { openTestStages } from "./stages.fixture";

const link = { kind: "url", url: "https://cdn.example.net/red.png?sig=private" };
const prompt = "Add a ribbon";
const hosted = "https://storage.example.org/1";
async function fixture() {
	const { h, parent } = await completedNano();
	const row = queueRowFor({
		provider: "toapis",
		model: nanoOfficial,
		route: "POST /v1/images/generations",
		operation: "reference-image-edit",
	});
	if (!row) throw Error("Missing Nano edit");
	const operationKey = row.key;
	const { owner, session } = h.scope;
	const events: string[] = [];
	const posts: unknown[] = [];
	const waits: number[] = [];
	const pinLimits: number[] = [];
	let onUpload: () => Promise<Response | undefined> | Promise<void> = async () => {};
	let onPin = async (_model: boolean) => {};
	let onEdit = async () => `tsk_img_edit_${posts.length}`;
	const shutdown = new AbortController();
	async function open() {
		const stages = await openTestStages(h.db, { now: h.clock });
		const files = await createFileQueue(
			h.db,
			"nano-files",
			stages,
			providerStore(h.db).credential,
			{
				batches: createDraftBatches(10, h.clock),
				schedule: () => {},
				options: {
					sleep: async (ms) => {
						waits.push(ms);
						h.advance(ms);
					},
					pin: async (endpoint, bound) => {
						if (typeof bound === "number") pinLimits.push(bound);
						await onPin(typeof bound === "number");
						return async (url, init) => {
							if (init.method !== "POST" || url !== endpoint) throw Error("Unexpected transport");
							if (typeof bound !== "number") {
								await new Response(init.body).arrayBuffer();
								events.push("upload");
								const copy = events.filter((event) => event === "upload").length;
								return (
									(await onUpload()) ??
									Response.json({
										success: true,
										data: {
											id: `file_${copy}`,
											url: `https://storage.example.org/${copy}`,
											size: 1,
											mime_type: "image/jpeg",
										},
									})
								);
							}
							events.push("edit");
							posts.push(JSON.parse(String(init.body)));
							return Response.json({
								id: await onEdit(),
								model: nanoOfficial,
								object: "generation.task",
								status: "queued",
							});
						};
					},
				},
			},
			{
				now: h.clock,
				loadFeeds: h.loadFeeds,
				shutdown: shutdown.signal,
				checkNano: async (...args) => {
					events.push("read");
					return h.checkNano(...args);
				},
			},
		);
		return {
			files,
			stages,
			async close() {
				await files.close();
				await stages.close();
			},
		};
	}
	let app = await open();
	const pending = { kind: "pending", draft: crypto.randomUUID(), generation: 1 };
	const editor = { composer: crypto.randomUUID(), revision: 1, attachments: [crypto.randomUUID()] };
	const draft = createDerivedDraft(row, prompt);
	function body(file: unknown, continues: string | null = parent) {
		return {
			operationKey,
			draft: { ...draft, ...(continues && { continues }), references: [link, file] },
			batch: editor,
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		};
	}
	async function post(data: unknown, operation: "review" | "submit" = "review") {
		const response = await fileAction(
			{
				request: new Request("http://localhost", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(data),
				}),
				locals: {
					session: { username: owner, digest: session },
					studio: { files: app.files, queue: { observe: async () => null } },
				},
			} as unknown as RequestEvent,
			operation,
			"image",
		);
		return { status: response.status, ...(await response.json()) };
	}
	async function stage(value = 5) {
		const bytes = new Uint8Array([value]);
		const setting = await mediaCleaning(h.db).read();
		return {
			kind: "file",
			stage: await app.stages.put(
				{ owner, session, draft: value === 5 ? pending.draft : crypto.randomUUID() },
				{
					bytes,
					digest: createHash("sha256").update(bytes).digest("hex"),
					size: 1,
					mime: "image/jpeg",
					transform: setting.enabled ? "none" : "original",
					revision: setting.revision,
					rotated: false,
					width: 300,
					height: 200,
				},
				{ generation: 1 },
			),
		};
	}
	const secondAttachment = crypto.randomUUID();
	async function prepare(file: unknown, extra?: unknown) {
		const request = body(file);
		if (extra) {
			request.draft.references.push(extra);
			request.batch = { ...editor, attachments: [...editor.attachments, secondAttachment] };
		}
		const review = await post(request);
		expect(review).toMatchObject({
			status: 200,
			notice: expect.stringContaining(parent),
			requiresConsent: true,
			quote: { status: "unknown" },
		});
		expect(JSON.stringify(review)).not.toContain("tsk_img_");
		return {
			...request,
			draft: {
				...request.draft,
				references: [
					link,
					...review.files.map(({ stage }: { stage: unknown }) => ({ kind: "file", stage })),
				],
			},
			token: review.token,
			acceptUnknown: true,
			batch: {
				...request.batch,
				terms: review.batch.terms,
				acceptUploadCost: review.batch.terms.requiresUploadConsent,
			},
		};
	}
	async function settled(id: string) {
		const store = imageJobStore(h.db, h.clock);
		for (let i = 0; i < 200; i++) {
			const job = await store.get(id);
			if (job && job.state !== "submitting") return job;
			await Bun.sleep(5);
		}
		throw Error(`File dispatch did not settle: ${events.join(",")}`);
	}
	return {
		h,
		waits,
		pinLimits,
		parent,
		events,
		posts,
		post,
		body,
		pending,
		stage,
		prepare,
		settled,
		shutdown,
		async submit() {
			const click = await prepare(await stage());
			const reply = await post(click, "submit");
			expect(reply.status).toBe(200);
			return reply.jobId as string;
		},
		async message(id: string) {
			return (await h.summaries()).find((job) => job.id === id)?.message;
		},
		onEdit: (fn: typeof onEdit) => {
			onEdit = fn;
		},
		onPin: (fn: typeof onPin) => {
			onPin = fn;
		},
		onUpload: (fn: typeof onUpload) => {
			onUpload = fn;
		},
		leave: (id: string) => app.files.leave(id),
		async restart() {
			await app.close();
			await h.restart();
			app = await open();
		},
		async [Symbol.asyncDispose]() {
			await app.close();
			await h.close();
		},
	};
}

test("withdrawn evidence prevents a new Review or claim while preserving authenticated replay", async () => {
	await using a = await fixture();
	const file = await a.stage();
	const first = await a.prepare(file);
	const accepted = await a.post(first, "submit");
	expect((await a.settled(accepted.jobId)).task_id).toBe("tsk_img_edit_1");
	const second = await a.prepare(file);
	const removed = spyOn(evidence, "currentNanoEvidence").mockReturnValue(null);
	try {
		expect((await a.post(a.body(file))).status).not.toBe(200);
		expect((await a.post(second, "submit")).status).not.toBe(200);
		expect(await a.post(first, "submit")).toEqual(accepted);
		expect(a.events).toEqual(["read", "upload", "read", "edit"]);
	} finally {
		removed.mockRestore();
	}
});

test("a continued Nano edit checks the parent around a transfer, signs Queue when ready and replays after restart", async () => {
	await using a = await fixture();
	const fresh = await a.post(a.body(a.pending, null));
	expect(fresh.status).toBe(200);
	const provisional = await a.post(a.body(a.pending));
	expect(provisional).toMatchObject({
		status: 200,
		provisional: true,
		notice: expect.stringContaining(a.parent),
	});
	expect(fresh.batch.terms.batch).not.toBe(provisional.batch.terms.batch);
	const click = { ...(await a.prepare(await a.stage())), whenReady: provisional.token };
	expect(a.events).toEqual([]);
	const submit = (data: unknown) => a.post(data, "submit");
	for (const bad of [
		{ ...click, whenReady: fresh.token },
		{ ...click, acceptUnknown: false },
		{ ...click, batch: { ...click.batch, acceptUploadCost: false } },
		{ ...click, draft: { ...click.draft, continues: crypto.randomUUID() } },
	])
		expect((await submit(bad)).status).not.toBe(200);
	expect(a.events).toEqual([]);
	const [one, two] = await Promise.all([submit(click), submit(click)]);
	expect(one).toEqual(two);
	expect(one).toMatchObject({ status: 200, jobId: expect.any(String) });
	const job = await a.settled(one.jobId);
	expect(job.task_id).toBe("tsk_img_edit_1");
	expect(a.events).toEqual(["read", "upload", "read", "edit"]);
	expect(JSON.stringify(a.posts)).toBe(
		JSON.stringify([
			{
				model: nanoOfficial,
				prompt,
				size: "1:1",
				n: 1,
				disable_nsfw: false,
				image_urls: [link.url, hosted],
				previous_task_id: "tsk_img_kite_1",
				metadata: {
					resolution: "4K",
					grounding: "none",
					imageOutputOptions: { mimeType: "image/png" },
				},
			},
		]),
	);
	expect(JSON.parse(job.contract ?? "{}")).toMatchObject({
		continues: a.parent,
		parentDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
	});
	expect(JSON.stringify(job)).not.toContain("tsk_img_kite_1");
	await a.restart();
	a.h.advance(2 * 86400_000);
	expect(await submit(click)).toEqual(one);
	expect(a.events).toHaveLength(4);
});

function parentReply(expiry: number, available = true) {
	return Response.json({
		id: "tsk_img_kite_1",
		model: nanoOfficial,
		object: "generation.task",
		status: "completed",
		expires_at: Math.floor(expiry / 1000),
		result: {
			type: "image",
			continuation_available: available,
			data: [{ url: "https://cdn.example.net/kite-0.png" }],
		},
	});
}
test.each(["before", "after"])(
	"a refusal %s upload persists an earlier cutoff and shows only possible charges",
	async (when) => {
		await using a = await fixture();
		const refuse = async () => parentReply(a.h.clock() + 5000, false);
		if (when === "before") a.h.onRead(refuse);
		else
			a.onUpload(async () => {
				a.h.onRead(refuse);
			});
		const id = await a.submit();
		expect(await a.settled(id)).toMatchObject({ file_stop: "continuation-refused", task_id: null });
		expect(a.events).toEqual(when === "before" ? ["read"] : ["read", "upload", "read"]);
		const message = await a.message(id);
		expect(message).toContain("declined");
		expect(message?.includes("Uploads may still cost")).toBe(when === "after");
		a.h.advance(6000);
		expect(await a.h.nanoTarget(a.parent)).toBeFalsy();
	},
);

test.each(["before", "after"])(
	"a query cooldown %s upload reports the retry time and any possible charges",
	async (when) => {
		await using a = await fixture();
		const throttle = async () =>
			Response.json(
				{ error: { code: "rate_limit_exceeded" } },
				{ status: 429, headers: { "X-RateLimit-Category": "async_query", "Retry-After": "30" } },
			);
		if (when === "before") a.h.onRead(throttle);
		else
			a.onUpload(async () => {
				a.h.onRead(throttle);
			});
		const id = await a.submit();
		const job = await a.settled(id);
		expect(job).toMatchObject({
			file_stop: "cooldown",
			task_id: null,
			retry_at: a.h.clock() + 30000,
		});
		const message = await a.message(id);
		expect(message).toContain(new Date(a.h.clock() + 30000).toISOString());
		expect(message?.includes("Uploads may still cost")).toBe(when === "after");
		expect(a.posts).toHaveLength(0);
	},
);

test.each(["upload", "retry", "model"])(
	"signer replacement while pinning the %s stops the next POST",
	async (phase) => {
		await using a = await fixture();
		if (phase === "retry") a.onUpload(async () => new Response("Lost acknowledgement"));
		a.onPin(async (model) => {
			if (phase === "model" ? model : phase === "upload" || a.events.includes("upload"))
				await a.h.db.use((db) =>
					db.run(sql`UPDATE image_review_key SET secret=${"ab".repeat(32)}`),
				);
		});
		const id = await a.submit();
		expect(await a.settled(id)).toMatchObject({
			file_stop: "continuation-unconfirmed",
			task_id: null,
		});
		expect(a.events).toEqual(
			phase === "upload"
				? ["read"]
				: phase === "retry"
					? ["read", "upload"]
					: ["read", "upload", "read"],
		);
		expect((await a.message(id))?.includes("Uploads may still cost")).toBe(phase !== "upload");
	},
);

test.each(["during upload", "after handoff", "collision"])(
	"a Nano file job keeps only a unique acknowledgement (%s)",
	async (phase) => {
		await using a = await fixture();
		const rotate = async () => {
			await providerStore(a.h.db).save("toapis", "replacement", a.h.clock(), false, 1);
		};
		if (phase === "during upload") a.onUpload(rotate);
		else
			a.onEdit(async () => {
				if (phase === "collision") return "tsk_img_kite_1";
				await rotate();
				return "tsk_img_after";
			});
		const id = await a.submit();
		const job = await a.settled(id);
		if (phase === "during upload") {
			expect(job).toMatchObject({ file_stop: "continuation-unconfirmed", task_id: null });
			expect(a.posts).toHaveLength(0);
		} else {
			expect(job).toMatchObject(
				phase === "collision" ? { task_id: null, state: "unknown" } : { task_id: "tsk_img_after" },
			);
			expect(a.posts).toHaveLength(1);
		}
	},
);

test("the next Review shares an in-flight copy and reuses a stored one, each checking the parent before generation", async () => {
	await using a = await fixture();
	const file = await a.stage();
	const click = await a.prepare(file);
	const uploading = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	a.onUpload(async () => {
		uploading.resolve();
		await release.promise;
	});
	const queue = (data: unknown) => a.post(data, "submit");
	const first = await queue(click);
	await uploading.promise;
	let second: { status: number; jobId: string };
	let cancelled: string;
	try {
		const next = await a.prepare(file);
		expect(next.batch.terms).toMatchObject({
			batch: click.batch.terms.batch,
			requiresUploadConsent: false,
			slots: [{ position: 2, copy: 1, transfer: "share" }],
		});
		second = await queue(next);
		cancelled = (await queue(await a.prepare(file))).jobId;
		expect(await a.leave(cancelled)).toBe("left");
		expect(await a.settled(cancelled)).toMatchObject({
			dispatch_started_at: null,
			file_stop: "cancelled",
			task_id: null,
		});
		expect(second.status).toBe(200);
		expect(a.events).toEqual(["read", "upload"]);
	} finally {
		release.resolve();
	}
	const initial = await Promise.all([a.settled(first.jobId), a.settled(second.jobId)]);
	expect(await a.message(cancelled)).toBe("Left the upload line. Nothing was sent.");
	expect(initial.map((x) => x.file_stop)).toEqual([null, null]);
	const third = await queue(await a.prepare(file));
	expect((await a.settled(third.jobId)).task_id).toBe("tsk_img_edit_3");
	expect(a.events.filter((x) => x === "upload")).toHaveLength(1);
	expect(a.h.reads).toEqual(Array(5).fill("tsk_img_kite_1"));
	expect(a.posts).toHaveLength(3);
});

test.each(["receipt expiry", "shutdown after grant"])(
	"a stopped job does not warn about another job’s upload cost (%s)",
	async (reason) => {
		await using a = await fixture();
		const { h } = a;
		// Receipt parsing uses the wall clock.
		using _clock = spyOn(Date, "now").mockImplementation(h.clock);
		const first = await a.stage();
		const second = await a.stage(6);
		const start = h.clock();
		let uploads = 0;
		a.onUpload(async () => {
			uploads++;
			return Response.json({
				success: true,
				data: {
					id: `file_${uploads}`,
					url: `https://storage.example.org/${uploads}`,
					size: 1,
					mime_type: "image/jpeg",
					expires_at: new Date(start + (uploads === 1 ? 60_000 : 120_000)).toISOString(),
				},
			});
		});
		const queue = async () => a.post(await a.prepare(first, second), "submit");
		const original = await queue();
		expect((await a.settled(original.jobId)).task_id).toBe("tsk_img_edit_1");
		// Only the first copy needs a new upload. The second is still reusable.
		h.advance(start + 110_000 - h.clock());
		if (reason === "receipt expiry") {
			h.onRead(async () => {
				h.advance(start + 120_000 - h.clock());
				return undefined;
			});
		} else a.onPin(async () => a.shutdown.abort());
		const { jobId } = await queue();
		const stopped = await a.settled(jobId);
		if (reason === "receipt expiry") {
			expect(stopped).toMatchObject({ file_stop: "expired-link", file_stop_slot: 3 });
		} else {
			expect(stopped).toMatchObject({
				file_stop: "interrupted",
				dispatch_started_at: expect.any(Number),
			});
		}
		expect(await a.message(jobId)).not.toContain("Uploads may still cost");
		expect(uploads).toBe(2);
		expect(a.posts).toHaveLength(1);
	},
);

test("Leave remains available during the first GET and cancels all transfers", async () => {
	await using a = await fixture();
	const reading = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	a.h.onRead(async () => {
		reading.resolve();
		await release.promise;
		return undefined;
	});
	const id = await a.submit();
	await reading.promise;
	try {
		expect(await a.leave(id)).toBe("left");
	} finally {
		release.resolve();
	}
	expect(await a.settled(id)).toMatchObject({ file_stop: "cancelled" });
	expect(a.events).toEqual(["read"]);
});

test.each(["shutdown", "parent expiry", "shutdown during final check"])(
	"%s after upload starts preserves the stop reason and possible cost",
	async (phase) => {
		await using a = await fixture();
		if (phase === "parent expiry") a.h.onRead(async () => parentReply(a.h.clock() + 15000));
		a.onUpload(async () => {
			if (phase === "shutdown") a.shutdown.abort();
			else if (phase === "parent expiry") a.h.advance(15000);
			else
				a.h.onRead(async () => {
					a.shutdown.abort();
					return undefined;
				});
		});
		const id = await a.submit();
		expect(await a.settled(id)).toMatchObject({
			task_id: null,
			file_stop: phase === "parent expiry" ? "continuation-unconfirmed" : "interrupted",
		});
		expect(a.events.filter((x) => x === "upload")).toHaveLength(1);
		expect(a.h.reads).toHaveLength(phase === "shutdown during final check" ? 3 : 2);
		expect(a.posts).toHaveLength(0);
		expect(await a.message(id)).toContain("Uploads may still cost");
	},
);

test("a continued child becomes a distinct parent for the same draft, with fresh copy consent", async () => {
	await using a = await fixture();
	const file = await a.stage();
	const click = await a.prepare(file);
	const { jobId } = await a.post(click, "submit");
	expect((await a.settled(jobId)).task_id).toBe("tsk_img_edit_1");
	await a.h.finish(jobId);
	const next = await a.post(a.body(file, jobId));
	expect(next).toMatchObject({
		status: 200,
		notice: expect.stringContaining(jobId),
		batch: { terms: { requiresUploadConsent: true } },
	});
	expect(next.batch.terms.batch).not.toBe(click.batch.terms.batch);
	expect(
		(await a.post({ ...click, draft: { ...click.draft, continues: jobId } }, "submit")).status,
	).not.toBe(200);
	expect(a.posts).toHaveLength(1);
});

test.each(["none", "expired", "rotation", "withdrawal"])(
	"the first transfer check covers two files while every grant revalidates the parent (%s)",
	async (phase) => {
		await using a = await fixture();
		const click = await a.prepare(await a.stage(), await a.stage(6));
		const pins = spyOn(evidence, "currentNanoEvidence");
		try {
			a.onUpload(async () => {
				if (phase === "expired") a.h.advance(2 * 86400_000);
				if (phase === "rotation")
					await providerStore(a.h.db).save("toapis", "replacement", a.h.clock(), false, 1);
				if (phase === "withdrawal") pins.mockReturnValue(null);
			});
			const reply = await a.post(click, "submit");
			expect(reply.status).toBe(200);
			const job = await a.settled(reply.jobId);

			if (phase === "none") {
				expect(job.task_id).toBe("tsk_img_edit_1");
				expect(a.events).toEqual(["read", "upload", "upload", "read", "edit"]);
			} else {
				expect(job).toMatchObject({ file_stop: "continuation-unconfirmed", task_id: null });
				expect(a.events).toEqual(["read", "upload"]);
				expect(await a.message(reply.jobId)).toContain("Uploads may still cost");
				expect(await a.post(click, "submit")).toEqual(reply);
			}
		} finally {
			pins.mockRestore();
		}
	},
);

function siblingRead(a: Awaited<ReturnType<typeof fixture>>, shorten = false) {
	const { h, parent } = a;
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let sibling: ReturnType<typeof h.checkNano> | undefined;
	async function check() {
		if (sibling) return;
		h.onRead(async () => {
			started.resolve();
			await release.promise;
			h.onRead(undefined);
			if (shorten) return parentReply(h.clock());
		});
		sibling = h.checkNano(
			async (tx) => {
				const history = await nanoParentIn(tx, parent, h.clock());
				const credential = await providerStore(h.db).credential(
					"toapis",
					1,
					"toapis-image",
					"job",
					tx,
				);
				if (history && credential) return { parent: history, credential, listedAt: h.clock() };
			},
			h.clock() + 30000,
			a.shutdown.signal,
		);
		await started.promise;
	}

	return {
		check,
		started: started.promise,
		async finish() {
			release.resolve();
			await sibling;
		},
	};
}

test.each(["live", "overdue", "replaced", "lost write"])(
	"Review and Queue during a sibling check (%s)",
	async (phase) => {
		await using a = await fixture();
		const file = await a.stage();
		const click = await a.prepare(file);
		const sibling = siblingRead(a);
		await sibling.check();
		let id: string;
		try {
			if (phase === "overdue") a.h.advance(15000);
			if (phase === "replaced")
				await a.h.db.use((db) =>
					db.run(sql`UPDATE image_job SET read_token='other' WHERE id=${a.parent}`),
				);
			if (phase === "lost write") {
				await a.h.db.use((db) =>
					db.run(
						sql`CREATE TRIGGER lost_cutoff BEFORE UPDATE ON nano_continuation BEGIN SELECT RAISE(FAIL,'offline failure'); END`,
					),
				);
				await expect(sibling.finish()).rejects.toThrow();
			}
			if (phase !== "live") {
				expect((await a.post(a.body(file))).status).toBe(400);
				expect((await a.post(click, "submit")).status).toBe(409);
				return;
			}
			const reply = await a.post(await a.prepare(file), "submit");
			expect(reply.status).toBe(200);
			id = reply.jobId;
			expect(a.events).not.toContain("upload");
		} finally {
			if (phase !== "lost write") await sibling.finish();
		}
		expect((await a.settled(id)).task_id).toBe("tsk_img_edit_1");
		expect(a.h.reads).toHaveLength(4);
	},
);

test.each(["second grant", "retry pin", "model pin", "model deadline", "shorter cutoff"])(
	"a sibling read must settle before another send (%s)",
	async (phase) => {
		await using a = await fixture();
		const { h } = a;
		const click = await a.prepare(await a.stage(), await a.stage(6));
		const sibling = siblingRead(a, phase === "shorter cutoff");
		a.onUpload(async () => {
			if (phase === "second grant" || phase === "shorter cutoff") await sibling.check();
			if (phase === "retry pin" && a.events.filter((e) => e === "upload").length === 1)
				return new Response("Lost acknowledgement");
		});
		const repin = phase === "model pin" || phase === "model deadline";
		if (phase === "model pin")
			a.onEdit(async () => {
				h.advance(26000);
				return "tsk_img_edit_1";
			});
		a.onPin(async (model) => {
			if (model && repin)
				h.advance(a.pinLimits.length === 1 ? 5000 : phase === "model deadline" ? 25000 : 0);
			if (model ? repin : phase === "retry pin" && a.events.includes("upload"))
				await sibling.check();
		});
		const { jobId } = await a.post(click, "submit");
		try {
			await sibling.started;
			await Bun.sleep(50);
			expect((await imageJobStore(h.db).get(jobId))?.state).toBe("submitting");
			expect(a.posts).toHaveLength(0);
		} finally {
			await sibling.finish();
		}
		const job = await a.settled(jobId);
		if (phase === "model deadline") {
			expect(job.file_stop).toBe("continuation-unconfirmed");
			expect(a.pinLimits).toHaveLength(2);
			expect(a.posts).toBeEmpty();
			expect(await a.message(jobId)).toContain("Uploads may still cost");
		} else if (phase === "shorter cutoff") {
			expect(job.file_stop).toBe("continuation-unconfirmed");
			expect(a.events).toEqual(["read", "upload"]);
		} else {
			expect(job.task_id).toBe("tsk_img_edit_1");
			expect(a.pinLimits).toEqual(repin ? [30000, 30000] : [30000]);
			expect(a.events.filter((e) => e === "upload")).toHaveLength(phase === "retry pin" ? 3 : 2);
			expect(a.posts).toHaveLength(1);
		}
	},
);

test.each(["dns", "lost reply"])(
	"an upload failure near expiry cannot schedule a retry past the parent cutoff (%s)",
	async (phase) => {
		await using a = await fixture();
		const end = a.h.clock() + 15000;
		a.h.onRead(async () => parentReply(end));
		a.onPin(async () => {
			if (phase === "dns" && !a.waits.length) {
				a.h.advance(end - a.h.clock());
				throw new UploadTransportError("dns", true);
			}
		});
		a.onUpload(async () => {
			a.h.advance(Math.max(0, end - a.h.clock() - 100));
			return new Response("Lost acknowledgement");
		});
		const id = await a.submit();
		expect((await a.settled(id)).file_stop).toBe("continuation-unconfirmed");
		expect(a.waits).toEqual([]);
		expect((await a.message(id))?.includes("Uploads may still cost")).toBe(phase === "lost reply");
	},
);

test.each(["interrupted", "continuation-refused", "cooldown"])(
	"shutdown during a parent read records %s",
	async (reason) => {
		await using a = await fixture();
		a.h.onRead(async () => {
			a.shutdown.abort();
			if (reason === "cooldown")
				return new Response(null, { status: 429, headers: { "Retry-After": "30" } });
			return parentReply(a.h.clock() + 60000, reason !== "continuation-refused");
		});
		const job = await a.settled(await a.submit());
		expect(job.file_stop).toBe(reason);
		expect(a.events).toEqual(["read"]);
	},
);

test("a new file gets its own parent check after six edits sharing an upload", async () => {
	await using a = await fixture();
	const { h } = a;
	const shared = 6;
	const file = await a.stage();
	const uploading = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	a.onUpload(async () => {
		uploading.resolve();
		await release.promise;
	});
	let last: string;
	try {
		for (let i = 0; i < shared; i++) {
			const reply = await a.post(await a.prepare(file), "submit");
			expect(reply.status).toBe(200);
			if (!i) await uploading.promise;
		}
		const extra = await a.post(await a.prepare(await a.stage(6)), "submit");
		expect(extra.status).toBe(200);
		last = extra.jobId;
		// All contenders sleep until the same parent is due. Wake the first in
		// line, then let its siblings recheck just after its read settles.
		const timers: { at: number; wake: () => void }[] = [];
		h.onSleep(
			(ms) =>
				new Promise((wake) => {
					timers.push({ at: h.clock() + ms, wake });
					if (timers.length < shared + 1 - a.posts.length) return;
					timers.sort((a, b) => a.at - b.at);
					const next = timers.shift();
					if (next) {
						h.advance(next.at - h.clock());
						next.wake();
					}
				}),
		);
		a.onEdit(async () => {
			h.advance(1);
			for (const { wake } of timers.splice(0)) wake();
			return `tsk_img_edit_${a.posts.length}`;
		});
	} finally {
		release.resolve();
	}
	const job = await a.settled(last);
	expect(job).toMatchObject({ file_stop: null, task_id: "tsk_img_edit_7" });
	expect(a.events.filter((e) => e === "upload")).toHaveLength(2);
	expect(h.reads).toEqual(Array(10).fill("tsk_img_kite_1"));
	expect(a.posts).toHaveLength(7);
});
