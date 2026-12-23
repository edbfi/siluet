// G8: H3 Max's public-URL frames are verified on the derived path (catalog engine spec, "Families
// and admission", Check 13). The seven D2 fixtures run for first frame and first and last frame,
// through the shipped tracking, automatic Save and Gallery, and every refusal sends nothing. Every
// provider response is an offline fixture; no live call is made.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import bundledPoyo from "../../../../../pricing/v1/poyo.json";
import bundledPoyoBasis from "../../../../../pricing/v1/poyo-basis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import {
	h264Aac,
	payload,
	retimeClip,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { d4Disclosure } from "../../../shared/media-catalog/filtering";
import type { FrameRole } from "../../../shared/media-catalog/frame-roles";
import type { VideoQueueOperation } from "../../../shared/media-catalog/queue-row";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { saveIntentStore } from "../../db/save-intent";
import type { CheckFetch } from "../../providers/connection-check";
import currentManualPins from "../../providers/poyo/review-manuals.json";
import { videoQueueRowFor } from "../../providers/poyo/video-queue";
import { createAutoSave } from "../gallery/auto-save";
import type { Transport } from "../gallery/download";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import { contractFrames } from "./contract";
import {
	createDerivedVideoQueue,
	type DerivedVideoOptions,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import { derivedVideoWording } from "./derived-video/review";

const start = 1_800_000_000_000;
const taskId = "h3-frames-task-1";
const resultUrl = "https://cdn.example.net/h3-result.mp4?sig=signed-result-sentinel";
const prompt = "The paper boat drifts from the first frame toward the last";
const startUrl = "https://images.example.org/boat-start.png?X-Amz-Signature=frame-secret-start";
const endUrl = "https://images.example.org/boat-end.png?X-Amz-Signature=frame-secret-end";
let model: string;
const keyOf = (operation: VideoQueueOperation) =>
	({ provider: "poyo", model, route: "POST /api/generate/submit", operation }) as const;
let operation: VideoQueueOperation = "first-and-last-frame-to-video";
const row = () => {
	const found = videoQueueRowFor(keyOf(operation));
	if (!found) throw new Error(`${model} ${operation} does not queue.`);
	return found;
};
const framesFor = (op: VideoQueueOperation) =>
	op === "first-frame-to-video" ? [startUrl] : [startUrl, endUrl];
const settings = { duration: 5, resolution: "768p" };
const veo = ["veo3.1-fast-official", "veo3.1-quality-official"] as const;
const isVeo = () => veo.some((id) => id === model);
const selected = () =>
	isVeo()
		? { duration: 4, resolution: "1080p", aspect_ratio: "16:9", sound: true }
		: model === "h3-max"
			? settings
			: { ...settings, resolution: "720p" };

let now: number;
let directory: string;
let installation: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: unknown[];
let postBytes: string[];
let reads: number;
let transfers: number;
let submit: () => Response;
let status: () => Response;
let media: () => Response;

const finished = () =>
	Response.json({
		code: 200,
		data: {
			task_id: taskId,
			status: "finished",
			files: [{ file_type: "video", file_url: resultUrl }],
		},
	});
const fetch: CheckFetch = async (url, init) => {
	if (url.endsWith("/api/user/balance"))
		return Response.json({ code: 200, data: { credits_amount: 10 } });
	if (init.method === "POST") {
		postBytes.push(String(init.body));
		posts.push(JSON.parse(String(init.body)));
		return submit();
	}
	reads++;
	return status();
};
// The media host answers only for the result: a frame link is never opened.
const opened: string[] = [];
const transport: Transport = {
	resolve: async (host) => {
		opened.push(host);
		return "93.184.216.34";
	},
	request: async () => {
		transfers++;
		return media();
	},
};
const clip = () => new Response(h264Aac(), { headers: { "content-type": "video/mp4" } });

beforeEach(async () => {
	model = "h3-max";
	operation = "first-and-last-frame-to-video";
	now = start;
	posts = [];
	postBytes = [];
	reads = 0;
	transfers = 0;
	opened.length = 0;
	submit = () => Response.json({ code: 200, data: { task_id: taskId } });
	status = () => Response.json({ code: 200, data: { task_id: taskId, status: "running" } });
	media = clip;
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("poyo", "fixture-h3-key", now, false, 0);
});
afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

async function open(options: DerivedVideoOptions = {}) {
	const store = providerStore(installation);
	const jobs = createJobTracking(installation, store, {
		fetch,
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		onDelivery: (id, delivery) => autoSave.deliver(id, delivery),
	});
	const autoSave = createAutoSave(installation, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		transport,
	});
	const queue = await createDerivedVideoQueue(
		installation,
		createVideoAccess(installation, store),
		jobs.dispatchVideo,
		{ now: () => now, feeds: async () => ({}), ...options },
	);
	await saveIntentStore(installation).recoverCrashed(now);
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		autoSave,
		queue,
		async close() {
			jobs.close();
			await autoSave.close();
		},
	};
}
const settle = async () => {
	await Bun.sleep(5);
	await runtime?.autoSave.idle();
};
type Draft = {
	options?: Record<string, unknown>;
	frames?: unknown;
	operation?: string;
	prompt?: string;
};
const request = (token?: string, change: Draft = {}) => ({
	draft: {
		...createDerivedVideoDraft(row(), change.prompt ?? prompt, framesFor(operation)),
		options: change.options ?? selected(),
		...("frames" in change && { frames: change.frames }),
		...(change.operation && { operation: change.operation }),
	},
	operationKey: change.operation
		? { ...keyOf(operation), operation: change.operation }
		: keyOf(operation),
	count: 1,
	retryLimit: 0,
	acceptUnknown: token !== undefined,
	...(token !== undefined && { token }),
});
async function review(change: Draft = {}) {
	if (!runtime) throw new Error("No runtime.");
	const parsed = parseDerivedVideoRequest(request(undefined, change), "review");
	if (!parsed) return { error: "unparsed" as const };
	return runtime.queue.review("owner", parsed);
}
async function queueOnce(change: Draft = {}) {
	if (!runtime) throw new Error("No runtime.");
	const reviewed = await review(change);
	if (!("token" in reviewed)) throw new Error(`No Review: ${JSON.stringify(reviewed)}`);
	const click = parseDerivedVideoRequest(request(reviewed.token, change), "submit");
	if (!click) throw new Error("The click does not parse.");
	const claimed = await runtime.queue.submit("owner", click);
	if (!("jobId" in claimed)) throw new Error(`No claim: ${JSON.stringify(claimed)}`);
	return { id: claimed.jobId, click, reviewed };
}
const body = () => ({
	model,
	input: {
		prompt,
		...selected(),
		...(isVeo() && { generation_type: "frame" }),
		image_urls: framesFor(operation),
		enable_safety_checker: false,
	},
});
const summary = async (id: string) => (await runtime?.jobs.list())?.find((job) => job.id === id);

