import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { standardProfile } from "../../../shared/gallery/limits";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import { type Installation, openInstallation } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import { signingKeyChanges } from "../../db/review-signature.fixture";
import { seedreamRejected } from "../../providers/poyo/seedream-sets.fixture";
import { createJobTracking } from "../jobs/tracking";
import {
	originalClaim,
	permitsCapture,
	permitsProductionSeedream,
} from "./contracts/original-claim";
import { qualifiedSeedream, seedreamCapture } from "./contracts/seedream-delivery";
import { parseQueueRequest } from "./request";
import { reviewSigner } from "./review-signature";
import { createSubmissionQueue } from "./submission";
import { withProviderSendLock } from "./submit-gate";

let db: Installation;
let calls: string[];
let reject: boolean;
let jobs: ReturnType<typeof createJobTracking>;
let interrupt: ((phase: string) => Promise<void>) | undefined;
const prompt = "private prompt sentinel";
const key = "private credential sentinel";
const endpoint = "https://api.poyo.ai/api/generate/submit";
const task = "acknowledged_task";
const now = () => 1_800_000_000_000;
const owner = "owner";

beforeEach(async () => {
	db = await openInstallation(await createOwnerDirectory());
	const store = providerStore(db);
	await store.save("poyo", key, now(), true, 0);
	calls = [];
	reject = false;
	interrupt = undefined;
	const credentials = {
		...store,
		async credential(...args: Parameters<typeof store.credential>) {
			const result = await store.credential(...args);
			await interrupt?.("credential");
			return result;
		},
	};
	jobs = createJobTracking(db, credentials, {
		now,
		scheduleRead: () => () => {},
		fetch: async (url, init) => {
			const phase = url.endsWith("/api/user/balance") ? "balance" : "post";
			calls.push(phase);
			await interrupt?.(phase);
			if (phase === "balance") return Response.json({ code: 200, data: { credits_amount: 100 } });
			calls.push(
				init.method ?? "",
				url,
				String(init.body),
				new Headers(init.headers).get("authorization") ?? "",
			);
			return reject ? seedreamRejected() : Response.json({ code: 200, data: { task_id: task } });
		},
	});
});

afterEach(async () => {
	await jobs.close();
	await db.close();
	await rm(db.directory, { recursive: true, force: true });
});

