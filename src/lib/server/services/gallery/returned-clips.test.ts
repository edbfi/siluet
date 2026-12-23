// A provider can return a clip or sound the creator sent as if it were the result. Save must not keep
// the creator's own file. All provider replies are fixtures.
import { describe, expect, test } from "bun:test";
import {
	clipInputs,
	clipOperations,
	gone,
	guardedJob,
	input,
	mp4,
	redirect,
} from "./excluded-links.fixture";

const result = "https://inputs.example.com/result.mp4?sig=1";
const other = "https://cdn.example.net/other.mp4?sig=1";
const backup = "https://backup.example.net/b.mp4?sig=1";
const returned = {
	library: "unsupported",
	retryable: false,
	message:
		"The returned link matches a video or audio file you submitted, so Siluet didn’t save it. Check provider history.",
} as const;
const uncheckable =
	"Siluet can no longer check this job’s links against your inputs, so it can’t save this video. Check provider history.";

describe.each([...clipOperations])("%s", (operation) => {
	const inputs = clipInputs[operation];
	const sent = inputs[inputs.length - 1];
	const renewed = sent.replace(/\?.*/, "?sig=renewed");

	test.each([
		["as it was sent", sent],
		["under a new signature", renewed],
		["over HTTP in another spelling", "http://INPUTS.example.com:80//t%61ke.mp4/?sig=other"],
	])("a submitted file returned %s is not saved as the result", async (_, url) => {
		await using job = await guardedJob(operation);
		job.serve({ url }, mp4);
		await job.refresh();
		const { billing } = await job.state();
		expect(billing).toMatchObject({ status: "settled" });
		expect(await job.state()).toEqual({ ...returned, billing });
		await job.restart();
		await job.refresh("status");
		expect(await job.retry()).toBe(false);
		expect(await job.state()).toEqual({ ...returned, billing });
		expect(await job.shown()).toBeNull();
		expect(await job.saved()).toBe(false);
		expect(job.transfers).toEqual([]);
	});

	test("another file on the same host is saved", async () => {
		await using job = await guardedJob(operation);
		job.serve({ url: result }, mp4);
		await job.refresh();
		expect(await job.state()).toMatchObject({ library: "saved", message: null });
		expect(job.transfers).toEqual([result]);
	});

	test("a result that redirects to a submitted file ends Save, also after a restart", async () => {
		await using job = await guardedJob(operation);
		job.serve({ url: result }, () => redirect(renewed));
		await job.refresh();
		expect(job.transfers).toEqual([result]);
		expect(await job.state()).toMatchObject(returned);
		expect(await job.shown()).toBeNull();
		await job.restart();
		job.serve({ url: result }, mp4);
		await job.refresh("status");
		expect(await job.retry()).toBe(false);
		expect(await job.shown()).toBeNull();
		expect(job.transfers).toEqual([]);
	});

	test("a submitted file offered as the backup is left out", async () => {
		await using job = await guardedJob(operation);
		job.serve({ url: result, fallback_url: renewed }, (url) => (url === result ? gone() : mp4()));
		await job.refresh();
		expect(job.transfers).toEqual([result, result, result]);
		expect(await job.shown("alternate")).toBeNull();
		expect(await job.state()).toMatchObject({ ...returned, library: "failed", retryable: true });
		job.serve({ url: result, fallback_url: renewed }, mp4);
		expect(await job.retry()).toBe(true);
		expect(await job.state()).toMatchObject({ library: "saved", message: null });
	});

	test("a backup that redirects to a submitted file is dropped and stays dropped", async () => {
		await using job = await guardedJob(operation);
		job.serve({ url: result, fallback_url: backup }, (url) =>
			url === result ? gone() : redirect(renewed),
		);
		await job.refresh();
		expect(job.transfers).toEqual([result, backup, result, result]);
		await job.restart();
		// The redirector is known by its file too, whatever its signature.
		job.serve({ url: backup.replace("sig=1", "sig=2") }, mp4);
		await job.retry();
		expect(job.transfers).toEqual([]);
		expect(await job.state()).toMatchObject(returned);
	});

	test("a job sent before its links were signed keeps its Save", async () => {
		await using job = await guardedJob(operation);
		await job.run("UPDATE image_job SET binding=substr(binding,8,64)");
		expect((await job.row())?.binding).toMatch(/^[0-9a-f]{64}$/);
		job.serve({ url: renewed }, mp4);
		await job.refresh();
		expect(await job.state()).toMatchObject({ library: "saved", message: null });
		expect(await job.replay()).toEqual({ jobId: job.id });
	});

	test.each([
		["tag", "UPDATE image_job SET binding=replace(binding,'.f','.i')"],
		["prefix", "UPDATE image_job SET binding='Media1'||substr(binding,7)"],
		["binding without its prefix", "UPDATE image_job SET binding=substr(binding,8)"],
		["binding cut short", "UPDATE image_job SET binding=substr(binding,8,63)"],
		[
			"contract",
			"UPDATE image_job SET contract=json_set(COALESCE(contract,'{}'),'$.revision','x')",
		],
		["Save limit", "UPDATE image_job SET save_seconds=60"],
		["signing key", "UPDATE image_review_key SET secret=lower(hex(randomblob(32)))"],
	])("a changed %s withholds the result", async (_, change) => {
		await using job = await guardedJob(operation);
		await job.run(change);
		job.serve({ url: result }, mp4);
		await job.refresh();
		expect(await job.state()).toMatchObject({ retryable: false, inputUnverified: true });
		expect(await job.shown()).toBeNull();
		expect(await job.saved()).toBe(false);
		expect(await job.retry()).toBe(false);
		expect(job.transfers).toEqual([]);
	});

	test.each([
		["business ID", "business_id='siluet-other'"],
		["tag", "binding=replace(binding,'.f','.i')"],
		["prefix", "binding='Media1'||substr(binding,7)"],
		["Save limit", "save_seconds=60"],
	])("a changed %s hides a link already shown and ends its Save", async (_, change) => {
		await using job = await guardedJob(operation, [60_000, 60_000]);
		job.serve({ url: result }, gone);
		await job.refresh();
		expect(await job.shown()).toBe(result);
		await job.run(`UPDATE image_job SET ${change}`);
		expect(await job.shown()).toBeNull();
		job.serve({ url: result }, mp4);
		await job.nextTry();
		expect(job.transfers).toEqual([]);
		expect(await job.state()).toMatchObject({ library: "unsupported", retryable: false });
	});

	test("a redirect over two hops excludes both addresses", async () => {
		await using job = await guardedJob(operation);
		job.serve({ url: result }, (url) => redirect(url === result ? backup : renewed));
		await job.refresh();
		expect(job.transfers).toEqual([result, backup]);
		expect(await job.state()).toMatchObject(returned);
		await job.restart();
		for (const url of [result, backup]) {
			job.serve({ url }, mp4);
			await job.refresh("status");
			expect(await job.shown()).toBeNull();
		}
	});

	test("Download again after Remove refuses the submitted file", async () => {
		await using job = await guardedJob(operation);
		job.serve({ url: result }, mp4);
		await job.refresh();
		expect((await job.state()).library).toBe("saved");
		await job.remove();
		job.serve({ url: renewed }, mp4);
		expect(await job.retry()).toBe(true);
		expect(job.transfers).toEqual([]);
		expect(await job.state()).toMatchObject(returned);
	});

	test.each([
		["was the submitted file", renewed],
		["led to the submitted file", backup],
	])("a backup that %s explains only its own delivery", async (_, fallback) => {
		const down = (url: string) => (url === backup ? redirect(renewed) : gone());
		await using job = await guardedJob(operation, [60_000, 60_000]);
		job.serve({ url: result, fallback_url: fallback }, down);
		await job.refresh();
		// The provider stops offering the backup, and the same primary still fails.
		await job.restart();
		job.serve({ url: result }, down);
		for (let i = 0; i < 3; i++) await job.nextTry();
		expect(await job.state()).toMatchObject({ ...returned, library: "failed", retryable: true });

		job.serve({ url: other }, mp4);
		expect(await job.retry()).toBe(true);
		expect((await job.state()).library).toBe("saved");
		await job.remove();
		await job.restart();
		job.serve({ url: `${other}&v=2` }, gone);
		expect(await job.retry()).toBe(true);
		for (let i = 0; i < 2; i++) await job.nextTry();
		const { library, message } = await job.state();
		expect(library).toBe("failed");
		expect(message).not.toBe(returned.message);
	});

	test("a replacement backup does not inherit the returned one's explanation", async () => {
		await using job = await guardedJob(operation);
		job.serve({ url: result, fallback_url: renewed }, mp4);
		await job.refresh();
		expect((await job.state()).library).toBe("saved");
		await job.remove();
		await job.restart();
		job.serve({ url: result, fallback_url: backup }, gone);
		expect(await job.retry()).toBe(true);
		expect(new Set(job.transfers)).toEqual(new Set([result, backup]));
		const { library, message } = await job.state();
		expect(library).toBe("failed");
		expect(message).not.toBe(returned.message);
	});

	test.each([
		["lost", "DELETE FROM image_review_key"],
		["damaged", "UPDATE image_review_key SET secret='damaged'"],
		["replaced", "UPDATE image_review_key SET secret=lower(hex(randomblob(32)))"],
	])(
		"a signing key %s after Review refuses the claim before anything is sent",
		async (_, change) => {
			await expect(guardedJob(operation, [0, 0], change)).rejects.toThrow(
				'{"error":"invalid","posts":0,"jobs":0}',
			);
		},
	);

	test("cleanup at expiry keeps a job closed only if it held an exclusion", async () => {
		for (const excluded of [true, false]) {
			await using job = await guardedJob(operation);
			job.serve({ url: result, fallback_url: backup }, (url) =>
				excluded && url === backup ? redirect(renewed) : gone(),
			);
			await job.refresh();
			expect(await job.state()).toMatchObject({ library: "failed", retryable: true });
			await job.sweep();
			expect(await job.windows()).toBe(0);
			await job.restart();
			job.serve({ url: other }, mp4);
			await job.refresh();
			expect(await job.retry()).toBe(!excluded);
			expect(job.transfers).toEqual(excluded ? [] : [other]);
			expect(await job.state()).toMatchObject(
				excluded
					? { library: "failed", retryable: false, message: uncheckable }
					: { library: "saved" },
			);
		}
	});

	test.each([
		["the next try", false],
		["the cleanup after expiry", true],
	])("an exclusion that cannot be stored is closed by %s", async (_, expired) => {
		await using job = await guardedJob(operation, [60_000, 60_000]);
		job.serve({ url: result }, async () => {
			await job.refuseWrites();
			return redirect(renewed);
		});
		await job.refresh();
		expect(job.transfers).toEqual([result]);
		expect(await job.shown()).toBeNull();
		await job.allowWrites();
		if (expired) await job.sweep();
		job.serve({ url: result }, mp4);
		await job.nextTry();
		await job.restart();
		await job.refresh();
		expect(await job.retry()).toBe(false);
		expect(await job.shown()).toBeNull();
		expect(job.transfers).toEqual([]);
		expect((await job.row())?.link_expires_at === 0 || !expired).toBe(true);
		expect((await job.state()).retryable).toBe(false);
		expect(await job.saved()).toBe(false);
	});

	test("the claim keeps its contract and stores no address", async () => {
		await using job = await guardedJob(operation);
		job.serve({ url: result }, mp4);
		await job.refresh();
		const row = await job.row();
		expect(String(row?.binding).match(/\.[if][0-9a-f]{64}/g)).toHaveLength(inputs.length);
		expect(String(row?.contract)).not.toContain("imageInput");
		expect(JSON.stringify({ ...row, video_terms: null })).not.toContain("inputs.example.com");
		await job.restart();
		expect(await job.replay()).toEqual({ jobId: job.id });
	});
});

test("a submitted image is refused as a result with the general message", async () => {
	await using job = await guardedJob("ToAPIs Mini images and audio");
	job.serve({ url: input }, mp4);
	await job.refresh();
	expect(await job.state()).toMatchObject({
		library: "unsupported",
		message: "The provider did not return a video result Gallery can save. Check provider history.",
	});
	expect(job.transfers).toEqual([]);
});

test.each(["ToAPIs Ext images", "Poyo.ai H3 Max images", "ToAPIs Wan 2.6 frame"] as const)(
	"a signed-media binding on %s withholds its result",
	async (operation) => {
		await using job = await guardedJob(operation);
		await job.run("UPDATE image_job SET save_seconds=60, binding='media1.x'");
		job.serve({ url: result }, mp4);
		await job.refresh();
		expect(await job.shown()).toBeNull();
		expect(job.transfers).toEqual([]);
		expect(await job.state()).toMatchObject({ library: "unsupported", retryable: false });
	},
);