describe.each([
	...veo.map((id) => [id, "first-and-last-frame-to-video"] as const),
	["h3-max", "first-frame-to-video"],
	["h3-max", "first-and-last-frame-to-video"],
	["grok-imagine-video-1.5", "first-frame-to-video"],
] as const)(
	"%s %s passes seven D2 cases through Review, Queue, job tracking, and Gallery Save",
	(id, op) => {
		beforeEach(() => {
			model = id;
			operation = op;
		});

		test("acceptance: image_urls in role order, the D4 false, one POST, then Save", async () => {
			runtime = await open();
			const { id } = await queueOnce();
			expect(posts).toEqual([body()]);
			if (model === "grok-imagine-video-1.5") {
				expect(postBytes).toEqual([
					'{"model":"grok-imagine-video-1.5","input":{"prompt":"The paper boat drifts from the first frame toward the last","duration":5,"resolution":"720p","image_urls":["https://images.example.org/boat-start.png?X-Amz-Signature=frame-secret-start"],"enable_safety_checker":false}}',
				]);
			}
			if (!isVeo())
				expect(Object.keys((posts[0] as { input: object }).input)).not.toContain("aspect_ratio");
			status = finished;
			now += 10_000;
			await runtime.jobs.refresh(id);
			await settle();
			expect(await summary(id)).toMatchObject({ state: "completed", library: "saved" });
			expect(transfers).toBe(1);
			expect(opened).toEqual(["cdn.example.net"]);
		});

		test("confirmed rejection: 400 file_format_error is one POST and no resend", async () => {
			submit = () => Response.json({ code: 400, error: { type: "file_format_error" } });
			runtime = await open();
			const { id, click } = await queueOnce();
			// A frame body's unreadable image is a media rejection (G8c), with the link frame advice.
			expect(await summary(id)).toMatchObject({
				state: "rejected",
				retryable: false,
				message:
					"Poyo.ai could not read a frame image and created no task. Check that each frame link is public and points to a readable still image.",
			});
			expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
			expect(posts).toEqual([body()]);
		});

		test("uncertain submission: a lost acknowledgement is never resubmitted", async () => {
			submit = () => {
				throw new Error("connection reset after the request was written");
			};
			runtime = await open();
			const { id } = await queueOnce();
			expect(await summary(id)).toMatchObject({ state: "unknown" });
			now += 60_000;
			await runtime.jobs.refresh(id);
			expect(posts).toEqual([body()]);
			expect(reads).toBe(0);
		});

		test("throttling: the limiter closes the submit gate and nothing is sent again", async () => {
			submit = () =>
				Response.json(
					{ code: 429, error: { type: "rate_limit_error", message: "fixture limiter" } },
					{ status: 429, headers: { "retry-after": "30" } },
				);
			runtime = await open();
			const { id } = await queueOnce();
			expect(await summary(id)).toMatchObject({ state: "unknown", throttled: true });
			const gate = await installation.use((db) =>
				db.get<{ submit_after: number }>(
					sql`SELECT submit_after FROM provider_gate WHERE provider='poyo'`,
				),
			);
			expect(gate?.submit_after).toBeGreaterThanOrEqual(now + 30_000);
			expect(posts).toEqual([body()]);
		});

		test("failed download, then expiry: Retry download reads the task's status only", async () => {
			media = () => new Response(null, { status: 404 });
			runtime = await open();
			const { id } = await queueOnce();
			status = finished;
			now += 10_000;
			await runtime.jobs.refresh(id);
			await settle();
			for (const wait of [30_000, 120_000]) {
				now += wait;
				runtime.autoSave.start();
				await settle();
			}
			expect(await summary(id)).toMatchObject({ library: "failed", retryable: true });
			const before = reads;
			media = clip;
			expect(await runtime.autoSave.retry(id)).toBe(true);
			await settle();
			expect(await summary(id)).toMatchObject({ library: "saved" });
			expect(reads).toBeGreaterThanOrEqual(before);
			expect(posts).toEqual([body()]);
		});

		test("replay across restart: the same Review returns the original job", async () => {
			runtime = await open();
			const { id, click } = await queueOnce();
			await runtime.close();
			await installation.close();
			installation = await openRuntimeInstallation(directory);
			runtime = await open();
			expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
			expect(posts).toEqual([body()]);
		});

		test("Jobs names the frames by role, and no frame URL is stored or returned", async () => {
			runtime = await open();
			const { id, reviewed } = await queueOnce();
			const roles: FrameRole[] = op === "first-frame-to-video" ? ["start"] : ["start", "end"];
			const job = await installation.use((db) =>
				db.get<Record<string, unknown>>(sql`SELECT * FROM image_job WHERE id=${id}`),
			);
			expect(contractFrames(String(job?.contract))).toEqual(roles);
			expect((await summary(id))?.frames).toEqual(
				op === "first-frame-to-video" ? ["Starting frame"] : ["Starting frame", "Ending frame"],
			);
			const stored = JSON.stringify(job);
			const returned = JSON.stringify([reviewed, await runtime.jobs.list()]);
			for (const secret of ["frame-secret-start", "frame-secret-end", "boat-start", "boat-end"]) {
				expect(stored).not.toContain(secret);
				expect(returned).not.toContain(secret);
			}
			expect(reviewed.frames).toEqual(
				roles.map(
					(role) => `${role === "start" ? "Starting" : "Ending"} frame · images.example.org`,
				),
			);
			expect(reviewed.preview).toMatchObject({
				input: {
					image_urls: roles.map(
						(role) => `[${role === "start" ? "Starting" : "Ending"} frame URL hidden]`,
					),
				},
			});
		});
	},
);

describe("H3 Max frames send nothing on a refused request", () => {
	test("a missing, extra or changed frame, a ratio, frames on text, a link that is not public", async () => {
		runtime = await open();
		const refusals: Draft[] = [
			{ frames: [startUrl] },
			{ frames: [startUrl, endUrl, endUrl] },
			{ frames: [startUrl, "http://127.0.0.1/end.png"] },
			{ frames: ["https://user:secret@images.example.org/a.png", endUrl] },
			{ frames: ["   ", endUrl] },
			{ options: { ...settings, aspect_ratio: "16:9" } },
		];
		for (const change of refusals) {
			const result = await review(change);
			expect([change, "token" in result]).toEqual([change, false]);
		}
		// Frames on text-to-video do not even parse.
		const text = {
			...request(undefined),
			operationKey: { ...keyOf(operation), operation: "text-to-video" },
			draft: { ...request(undefined).draft, operation: "text-to-video" },
		};
		expect(parseDerivedVideoRequest(text, "review")).toBeNull();
		expect(posts).toEqual([]);
	});

	test("identical start and end URLs are allowed; Poyo.ai documents no distinctness rule", async () => {
		runtime = await open();
		const result = await review({ frames: [startUrl, startUrl] });
		expect("token" in result).toBe(true);
		expect(posts).toEqual([]);
	});

	test("a changed or swapped URL, or missing consent, is refused at Queue with zero POSTs", async () => {
		runtime = await open();
		const reviewed = await review();
		if (!("token" in reviewed)) throw new Error("No Review.");
		// A frame URL changed since Review invalidates it: Queue answers `invalid` and sends nothing.
		for (const frames of [
			[startUrl, "https://images.example.org/other.png"],
			[endUrl, startUrl],
		]) {
			const click = parseDerivedVideoRequest(request(reviewed.token, { frames }), "submit");
			expect(await runtime.queue.submit("owner", click as never)).toEqual({ error: "invalid" });
		}
		const unconsented = { ...request(reviewed.token), acceptUnknown: false };
		expect(
			await runtime.queue.submit("owner", parseDerivedVideoRequest(unconsented, "submit") as never),
		).not.toHaveProperty("jobId");
		expect(posts).toEqual([]);
	});

	test("a stale consent: a changed key revision makes the Review stale with zero POSTs", async () => {
		runtime = await open();
		const reviewed = await review();
		if (!("token" in reviewed)) throw new Error("No Review.");
		await providerStore(installation).save("poyo", "fixture-h3-key-2", now + 1, false, 1);
		const click = parseDerivedVideoRequest(request(reviewed.token), "submit");
		expect(await runtime.queue.submit("owner", click as never)).not.toHaveProperty("jobId");
		expect(posts).toEqual([]);
	});
});

describe("Flux 3's frame IDs send exactly their image count", () => {
	const options = { aspect_ratio: "21:9", duration: 5, resolution: "720p", sound: true };
	const fluxRequest = (
		model: string,
		op: VideoQueueOperation,
		frames: string[],
		token?: string,
	) => {
		const key = { ...keyOf(op), model };
		const row = videoQueueRowFor(key);
		if (!row) throw new Error(`${model} ${op} does not queue.`);
		return {
			// The draft carries the frames as given, not fitted to the row's slots.
			draft: { ...createDerivedVideoDraft(row, prompt, frames), options, frames },
			operationKey: key,
			count: 1,
			retryLimit: 0,
			acceptUnknown: token !== undefined,
			...(token !== undefined && { token }),
		};
	};
	const third = "https://images.example.org/boat-middle.png";
	for (const [model, op, count] of [
		["flux-3/image-to-video", "first-frame-to-video", 1],
		["flux-3/first-last-frame-to-video", "first-and-last-frame-to-video", 2],
	] as const)
		test(`${model} sends ${count} image_urls and refuses any other count with zero POSTs`, async () => {
			runtime = await open();
			const queue = runtime.queue;
			for (const frames of [[], [startUrl], [startUrl, endUrl], [startUrl, endUrl, third]]) {
				if (frames.length === count) continue;
				const parsed = parseDerivedVideoRequest(fluxRequest(model, op, frames), "review");
				const result = parsed ? await queue.review("owner", parsed) : null;
				expect([model, frames.length, !!result && "token" in result]).toEqual([
					model,
					frames.length,
					false,
				]);
			}
			expect(posts).toEqual([]);
			const sent = [startUrl, endUrl].slice(0, count);
			const parsed = parseDerivedVideoRequest(fluxRequest(model, op, sent), "review");
			if (!parsed) throw new Error("unparsed");
			const reviewed = await queue.review("owner", parsed);
			if (!("token" in reviewed)) throw new Error(JSON.stringify(reviewed));
			const click = parseDerivedVideoRequest(
				fluxRequest(model, op, sent, reviewed.token),
				"submit",
			);
			expect(reviewed.requiresAcknowledgement).toBe(false);
			expect(await queue.submit("owner", click as never)).toHaveProperty("jobId");
			expect(posts).toHaveLength(1);
			expect((posts[0] as { model: string; input: { image_urls: string[] } }).model).toBe(model);
			expect((posts[0] as { input: { image_urls: string[] } }).input.image_urls).toEqual(sent);
		});
});

describe("the framing statement", () => {
	test("Review binds it at the chosen tier: 768p's 2:5 to 5:2 and 480p's 1:4 to 4:1", async () => {
		runtime = await open();
		const wording = (resolution: string) =>
			derivedVideoWording(row(), { ...settings, resolution }).framing;
		expect(wording("768p")).toBe(
			"Poyo.ai says framing follows the starting frame. At 768p, Siluet recommends a starting frame between 2:5 and 5:2. Siluet sends linked frames without opening them. Gallery saves clips up to 1,920 px per edge and 2,073,600 px. A clip outside Gallery's limits is still charged and stays with Poyo.ai.",
		);
		expect(wording("480p")).toContain(
			"At 480p, Siluet recommends a starting frame between 1:4 and 4:1",
		);
		const at480 = await review({ options: { ...settings, resolution: "480p" } });
		if (!("token" in at480)) throw new Error("No Review.");
		expect(at480.wording.framing).toBe(wording("480p"));
		expect(at480.wording.samePath).toStartWith(
			"h3-max is verified on Poyo.ai for starting and ending frames from public links and local JPEG or PNG files.",
		);
		// 1080p is held: Review never offers it.
		expect(row().cells?.offered.map((cell) => cell.resolution)).toEqual(["480p", "768p"]);
		expect("token" in (await review({ options: { ...settings, resolution: "1080p" } }))).toBe(
			false,
		);
		expect(posts).toEqual([]);
	});

	test("text rows ignore the request: no statement", () => {
		const text = videoQueueRowFor({ ...keyOf("text-to-video"), model: "wan3.0-text-to-video" });
		if (!text) throw new Error("wan3.0 text");
		expect(derivedVideoWording(text, { resolution: "720p" }).framing).toBeNull();
		expect(derivedVideoWording(text).framing).toBeNull();
	});
});

