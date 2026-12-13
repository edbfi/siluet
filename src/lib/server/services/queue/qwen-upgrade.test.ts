import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { POST as submit } from "../../../../routes/image/queue/+server";
import { POST as review } from "../../../../routes/image/review/+server";
import { recordSnapshot } from "../../db/inventory-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { createJobTracking } from "../jobs/tracking";
import { createSubmissionQueue } from "./submission";

// Captured through /image/review and /image/queue on 349e95965cc7 with this clock, mock
// provider, signing key and empty pricing feeds, before the free-text contract was added.
const now = 1_800_000_000_000;
const model = "qwen-image-3.0";
const taskId = "tsk_img_prior_qwen";
const request = {
	draft: {
		model,
		operation: "text-to-image",
		prompt: "A porcelain heron beside a pond.",
		options: {
			size: "1:1",
			resolution: "2K",
			watermark: false,
			"metadata.prompt_extend": true,
		},
	},
	operationKey: {
		provider: "toapis",
		model,
		route: "POST /v1/images/generations",
		operation: "text-to-image",
	},
	count: 1,
	retryLimit: 0,
};
const priorTerms = "345324e6d4f95df24b3623b968f8ee4a57ac5d1f27cf02b2dcbe17030598e1c6";
const unusedToken = [
	"c3c90025-9c17-4d21-8ff1-56040a48b4df",
	priorTerms,
	"7b1796d82c4de3f37e79cdf508bb7cab98fff3801b3fc764b8c8406b310c2e02",
].join(".");
const priorJob = {
	id: "0cf70a73-b100-4ee7-956b-bcf9121c28d1",
	binding: "deaca47d70ddd0216d0e82bd8e04704bc4df1e3b73202cf7738a6698f1f8abb8",
	contract: {
		v: 1,
		operationKey: request.operationKey,
		revision: "64402f6555041dfb040727acac711f01f013796dd12864691b438041977b2b2d",
		rowDigest: "59ab3e914a305baa4b6c357c764e37afb8b774cb12d4f6c0fc039a79e69bd97b",
		adapter: "toapis-image-v1",
		statusRoute: "GET /v1/images/generations/{task_id}",
		result: { envelope: "toapis-image-v1", responseModel: "none" },
		formats: { sent: null, expected: null },
	},
};
const claimedToken = [
	priorJob.id,
	priorTerms,
	"d2cbc1c8672e00f20ca18b953d99e93e525813739b9b8f2351f0d61ce4753cd0",
].join(".");
const quote = { status: "unknown", reason: "missing-feed", maxAttempts: 1 };

let directory: string;
let db: RuntimeInstallation;
let jobs: ReturnType<typeof createJobTracking> | undefined;
let providerCalls: string[];

beforeEach(async () => {
	directory = await createOwnerDirectory();
	db = await openRuntimeInstallation(directory);
	providerCalls = [];
	await providerStore(db).save("toapis", "fixture-qwen-upgrade", now, false, 0);
	await db.use(async (conn) => {
		await conn.run(sql`UPDATE image_review_key SET secret=${"ab".repeat(32)} WHERE singleton=1`);
		await recordSnapshot(conn, {
			origin: "https://api.toapis.com",
			scope: "image",
			revision: 1,
			generation: 1,
			checkedAt: now,
			result: { outcome: "succeeded", models: [model] },
		});
	});
});

afterEach(async () => {
	jobs?.close();
	jobs = undefined;
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

async function open() {
	const store = providerStore(db);
	jobs = createJobTracking(db, store, {
		now: () => now,
		scheduleRead: () => () => {},
		fetch: async (url, init) => {
			providerCalls.push(`${init.method} ${url}`);
			return Response.json({ id: taskId, model, object: "generation.task", status: "queued" });
		},
	});
	const queue = await createSubmissionQueue(
		db,
		store.credential,
		jobs,
		async () => ({}),
		() => now,
	);
	await jobs.resume();
	return (path: "review" | "queue", body: object) => {
		const event = {
			request: new Request(`http://studio.test/image/${path}`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
			locals: { owner: "owner", studio: { queue } },
		};
		return path === "review"
			? review(event as Parameters<typeof review>[0])
			: submit(event as Parameters<typeof submit>[0]);
	};
}

test("the image Queue route treats an unused pre-upgrade Qwen Review as stale", async () => {
	const post = await open();
	const answer = await post("queue", { ...request, token: unusedToken, acceptUnknown: true });
	expect(answer.status).toBe(409);
	const stale = await answer.json();
	expect(stale).toMatchObject({
		error: "stale",
		review: {
			quote,
			access: { state: "listed" },
			acceptUnknown: false,
			requiresConsent: true,
			blockers: [],
		},
	});
	const fresh = await post("review", { ...request, acceptUnknown: false });
	expect(fresh.status).toBe(200);
	const { token } = await fresh.json();
	expect(stale.review.token.split(".")[1]).toBe(token.split(".")[1]);
	expect(token.split(".")[1]).not.toBe(priorTerms);
	expect(await db.use((conn) => conn.all(sql`SELECT id FROM image_job`))).toEqual([]);
	expect(providerCalls).toEqual([]);
});

test("the image Queue route replays the original Qwen job after upgrade and restart", async () => {
	const contract = JSON.stringify(priorJob.contract);
	await db.use((conn) =>
		conn.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,accepted_unknown,
			state,created_at,model,operation,poll_deadline,contract,submission_recorded_at,
			task_id,next_read_at)
		VALUES(${priorJob.id},${priorJob.binding},'toapis',1,${JSON.stringify(quote)},1,'waiting',
			${now},${model},'text-to-image',${now + 300_000},${contract},${now},
			${taskId},${now + 5_000})`),
	);
	await db.close();
	db = await openRuntimeInstallation(directory);
	const post = await open();
	const answer = await post("queue", { ...request, token: claimedToken, acceptUnknown: true });
	expect(answer.status).toBe(200);
	expect(await answer.json()).toEqual({ jobId: priorJob.id });
	expect(
		await db.use((conn) => conn.all(sql`SELECT id, task_id, contract FROM image_job`)),
	).toEqual([{ id: priorJob.id, task_id: taskId, contract }]);
	expect(providerCalls).toEqual([]);
});
