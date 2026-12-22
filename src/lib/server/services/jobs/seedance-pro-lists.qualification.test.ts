import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { active, jobUpdate, stateText } from "../../../../routes/jobs/presentation";
import { galleryStagingStore } from "../../db/gallery-staging";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { createActivity } from "../activity/activity";
import type { DeliveryFixture } from "../gallery/original-delivery.fixture";
import {
	acceptedTrial,
	addDraftMember,
	claimTrial,
	day,
	due,
	finished,
	openDelivery,
	sentAt,
	stampedSuite,
	status,
	trackJobs,
	withJobs,
} from "./seedance-pro.fixture";

/** What the job's own page, its counts, each filter and Activity say at one moment. */
async function views(f: DeliveryFixture, id: string, at: number) {
	const now = () => at;
	return withJobs(trackJobs(f, now), async (jobs) => {
		const detail = await jobs.detail(id);
		if (!detail) throw Error("Missing job page");
		const { job, draft } = detail;
		expect(job).toMatchObject({ canRefresh: false, retryable: false });
		const [group] = (await jobs.overview()).items;
		const filters: string[] = [];
		for (const filter of ["active", "attention", "saved"] as const)
			if ((await jobs.overview({ filter })).total) filters.push(filter);
		const { jobReadability } = providerStore(f.db);
		const activity = await createActivity(
			f.db,
			{ read: () => undefined },
			jobReadability,
			now,
		).read();
		const counted = (counts: typeof group.counts) =>
			Object.entries(counts).flatMap(([phase, n]) => (n ? [`${n} ${phase}`] : []));
		if (draft) {
			const batch = await jobs.batch(draft.batch);
			expect(batch?.counts).toEqual(group.counts);
		}
		return {
			page: [stateText(job), jobUpdate(job)].filter(Boolean).join(" · "),
			library: job.library,
			// The page keeps polling only while it shows work in progress.
			busy: active(job, false),
			counts: counted(group.counts),
			filters,
			activity: activity.items.map((item) => ("phase" in item ? item.phase : "dispatch")),
			recent: activity.recent.map((ending) => ending.phase),
		};
	});
}
const quiet = {
	library: "none" as const,
	busy: false,
	filters: ["attention"],
	activity: [],
	recent: [],
};

async function restart(f: DeliveryFixture, at: number) {
	await f.reopenInstallation();
	await imageJobStore(f.db).recover(at);
}

stampedSuite("Seedance Pro Jobs lists and Activity", () => {
	test.each([false, true])(
		"a submission counts as its page shows, in a draft=%s",
		async (draft) => {
			await using f = await openDelivery();
			const { id, change } = await claimTrial(f);
			if (draft) await addDraftMember(f, id);
			expect(await views(f, id, sentAt)).toEqual({
				page: "Submitting",
				library: "none",
				busy: true,
				counts: ["1 submitting"],
				filters: ["active"],
				activity: ["submitting"],
				recent: [],
			});
			await change(sql`dispatch_started_at=${sentAt}`);
			await restart(f, sentAt + 1);
			expect(await views(f, id, sentAt + 2)).toEqual({
				...quiet,
				page: "May have been submitted",
				counts: ["1 uncertain"],
				recent: ["uncertain"],
			});
			// Queue leaves every draft member like this. Nothing sends or reads one.
			await change(sql`state='rejected',skipped='interrupted'`);
			expect(await views(f, id, sentAt + 2)).toEqual({
				...quiet,
				page: "Not submitted · Not submitted",
				counts: ["1 unsent"],
				recent: ["failed"],
			});
		},
	);

	test.each([
		["not_started", "Waiting"],
		["running", "Running"],
	])("a %s trial is paused everywhere, because nothing checks it", async (reply, label) => {
		await using f = await openDelivery();
		const { id, control, read, change } = await acceptedTrial(f);
		const paused = { ...quiet, page: `${label} · Tracking paused`, counts: ["1 paused"] };
		control.reply = async () => status(reply);
		expect(await read()).toBe(true);
		expect(await views(f, id, due)).toEqual(paused);
		await restart(f, due + 1);
		// Ordinary checks would run now, rest after ten minutes and end after three days.
		for (const at of [due + 1, sentAt + 700_000, due + 4 * day])
			expect(await views(f, id, at)).toEqual(paused);
		for (const note of ["temporary", "authorization"]) {
			await change(sql`pause_reason=${note}`);
			expect(await views(f, id, due + 1)).toEqual(paused);
		}
	});

	test("a failed trial needs attention everywhere", async () => {
		await using f = await openDelivery();
		const { id, control, read } = await acceptedTrial(f);
		control.reply = async () => status("failed");
		expect(await read()).toBe(true);
		const failed = {
			...quiet,
			page: "Job failed",
			counts: ["1 failed"],
			recent: ["failed" as const],
		};
		expect(await views(f, id, due)).toEqual(failed);
		await restart(f, due + 1);
		expect(await views(f, id, due + 1)).toEqual(failed);
	});

	test("a held Save is paused, then expired, everywhere", async () => {
		await using f = await openDelivery();
		const { id, read, current } = await acceptedTrial(f);
		expect(await read()).toBe(true);
		const completed = await current();
		expect(completed).toMatchObject({ state: "completed", save_due: due });
		const reserved = await galleryStagingStore(f.db).charges();
		expect(reserved).toHaveLength(1);
		const paused = {
			...quiet,
			page: "Completed · Download paused",
			library: "paused" as const,
			counts: ["1 paused"],
		};
		expect(await views(f, id, due)).toEqual(paused);
		await restart(f, due + 1);
		expect(await views(f, id, due + 1)).toEqual(paused);
		// The link lasts a day. The Save stays held until the result expires.
		expect(await views(f, id, due + 2 * day)).toEqual(paused);
		expect(await views(f, id, due + 4 * day)).toEqual({
			...quiet,
			page: "Completed · Not saved · the provider link has expired",
			library: "expired",
			counts: ["1 failed"],
		});
		expect(await current()).toEqual(completed);
		expect(await galleryStagingStore(f.db).charges()).toEqual(reserved);
	});

	test.each([
		["no file", [], due, "Completed", "failed", "failed"],
		["two files", [null, null], due, "Completed", "unsupported", "failed"],
		[
			"an expired file",
			undefined,
			due + 3 * day,
			"Completed · Not saved · the provider link has expired",
			"expired",
			"completed",
		],
	] as const)("a completion with %s needs attention everywhere", async (...row) => {
		const [, files, at, page, library, ending] = row;
		await using f = await openDelivery();
		const { id, control, read } = await acceptedTrial(f);
		control.reply = async () => {
			control.time = at;
			return finished(files);
		};
		expect(await read()).toBe(true);
		const ended = { ...quiet, page, library, counts: ["1 failed"], recent: [ending] };
		expect(await views(f, id, at)).toEqual(ended);
		await restart(f, at + 1);
		expect(await views(f, id, at + 1)).toEqual(ended);
	});
});