describe("T5: the input-following rows without a ratio", () => {
	test.each([
		["kling-3.0/standard", "first-and-last-frame-to-video"],
		["kling-o3/standard", "first-and-last-frame-to-video"],
		["kling-o3/standard", "first-frame-to-video"],
	] as const)(
		"%s %s binds frame URLs, tier risk and the manual until claim",
		async (idModel, mode) => {
			model = idModel;
			operation = mode;
			const manualPins: Record<string, string> = { [model]: currentManualPins[idModel] };
			runtime = await open({ manualPins });
			const options = { duration: 3, sound: false };
			const frames = [`${startUrl}#private`];
			if (mode === "first-and-last-frame-to-video") frames.push(endUrl);
			else
				expect(await review({ options, frames: [...frames, endUrl] })).not.toHaveProperty("token");
			const draft = { options, frames };
			for (const invalid of [
				{ ...options, resolution: "720p" },
				{ ...options, aspect_ratio: "1:1" },
				{ ...options, multi_shots: true },
			])
				expect(await review({ options: invalid })).not.toHaveProperty("token");
			const { id, reviewed, click } = await queueOnce(draft);
			expect(reviewed.requiresAcknowledgement).toBeFalse();
			expect(reviewed.wording.output).toContain("including its query and fragment");
			if (model === "kling-o3/standard") {
				expect(reviewed.wording.framing).toContain("Runway");
				if (mode === "first-frame-to-video")
					expect(reviewed.wording.framing).not.toContain("both frames");
				expect(reviewed.wording.framing).toContain("Poyo.ai may deliver");
			} else expect(reviewed.wording.framing).toContain("about 720p");
			expect(reviewed.wording.framing).toContain("without opening");
			expect(reviewed.wording.framing).toContain("still charged");
			expect(JSON.stringify(reviewed)).not.toContain("#private");
			const [stored] = await imageJobStore(installation).list();
			expect(stored.save_seconds).toBe(15);
			expect(stored.binding).toMatch(/^poyo2\./);
			expect(JSON.stringify(stored)).not.toContain("#private");
			delete manualPins[model];
			expect(await review(draft)).not.toHaveProperty("token");
			expect(await runtime.queue.submit("owner", click)).toEqual({ jobId: id });
			expect(posts).toEqual([
				{
					model,
					input: {
						prompt,
						duration: 3,
						sound: false,
						multi_shots: false,
						enable_safety_checker: false,
						image_urls: frames,
					},
				},
			]);
			expect(opened).toEqual([]);
		},
	);

	const rowFor = (model: string, op: VideoQueueOperation) => {
		const found = videoQueueRowFor({ ...keyOf(op), model });
		if (!found) throw new Error(`${model} ${op} does not queue.`);
		return found;
	};
	const draftFor = (
		model: string,
		op: VideoQueueOperation,
		options: Record<string, unknown>,
		prompt: string,
		frames = framesFor(op),
	) => ({
		draft: { ...createDerivedVideoDraft(rowFor(model, op), prompt, frames), options },
		operationKey: { ...keyOf(op), model },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	const reviewOf = async (request: ReturnType<typeof draftFor>) => {
		if (!runtime) throw new Error("No runtime.");
		const parsed = parseDerivedVideoRequest(request, "review");
		if (!parsed) throw new Error("unparsed");
		return runtime.queue.review("owner", parsed);
	};

	test("the D4 acknowledgement on the three closed-absent rows; Turbo is declared", async () => {
		runtime = await open();
		for (const [model, op, options] of [
			[
				"pixverse-v6-max",
				"first-frame-to-video",
				{ audio: false, duration: 5, resolution: "540p" },
			],
			["kling-4.0-flash", "first-frame-to-video", { duration: 5 }],
			[
				"seedance-2.5-flash",
				"first-and-last-frame-to-video",
				{ duration: 5, generate_audio: false, resolution: "720p" },
			],
		] as const) {
			const review = await reviewOf(draftFor(model, op, options, prompt));
			if (!("token" in review)) throw new Error(`${model}: ${JSON.stringify(review)}`);
			expect([model, review.requiresAcknowledgement]).toEqual([model, true]);
			// Without the acknowledgement, a click sends nothing.
			const click = parseDerivedVideoRequest(
				{ ...draftFor(model, op, options, prompt), token: review.token, acceptUnknown: true },
				"submit",
			);
			expect(await runtime.queue.submit("owner", click as never)).toEqual({ error: "invalid" });
		}
		const turbo = await reviewOf(
			draftFor("h3-max-turbo", "first-frame-to-video", { duration: 5, resolution: "768p" }, prompt),
		);
		expect("token" in turbo && turbo.requiresAcknowledgement).toBe(false);
		expect(posts).toEqual([]);
	});

	test("fixed values are sent: Seedance's auto and Kling's 720p; a fixed wire never takes an error", async () => {
		runtime = await open();
		const seedance = await reviewOf(
			draftFor(
				"seedance-2.5-flash",
				"first-frame-to-video",
				{ duration: 5, generate_audio: false, resolution: "480p" },
				prompt,
			),
		);
		if (!("token" in seedance)) throw new Error("No Review.");
		if (!("input" in seedance.preview)) throw new Error("Missing Poyo.ai request preview.");
		expect(seedance.preview.input).toMatchObject({ aspect_ratio: "auto", resolution: "480p" });
		const kling = await reviewOf(
			draftFor("kling-4.0-flash", "first-frame-to-video", { duration: 5 }, prompt),
		);
		if (!("token" in kling)) throw new Error("No Review.");
		if (!("input" in kling.preview)) throw new Error("Missing Poyo.ai request preview.");
		expect(kling.preview.input).toMatchObject({ resolution: "720p", duration: 5 });
		// The fixed wire is not the creator's to send.
		const sent = await reviewOf(
			draftFor(
				"kling-4.0-flash",
				"first-frame-to-video",
				{ duration: 5, resolution: "720p" },
				prompt,
			),
		);
		expect("token" in sent).toBe(false);
		expect(posts).toEqual([]);
	});

	test("Kling's blank prompt is left out of the body and the preview; a whitespace-only one is blank", async () => {
		runtime = await open();
		for (const blank of ["", "   "]) {
			const review = await reviewOf(
				draftFor("kling-4.0-flash", "first-frame-to-video", { duration: 5 }, blank),
			);
			if (!("token" in review)) throw new Error(`No Review: ${JSON.stringify(review)}`);
			if (!("input" in review.preview)) throw new Error("Missing Poyo.ai request preview.");
			expect(review.preview.input).not.toHaveProperty("prompt");
		}
		// Turbo's prompt stays required.
		const turbo = await reviewOf(
			draftFor("h3-max-turbo", "first-frame-to-video", { duration: 5, resolution: "768p" }, "  "),
		);
		expect("token" in turbo).toBe(false);
		expect(posts).toEqual([]);
	});

	test("Turbo's frames are redacted by slot metadata, though its image_urls has no uri format", async () => {
		runtime = await open();
		const review = await reviewOf(
			draftFor(
				"h3-max-turbo",
				"first-and-last-frame-to-video",
				{ duration: 5, resolution: "768p" },
				prompt,
			),
		);
		if (!("token" in review)) throw new Error("No Review.");
		const text = JSON.stringify(review);
		for (const secret of ["frame-secret-start", "frame-secret-end", "boat-start", "boat-end"])
			expect(text).not.toContain(secret);
		if (!("input" in review.preview)) throw new Error("Missing Poyo.ai request preview.");
		expect(review.preview.input.image_urls).toEqual([
			"[Starting frame URL hidden]",
			"[Ending frame URL hidden]",
		]);
		expect(review.wording.framing).toContain(
			"At 768p, Siluet recommends a starting frame between 2:5 and 5:2",
		);
	});
});

describe("T6: the input-following rows with a ratio", () => {
	const ltx = (aspect_ratio: string) => ({
		draft: {
			...createDerivedVideoDraft(
				videoQueueRowFor({ ...keyOf("first-frame-to-video"), model: "ltx-2.5-fast" }) as never,
				prompt,
				[startUrl],
			),
			options: {
				aspect_ratio,
				camera_motion: "static",
				duration: 6,
				fps: 25,
				generate_audio: false,
				resolution: "720p",
			},
		},
		operationKey: { ...keyOf("first-frame-to-video"), model: "ltx-2.5-fast" },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	});
	test("an explicit ratio takes the ratio-row sentence, quoted auto the following one, and switching stales the Review", async () => {
		runtime = await open();
		const reviewOf = async (ratio: string) => {
			const parsed = parseDerivedVideoRequest(ltx(ratio), "review");
			if (!parsed || !runtime) throw new Error("unparsed");
			const review = await runtime.queue.review("owner", parsed);
			if (!("token" in review)) throw new Error(JSON.stringify(review));
			return review;
		};
		const explicit = await reviewOf("16:9");
		expect(explicit.wording.framing).toStartWith(
			"Poyo.ai does not say whether the ratio or the starting frame sets this clip's shape. At 720p, Siluet recommends a starting frame between 3:8 and 8:3.",
		);
		expect(explicit.requiresAcknowledgement).toBe(true);
		const auto = await reviewOf("auto");
		expect(auto.wording.framing).toStartWith("Poyo.ai says framing follows the starting frame.");
		// The auto Review's token does not claim the 16:9 request: nothing is sent.
		const click = parseDerivedVideoRequest(
			{ ...ltx("16:9"), token: auto.token, acceptUnknown: true, acknowledgeD4: true },
			"submit",
		);
		expect(await runtime.queue.submit("owner", click as never)).not.toHaveProperty("jobId");
		expect(posts).toEqual([]);
	});
});

describe("Seedance 2 frame Auto", () => {
	const gallery =
		"Gallery saves clips up to 1,920 px per edge and 2,073,600 pixels in total. A clip outside those limits, including one from a very wide or tall link, is still charged but not saved. It stays with Poyo.ai.";
	const settings = { duration: 4, generate_audio: false };
	test.each([
		["seedance-2", "first-frame-to-video"],
		["seedance-2", "first-and-last-frame-to-video"],
		["seedance-2-fast", "first-frame-to-video"],
		["seedance-2-fast", "first-and-last-frame-to-video"],
		["seedance-2-mini", "first-frame-to-video"],
		["seedance-2-mini", "first-and-last-frame-to-video"],
	] as const)("%s %s reviews both descriptions and sends links once", async (id, mode) => {
		model = id;
		operation = mode;
		runtime = await open();
		const frames = mode === "first-frame-to-video" ? [startUrl] : [startUrl, endUrl];
		for (const [resolution, shape] of [
			["480p", "between 1:4 and 4:1"],
			["720p", "between 3:8 and 8:3"],
		]) {
			const options = { aspect_ratio: "auto", ...settings, resolution };
			const reviewed = await review({ options, frames });
			if (!("token" in reviewed)) throw new Error(JSON.stringify(reviewed));
			const pair = mode === "first-and-last-frame-to-video";
			expect(reviewed.wording.framing).toBe(
				pair
					? `Poyo.ai does not explain Auto. BytePlus and Runway also offer this model. BytePlus says the model picks one of six aspect ratios from the starting frame and crops the ending frame to fit. Runway says the video keeps the frame’s shape, without saying which frame. At ${resolution}, Siluet accepts local frames ${shape}. BytePlus accepts only frames from 2:5 to 5:2. Runway adds black bars to wider or taller frames. Starting frame is a link Siluet does not open. Ending frame is a link Siluet does not open. ${gallery}`
					: `Poyo.ai does not explain Auto. BytePlus and Runway also offer this model. BytePlus says the model picks one of six aspect ratios from the starting frame. Runway says the video keeps the frame’s shape. At ${resolution}, Siluet accepts local frames ${shape}. BytePlus accepts only frames from 2:5 to 5:2. Runway adds black bars to wider or taller frames. Starting frame is a link Siluet does not open. ${gallery}`,
			);
			const fixed = await review({ options: { ...options, aspect_ratio: "16:9" }, frames });
			if (!("token" in fixed)) throw new Error(JSON.stringify(fixed));
			expect(fixed.wording.framing).not.toContain("Auto");
			const swapped = parseDerivedVideoRequest(
				{
					...request(fixed.token, { options, frames }),
					acceptUnknown: true,
				},
				"submit",
			);
			if (!swapped) throw new Error("unparsed");
			expect(await runtime.queue.submit("owner", swapped)).not.toHaveProperty("jobId");
			const sent = posts.length;
			const click = parseDerivedVideoRequest(
				{ ...request(reviewed.token, { options, frames }), acceptUnknown: true },
				"submit",
			);
			if (!click) throw new Error("unparsed");
			const claim = await runtime.queue.submit("owner", click);
			expect(claim).toHaveProperty("jobId");
			expect(await runtime.queue.submit("owner", click)).toEqual(claim);
			expect(postBytes.slice(sent)).toEqual([
				JSON.stringify({
					model,
					input: { prompt, ...options, image_urls: frames, enable_safety_checker: false },
				}),
			]);
			now += 60_000;
		}
	});

	test("the Standard pair prices both Auto tiers and replays its earlier fixed claim", async () => {
		model = "seedance-2";
		operation = "first-and-last-frame-to-video";
		const poyo = decodePoyoPricingFeed(bundledPoyo);
		if (!poyo) throw new Error("Missing bundled pricing.");
		now = Date.parse(poyo.confirmedAt) + 1000;
		const feeds = async () => ({ poyo, poyoBasis: bundledPoyoBasis });
		const current = row();
		if (!current.cells) throw new Error("Missing paired cells.");
		const earlier = {
			...current,
			contract: "d47c53aef68a240c7a1139376d66ff56af6e1cf9ff2e14da816a3af00ff13d7f",
			cells: {
				...current.cells,
				offered: current.cells.offered.filter((cell) => cell.aspect_ratio !== "auto"),
			},
		};
		runtime = await open({ feeds, rows: { ...derivedVideoRows, row: () => earlier } });
		const options = { aspect_ratio: "1:1", ...settings, resolution: "1080p" };
		const draft = { options, frames: [startUrl, endUrl] };
		const unused = await review(draft);
		if (!("token" in unused)) throw new Error("Missing earlier Review");
		const oldClick = parseDerivedVideoRequest(request(unused.token, draft), "submit");
		if (!oldClick) throw new Error("Missing earlier click");
		const { id, click } = await queueOnce(draft);
		await runtime.close();
		now += 60_000;
		runtime = await open({ feeds });
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ jobId: id });
		expect(await runtime.queue.submit("owner", oldClick)).toMatchObject({ error: "stale" });
		for (const [resolution, perRequest] of [
			["480p", "80"],
			["720p", "160"],
		])
			expect(
				await review({ options: { ...settings, resolution, aspect_ratio: "auto" } }),
			).toMatchObject({
				quote: { status: "known", perRequest },
			});
		expect(postBytes).toEqual([
			JSON.stringify({
				model,
				input: { prompt, ...options, image_urls: [startUrl, endUrl], enable_safety_checker: false },
			}),
		]);
	});

	test.each(["1080p", "4k"])("the Standard pair refuses Auto at %s", async (resolution) => {
		model = "seedance-2";
		operation = "first-and-last-frame-to-video";
		runtime = await open();
		const options = { ...settings, resolution, aspect_ratio: "auto" };
		expect(await review({ options, frames: [startUrl, endUrl] })).not.toHaveProperty("token");
		expect(posts).toEqual([]);
	});
});

