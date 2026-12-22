import { expect, spyOn, test } from "bun:test";
import * as disk from "node:fs";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { h3MaxShape } from "../../../../../tests/fixtures/video/real-clips";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import type { DeliveryFixture } from "../gallery/original-delivery.fixture";
import { tenSeconds, writeClip } from "../gallery/video-limits.fixture";
import {
	acceptedTrial,
	addDraftMember,
	claimTrial,
	clip,
	day,
	due,
	finished,
	openDelivery,
	type Reader,
	sentAt,
	stampedSuite,
	status,
} from "./seedance-pro.fixture";
import {
	beforeCommit,
	type Completed,
	completedTrial,
	openSave,
	otherStamp,
	sealFor,
	views,
} from "./seedance-pro-save.fixture";

type View = Awaited<ReturnType<typeof views>>;
const quiet: Omit<View, "page" | "counts"> = {
	offers: [],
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
				offers: [],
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
	])("a %s trial is checked, rests, ends and pauses the same everywhere", async (reply, label) => {
		await using f = await openDelivery();
		const { id, control, read, change } = await acceptedTrial(f);
		control.reply = async () => status(reply);
		expect(await read()).toBe("sent");
		const checking: View = {
			...quiet,
			page: label,
			busy: true,
			counts: ["1 tracking"],
			filters: ["active"],
			activity: ["tracking"],
		};
		const idle = { ...quiet, filters: [] };
		const resting = {
			...idle,
			page: `${label} · Automatic checks will resume`,
			counts: ["1 resting"],
		};
		const manual = {
			...idle,
			page: `${label} · Automatic checks have ended`,
			counts: ["1 manual"],
		};
		const paused = { ...quiet, page: `${label} · Tracking paused`, counts: ["1 paused"] };
		expect(await views(f, id, due)).toEqual(checking);
		await restart(f, due + 1);
		for (const [at, want] of [
			[due + 1, checking],
			[sentAt + 600_000, resting],
			[sentAt + 900_000, checking],
			[sentAt + 3 * day, manual],
		] as const)
			expect(await views(f, id, at)).toEqual(want);
		for (const [note, want] of [
			["temporary", checking],
			["authorization", paused],
			["missing-task", paused],
			["unknown-status", paused],
			["status-size", paused],
		] as const) {
			await change(sql`pause_reason=${note}`);
			expect(await views(f, id, due + 1), note).toEqual(want);
		}
	});

	const held: [string, (f: DeliveryFixture, t: Reader) => unknown][] = [
		["without its key", (f) => providerStore(f.db).remove("poyo")],
		[
			"with a damaged binding suffix",
			(_f, { change }) => change(sql`binding='original-shared-single-v6:broken'`),
		],
		["sealed for another build", (_f, t) => sealFor(t, otherStamp(t.stamp))],
		["with a pair marker", (_f, { change }) => change(sql`save_outcome='{"pairRemoved":null}'`)],
	];
	test.each(held)("an open trial %s is paused everywhere", async (_name, alter) => {
		await using f = await openDelivery();
		const trial = await acceptedTrial(f);
		await alter(f, trial);
		for (const at of [due, sentAt + 600_000, sentAt + 3 * day])
			expect(await views(f, trial.id, at)).toEqual({
				...quiet,
				page: "Waiting · Tracking paused",
				counts: ["1 paused"],
			});
	});

	test("a failed trial needs attention everywhere", async () => {
		await using f = await openDelivery();
		const { id, control, read } = await acceptedTrial(f);
		control.reply = async () => status("failed");
		expect(await read()).toBe("sent");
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

	const active: Omit<View, "page"> = {
		offers: ["refresh"],
		busy: true,
		counts: ["1 saving"],
		filters: ["active"],
		activity: ["saving"],
		recent: [],
	};
	const attention: Omit<View, "page"> = {
		...quiet,
		offers: ["refresh"],
		counts: ["1 failed"],
		recent: ["failed"],
	};

	test("a pending Save is active until its result expires, everywhere", async () => {
		await using f = await openDelivery();
		const { id, change, current, charges } = await completedTrial(f);
		const [completed, reserved] = [await current(), await charges()];
		expect(reserved).toHaveLength(1);
		const waiting = { ...active, page: "Completed · Waiting to download" };
		expect(await views(f, id, due)).toEqual(waiting);
		await restart(f, due + 1);
		expect(await views(f, id, due + 1)).toEqual(waiting);
		expect(await current()).toEqual(completed);
		expect(await charges()).toEqual(reserved);
		await change(sql`save_attempt='claimed',save_claimed_at=${due}`);
		expect(await views(f, id, due + 1)).toEqual({
			...active,
			page: "Completed · Saving to Gallery",
		});
		await change(sql`save_attempt=NULL,save_claimed_at=NULL`);
		await using s = openSave(f);
		s.control.time = due + 4 * day;
		await s.run();
		expect(await views(f, id, due + 4 * day)).toEqual({
			...attention,
			page: "Completed · Not saved · the provider link has expired",
			recent: ["completed"],
		});
	});

	const original = "Completed · Original saved";
	const outside = "Completed · Not saved · this video is outside the Gallery profile";
	const kept = { ...quiet, offers: ["refresh"], counts: ["1 saved"], filters: ["saved"] };
	type Saves = ReturnType<typeof openSave>;
	const save = (s: Saves, { id, link }: Completed) => s.run(id, link);
	const damaged = async () => new Response(h3MaxShape().subarray(0, -5000));
	async function lose(f: DeliveryFixture, s: Saves, trial: Completed, names: RegExp) {
		await save(s, trial);
		for (const name of await fs.readdir(f.db.directory))
			if (names.test(name)) await fs.rm(join(f.db.directory, name));
		await s.worker.close();
		await f.restart();
	}
	const full = () => Object.assign(Error("full"), { code: "ENOSPC" });
	const states: [string, (f: DeliveryFixture, s: Saves, t: Completed) => Promise<unknown>, View][] =
		[
			[
				"captured but unverified",
				async (_f, s, t) => {
					using _commit = beforeCommit(() => void s.worker.close());
					await save(s, t);
				},
				{
					...kept,
					page: `${original} · Verification pending`,
					busy: true,
					filters: ["active", "saved"],
					recent: ["completed"],
				},
			],
			[
				"verified",
				(_f, s, t) => save(s, t),
				{ ...kept, page: "Completed · Saved", recent: ["saved"] },
			],
			[
				"outside the Pro limits",
				async (f, s, t) => {
					const path = await writeClip(f, tenSeconds(2206, 946));
					s.control.media = async () => new Response(Bun.file(path));
					await save(s, t);
				},
				{
					...kept,
					page: `${original} · Preview unavailable · Unsupported dimensions`,
					recent: ["completed"],
				},
			],
			[
				"damaged with tries left",
				async (_f, s, t) => {
					s.control.media = damaged;
					await save(s, t);
				},
				{
					...active,
					page: `${original} · Damaged · Invalid media container`,
					filters: ["active", "saved"],
				},
			],
			[
				"damaged after every try",
				async (_f, s, t) => {
					s.control.media = damaged;
					await save(s, t);
					await s.later();
					await s.later();
				},
				{
					...kept,
					page: `${original} · Damaged · Invalid media container`,
					offers: ["refresh", "retry"],
					filters: ["attention", "saved"],
					recent: ["failed"],
				},
			],
			[
				"failed after every try",
				async (_f, s, t) => {
					s.control.media = async () => new Response(null, { status: 404 });
					await save(s, t);
					await s.later();
					await s.later();
				},
				{ ...attention, page: "Completed · Download failed", offers: ["refresh", "retry"] },
			],
			[
				"stopped by a full disk before capture",
				async (f, s, t) => {
					const space = disk.statfsSync(f.db.directory, { bigint: true });
					using _full = spyOn(disk, "statfsSync").mockReturnValue(
						Object.assign(Object.create(Object.getPrototypeOf(space)), space, { bavail: 0n }),
					);
					await save(s, t);
				},
				{ ...attention, page: "Completed · Download failed", offers: ["refresh", "retry"] },
			],
			[
				"stopped by a full disk before preview",
				async (_f, s, t) => {
					const link = fs.link;
					using _full = spyOn(fs, "link").mockImplementation(async (from, to) => {
						if (/gallery-/.test(String(to))) throw full();
						return link(from, to);
					});
					await save(s, t);
				},
				{
					...kept,
					page: `${original} · Verified`,
					offers: ["refresh", "retry"],
					filters: ["attention", "saved"],
					recent: ["failed"],
				},
			],
			[
				"missing only its Gallery file",
				(f, s, t) => lose(f, s, t, /^gallery-/),
				{
					...kept,
					page: `${original} · Verified`,
					offers: ["refresh", "retry"],
					filters: ["attention", "saved"],
					recent: ["completed"],
				},
			],
			[
				"missing both files",
				(f, s, t) => lose(f, s, t, /^(gallery|original)-/),
				{
					...attention,
					page: "Completed · File unavailable",
					offers: ["refresh", "retry"],
					recent: ["completed"],
				},
			],
			[
				"paused by a refused check",
				async (_f, s, _t) => {
					s.control.reply = async () => Response.json({}, { status: 401 });
					await s.run();
				},
				{
					...quiet,
					page: "Completed · Download paused",
					offers: ["refresh", "retry"],
					counts: ["1 paused"],
				},
			],
			[
				"waiting for a removed key",
				async (f, s, t) => {
					await providerStore(f.db).remove("poyo");
					await save(s, t);
				},
				{
					...quiet,
					page: "Completed · Download waits for the original API key",
					counts: ["1 paused"],
				},
			],
			[
				"refused for a broken seal",
				async (_f, s, t) => {
					await t.change(sql`contract=replace(contract,'"targetDigest":"','"targetDigest":"0')`);
					await save(s, t);
				},
				{ ...attention, page: outside },
			],
			[
				"removed",
				async (_f, s, t) => {
					await save(s, t);
					await s.gallery.removeOriginals(t.id, "remove");
				},
				{
					...quiet,
					page: "Completed · Removed from Gallery",
					offers: ["refresh", "retry"],
					counts: ["1 completed"],
					filters: [],
				},
			],
			[
				"only partly removed",
				async (_f, s, t) => {
					await save(s, t);
					const rm = fs.rm;
					using _busy = spyOn(fs, "rm").mockImplementation(async (path, options) => {
						if (/original-/.test(String(path))) throw Error("busy");
						return rm(path, options);
					});
					await expect(s.gallery.removeOriginals(t.id, "remove")).rejects.toThrow("busy");
				},
				{
					...quiet,
					page: "Completed · File removal incomplete",
					offers: ["refresh", "retry"],
					counts: ["1 completed"],
				},
			],
			[
				"held for a damaged binding suffix",
				async (_f, s, t) => {
					await t.change(sql`binding='original-shared-single-v6:broken'`);
					await save(s, t);
				},
				{ ...quiet, page: "Completed · Download paused", counts: ["1 paused"] },
			],
			[
				"held for another build",
				async (_f, s, t) => {
					await sealFor(t, otherStamp(t.stamp));
					await save(s, t);
				},
				{ ...quiet, page: "Completed · Download paused", counts: ["1 paused"] },
			],
		];
	test.each(states)("a trial %s looks the same everywhere", async (_name, reach, want) => {
		await using f = await openDelivery();
		const trial = await completedTrial(f);
		await using s = openSave(f);
		await reach(f, s, trial);
		expect(await views(f, trial.id, s.control.time)).toEqual(want);
	});

	test.each([
		["no file", [], due, "Completed · Download failed", ["refresh", "retry"], "failed"],
		["two files", [clip, clip], due, outside, ["refresh"], "failed"],
		[
			"an expired file",
			undefined,
			due + 3 * day,
			"Completed · Not saved · the provider link has expired",
			["refresh"],
			"completed",
		],
	] as const)("a completion with %s needs attention everywhere", async (...row) => {
		const [, files, at, page, offers, ending] = row;
		await using f = await openDelivery();
		const { id, control, read } = await acceptedTrial(f);
		control.reply = async () => {
			control.time = at;
			return finished(files);
		};
		expect(await read()).toBe("sent");
		const ended = { ...attention, page, offers: [...offers], recent: [ending] };
		expect(await views(f, id, at)).toEqual(ended);
		await restart(f, at + 1);
		expect(await views(f, id, at + 1)).toEqual(ended);
	});
});
