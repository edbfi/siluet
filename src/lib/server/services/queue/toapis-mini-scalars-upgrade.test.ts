import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import {
	miniScalarsCredential as credential,
	miniScalarsModel as model,
	miniScalarsNow as now,
	miniScalarsEndpoint as oldEndpoint,
	miniScalarsOwner as owner,
	miniScalarsPricing as pricing,
	priorMiniScalars as prior,
	miniScalarsRequest as request,
	miniScalarsReviewKey as reviewKey,
	miniScalarsTask as taskId,
} from "../../../../../tests/fixtures/toapis-mini-scalars-upgrade-client";
import { type Installation, openInstallation } from "../../db/installation";
import { providerStore } from "../../db/provider-store";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";

let directory: string;
let db: Installation;
let transfers: { method: string | undefined; url: string; body: string }[];
let jobs: ReturnType<typeof createJobTracking> | undefined;

beforeEach(async () => {
	directory = await createOwnerDirectory();
	db = await openInstallation(directory);
	transfers = [];
	await providerStore(db).save("toapis", credential, now, false, 0);
	await db.use(async (c) => {
		await c.run(sql`UPDATE image_review_key SET secret=${reviewKey} WHERE singleton=1`);
		await c.run(sql`INSERT INTO provider_inventory VALUES
			('toapis','https://api.toapis.com','video',1,1,${now},'succeeded',${JSON.stringify([model])})`);
	});
});

afterEach(async () => {
	await jobs?.close();
	jobs = undefined;
	await db.close();
	await rm(directory, { recursive: true, force: true });
});

function queue(rows = derivedVideoRows) {
	const store = providerStore(db);
	jobs = createJobTracking(db, store, {
		now: () => now,
		scheduleRead: () => () => {},
		fetch: async (url, init) => {
			transfers.push({ method: init.method, url, body: String(init.body) });
			return Response.json({ id: taskId, model, object: "generation.task", status: "queued" });
		},
	});
	return createDerivedVideoQueue(db, createVideoAccess(db, store), jobs.dispatchVideo, {
		rows,
		now: () => now,
		feeds: async () => pricing,
	});
}

function click(token: string, acceptUnknown = true) {
	const parsed = parseDerivedVideoRequest({ ...request, token, acceptUnknown }, "submit");
	if (!parsed) throw new Error("The Mini Queue parser refused an original client request.");
	return parsed;
}

test("a prior claimed Mini text Review replays after restart without the credential or catalog row", async () => {
	const { job } = prior;
	await db.use((c) =>
		c.run(sql`INSERT INTO image_job(id,binding,provider,revision,model,operation,quote,accepted_unknown,
			state,created_at,poll_deadline,video_terms,business_id,save_seconds,contract,submission_recorded_at,
			task_id,video_poll_deadline,next_read_at)
		VALUES(${job.id},${job.binding},${job.provider},${job.revision},${job.model},${job.operation},
			${JSON.stringify(prior.quote)},${job.accepted_unknown},${job.state},${job.created_at},${job.poll_deadline},
			${JSON.stringify(job.video_terms)},${job.business_id},${job.save_seconds},${JSON.stringify(job.contract)},
			${job.submission_recorded_at},${job.task_id},${job.video_poll_deadline},${job.next_read_at})`),
	);
	await db.close();
	db = await openInstallation(directory);
	const store = providerStore(db);
	await store.remove("toapis");
	expect(await store.credential("toapis", job.revision, "toapis-video")).toBeNull();
	const upgraded = await queue({ row: () => undefined, schemas: () => undefined });
	await jobs?.resume();
	expect(await upgraded.submit(owner, click(prior.claimedToken))).toEqual({ jobId: job.id });
	expect(transfers).toEqual([]);
});

test("a fresh priced prior Mini text Review goes stale and requires renewed consent", async () => {
	const upgraded = await queue();
	const old = click(prior.unclaimedToken);
	const stale = await upgraded.submit(owner, old);
	expect(stale).toMatchObject({ error: "stale" });
	expect(transfers).toEqual([]);
	expect(await db.use((c) => c.all(sql`SELECT id FROM image_job`))).toEqual([]);
	if (!("review" in stale) || !("token" in stale.review))
		throw new Error("The old Review should return the updated terms.");
	const { review } = stale;
	expect(review).toMatchObject({
		quote: prior.quote,
		access: prior.access,
		acceptUnknown: false,
		requiresConsent: true,
		blockers: [],
	});
	expect(review.token.split(".")[1]).not.toBe(prior.unclaimedToken.split(".")[1]);
	expect(derivedVideoRows.row(old.key)?.contract).not.toBe(prior.job.contract.rowDigest);
	expect(await upgraded.submit(owner, click(review.token, false))).toEqual({ error: "invalid" });
	expect(transfers).toEqual([]);

	const result = await upgraded.submit(owner, click(review.token));
	if (!("jobId" in result)) throw new Error("The renewed Mini Review was refused.");
	expect(transfers[0]?.url).not.toBe(oldEndpoint);
	expect(transfers).toEqual([
		{
			method: "POST",
			url: "https://api.toapis.com/v1/videos/generations",
			body: prior.post.replace(prior.job.business_id, `siluet-${result.jobId}`),
		},
	]);
});