describe("T7: the explicit-ratio rows", () => {
	test("Flux 3.1 binds a single public start, the maker’s frame and D4", async () => {
		model = "flux-3.1/image-to-video";
		operation = "first-frame-to-video";
		const poyo = decodePoyoPricingFeed(bundledPoyo);
		if (!poyo) throw new Error("Missing bundled pricing.");
		now = Date.parse(poyo.confirmedAt) + 1000;
		runtime = await open({ feeds: async () => ({ poyo, poyoBasis: bundledPoyoBasis }) });
		const options = { resolution: "1080p", aspect_ratio: "4:3", duration: 20 };
		const draft = { options, frames: [` ${startUrl} `] };
		expect(await review({ options, frames: [startUrl, endUrl] })).not.toHaveProperty("token");
		expect(
			await review({ options: { resolution: "720p", aspect_ratio: "16:9", duration: 5 } }),
		).toMatchObject({
			quote: { status: "known", perRequest: "120" },
			wording: { framing: expect.stringContaining("hd dimensions for Poyo.ai’s 720p") },
		});
		for (const aspect_ratio of ["16:9", "auto"])
			expect(await review({ options: { ...options, aspect_ratio } })).not.toHaveProperty("token");
		const reviewed = await review(draft);
		if (!("token" in reviewed)) throw new Error(JSON.stringify(reviewed));
		expect(reviewed.requiresAcknowledgement).toBe(true);
		expect(reviewed.quote).toMatchObject({ status: "known", perRequest: "880" });
		expect(reviewed.wording.framing).toContain("Black Forest Labs");
		expect(reviewed.wording.framing).toContain("fhd dimensions for Poyo.ai’s 1080p");
		expect(reviewed.wording.framing).toContain("1632 × 1216");
		expect(reviewed.wording.framing).toContain("Poyo.ai may return a different size.");
		const click = parseDerivedVideoRequest(
			{ ...request(reviewed.token, draft), acceptUnknown: false },
			"submit",
		);
		if (!click) throw new Error("Expected a parsed Queue request.");
		expect(await runtime.queue.submit("owner", click)).toEqual({ error: "invalid" });
		expect(posts).toEqual([]);
		expect(await runtime.queue.submit("owner", { ...click, acknowledgeD4: true })).toHaveProperty(
			"jobId",
		);
		expect(posts).toEqual([{ model, input: { prompt, ...options, image_urls: [startUrl] } }]);
		expect(opened).toEqual([]);
		const [job] = await imageJobStore(installation).list();
		expect(job.save_seconds).toBe(20);
		expect(JSON.parse(job.contract ?? "{}")).not.toHaveProperty("frameAllowance");
	});

	test("Seedance 2 paired frames disclose uncertain framing and charge risk at 1080p", async () => {
		model = "seedance-2";
		operation = "first-and-last-frame-to-video";
		runtime = await open();
		const reviewed = await review({
			options: { resolution: "1080p", aspect_ratio: "16:9", duration: 4, generate_audio: false },
		});
		if (!("token" in reviewed)) throw new Error(JSON.stringify(reviewed));
		const { framing } = reviewed.wording;
		expect(framing).toContain("whether the ratio or the starting frame sets the clip’s shape");
		expect(framing).not.toContain("uses the selected ratio");
		expect(framing).not.toContain("pixels for this setting");
		expect(framing).toContain("Siluet sends linked frames without opening them.");
		expect(framing).toContain("A clip outside Gallery's limits is still charged");
	});

	test("both Gemini rows bind the selected ratio and unchecked links alongside D4", async () => {
		runtime = await open();
		for (const model of ["gemini-omni-1.1-flash", "gemini-omni-1.2-flash"]) {
			const key = { ...keyOf("first-and-last-frame-to-video"), model };
			const row = videoQueueRowFor(key);
			if (!row) throw new Error(`${model} does not queue its frames.`);
			const request = {
				draft: { ...createDerivedVideoDraft(row, prompt, [startUrl, endUrl]) },
				operationKey: key,
				count: 1,
				retryLimit: 0,
				acceptUnknown: false,
			};
			const parsed = parseDerivedVideoRequest(request, "review");
			if (!parsed) throw new Error("unparsed");
			const review = await runtime.queue.review("owner", parsed);
			if (!("token" in review)) throw new Error(JSON.stringify(review));
			expect(review.requiresAcknowledgement).toBe(true);
			expect(review.wording.selection).toContain("16:9");
			expect(review.wording.framing).toContain("Siluet sends linked frames without opening them.");
			if (!("input" in review.preview)) throw new Error("Missing Poyo.ai request preview.");
			expect(review.preview.input).toMatchObject({ aspect_ratio: "16:9" });
		}
		expect(posts).toEqual([]);
	});
});

