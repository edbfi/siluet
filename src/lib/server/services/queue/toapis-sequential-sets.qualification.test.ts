// D2 fixtures for T3's sequential sets (multi-output image sets spec, T3): ToAPIs Seedream 4.0, 4.5
// and 5.0 including Lite, N 2–15 with 0–13 references and references + N ≤ 15. A set's price is unknown, so Review
// asks for consent. Each row: exact bodies at both ends of N and with references. Seedream 4.0, the
// D2 representative, covers Review's set lines, a set saved in delivery order and replayed across
// restart with one POST, the most images a set offers, the submission outcomes, structural holds, a
// short delivery, `expires_at` passing mid-set and before any member, a transient last member with
// Retry missing positions, a failed download and replay past a removed admission; Seedream 5.0
// covers references. The evidence sits with the fixture.
import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { type ImageCount, imageCounts } from "../../../shared/media-catalog/image-counts";
import { imageJobStore } from "../../db/image-job-store";
import { recordSnapshot } from "../../db/inventory-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import {
	toapisSetAck,
	toapisSetDelivery,
	toapisSetExpiry,
	toapisSetRejected,
	toapisSetStatus,
	toapisSetTask,
	toapisSetThrottled,
	toapisSetUnavailable,
	toapisSetUncertain,
} from "../../providers/toapis/image-sets.fixture";
import {
	type SequentialSetRow,
	seedreamLiteSet,
	sequentialImages,
	sequentialPaths,
	sequentialPrompt,
	sequentialResult,
	sequentialSetRows,
	sequentialSource,
} from "../../providers/toapis/sequential-sets.fixture";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { parseDerivedRequest } from "./derived";
import { createSubmissionQueue } from "./submission";

const epoch = Date.parse("2026-12-10T10:00:00Z");
const owner = "fixture-owner";
const submitUrl = "https://toapis.com/v1/images/generations";
/** A draft that leaves Images out. */
const omitted = Symbol("omitted");
const sources = (count: number) =>
	Array.from({ length: count }, (_, index) => sequentialSource.replace(".png", `-${index}.png`));

const request = (
	row: SequentialSetRow,
	n: unknown = 3,
	references: readonly string[] = [],
	acceptUnknown = true,
) => ({
	draft: {
		model: row.key.model,
		operation: row.key.operation,
		prompt: sequentialPrompt,
		// The composer's start (owner decision, 2026-12-09: Images starts on its minimum, 2).
		options: {
			"metadata.resolution": row.resolution,
			size: "1:1",
			...(row.format && { "metadata.output_format": row.format }),
			"metadata.watermark": false,
			...(n !== omitted && { n }),
		},
		references: references.map((url) => ({ kind: "url", url })),
	},
	operationKey: row.key,
	count: 1,
	retryLimit: 0,
	acceptUnknown,
});
const setSave = (row: SequentialSetRow, count: number) => ({
	version: 2,
	kind: "ordered-image-set",
	count,
	mimes: row.mimes,
	profile: "standard",
});
/** A status read on the simulated clock: the links expire 30 days after `epoch`. */
const statusOf = (result: unknown, options: Parameters<typeof toapisSetStatus>[1] = {}) =>
	toapisSetStatus(result, { expires_at: toapisSetExpiry(epoch), ...options });

let time: number;
let directory: string;
let installation: RuntimeInstallation;
let active: Awaited<ReturnType<typeof start>> | undefined;
let submit: () => Response;
let status: () => Response;
let deliver: (position: number) => Response;
let requests: Array<{ url: string; method: string }>;
let sent: unknown[];
let transfers: number[];
let images: Awaited<ReturnType<typeof sequentialImages>>;
let row: SequentialSetRow;

beforeAll(async () => {
	images = await sequentialImages();
});
beforeEach(async () => {
	time = epoch;
	submit = toapisSetAck;
	status = () => statusOf(sequentialResult(3));
	deliver = (position) => toapisSetDelivery(images[position].bytes, images[position].mime);
	requests = [];
	sent = [];
	transfers = [];
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("toapis", "fixture-toapis-set-key", time, false, 0);
	await installation.use((conn) =>
		recordSnapshot(conn, {
			origin: "https://toapis.com",
			scope: "image",
			revision: 1,
			generation: 1,
			checkedAt: time,
			result: { outcome: "succeeded", models: sequentialSetRows.map(({ key }) => key.model) },
		}),
	);
	active = await start();
});
afterEach(async () => {
	await active?.close();
	active = undefined;
	await installation?.close();
	await rm(directory, { recursive: true, force: true });
});

