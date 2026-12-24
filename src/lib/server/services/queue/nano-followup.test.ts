import { expect, test } from "bun:test";
import type { RequestEvent } from "@sveltejs/kit";
import { sql } from "drizzle-orm";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { filePlaceholder, slotPlaceholder } from "../../../shared/image-studio/file-edit";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import { inventoryFreshMs } from "../../../shared/providers/inventory";
import { imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { writePromptStorageIn } from "../../db/prompt-storage";
import { saveBackoff } from "../../db/save-intent";
import { createDraftBatches } from "../file-edit/draft-batches";
import { parseFileRequest } from "../file-edit/request";
import { createClaimAdmission, promptClaims } from "../prompts/claims";
import { imagePrefill } from "../prompts/image-prefill";
import { loadRunAgain } from "../prompts/run-again";
import type { PromptSnapshot } from "../prompts/snapshot";
import { queueAction } from "./http";
import { completedNano } from "./nano-continuation.fixture";
import type { DerivedQueueOptions } from "./submission";

const model = "gemini-nano-banana-2.1-official";
const reference = "https://images.example.com/cloud.png?private=url";
const prompt = "Make the kite red";
function input(continues: string, edit = false) {
	const row = queueRowFor({
		provider: "toapis",
		route: "POST /v1/images/generations",
		model,
		operation: edit ? "reference-image-edit" : "text-to-image",
	});
	if (!row) throw Error("Missing row");
	const draft = createDerivedDraft(row, prompt);
	if (edit) draft.references = [{ kind: "url", url: reference }];
	return {
		operationKey: row.key,
		draft: { ...draft, continues },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
}
async function fixture(onSave?: (count: number) => void) {
	const { h, parent } = await completedNano();
	const { owner, session } = h.scope;
	const editor = { composer: crypto.randomUUID(), attachments: [], revision: 1 };
	const batches = createDraftBatches(10, h.clock);
	const admission = createClaimAdmission();
	const saved: { id: string; snapshot: PromptSnapshot }[] = [];
	const prompts = promptClaims(admission, {
		async save(id, _, snapshot) {
			saved.push({ id, snapshot });
			onSave?.(saved.length);
		},
	});
	const options: DerivedQueueOptions = { prompts, drafts: { batches, runtime: "nano" } };
	let queue = await h.queue(options);
	async function send(action: "review" | "submit", body: object, status = 200) {
		const reply = await queueAction(
			{
				request: new Request("http://localhost", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				}),
				locals: { owner, session: { username: owner, digest: session }, studio: { queue } },
			} as unknown as RequestEvent,
			action,
		);
		expect(reply.status).toBe(status);
		return reply.json();
	}
	async function prepare(id = parent, edit = false) {
		const request = input(id, edit);
		const review = await send("review", { ...request, batch: editor });
		expect(review).toMatchObject({
			notice: expect.stringContaining(id),
			requiresConsent: true,
			acceptUnknown: false,
			access: { state: "listed" },
			quote: { status: "unknown" },
		});
		expect(JSON.stringify(review)).not.toContain("tsk_img_");
		return {
			...request,
			acceptUnknown: true,
			token: review.token,
			batch: { ...editor, terms: review.batch.terms, acceptUploadCost: false },
		};
	}
	return {
		h,
		parent,
		saved,
		admission,
		prepare,
		send,
		job: (id: string) => imageJobStore(h.db).get(id),
		async restart() {
			await h.restart();
			queue = await h.queue({
				prompts,
				drafts: { batches: createDraftBatches(10, h.clock), runtime: "reopen" },
			});
		},
		async [Symbol.asyncDispose]() {
			await h.close();
		},
	};
}

test("Nano follow-ups use a signed editor claim once, save, replay after restart and chain to a URL edit", async () => {
	await using app = await fixture();
	const { h, prepare, send, job } = app;
	const click = await prepare();
	expect(h.posts).toHaveLength(1);
	expect(h.reads).toEqual(["tsk_img_kite_1"]);
	await send("submit", { ...click, acceptUnknown: false }, 400);
	await send(
		"submit",
		{ ...click, draft: { ...click.draft, continues: crypto.randomUUID() } },
		400,
	);
	const [first, replay] = await Promise.all([send("submit", click), send("submit", click)]);
	expect(first).toEqual(replay);
	const { jobId } = first;
	expect(await job(jobId)).toMatchObject({ state: "waiting", task_id: "tsk_img_kite_2" });
	expect(await h.finish(jobId)).toMatchObject({ library: "saved" });
	await app.restart();
	expect(await send("submit", click)).toEqual({ jobId });
	const edit = await prepare(jobId, true);
	const child = await send("submit", edit);
	expect(await job(child.jobId)).toMatchObject({ state: "waiting", task_id: "tsk_img_kite_3" });
	const wire = { model, prompt, size: "1:1", n: 1, disable_nsfw: false };
	const metadata = {
		resolution: "4K",
		grounding: "none",
		imageOutputOptions: { mimeType: "image/png" },
	};
	expect(JSON.stringify(h.posts.slice(1))).toBe(
		JSON.stringify([
			{ ...wire, previous_task_id: "tsk_img_kite_1", metadata },
			{ ...wire, image_urls: [reference], previous_task_id: "tsk_img_kite_2", metadata },
		]),
	);
	expect(h.reads).toEqual(["tsk_img_kite_1", "tsk_img_kite_1", "tsk_img_kite_2", "tsk_img_kite_2"]);
});

test("Queue accepts a text sibling during a live parent check and sends both children", async () => {
	const reading = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	await using app = await fixture((count) => {
		// Prompt saving runs after the claim commits, before dispatch waits for the reader.
		if (count === 2) release.resolve();
	});
	const { h, prepare, send, job } = app;
	const reader = await prepare();
	const sibling = await prepare();
	h.onRead(async () => {
		reading.resolve();
		await release.promise;
		return undefined;
	});
	const first = send("submit", reader);
	await reading.promise;
	const second = send("submit", sibling).finally(release.resolve);
	const [one, two] = await Promise.all([first, second]);
	expect(one.jobId).not.toBe(two.jobId);
	for (const { jobId } of [one, two]) expect((await job(jobId))?.state).toBe("waiting");
	expect(h.reads.slice(1)).toEqual(["tsk_img_kite_1", "tsk_img_kite_1"]);
	expect(h.posts).toHaveLength(3);
});

test("a submit hold stops a Nano follow-up before claim or parent check", async () => {
	await using app = await fixture();
	const { h, prepare, send } = app;
	const click = await prepare();
	const until = h.clock() + 60_000;
	await h.db.use((db) =>
		db.run(sql`UPDATE provider_gate SET submit_after=${until} WHERE provider='toapis'`),
	);
	expect(await send("submit", click, 429)).toEqual({ error: "cooldown", until });
	expect(await imageJobStore(h.db).list()).toHaveLength(1);
	expect(h.reads).toEqual(["tsk_img_kite_1"]);
	expect(h.posts).toHaveLength(1);
});

test.each(["rejection", "uncertain", "throttle", "expiry", "download"] as const)(
	"Nano text continuation D2 %s",
	async (mode) => {
		await using app = await fixture();
		const { h, prepare, send, job } = app;
		const click = await prepare();
		h.outcome(mode);
		const { jobId } = await send("submit", click);
		if (mode === "expiry" || mode === "download") {
			await h.finish(jobId);
			if (mode === "download") await h.retryDownloads(saveBackoff);
			expect((await h.summaries()).find((row) => row.id === jobId)?.library).toBe(
				mode === "expiry" ? "expired" : "failed",
			);
			expect(h.downloads).toHaveLength(mode === "expiry" ? 1 : 4);
		} else {
			expect(await job(jobId)).toMatchObject({
				state: mode === "rejection" ? "rejected" : "unknown",
				task_id: null,
			});
			if (mode === "throttle") expect((await job(jobId))?.retry_at).toBeGreaterThan(h.clock());
		}
		expect(await send("submit", click)).toEqual({ jobId });
		expect(h.posts).toHaveLength(2);
	},
);

test("Nano follow-ups save only the child's draft once and replay before new claim admission", async () => {
	await using app = await fixture();
	const { h, parent, prepare, send, saved, admission } = app;
	await h.db.use((db) => writePromptStorageIn(db, false));
	const click = await prepare();
	const { jobId } = await send("submit", click);
	expect(saved).toEqual([]);
	await h.finish(jobId);
	await h.db.use((db) => writePromptStorageIn(db, true));
	const edit = await prepare(jobId, true);
	const reply = await send("submit", edit);
	expect(saved).toMatchObject([
		{
			id: reply.jobId,
			snapshot: { studio: "image", prompt, draft: { model, operation: "reference-image-edit" } },
		},
	]);
	for (const secret of [parent, jobId, "tsk_img_", reference, "previous_task_id", "continues"])
		expect(JSON.stringify(saved)).not.toContain(secret);
	await app.restart();
	await admission.close();
	h.advance(31 * 86400_000);
	expect(await send("submit", edit)).toEqual(reply);
	expect(saved).toHaveLength(1);
	expect(h.posts).toHaveLength(3);
});

test("Nano follow-ups accept staged files only through the dedicated file route", async () => {
	await using app = await fixture();
	const request = input(app.parent, true);
	for (const url of [filePlaceholder, slotPlaceholder(1)]) {
		await app.send(
			"review",
			{ ...request, draft: { ...request.draft, references: [{ kind: "url", url }] } },
			400,
		);
	}
	const { continues, ...fresh } = request.draft;
	const stage = {
		draft: crypto.randomUUID(),
		handle: crypto.randomUUID(),
		digest: "a".repeat(64),
		size: 12,
		mime: "image/png",
		transform: "none",
		deadline: app.h.clock() + 60_000,
	};
	const file = { ...fresh, references: [{ kind: "file", stage }] };
	expect(parseFileRequest({ ...request, draft: file })).toBeTruthy();
	const continued = { ...request, draft: { ...file, continues } };
	expect(parseFileRequest(continued)).toMatchObject({ continues });
	expect(parseFileRequest(continued, "submit")).toMatchObject({ continues });
	for (const change of [
		{ continues: "tsk_raw" },
		{ continues: undefined },
		{ previous_task_id: "tsk_raw" },
	]) {
		expect(parseFileRequest({ ...continued, draft: { ...continued.draft, ...change } })).toBeNull();
	}
	for (const change of [
		{ operation: "text-to-image" },
		{ model: "gemini-nano-banana-3-official" },
		{ route: "POST /v1/other" },
	]) {
		expect(
			parseFileRequest({ ...continued, operationKey: { ...continued.operationKey, ...change } }),
		).toBeNull();
	}
	await app.send("review", continued, 400);
	expect(app.h.posts).toHaveLength(1);
	expect(app.h.reads).toHaveLength(1);
});

test("The same Nano prompt has separate editor batches for fresh work and each parent", async () => {
	await using app = await fixture();
	const { h, parent, prepare, send } = app;
	const click = await prepare();
	const { jobId } = await send("submit", click);
	await h.finish(jobId);
	const first = click.batch.terms.batch;
	expect((await prepare()).batch.terms.batch).toBe(first);
	const second = (await prepare(jobId)).batch.terms.batch;
	const {
		draft: { continues, ...draft },
		...rest
	} = input(parent);
	const { composer, revision, attachments } = click.batch;
	const fresh = await send("review", {
		...rest,
		draft,
		batch: { composer, revision, attachments },
	});
	expect(new Set([first, second, fresh.batch.terms.batch]).size).toBe(3);
	expect(h.posts).toHaveLength(2);
});
test("stale follow-up explains the block and recovers after manual inventory refresh", async () => {
	await using app = await fixture();
	const { h, parent, send, prepare } = app;
	const before = h.reads.length;
	// The parent completed ten seconds after the listing. Its own one-day deadline is still open.
	h.advance(inventoryFreshMs - 5_000);
	expect(await h.nanoTarget(parent)).toBeDefined();
	const draft = input(parent);
	const review = await send("review", draft);
	expect(review.access.state).toBe("stale");
	expect(review.blockers).toEqual([review.access.text]);
	await send("submit", { ...draft, acceptUnknown: true, token: review.token }, 409);
	await h.db.use((conn) =>
		recordSnapshot(conn, {
			origin: "https://api.toapis.com",
			scope: "image",
			revision: 1,
			generation: 2,
			checkedAt: h.clock(),
			result: { outcome: "succeeded", models: [model] },
		}),
	);
	await prepare();
	expect(h.reads).toHaveLength(before);
	expect(h.posts).toHaveLength(1);
});

test("Run again on a rejected follow-up restores the child without continuing the conversation", async () => {
	await using app = await fixture();
	const { h, saved, prepare, send } = app;
	const click = await prepare();
	h.outcome("rejection");
	const { jobId } = await send("submit", click);
	const { snapshot } = saved[0];
	const value = {
		...snapshot,
		draft: JSON.stringify(snapshot.draft),
		claimId: jobId,
		savedAt: h.clock(),
	};
	const restored = await loadRunAgain(
		{
			jobs: h,
			prompts: { prefill: async () => ({ value, revision: 1, state: "available" as const }) },
		},
		"image",
		new URLSearchParams({ from: jobId }),
	);
	if (!restored || !("draft" in restored)) throw Error("Missing failed child");
	const { composer, message } = imagePrefill(
		restored.draft,
		restored.prompt,
		"toapis",
		restored.elements,
		restored.continued,
	);
	expect(composer.request.prompt).toBe(prompt);
	expect(composer.request).not.toHaveProperty("continues");
	expect(message).toBe("Run again leaves out the earlier conversation.");
});