test.each([
	["first-frame-to-video", "480p", 4, "112", [startUrl]],
	["first-and-last-frame-to-video", "720p", 30, "1890", [startUrl, endUrl]],
] as const)(
	"Seedance 2.5 %s binds the ordered links, auto framing, D4 and price",
	async (op, resolution, duration, credits, urls) => {
		model = "seedance-2.5";
		operation = op;
		const feed = decodePoyoPricingFeed(bundledPoyo);
		if (!feed) throw new Error("Missing bundled pricing.");
		now = Date.parse(feed.confirmedAt) + 60_000;
		runtime = await open({ feeds: async () => ({ poyo: feed, poyoBasis: bundledPoyoBasis }) });
		const { queue } = runtime;
		const options = { duration, generate_audio: false, resolution };
		const draft = { options, frames: urls.map((url) => ` ${url} `) };
		const reviewed = await review(draft);
		if (!("token" in reviewed)) throw new Error(JSON.stringify(reviewed));
		expect(reviewed.requiresAcknowledgement).toBe(true);
		expect(reviewed.quote).toMatchObject({ status: "known", perRequest: credits });
		expect(reviewed.wording.framing).toStartWith(
			"BytePlus says adaptive follows the starting frame’s aspect ratio. Siluet assumes Poyo.ai’s auto works the same way.",
		);
		expect(reviewed.wording.framing).toContain(
			resolution === "480p" ? "1:4 and 4:1" : "3:8 and 8:3",
		);
		expect(reviewed.wording.save).toContain("up to 30 seconds");
		const submit = (change: Draft, acknowledgeD4 = true) => {
			const click = parseDerivedVideoRequest(
				{
					...request(reviewed.token, change),
					...(acknowledgeD4 && { acknowledgeD4 }),
					acceptUnknown: false,
				},
				"submit",
			);
			if (!click) throw new Error("Expected a parsed Queue request.");
			return queue.submit("owner", click);
		};
		expect(await submit(draft, false)).toEqual({ error: "invalid" });
		for (const bad of [
			{ resolution: "1080p" },
			{ resolution: "4k" },
			{ aspect_ratio: "16:9" },
			{ duration: 31 },
		]) {
			const change = { options: { ...options, ...bad } };
			expect(await review(change)).not.toHaveProperty("token");
			expect(await submit(change)).not.toHaveProperty("jobId");
		}
		const changedFrames = urls.length === 1 ? [endUrl] : [endUrl, startUrl];
		expect(await submit({ options, frames: changedFrames })).toEqual({ error: "invalid" });
		expect(posts).toEqual([]);
		const claimed = await submit(draft);
		expect(claimed).toHaveProperty("jobId");
		expect(postBytes).toEqual([
			JSON.stringify({
				model,
				input: { prompt, ...options, image_urls: urls, aspect_ratio: "auto" },
			}),
		]);
		const [job] = await imageJobStore(installation).list();
		expect(job).toMatchObject({ model, operation, save_seconds: 30 });
		expect(contractFrames(job.contract)).toEqual(urls.length === 1 ? ["start"] : ["start", "end"]);
		expect(JSON.parse(job.contract ?? "{}")).not.toHaveProperty("frameAllowance");
	},
);