async function start() {
	const store = providerStore(installation);
	const fetch: CheckFetch = async (url, init) => {
		requests.push({ url, method: init.method ?? "GET" });
		if (init.method === "POST") {
			expect(url).toBe(submitUrl);
			sent.push(JSON.parse(String(init.body)));
			return submit();
		}
		expect(url).toBe(`${submitUrl}/${toapisSetTask}`);
		return status();
	};
	const jobs = createJobTracking(installation, store, {
		fetch,
		now: () => time,
		random: () => 0,
		scheduleRead: () => () => {},
		onDelivery: (id, result) => saves.deliver(id, result),
	});
	const transport: Transport = {
		resolve: async () => {
			throw new Error("The offline fixture uses a public IP literal.");
		},
		request: async (target, init) => {
			const position = sequentialPaths.indexOf(target.pathname);
			expect(position).toBeGreaterThanOrEqual(0);
			expect(new Headers(init.headers).get("authorization")).toBeNull();
			expect(init.credentials).toBe("omit");
			transfers.push(position);
			return deliver(position);
		},
	};
	const saves = createAutoSave(installation, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => time,
		transport,
	});
	const gallery = createGallery(installation);
	const queue = await createSubmissionQueue(
		installation,
		store.credential,
		jobs,
		async () => ({}),
		() => time,
	);
	await gallery.recover();
	await saveIntentStore(installation).recoverCrashed(time);
	await jobs.resume();
	saves.start();
	return {
		queue,
		gallery,
		jobs,
		saves,
		async close() {
			await jobs.close();
			await saves.close();
		},
	};
}

async function restart() {
	await active?.close();
	active = undefined;
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	active = await start();
}
function studio() {
	if (!active) throw new Error("Expected the fixture studio to run.");
	return active;
}
async function review(n = 3, references: readonly string[] = []) {
	const live = parseDerivedRequest(request(row, n, references));
	if (!live) throw new Error(`${row.label} should review ${n} images.`);
	const result = await studio().queue.review(owner, live);
	if (!("token" in result)) throw new Error(`Expected a reviewed ${row.label} request.`);
	return result;
}
async function claim(
	token: string,
	n = 3,
	references: readonly string[] = [],
	acceptUnknown = true,
) {
	const live = parseDerivedRequest(
		{ ...request(row, n, references, acceptUnknown), token },
		"submit",
	);
	if (!live) return { error: "invalid" };
	return studio().queue.submit(owner, live);
}
async function queue(n = 3, references: readonly string[] = []) {
	const reviewed = await review(n, references);
	const result = await claim(reviewed.token, n, references);
	if (!("jobId" in result)) throw new Error(`Unexpected claim response ${JSON.stringify(result)}.`);
	return { id: result.jobId as string, token: reviewed.token, quote: reviewed.quote };
}
const dbJob = (id: string) => imageJobStore(installation).get(id);
const setFiles = async () =>
	(await readdir(directory)).filter((name) => name.startsWith("gallery-set-"));
const reads = () => requests.filter(({ method }) => method !== "POST");
async function refresh(id: string) {
	time += 20_000;
	await studio().jobs.refresh(id);
	await Bun.sleep(0);
	await studio().saves.idle();
}
async function settle() {
	for (const delay of [30_000, 120_000]) {
		time += delay;
		studio().saves.start();
		await studio().saves.idle();
	}
}
function sentOnce(n = 3, references: readonly string[] = []) {
	expect(sent).toEqual([row.body(n, references)]);
	expect(requests.filter(({ method }) => method === "POST")).toHaveLength(1);
}
async function opensInOrder(id: string, positions: readonly number[]) {
	for (const position of positions) {
		const opened = await studio().gallery.openImage(id, new AbortController().signal, position);
		try {
			expect<unknown>([position, opened?.bytes, opened?.mime]).toEqual([
				position,
				images[position - 1].bytes,
				"image/png",
			]);
		} finally {
			opened?.release();
		}
	}
}

