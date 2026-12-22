import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { Glob } from "bun";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { now, openDelivery } from "../services/gallery/original-delivery.fixture";
import {
	hasCorrelation,
	imageJobStore,
	isVideoJob,
	jobCredentialAccess,
	jobPollDeadline,
} from "./image-job-store";
import { openInstallation } from "./installation";
import { videoJobPollingWindowMs } from "./poll-windows";

const image = {
	provider: "poyo",
	revision: 1,
	model: "seedream-5.5",
	business_id: null,
	video_terms: null,
	video_poll_deadline: null,
	poll_deadline: 120_100,
	submission_recorded_at: 100,
	task_id: "task",
} as const;
const legacy = {
	...image,
	provider: "toapis",
	model: "seedance-2-5",
	business_id: "siluet-1",
} as const;
const h3 = { ...image, model: "h3-max", video_terms: "[]" };

test("legacy business_id row is a video job", () => {
	expect(isVideoJob(legacy)).toBe(true);
	expect(hasCorrelation(legacy)).toBe(true);
	expect(jobCredentialAccess(legacy)).toBe("toapis-video");
	expect(isVideoJob(h3)).toBe(true);
	expect(hasCorrelation(h3)).toBe(false);
	expect(jobCredentialAccess(h3)).toBe("poyo-balance");
	expect(isVideoJob(image)).toBe(false);
	expect(jobCredentialAccess(image)).toBe("seedream");
	expect(jobCredentialAccess({ ...image, model: "z-image" })).toBe("poyo-balance");
	expect(isVideoJob(undefined)).toBe(false);
});

test("jobPollDeadline uses the video window only after a durable acknowledgement", () => {
	expect(jobPollDeadline(image)).toBe(120_100);
	expect(jobPollDeadline({ ...legacy, video_poll_deadline: 700 })).toBe(700);
	expect(jobPollDeadline(h3)).toBe(100 + videoJobPollingWindowMs);
	expect(jobPollDeadline({ ...h3, task_id: null })).toBe(120_100);
	expect(jobPollDeadline({ ...h3, submission_recorded_at: null })).toBe(120_100);
});

test("an acknowledgement re-anchors the image window on its provider: 300 s for each provider", async () => {
	const directory = await createOwnerDirectory();
	const installation = await openInstallation(directory);
	try {
		const store = imageJobStore(installation);
		const claimed = 1_800_000_000_000;
		const acknowledged = claimed + 7_000;
		const deadlines: Record<string, number | null | undefined> = {};
		for (const [provider, model] of [
			["toapis", "doubao-seedream-5-5"],
			["poyo", "seedream-5.5"],
		] as const) {
			await installation.use((db) =>
				db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,poll_deadline)
					VALUES(${provider},'binding',${provider},1,'{}','submitting',${model},${claimed},${claimed + 120_000})`),
			);
			expect(await store.beginDispatch(provider, provider, claimed)).toBeTruthy();
			const recorded = await store.recordSubmission(
				provider,
				{ kind: "accepted", taskId: `${provider}-task` },
				acknowledged,
				5_000,
			);
			deadlines[provider] = recorded?.poll_deadline;
		}
		expect(deadlines).toEqual({
			toapis: acknowledged + 300_000,
			poyo: acknowledged + 300_000,
		});
	} finally {
		await installation.close();
		await rm(directory, { recursive: true, force: true });
	}
});

// Grep gate: video behaviour reads isVideoJob or hasCorrelation, never a business_id
// truthiness test. Allow the SQL checks in the store and schema.
test("no business_id truthiness test remains outside the job helpers", async () => {
	const truthiness =
		/!\s*[\w.?]*\.business_id\b(?!\s*[!=]=)|\.business_id\s*(?:\?(?![.?])|&&|\|\|)|(?:&&|\|\|)\s*[\w.?]*\.business_id\b(?!\s*[!=]=)|\?\.business_id\b/;
	const sqlTest = /\bbusiness_id IS (?:NOT )?NULL/g;
	const offenders: string[] = [];
	const sqlSites: Record<string, number> = {};
	const root = resolve(import.meta.dir, "../../../..");
	for await (const path of new Glob("src/**/*.{ts,svelte}").scan(root)) {
		if (path.endsWith(".test.ts")) continue;
		const text = await Bun.file(resolve(root, path)).text();
		if (truthiness.test(text)) offenders.push(path);
		const count = text.match(sqlTest)?.length ?? 0;
		if (count) sqlSites[path] = count;
	}
	expect(offenders).toEqual([]);
	// videoJobSql, jobsNeedCredential, recordSubmission (twice), recordMissingCredential and
	// identityConflict. The extension filter mirrors the Wan status-only exception.
	// pairClaimShape matches HappyWan pairs, which never have a correlation ID.
	expect(sqlSites).toEqual({
		"src/lib/server/db/extension-trial.ts": 1,
		"src/lib/server/db/image-job-store.ts": 6,
		"src/lib/server/db/installation-schema.ts": 2,
		"src/lib/server/db/set-retry.ts": 1,
	});
});

test("a refused dispatch check records its latest safe time", async () => {
	await using f = await openDelivery();
	const id = crypto.randomUUID();
	await f.db.use((db) =>
		db.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at)
			VALUES(${id},${"a".repeat(64)},'poyo',1,'{"status":"unknown"}','submitting','gpt-image-2',${now})`),
	);
	const store = imageJobStore(f.db);
	expect(await store.beginDispatch(id, "poyo", now + 10, async () => true)).toBeDefined();
	const refuse = async () => ({ interruptedAt: now + 40 });
	expect(await store.recordBefore(id, "20", now + 20, refuse)).toBeFalse();
	expect(await store.get(id)).toMatchObject({
		state: "rejected",
		skipped: "interrupted",
		submission_recorded_at: now + 40,
		wallet_before: null,
		wallet_open: 0,
	});
});