describe("C1 first-frame Review and Queue", () => {
	const feed = decodePoyoPricingFeed(bundledPoyo);
	if (!feed) throw new Error("The bundled Poyo.ai rates must decode.");
	const current = { poyo: feed, poyoBasis: bundledPoyoBasis };
	beforeEach(() => {
		operation = "first-frame-to-video";
		now = Date.parse(feed.confirmedAt) + 60_000;
	});

	test.each([
		[6, false, "35"],
		[10, true, "70"],
	] as const)(
		"Hailuo 2.3 signs one public start at %i seconds",
		async (duration, prompt_optimizer, price) => {
			model = "hailuo-2.3";
			const manualPins = { ...currentManualPins };
			runtime = await open({ feeds: async () => current, manualPins });
			const url = `${duration === 6 ? startUrl : startUrl.replace("https:", "http:")}#first`;
			const options = { resolution: "768p", prompt_optimizer, duration };
			const draft = { options, frames: [url] };
			const reviewed = await review(draft);
			if (!("token" in reviewed)) throw Error(JSON.stringify(reviewed));
			expect(reviewed.quote).toMatchObject({ status: "known", perRequest: price });
			expect(reviewed.wording.d4).toEqual([d4Disclosure("poyo")]);
			expect(reviewed.wording.framing).toMatch(/Leonardo.*2:5.*5:2.*1,920.*charg/i);
			expect(reviewed.wording.framing).toMatch(
				/no margin.*different dimensions.*MP4.*1080p.*without opening.*Save fails/,
			);
			expect(reviewed.wording.output).toContain("query and fragment");
			expect(reviewed.preview).toHaveProperty(
				"input.start_image_url",
				"[Starting frame URL hidden]",
			);
			expect(reviewed.wording.save).toContain("10 seconds");
			expect(JSON.stringify(reviewed)).not.toContain("frame-secret-start");
			const click = parseDerivedVideoRequest(
				{ ...request(reviewed.token, draft), acceptUnknown: false },
				"submit",
			);
			if (!click) throw Error("Missing Hailuo click");
			for (const pin of ["hailuo-2.3:first-frame-to-video", "hailuo-2.3"] as const) {
				manualPins[pin] = "stale";
				expect(await review(draft)).not.toHaveProperty("token");
				expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
				manualPins[pin] = currentManualPins[pin];
			}
			expect(posts).toBeEmpty();
			const claimed = await runtime.queue.submit("owner", click);
			expect(claimed).toHaveProperty("jobId");
			const [job] = await imageJobStore(installation).list();
			expect(job.save_seconds).toBe(10);
			expect(job.binding).toMatch(/^poyo2\./);
			expect(contractFrames(job.contract)).toEqual(["start"]);
			expect(JSON.stringify(job)).not.toContain("frame-secret-start");
			manualPins["hailuo-2.3:first-frame-to-video"] = "stale";
			expect(await runtime.queue.submit("owner", click)).toEqual(claimed);
			expect(postBytes).toEqual([
				JSON.stringify({
					model,
					input: {
						prompt,
						duration,
						prompt_optimizer,
						resolution: "768p",
						start_image_url: url,
						enable_safety_checker: false,
					},
				}),
			]);
			expect(opened).toBeEmpty();
		},
	);

	test("Hailuo refuses malformed starts, held choices and extra wires before a new claim", async () => {
		model = "hailuo-2.3";
		runtime = await open();
		const options = { duration: 6, resolution: "768p", prompt_optimizer: false };
		const reviewed = await review({ options });
		if (!("token" in reviewed)) throw Error(JSON.stringify(reviewed));
		expect(reviewed.requiresConsent).toBeTrue();
		const submit = async (change: Draft, acceptUnknown = true) => {
			const click = parseDerivedVideoRequest(
				{ ...request(reviewed.token, change), acceptUnknown },
				"submit",
			);
			if (click) expect(await runtime?.queue.submit("owner", click)).not.toHaveProperty("jobId");
		};
		await submit({ options }, false);
		await submit({ options, frames: [endUrl] });
		for (const change of [
			{ prompt: "\ud800" },
			{ prompt: "🌊".repeat(5001) },
			{ frames: [`${startUrl}\ud800`] },
			{ frames: [startUrl, endUrl] },
			{ frames: [[startUrl]] },
			...[
				{ duration: "6" },
				{ resolution: "1080p" },
				{ resolution: "1080p", duration: 10 },
				{ prompt_optimizer: 1 },
				{ aspect_ratio: "auto" },
				{ match: true },
				{ callback_url: endUrl },
				{ image_urls: [startUrl] },
				{ start_image_url: startUrl },
				{ end_image_url: endUrl },
			].map((extra) => ({ options: { ...options, ...extra } })),
		]) {
			const draft = { options, ...change };
			expect(await review(draft)).not.toHaveProperty("token");
			await submit(draft);
		}
		expect(posts).toBeEmpty();
	});

	test("Kling 2.1 signs one public starting frame and replays its scalar request after restart", async () => {
		model = "kling-2.1/standard";
		let priced = false;
		const manualPins: Record<string, string> = { [model]: currentManualPins["kling-2.1/standard"] };
		runtime = await open({ feeds: async () => (priced ? current : {}), manualPins });
		const draft = {
			options: { duration: 5, negative_prompt: `  haze ${startUrl}  ` },
			frames: [startUrl],
		};
		const missing = await review(draft);
		if (!("token" in missing)) throw Error("Missing unpriced Review");
		expect(missing.requiresConsent).toBeTrue();
		const refused = parseDerivedVideoRequest(
			{ ...request(missing.token, draft), acceptUnknown: false },
			"submit",
		);
		if (!refused) throw Error("Missing unpriced click");
		expect(await runtime.queue.submit("owner", refused)).toEqual({ error: "invalid" });
		priced = true;
		const reviewed = await review(draft);
		if (!("token" in reviewed)) throw Error(JSON.stringify(reviewed));
		expect(reviewed.quote).toMatchObject({ status: "known", perRequest: "30" });
		expect(reviewed.wording.framing).toContain("Kie.ai");
		expect(reviewed.wording.framing).toContain("without opening");
		expect(reviewed.wording.output).toContain("query and fragment");
		expect(JSON.stringify(reviewed)).not.toContain("frame-secret-start");
		const click = parseDerivedVideoRequest(
			{ ...request(reviewed.token, draft), acceptUnknown: false },
			"submit",
		);
		if (!click) throw Error("Missing scalar click");
		for (const bad of [
			{ frames: [startUrl, endUrl] },
			...["image_urls", "end_image_url"].map((wire) => ({
				options: { ...draft.options, [wire]: endUrl },
			})),
		]) {
			const changed = { ...draft, ...bad };
			expect(await review(changed)).not.toHaveProperty("token");
			expect(
				await runtime.queue.submit("owner", { ...click, draft: { ...click.draft, ...bad } }),
			).not.toHaveProperty("jobId");
		}
		const pin = manualPins[model];
		delete manualPins[model];
		expect(await runtime.queue.submit("owner", click)).not.toHaveProperty("jobId");
		expect(posts).toBeEmpty();
		manualPins[model] = pin;
		const claimed = await runtime.queue.submit("owner", click);
		expect(claimed).toHaveProperty("jobId");
		const [stored] = await imageJobStore(installation).list();
		expect(stored.save_seconds).toBe(10);
		expect(stored.binding).toMatch(/^poyo2\./);
		expect(contractFrames(stored.contract)).toEqual(["start"]);
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open();
		expect(await runtime.queue.submit("owner", click)).toEqual(claimed);
		expect(postBytes).toEqual([
			JSON.stringify({
				model,
				input: {
					prompt,
					duration: 5,
					negative_prompt: `haze ${startUrl}`,
					start_image_url: startUrl,
					enable_safety_checker: false,
				},
			}),
		]);
	});

	test("Turbo Standard signs the first-frame risk, estimate and 15-second Save limit", async () => {
		model = "kling-3.0-turbo/standard";
		const manualPins: Record<string, string> = {
			[model]: currentManualPins["kling-3.0-turbo/standard"],
		};
		runtime = await open({ feeds: async () => current, manualPins });
		const draft = { options: { duration: 3 }, frames: [startUrl] };
		const reviewed = await review(draft);
		if (!("token" in reviewed)) throw new Error("Missing Turbo Standard Review");
		expect(reviewed.quote).toMatchObject({ status: "known", perRequest: "51" });
		expect(reviewed.wording.framing).toContain("ToAPIs");
		expect(reviewed.wording.framing).toContain("2:5");
		expect(reviewed.wording.framing).toContain("without opening");
		expect(reviewed.requiresAcknowledgement).toBeFalse();
		const click = parseDerivedVideoRequest(
			{ ...request(reviewed.token, draft), acceptUnknown: false, acceptTerms: true },
			"submit",
		);
		if (!click) throw new Error("Missing Turbo Standard click");
		expect(await runtime.queue.submit("owner", { ...click, acceptTerms: false })).toEqual({
			error: "invalid",
		});
		const pin = manualPins[model];
		delete manualPins[model];
		expect(await runtime.queue.submit("owner", click)).not.toHaveProperty("jobId");
		expect(posts).toEqual([]);
		manualPins[model] = pin;
		expect(await runtime.queue.submit("owner", click)).toHaveProperty("jobId");
		expect(posts).toEqual([
			{
				model,
				input: { prompt, duration: 3, enable_safety_checker: false, image_urls: [startUrl] },
			},
		]);
		const [stored] = await imageJobStore(installation).list();
		expect(stored.save_seconds).toBe(15);
		expect(stored.binding).toMatch(/^poyo2\./);
	});

	test.each([
		["happy-horse", "80", "160"],
		["happy-horse-1.1", "110", "220"],
	] as const)("%s prices the selected seconds and can omit the prompt", async (id, five, ten) => {
		model = id;
		runtime = await open({ feeds: async () => current });
		const empty = { prompt: " " };
		const second = await review({ ...empty, options: { resolution: "720p", duration: 10 } });
		expect(second).toMatchObject({ quote: { status: "known", perRequest: ten } });
		const reviewed = await review(empty);
		if (!("token" in reviewed)) throw new Error("No Review.");
		expect(reviewed.quote).toMatchObject({ status: "known", perRequest: five });
		expect(reviewed.requiresConsent).toBe(false);
		if (!("input" in reviewed.preview)) throw new Error("No Poyo.ai request preview.");
		expect(reviewed.preview.input).not.toHaveProperty("prompt");
		expect(reviewed.preview.input).not.toHaveProperty("aspect_ratio");
		expect(reviewed.wording.framing).toContain(
			"Alibaba Cloud documents starting frames from 2:5 to 5:2",
		);
		const tap = parseDerivedVideoRequest(
			{ ...request(reviewed.token, empty), acceptUnknown: false },
			"submit",
		);
		if (!tap) throw new Error("Queue request did not parse.");
		expect(await runtime.queue.submit("owner", tap)).toHaveProperty("jobId");
		expect(postBytes).toEqual([
			`{"model":"${model}","input":{"duration":5,"resolution":"720p","image_urls":["${startUrl}"],"enable_safety_checker":false}}`,
		]);
		expect(opened).toEqual([]);
	});

	test("Happy Horse 1.0 uses the 2,500-character Chinese prompt limit on its frame key", async () => {
		model = "happy-horse";
		runtime = await open();
		expect(await review({ prompt: "山".repeat(2500) })).toHaveProperty("token");
		expect(await review({ prompt: "山".repeat(2501) })).not.toHaveProperty("token");
		expect(await review({ prompt: "a".repeat(5000) })).toHaveProperty("token");
		expect(await review({ prompt: "a".repeat(5001) })).not.toHaveProperty("token");
		expect(posts).toEqual([]);
	});

	test("Grok requires explicit estimate and Save acceptance on a first claim", async () => {
		model = "grok-imagine-video-1.5";
		runtime = await open({ feeds: async () => current });
		const reviewed = await review();
		if (!("token" in reviewed)) throw new Error("Missing Review");
		const raw = { ...request(reviewed.token), acceptUnknown: false };
		const omitted = parseDerivedVideoRequest(raw, "submit");
		if (!omitted) throw new Error("An older request must still parse for replay");
		expect(await runtime.queue.submit("owner", omitted)).toEqual({ error: "invalid" });
		expect(await runtime.queue.submit("owner", { ...omitted, acceptTerms: false })).toEqual({
			error: "invalid",
		});
		expect(await runtime.queue.submit("owner", { ...omitted, acceptUnknown: true })).toEqual({
			error: "invalid",
		});
		expect(posts).toEqual([]);
	});

	test("Grok accepts its terms only on submit", () => {
		model = "grok-imagine-video-1.5";
		const raw = { ...request(), acceptTerms: true };
		expect(parseDerivedVideoRequest(raw, "review")).toBeNull();
		expect(parseDerivedVideoRequest(raw, "submit")).toMatchObject({ acceptTerms: true });
		expect(parseDerivedVideoRequest({ ...raw, acceptTerms: "yes" }, "submit")).toBeNull();
	});

	test("Grok stales a linked quote that expires while reading the feed at claim", async () => {
		model = "grok-imagine-video-1.5";
		let advanceTo = 0;
		runtime = await open({
			feeds: async () => {
				if (advanceTo) now = advanceTo;
				return current;
			},
		});
		const reviewed = await review();
		if (!("token" in reviewed) || reviewed.quote.status !== "known")
			throw new Error("Missing priced Review");
		advanceTo = Date.parse(reviewed.quote.expiresAt);
		now = advanceTo - 1;
		const click = parseDerivedVideoRequest(
			{ ...request(reviewed.token), acceptUnknown: false, acceptTerms: true },
			"submit",
		);
		if (!click) throw new Error("Missing click");
		expect(await runtime.queue.submit("owner", click)).toMatchObject({
			error: "stale",
			review: { quote: { status: "unknown", reason: "expired-feed" }, requiresConsent: true },
		});
		expect(posts).toEqual([]);
		expect(await imageJobStore(installation).list()).toHaveLength(0);
	});

	test("Grok binds its starting-image fee, settlement and xAI rejection risk before sending the link", async () => {
		model = "grok-imagine-video-1.5";
		let changed = false;
		let priced = true;
		runtime = await open({
			feeds: async () => (priced ? current : {}),
			wording: (row, input) => {
				const terms = derivedVideoWording(row, input);
				return changed ? { ...terms, price: null } : terms;
			},
		});
		for (const [resolution, duration, perRequest] of [
			["480p", 1, "16.5"],
			["480p", 15, "219.5"],
			["720p", 1, "27"],
			["720p", 15, "377"],
		] as const) {
			const reviewed = await review({ options: { resolution, duration } });
			expect(reviewed).toMatchObject({
				quote: { status: "known", perRequest },
				requiresConsent: false,
				requiresAcknowledgement: false,
				requiresTerms: true,
				acceptTerms: false,
			});
			if (!("token" in reviewed)) throw new Error("Missing Grok review");
			expect(reviewed.wording.d4.join(" ")).toContain("does not document enable_safety_checker");
			for (const warning of ["final output", "no guaranteed maximum", "xAI", "without a refund"])
				expect(reviewed.wording.price).toContain(warning);
		}
		const reviewed = await review();
		if (!("token" in reviewed)) throw new Error("Missing Review");
		const click = parseDerivedVideoRequest(
			{ ...request(reviewed.token), acceptUnknown: false, acceptTerms: true },
			"submit",
		);
		if (!click) throw new Error("Missing click");
		changed = true;
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		changed = false;
		priced = false;
		expect(await runtime.queue.submit("owner", click)).toMatchObject({
			error: "stale",
			review: { quote: { status: "unknown" }, requiresConsent: true },
		});
		expect([posts, opened]).toEqual([[], []]);
		priced = true;
		const claimed = await runtime.queue.submit("owner", click);
		expect(claimed).toHaveProperty("jobId");
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		// A claim survives a restart even when the new process lacks a paired price.
		runtime = await open({ feeds: async () => ({}) });
		expect(await runtime.queue.submit("owner", click)).toEqual(claimed);
		const { acceptTerms: _accepted, ...legacy } = click;
		expect(await runtime.queue.submit("owner", legacy)).toEqual({ error: "invalid" });
		expect(posts).toEqual([body()]);
	});

	test("Grok's base-only scoped entry cannot price the image, and bad options or consent send nothing", async () => {
		model = "grok-imagine-video-1.5";
		const base = { kind: "per-second-table", table: { "720p": "28" } } as const;
		const rateKey = `${model}:first-frame-to-video`;
		const rates = { ...feed.rates, [rateKey]: base };
		const digests = { ...bundledPoyoBasis.digests, [rateKey]: row().basis };
		runtime = await open({
			feeds: async () => ({
				poyo: { ...feed, rates },
				poyoBasis: { ...bundledPoyoBasis, digests },
			}),
		});
		const reviewed = await review();
		if (!("token" in reviewed)) throw new Error("No Review.");
		expect(reviewed.quote).toMatchObject({ status: "unknown" });
		expect(reviewed.requiresConsent).toBe(true);
		expect(reviewed.requiresTerms).toBeUndefined();
		expect(reviewed.wording.framing).toContain("xAI documents that first-frame output follows");
		expect(reviewed.wording.framing).toContain("Siluet sends linked frames without opening them.");
		for (const change of [
			{ aspect_ratio: "auto" },
			{ aspect_ratio: "adaptive" },
			{ aspect_ratio: "16:9" },
			{ ratio: "16:9" },
			{ resolution: "1080p" },
		]) {
			const draft = { options: { ...selected(), ...change } };
			expect(await review(draft)).not.toHaveProperty("token");
			const click = parseDerivedVideoRequest(request(reviewed.token, draft), "submit");
			if (!click) throw new Error("The mutation did not reach Queue validation.");
			expect(await runtime.queue.submit("owner", click)).not.toHaveProperty("jobId");
		}
		const click = parseDerivedVideoRequest(
			{ ...request(reviewed.token), acceptUnknown: false },
			"submit",
		);
		if (!click) throw new Error("The Queue request did not parse.");
		expect(await runtime.queue.submit("owner", click)).not.toHaveProperty("jobId");
		expect(posts).toEqual([]);
		expect(opened).toEqual([]);
		// The earlier unknown-price claim has no estimate acceptance. Replay it with the new pair.
		const accepted = { ...click, acceptUnknown: true };
		const claimed = await runtime.queue.submit("owner", accepted);
		expect(claimed).toHaveProperty("jobId");
		await runtime.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open({ feeds: async () => current });
		expect(await runtime.queue.submit("owner", accepted)).toEqual(claimed);
		expect(posts).toEqual([body()]);
	});

	test("forged held first-frame keys cannot review or claim", async () => {
		model = "grok-imagine-video-1.5";
		runtime = await open();
		const reviewed = await review();
		if (!("token" in reviewed)) throw new Error("No Review.");
		for (const id of [
			"wan2.2-image-to-video-fast",
			"wan2.5-image-to-video",
			"wan2.6-image-to-video",
			"vidu-q4",
			"seedance-1.0-pro",
		]) {
			const first = request();
			const forged = {
				...first,
				draft: { ...first.draft, model: id },
				operationKey: { ...first.operationKey, model: id },
			};
			const inspect = parseDerivedVideoRequest(forged, "review");
			if (inspect) expect(await runtime.queue.review("owner", inspect)).not.toHaveProperty("token");
			const click = parseDerivedVideoRequest(
				{ ...forged, token: reviewed.token, acceptUnknown: true },
				"submit",
			);
			if (click) expect(await runtime.queue.submit("owner", click)).not.toHaveProperty("jobId");
		}
		expect(posts).toEqual([]);
		expect(opened).toEqual([]);
	});

	test("an unused Happy Horse Review becomes stale on a selection, framing or price change", async () => {
		model = "happy-horse";
		let changed: "selection" | "framing" | undefined;
		let pricing = true;
		runtime = await open({
			feeds: async () => (pricing ? current : {}),
			wording: (row, input) => {
				const base = derivedVideoWording(row, input);
				return changed ? { ...base, [changed]: `${base[changed]} Revised terms.` } : base;
			},
		});
		const reviewed = await review({ prompt: "" });
		if (!("token" in reviewed)) throw new Error("No Review.");
		const click = parseDerivedVideoRequest(request(reviewed.token, { prompt: "" }), "submit");
		if (!click) throw new Error("Queue request did not parse.");
		for (const field of ["selection", "framing"] as const) {
			changed = field;
			expect(await runtime.queue.submit("owner", click)).not.toHaveProperty("jobId");
		}
		changed = undefined;
		pricing = false;
		expect(await runtime.queue.submit("owner", click)).not.toHaveProperty("jobId");
		expect(posts).toEqual([]);
	});

	test("Grok finishes with a billable unsupported container and Gallery keeps no file", async () => {
		model = "grok-imagine-video-1.5";
		media = () => new Response(Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 0x80));
		status = () =>
			Response.json({
				code: 200,
				data: {
					task_id: taskId,
					status: "finished",
					credits_amount: 17,
					files: [{ file_type: "video", file_url: resultUrl }],
				},
			});
		runtime = await open();
		const { id } = await queueOnce();
		now += 10_000;
		await runtime.jobs.refresh(id);
		await settle();
		const job = await summary(id);
		expect(job).toMatchObject({
			state: "completed",
			billing: { status: "reported", credits: "17" },
		});
		expect(job?.library).not.toBe("saved");
		expect(posts).toHaveLength(1);
	});
});