describe.each(sequentialSetRows.map((each) => [each.label, each] as const))(
	"%s",
	(_label, each) => {
		beforeEach(() => {
			row = each;
		});

		test("Review builds the exact body at both ends of N, starts on 2 and refuses any other count", () => {
			for (const n of [2, 15])
				expect<unknown>(parseDerivedRequest(request(each, n))?.request?.body).toEqual(each.body(n));
			// A draft without Images reviews the documented minimum, two (owner decision, 2026-12-09).
			expect<unknown>(parseDerivedRequest(request(each, omitted))?.request?.body).toEqual(
				each.body(2),
			);
			for (const n of [0, 1, 16, 2.5, "3", -1, null])
				expect([n, parseDerivedRequest(request(each, n))]).toEqual([n, null]);
		});

		test("Review with Images left out binds the two-image set the request sends", async () => {
			const live = parseDerivedRequest(request(each, omitted));
			if (!live) throw new Error(`${each.label} should review its default count.`);
			expect<unknown>(live.request?.body).toEqual(each.body(2));
			const reviewed = await studio().queue.review(owner, live);
			if (!("token" in reviewed)) throw new Error("Expected a Review.");
			expect(reviewed.wording.images?.[0]).toBe(
				"A series of 2 images, in delivery order. Gallery saves them as one set by position.",
			);
			expect(reviewed.wording.images?.[3]).toStartWith("ToAPIs may deliver fewer than 2 images.");
		});

		test("references run 0–13 with references + N ≤ 15", () => {
			for (const [refs, n] of [
				[1, 2],
				[13, 2],
				[5, 10],
				[1, 14],
			] as const)
				expect<unknown>([
					refs,
					n,
					parseDerivedRequest(request(each, n, sources(refs)))?.request?.body,
				]).toEqual([refs, n, each.body(n, sources(refs))]);
			for (const [refs, n] of [
				[13, 3],
				[14, 1],
				[14, 2],
				[1, 15],
				[6, 10],
			] as const)
				expect([refs, n, parseDerivedRequest(request(each, n, sources(refs)))]).toEqual([
					refs,
					n,
					null,
				]);
		});
	},
);