async function ticket(dispatch?: typeof jobs.dispatch) {
	const api = await createSubmissionQueue(
		db,
		providerStore(db).credential,
		async (...args) => {
			await interrupt?.("claim");
			await (dispatch ?? jobs.dispatch)(...args);
		},
		async () => ({}),
		now,
	);
	const live = parseQueueRequest({
		draft: { ...createSeedreamDraft("poyo"), prompt },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	if (!live) throw new Error("Missing request");
	const review = await api.review(owner, live);
	if ("error" in review) throw new Error("Missing Review");
	const click = { ...live, token: review.token, acceptUnknown: true };
	return {
		api,
		review,
		click,
		id: review.token.split(".")[0],
		submit: () => api.submit(owner, click),
	};
}

function stored(id: string) {
	return db.use((tx) =>
		tx.get<ImageJob & { binding: string }>(sql`SELECT * FROM image_job WHERE id=${id}`),
	);
}

const sent = [
	"balance",
	"post",
	"POST",
	endpoint,
	JSON.stringify({
		model: "seedream-5.5",
		input: {
			prompt,
			size: "1:1",
			resolution: "2K",
			background: "auto",
			output_format: "png",
			enable_safety_checker: false,
		},
	}),
	`Bearer ${key}`,
];

test("production Seedream signs the issued route, displayed terms and accepted task", async () => {
	const { api, review, click, id, submit } = await ticket();
	expect(id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
	expect(review).not.toHaveProperty("original");
	for (const text of [
		"may charge",
		"512 MiB for the original",
		"512 MiB for each local export",
		"512 MiB free",
		"64 MiB",
		"video",
		"uploads",
		"80 MiB",
		"20 megapixels",
	])
		expect(review.deliveryNotice).toContain(text);
	for (const changed of [{ method: "PUT" }, { url: `${endpoint}/other` }]) {
		Object.assign(click.request, changed);
		expect(await submit()).toEqual({ error: "invalid" });
		Object.assign(click.request, { method: "POST", url: endpoint });
	}
	expect(await api.submit(owner, { ...click, acceptUnknown: false })).toEqual({ error: "invalid" });
	expect(calls).toBeEmpty();
	await Promise.all([submit(), submit()]);
	expect(calls).toEqual(sent);
	const job = await stored(id);
	if (!job?.contract) throw new Error("Missing job");
	expect(job.task_id).toBe(task);
	expect(JSON.stringify(job)).not.toContain(prompt);
	expect(JSON.stringify(job)).not.toContain(key);
	const { binding } = job;
	const { seal, taskSeal, ...profile } = JSON.parse(job.contract);
	expect(profile).toMatchObject({
		delivery: { revision: "seedream-original-v1", notice: review.deliveryNotice },
		submit: `POST ${endpoint}`,
		issuer: "seedream-production-v1",
	});
	const sign = await reviewSigner(db);
	const [, terms, signed] = review.token.split(".");
	expect(terms).toBe(sign("review-terms-v1", job.revision, review.quote, true, null, profile));
	expect(signed).toBe(
		sign("seedream-production-v1", id, terms, owner, "poyo", click.request, 1, 0),
	);
	expect(binding).toBe(`original-v1:${sign("accepted-v1", signed, true)}`);
	expect(seal).toBe(sign("original-claim-v1", id, job.revision, binding, profile));
	expect(taskSeal).toBe(sign("original-task-v1", seal, task));
	await db.use((tx) => tx.run(sql`UPDATE image_job SET contract=NULL WHERE id=${id}`));
	expect(await submit()).toEqual({ error: "invalid" });
	await db.use((tx) => tx.run(sql`UPDATE image_job SET binding=substr(binding,13) WHERE id=${id}`));
	expect(await submit()).toEqual({ error: "invalid" });
	expect(calls).toEqual(sent);
});

test.each(["claim", "balance", "post"])(
	"production Seedream checks authority after %s",
	async (phase) => {
		const { id, submit } = await ticket();
		interrupt = async (at) => {
			if (at === phase)
				await db.use((tx) =>
					tx.run(sql`UPDATE image_job SET binding=substr(binding,13),contract=NULL WHERE id=${id}`),
				);
		};
		expect(await submit()).toEqual({ jobId: id });
		expect(calls).toEqual(phase === "claim" ? [] : phase === "balance" ? ["balance"] : sent);
		expect((await imageJobStore(db).get(id))?.task_id).toBeNull();
	},
);

test("production Seedream keeps the claimed key if Settings wins only after claim", async () => {
	const { submit, id } = await ticket();
	interrupt = async (at) => {
		if (at === "claim") await providerStore(db).remove("poyo");
	};
	expect(await submit()).toEqual({ jobId: id });
	expect(calls).toEqual(sent);
	expect(await imageJobStore(db).get(id)).toMatchObject({ task_id: task, revision: 1 });
});

test("the installation holds stripped or changed production claims even on direct acknowledgement", async () => {
	const { submit, id } = await ticket(async () => {});
	await submit();
	const store = imageJobStore(db);
	await store.beginDispatch(id, "poyo", now());
	await db.use((tx) => tx.run(sql`UPDATE image_job SET revision=revision+1 WHERE id=${id}`));
	expect(
		await store.recordSubmission(id, { kind: "accepted", taskId: task }, now(), 0),
	).toBeUndefined();
	expect((await store.get(id))?.task_id).toBeNull();
});

test.each(["wire", "key", "proof"] as const)(
	"a crossed %s cannot reach the first balance",
	async (change) => {
		const { submit } = await ticket(async (...args) => {
			if (change === "wire") Object.assign(args[3].body, { model: "changed" });
			if (change === "key") args[2] = "replacement";
			if (change === "proof") args[4] = undefined;
			await jobs.dispatch(...args);
		});
		await submit();
		expect(calls).toBeEmpty();
	},
);

test("production verification needs the authenticated profile, task and installation, without trial limits", async () => {
	const a = await ticket();
	const b = await ticket();
	await a.submit();
	await b.submit();
	const first = await stored(a.id);
	const second = await stored(b.id);
	if (!first?.contract || !second?.contract) throw new Error("Missing claims");
	const sign = await reviewSigner(db);
	const signer = async () => sign;
	expect(await permitsProductionSeedream(first, signer)).toBe(true);
	expect(await permitsCapture(first, seedreamCapture, signer)).toBe(false);
	const { taskSeal, seal, ...profile } = JSON.parse(first.contract);
	const reseal = (contract: typeof profile) =>
		originalClaim(sign, first.id, first.revision, first.binding, contract, task);
	for (const change of [
		{ id: crypto.randomUUID() },
		{ id: second.id },
		{ binding: first.binding.slice("original-v1:".length) },
		{ contract: second.contract },
		{ contract: null },
		{ contract: "{" },
		{ revision: first.revision + 1 },
		{ task_id: "other" },
		{ task_id: null },
		{ model: "other" },
		{ provider: "toapis" as const },
		{ operation: "reference-image-edit" },
		{ batch_id: crypto.randomUUID() },
		{ attempt: 1 },
		{ video_terms: "[]" },
		{ file_references: 1 },
		{ contract: JSON.stringify({ ...profile, seal }) },
		{ contract: JSON.stringify({ ...profile, taskSeal }) },
		{ contract: reseal(qualifiedSeedream()) },
		{ contract: reseal({ ...profile, submit: "POST https://example.invalid" }) },
		{ contract: reseal({ ...profile, delivery: { ...profile.delivery, notice: "changed" } }) },
		{
			contract: reseal({
				...profile,
				delivery: { ...profile.delivery, capture: { ...seedreamCapture, bytes: 1 } },
			}),
		},
	])
		expect(await permitsProductionSeedream({ ...first, ...change }, signer)).toBe(false);
	await providerStore(db).remove("poyo");
	const bytes = standardProfile.bytes;
	try {
		Object.assign(standardProfile, { bytes: 1 });
		expect(await permitsProductionSeedream(first, signer)).toBe(true);
		expect(await a.submit()).toEqual({ jobId: a.id });
	} finally {
		Object.assign(standardProfile, { bytes });
	}
	expect(calls).toEqual([...sent, ...sent]);
});

test("a lost acknowledgement remains uncertain after restart and exact replay never sends again", async () => {
	const { id, submit, click } = await ticket();
	interrupt = async (phase) => {
		if (phase === "post") throw new Error("simulated loss");
	};
	await submit();
	expect(calls).toEqual(["balance", "post"]);
	await jobs.close();
	const directory = db.directory;
	await db.close();
	db = await openInstallation(directory);
	expect(await imageJobStore(db).get(id)).toMatchObject({ state: "unknown", task_id: null });
	const api = await createSubmissionQueue(
		db,
		providerStore(db).credential,
		async () => {
			calls.push("resent");
		},
		async () => {
			throw new Error("Replay must not re-price");
		},
	);
	expect(await api.submit(owner, click)).toEqual({ jobId: id });
	expect(calls).toEqual(["balance", "post"]);
});

test("a changed profile stales a fresh production claim without silently dispatching it on legacy Save", async () => {
	const { submit } = await ticket();
	const bytes = standardProfile.bytes;
	try {
		Object.assign(standardProfile, { bytes: 1 });
		expect(await submit()).toMatchObject({ error: "stale" });
		expect(await imageJobStore(db).list()).toBeEmpty();
		expect(calls).toBeEmpty();
	} finally {
		Object.assign(standardProfile, { bytes });
	}
});

test("production replay refuses a copied contract and a replaced task even with identical request bytes", async () => {
	const a = await ticket();
	const b = await ticket();
	await a.submit();
	await b.submit();
	const second = await stored(b.id);
	if (!second?.contract) throw new Error("Missing claim");
	await db.use((tx) =>
		tx.run(sql`UPDATE image_job SET contract=${second.contract} WHERE id=${a.id}`),
	);
	await db.use((tx) => tx.run(sql`UPDATE image_job SET task_id='different' WHERE id=${b.id}`));
	expect(await a.submit()).toEqual({ error: "invalid" });
	expect(await b.submit()).toEqual({ error: "invalid" });
	expect(calls).toEqual([...sent, ...sent]);
});

test("the submit gate checks the same dispatch reservation after waiting for a provider send", async () => {
	const { submit, id } = await ticket();
	const balance = Promise.withResolvers<void>();
	interrupt = async (phase) => {
		if (phase === "balance") balance.resolve();
	};
	const pending = await withProviderSendLock(db, "poyo", async () => {
		const sent = submit();
		await Promise.race([balance.promise, sent]);
		await db.use((tx) => tx.run(sql`UPDATE image_job SET dispatch_started_at=NULL WHERE id=${id}`));
		return { sent };
	});
	await pending.sent;
	expect(calls).toEqual(["balance"]);
	expect(await stored(id)).toMatchObject({
		state: "rejected",
		skipped: "interrupted",
		task_id: null,
	});
});

test.each(["intact", "credential", "balance"])(
	"production checks a rejected claim around the closing balance (%s)",
	async (change) => {
		reject = true;
		const { id, submit } = await ticket();
		interrupt = async (phase) => {
			if (phase === change && calls.includes("post"))
				await db.use((tx) => tx.run(sql`UPDATE image_job SET contract=NULL WHERE id=${id}`));
		};
		await submit();
		expect(calls).toEqual(change === "credential" ? sent : [...sent, "balance"]);
		expect(await stored(id)).toMatchObject({
			state: "rejected",
			task_id: null,
			wallet_open: 0,
			wallet_after: change === "intact" ? "100" : null,
			wallet_after_at: change === "intact" ? now() : null,
		});
	},
);

test.each(signingKeyChanges)(
	"a signing key %s since Review refuses the claim without a job",
	async (_, change) => {
		const { submit } = await ticket();
		await db.use((tx) => tx.run(change));
		expect(await submit()).toEqual({
			error: "signing-key",
			refused:
				"Nothing was sent. Siluet’s signing key changed or cannot be read. Restart Siluet, then review the request again.",
		});
		expect(await imageJobStore(db).list()).toEqual([]);
		expect(calls).toEqual([]);
	},
);

test.each(signingKeyChanges)(
	"a signing key %s after the claim ends the job unsent",
	async (_, change) => {
		const { id, submit } = await ticket();
		interrupt = async (phase) => {
			if (phase === "claim") await db.use((tx) => tx.run(change));
		};
		expect(await submit()).toEqual({ jobId: id });
		expect(await imageJobStore(db).get(id)).toMatchObject({
			state: "rejected",
			skipped: "interrupted",
			task_id: null,
		});
		expect(calls).not.toContain("post");
	},
);

test("a stale Review still says so when the signing key is lost as well", async () => {
	const { submit } = await ticket();
	await db.use((tx) => tx.run("DELETE FROM image_review_key"));
	await providerStore(db).remove("poyo");
	expect(await submit()).toMatchObject({ error: "stale" });
	expect(calls).toEqual([]);
});