test.each(["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"] as const)(
	"Kling 4.0 signs %s price, frame order and maker limits before one dispatch",
	async (mode) => {
		model = "kling-4.0";
		operation = mode;
		const poyo = decodePoyoPricingFeed(bundledPoyo);
		if (!poyo) throw new Error("Missing pricing fixture");
		now = Date.parse(poyo.confirmedAt);
		const manualPins: Record<string, string> = { [model]: currentManualPins["kling-4.0"] };
		runtime = await open({
			manualPins,
			feeds: async () => ({ poyo, poyoBasis: bundledPoyoBasis }),
		});
		const { queue } = runtime;
		const text = mode === "text-to-video";
		const links = text ? undefined : framesFor(mode);
		const base = createDerivedVideoDraft(row(), "🌅".repeat(26000), links);
		const options = {
			...base.options,
			duration: text ? 30 : 3,
			...(text && { aspect_ratio: "auto" }),
		};
		const raw = {
			operationKey: keyOf(mode),
			draft: { ...base, options },
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		};
		for (const bad of [
			{ prompt: " " },
			{ prompt: `${base.prompt}!` },
			{ references: [startUrl] },
			...(links
				? [{ frames: links.slice(1) }, { frames: [...links, startUrl] }]
				: [{ frames: [startUrl] }]),
			...[
				{ duration: 2 },
				{ duration: 31 },
				{ dynamic_range: "hdr" },
				{ resolution: "4k" },
				{ multi_prompt: [] },
				{ video_url: endUrl },
				{ reference_video_urls: [endUrl] },
				{ kling_elements: [] },
				...(text
					? [{ aspect_ratio: "21:9" }]
					: [{ aspect_ratio: "16:9" }, { resolution: "1080p" }]),
			].map((changes) => ({ options: { ...options, ...changes } })),
		]) {
			const candidate = parseDerivedVideoRequest(
				{ ...raw, draft: { ...raw.draft, ...bad } },
				"review",
			);
			if (candidate) expect(await queue.review("owner", candidate)).toEqual({ error: "invalid" });
		}
		const parsed = parseDerivedVideoRequest(raw, "review");
		if (!parsed) throw new Error("Missing Review request");
		const answer = await queue.review("owner", parsed);
		if (!("token" in answer)) throw new Error(JSON.stringify(answer));
		expect(answer).toMatchObject({
			quote: { status: "known", perRequest: text ? "1275" : "85.5" },
			requiresConsent: false,
			requiresTerms: true,
			acceptTerms: false,
			requiresAcknowledgement: true,
		});
		expect(answer.wording.routing).toContain("11,000");
		for (const word of [
			"1,920",
			"2,073,600",
			"charged",
			...(text ? ["auto", "16:9"] : ["Kling", "30 MB", "300 px", "2:5", "720p", "link"]),
		])
			expect([answer.wording.framing, answer.wording.routing].join(" ")).toContain(word);
		expect(JSON.stringify(answer)).not.toContain("frame-secret");
		const click = parseDerivedVideoRequest(
			{ ...raw, token: answer.token, acknowledgeD4: true, acceptTerms: true },
			"submit",
		);
		if (!click) throw new Error("Invalid click");
		const { acceptTerms: _unchecked, ...withoutTerms } = click;
		expect(await queue.submit("owner", withoutTerms)).toEqual({ error: "invalid" });
		expect(await queue.submit("owner", { ...click, acknowledgeD4: false })).toEqual({
			error: "invalid",
		});
		if (links)
			expect(
				await queue.submit("owner", {
					...click,
					draft: {
						...click.draft,
						frames: links.length === 1 ? [endUrl] : [...links].reverse(),
					},
				}),
			).toEqual({ error: "invalid" });
		const hash = manualPins[model];
		for (const pin of [null, "0".repeat(64)]) {
			if (pin) manualPins[model] = pin;
			else delete manualPins[model];
			expect(await queue.submit("owner", click)).toMatchObject({ error: "stale" });
			const blocked = await queue.review("owner", parsed);
			if (!("token" in blocked)) throw new Error(JSON.stringify(blocked));
			expect(await queue.submit("owner", { ...click, token: blocked.token })).toMatchObject({
				error: "stale",
			});
			expect(blocked.blockers).toEqual([expect.stringContaining("Kling 4.0")]);
		}
		manualPins[model] = hash;
		expect(posts).toHaveLength(0);
		const accepted = await queue.submit("owner", click);
		if (!("jobId" in accepted)) throw new Error(JSON.stringify(accepted));
		delete manualPins[model];
		expect(await queue.submit("owner", withoutTerms)).toEqual({ error: "invalid" });
		expect(await queue.submit("owner", click)).toEqual(accepted);
		expect(posts).toEqual([
			{
				model,
				input: {
					prompt: base.prompt,
					...options,
					dynamic_range: "sdr",
					...(links && { image_urls: links }),
				},
			},
		]);
		expect(JSON.stringify(await summary(accepted.jobId))).not.toContain("frame-secret");
		const file = { file_type: "video", file_url: resultUrl };
		const files = text
			? [{ file_type: "video" }]
			: links?.length === 1
				? [file, file]
				: [file, { file_type: "image" }];
		status = () =>
			Response.json({
				code: 200,
				data: { task_id: taskId, status: "finished", credits_amount: 19, files },
			});
		now += 10000;
		await runtime.jobs.refresh(accepted.jobId);
		await settle();
		expect(await summary(accepted.jobId)).toMatchObject({
			state: "completed",
			library: text ? "failed" : "unsupported",
			retryable: text,
			billing: { status: "reported", credits: "19" },
		});
		expect(transfers).toBe(0);
		expect(opened).toEqual([]);
	},
);