describe("doubao-seedream-4-0, the D2 representative", () => {
	beforeEach(() => {
		row = sequentialSetRows[0];
	});

	test("D2 acceptance: three images quote unknown, need consent, save in delivery order and replay with one POST", async () => {
		const unused = await review();
		// G10c quotes Seedream per request for one image; a sequential set is never quoted from it.
		expect(unused.quote).toEqual({ status: "unknown", reason: "count-unpriced", maxAttempts: 1 });
		expect(unused.requiresConsent).toBe(true);
		expect(unused.wording.images).toEqual([
			"A series of 3 images, in delivery order. Gallery saves them as one set by position.",
			"Listed reference size of each image: 4096 × 4096.",
			"Each image saves on its own within the Gallery limit. Each Save attempt downloads at most 240 MiB for the set: 3 × 80 MiB. Save may retry a failed download.",
			"ToAPIs may deliver fewer than 3 images. A refund for an image it does not deliver is not documented.",
		]);
		// Without consent the claim is refused before any provider contact, and another count is
		// another request.
		expect(await claim(unused.token, 3, [], false)).toEqual({ error: "invalid" });
		expect(await claim(unused.token, 2)).toEqual({ error: "invalid" });
		expect(sent).toEqual([]);
		const { id, token } = await queue();
		expect(JSON.parse((await dbJob(id))?.contract ?? "null")).toMatchObject({
			operationKey: row.key,
			adapter: "toapis-image-v1",
			statusRoute: "GET /v1/images/generations/{task_id}",
			save: setSave(row, 3),
		});
		await refresh(id);
		expect(transfers).toEqual([0, 1, 2]);
		expect(await studio().gallery.get(id)).toMatchObject({
			available: true,
			set: { requested: 3, delivered: 3, saved: 3 },
			members: [1, 2, 3].map((position) => ({ position, state: "saved" })),
		});
		await restart();
		// Replay returns the recorded job and sends nothing.
		expect(await claim(token)).toEqual({ jobId: id });
		await opensInOrder(id, [1, 2, 3]);
		expect(await studio().jobs.list()).toMatchObject([{ id, library: "saved" }]);
		sentOnce();
		expect(reads()).toHaveLength(1);
	});

	test("fifteen images, the most a set offers, store a set contract of that size and save them all", async () => {
		status = () => statusOf(sequentialResult(15));
		const { id } = await queue(15);
		expect(JSON.parse((await dbJob(id))?.contract ?? "null").save).toEqual(setSave(row, 15));
		await refresh(id);
		expect(transfers).toEqual(Array.from({ length: 15 }, (_, index) => index));
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: 15, delivered: 15, saved: 15 },
		});
		sentOnce(15);
	});

	test("replay of a claimed set survives the removal of its Images admission", async () => {
		const { id, token } = await queue();
		const admissions = imageCounts as ImageCount[];
		const at = admissions.findIndex(
			({ key }) => key.model === row.key.model && key.operation === row.key.operation,
		);
		const [removed] = admissions.splice(at, 1);
		try {
			// Replay reads the signed claim, never the current admission, and sends nothing.
			expect(await claim(token)).toEqual({ jobId: id });
		} finally {
			admissions.splice(at, 0, removed);
		}
		sentOnce();
	});

	test.each([
		["confirmed rejection", toapisSetRejected, { state: "rejected", rejection: "validation" }],
		["uncertain submission", toapisSetUncertain, { state: "unknown", task_id: null }],
		["throttling", toapisSetThrottled, { throttle: 1, task_id: null }],
	] as const)(
		"D2 %s never sends a second POST on replay and restart",
		async (_outcome, reply, expected) => {
			submit = reply;
			const { id, token } = await queue();
			expect(await dbJob(id)).toMatchObject(expected);
			await restart();
			expect(await claim(token)).toEqual({ jobId: id });
			await refresh(id);
			expect(reads()).toEqual([]);
			sentOnce();
		},
	);

	test.each([
		["provider failure", () => statusOf(null, { status: "failed" }), { state: "failed" }],
		[
			"status unavailable",
			toapisSetUnavailable,
			{ state: "waiting", pause_reason: "missing-task" },
		],
		[
			"more images than requested",
			() => statusOf(sequentialResult(4)),
			{ state: "completed", save_hold: "unsupported" },
		],
		[
			"a non-image result",
			() => statusOf({ ...sequentialResult(3), type: "video" }),
			{ state: "completed", save_hold: "unsupported" },
		],
		[
			"no images at all",
			() => statusOf(sequentialResult(0)),
			{ state: "completed", save_hold: "unsupported" },
		],
	] as const)(
		"%s preserves the one-POST boundary and publishes nothing",
		async (_outcome, reply, expected) => {
			status = reply;
			const { id } = await queue();
			await refresh(id);
			expect(await dbJob(id)).toMatchObject(expected);
			expect(transfers).toEqual([]);
			expect(await setFiles()).toEqual([]);
			sentOnce();
		},
	);

	test("short delivery: `max_images` is a maximum, so 2 of 3 publish with position 3 undelivered", async () => {
		status = () => statusOf(sequentialResult(2));
		const { id } = await queue();
		await refresh(id);
		expect(await studio().gallery.get(id)).toMatchObject({
			available: true,
			set: { requested: 3, delivered: 2, saved: 2 },
			members: [
				{ position: 1, state: "saved" },
				{ position: 2, state: "saved" },
				{ position: 3, state: "undelivered", reason: "undelivered" },
			],
		});
		expect(transfers).toEqual([0, 1]);
		expect(await setFiles()).toHaveLength(2);
		await restart();
		expect(await studio().jobs.list()).toMatchObject([
			{ id, library: "saved", set: { requested: 3, delivered: 2, saved: 2 } },
		]);
		sentOnce();
	});

	test("D2 expiry mid-set: `expires_at` passing while a member downloads saves it and fetches nothing more", async () => {
		const expiresAt = Math.floor((epoch + 30_000) / 1000);
		status = () => statusOf(sequentialResult(3), { expires_at: expiresAt });
		deliver = (position) => {
			// The first member's transfer ends after the links expire.
			if (position === 0) time = expiresAt * 1000 + 1;
			return toapisSetDelivery(images[position].bytes, images[position].mime);
		};
		const { id } = await queue();
		await refresh(id);
		const before = requests.length;
		await settle();
		expect(requests).toHaveLength(before);
		expect(transfers).toEqual([0]);
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: 3, delivered: 3, saved: 1 },
			members: [
				{ position: 1, state: "saved" },
				{ position: 2, state: "unavailable", reason: "expired" },
				{ position: 3, state: "unavailable", reason: "expired" },
			],
		});
		await opensInOrder(id, [1]);
		// Download again cannot recover the expired positions.
		expect(await studio().jobs.list()).toMatchObject([{ id, missingRetryable: false }]);
		sentOnce();
	});

	test("D2 expiry before any member: the save expires with no transfer and no tile", async () => {
		status = () => statusOf(sequentialResult(3), { expires_at: Math.floor(epoch / 1000) + 10 });
		const { id } = await queue();
		await refresh(id);
		await settle();
		expect(transfers).toEqual([]);
		expect(await studio().gallery.get(id)).toBeNull();
		expect(await setFiles()).toEqual([]);
		expect(await studio().jobs.list()).toMatchObject([{ id, library: "expired" }]);
		sentOnce();
	});

	test("a failed download at the last position retries only it, publishes the rest, and Retry missing positions fetches just that position", async () => {
		let failing = true;
		deliver = (position) =>
			position === 2 && failing
				? new Response(null, { status: 503 })
				: toapisSetDelivery(images[position].bytes, images[position].mime);
		const { id } = await queue();
		await refresh(id);
		expect(await studio().gallery.get(id)).toBeNull();
		await settle();
		expect(transfers.toSorted()).toEqual([0, 1, 2, 2, 2]);
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: 3, delivered: 3, saved: 2 },
			members: [
				{ position: 1, state: "saved" },
				{ position: 2, state: "saved" },
				{ position: 3, state: "unavailable", reason: "transfer" },
			],
		});
		expect(await studio().jobs.list()).toMatchObject([{ id, missingRetryable: true }]);

		failing = false;
		transfers = [];
		time += 20_000;
		expect(await studio().saves.retryMissing(id)).toBe(true);
		await studio().saves.idle();
		expect(transfers).toEqual([2]);
		expect(reads()).toHaveLength(2);
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: 3, delivered: 3, saved: 3 },
		});
		await opensInOrder(id, [1, 2, 3]);
		sentOnce();
	});

	test("D2 failed download: every member failing ends in Download failed with no tile and no POST", async () => {
		deliver = () => new Response(null, { status: 404 });
		const { id } = await queue();
		await refresh(id);
		await settle();
		expect(transfers).toEqual([0, 1, 2, 0, 1, 2, 0, 1, 2]);
		expect(await studio().gallery.get(id)).toBeNull();
		expect(await studio().jobs.list()).toMatchObject([
			{
				id,
				library: "failed",
				retryable: true,
				set: {
					requested: 3,
					saved: 0,
					members: [1, 2, 3].map((position) => ({
						position,
						state: "unavailable",
						reason: "transfer",
					})),
				},
			},
		]);
		expect(await setFiles()).toEqual([]);
		expect(reads()).toHaveLength(1);
		sentOnce();
	});
});