test.each(["price", "credential", "allOf", "OpenAPI"] as const)(
	"Kling 4.0 rejects an unclaimed Review when %s changes",
	async (change) => {
		model = "kling-4.0";
		const poyo = decodePoyoPricingFeed(bundledPoyo);
		if (!poyo) throw new Error("Missing pricing fixture");
		now = Date.parse(poyo.confirmedAt);
		let submitting = false;
		let changed = false;
		runtime = await open({
			rows: {
				...derivedVideoRows,
				schemas(key) {
					const schemas = derivedVideoRows.schemas(key);
					if (!schemas || !changed) return schemas;
					if (change === "OpenAPI" && schemas.rest)
						return {
							...schemas,
							rest: {
								...schemas.rest,
								schema: { ...schemas.rest.schema, additionalProperties: true },
							},
						};
					if (change === "allOf")
						return {
							...schemas,
							catalog: { ...schemas.catalog, schema: { ...schemas.catalog.schema, [change]: [] } },
						};
					return schemas;
				},
			},
			feeds: async () => {
				changed = submitting;
				return changed && change === "price" ? {} : { poyo, poyoBasis: bundledPoyoBasis };
			},
		});
		const answer = await review();
		if (!("token" in answer)) throw new Error(JSON.stringify(answer));
		expect(answer.quote).toMatchObject({ status: "known", perRequest: "142.5" });
		const click = parseDerivedVideoRequest(
			{ ...request(answer.token), acceptUnknown: false, acknowledgeD4: true, acceptTerms: true },
			"submit",
		);
		if (!click) throw new Error("Invalid click");
		if (change === "credential")
			await providerStore(installation).save("poyo", "fixture-kling-key-2", now + 1, false, 1);
		submitting = true;
		expect(await runtime.queue.submit("owner", click)).toMatchObject({ error: "stale" });
		expect([posts.length, reads, transfers]).toEqual([0, 0, 0]);
	},
);

test.each(veo)(
	"%s signs the linked pair and price and refuses multiple outputs before download",
	async (id) => {
		model = id;
		const poyo = decodePoyoPricingFeed(bundledPoyo);
		now = Date.parse(bundledPoyo.confirmedAt);
		const manualPins: Record<string, string> = { [id]: currentManualPins[id] };
		runtime = await open({
			manualPins,
			feeds: async () => ({ poyo, poyoBasis: bundledPoyoBasis }),
		});
		const answer = await review();
		if (!("token" in answer)) throw new Error(JSON.stringify(answer));
		expect(answer.quote).toMatchObject({
			status: "known",
			perRequest: id === veo[0] ? "60" : "192",
		});
		expect(answer.wording.framing).toContain("Google");
		const click = parseDerivedVideoRequest(
			{ ...request(answer.token), acceptUnknown: false },
			"submit",
		);
		if (!click) throw new Error("Missing paired-frame request");
		const { queue } = runtime;
		expect(
			await queue.submit("owner", {
				...click,
				draft: { ...click.draft, frames: [endUrl, startUrl] },
			}),
		).toEqual({ error: "invalid" });
		manualPins[id] = "0".repeat(64);
		expect(await review()).toMatchObject({ blockers: [expect.stringContaining("Veo")] });
		expect(await queue.submit("owner", click)).toMatchObject({ error: "stale" });
		expect(posts).toHaveLength(0);
		manualPins[id] = currentManualPins[id];
		const claimed = await queue.submit("owner", click);
		if (!("jobId" in claimed)) throw new Error(JSON.stringify(claimed));
		delete manualPins[id];
		expect(await queue.submit("owner", click)).toEqual(claimed);
		expect(posts).toEqual([body()]);
		const file = { file_type: "video", file_url: resultUrl };
		status = () =>
			Response.json({
				code: 200,
				data: { task_id: taskId, status: "finished", credits_amount: 19, files: [file, file] },
			});
		now += 10000;
		await runtime.jobs.refresh(claimed.jobId);
		await settle();
		expect(await summary(claimed.jobId)).toMatchObject({
			library: "unsupported",
			billing: { status: "reported", credits: "19" },
		});
		expect(transfers).toBe(0);
		expect(opened).toEqual([]);
	},
);

test.each(["saved", "unsupported", "webm"])(
	"Veo Save after requesting four seconds at the 9 s limit, one tick over or WebM: %s",
	async (library) => {
		model = veo[0];
		runtime = await open();
		const { id } = await queueOnce();
		const edge = retimeClip(h264Aac(), 9, 2);
		const edit = "moov/trak#0/edts/elst";
		const bytes =
			library === "saved"
				? edge
				: library === "unsupported"
					? setField(edge, edit, 8, payload(edge, edit).readUInt32BE(8) + 1)
					: Buffer.concat([
							Buffer.from("1a45dfa38b42868101428284", "hex"),
							Buffer.from("webm"),
							Buffer.alloc(32),
						]);
		media = () => new Response(bytes);
		status = finished;
		now += 10000;
		await runtime.jobs.refresh(id);
		await settle();
		expect(await summary(id)).toMatchObject({ library });
		expect([posts.length, transfers]).toEqual([1, 1]);
	},
);