test("Seedream 5.0 Lite keeps expired and undelivered positions distinct across restart and replay", async () => {
	row = seedreamLiteSet;
	const expiresAt = Math.floor((epoch + 30_000) / 1000);
	status = () => statusOf(sequentialResult(2), { expires_at: expiresAt });
	deliver = (position) => {
		time = expiresAt * 1000 + 1;
		return toapisSetDelivery(images[position].bytes, images[position].mime);
	};
	const { id, token, quote } = await queue();
	expect(quote).toMatchObject({ status: "unknown", reason: "count-unpriced" });
	await refresh(id);
	await restart();
	expect(await claim(token)).toEqual({ jobId: id });
	expect(await studio().gallery.get(id)).toMatchObject({
		set: { requested: 3, delivered: 2, saved: 1 },
		members: [
			{ position: 1, state: "saved" },
			{ position: 2, state: "unavailable", reason: "expired" },
			{ position: 3, state: "undelivered", reason: "undelivered" },
		],
	});
	expect(transfers).toEqual([0]);
	sentOnce();
});

describe("doubao-seedream-5-0 with references", () => {
	beforeEach(() => {
		row = sequentialSetRows[2];
	});

	test("thirteen public references and two images send both counts and save the set", async () => {
		const references = sources(13);
		status = () => statusOf(sequentialResult(2));
		const reviewed = await review(2, references);
		expect(reviewed.quote).toMatchObject({ status: "unknown", reason: "count-unpriced" });
		const result = await claim(reviewed.token, 2, references);
		if (!("jobId" in result)) throw new Error("Expected a job.");
		const id = result.jobId as string;
		await refresh(id);
		expect(await studio().gallery.get(id)).toMatchObject({
			set: { requested: 2, delivered: 2, saved: 2 },
		});
		sentOnce(2, references);
		// Replay across restart sends nothing more.
		await restart();
		expect(await claim(reviewed.token, 2, references)).toEqual({ jobId: id });
		sentOnce(2, references);
	});
});
