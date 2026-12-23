// Gemini Omni 1.1 and 1.2 Flash clips on Poyo.ai, with or without images. Expected bodies follow
// the manuals' reference video examples, written here by hand. All provider replies are fixtures.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import poyo from "../../../../../pricing/v1/poyo.json";
import poyoBasis from "../../../../../pricing/v1/poyo-basis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { h264Aac, retimeClip } from "../../../../../tests/fixtures/video/mp4-boxes";
import { videoQueueRowFor } from "../../../shared/media-catalog/video-queue";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import { validateDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { omniClipLimits, type ReferenceLimits } from "../../../shared/video-studio/omni-clips";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import type { CheckFetch } from "../../providers/connection-check";
import { omniClipPins } from "../../providers/poyo/omni-clips";
import { createAutoSave } from "../gallery/auto-save";
import { createGallery } from "../gallery/gallery";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import { contractClips } from "./contract";
import { createDerivedVideoQueue, parseDerivedVideoRequest } from "./derived-video";

const flash11 = "gemini-omni-1.1-flash";
const flash12 = "gemini-omni-1.2-flash";
const prompt = "Follow the motion of the clip in the style of the image";
const taskId = "omni-clip-task-1";
const resultUrl = "https://cdn.example.net/omni.mp4?sig=result";
const image = (n: number) => `https://images.example.com/${n}.png?sig=image-sentinel`;
const clip = (n: number) => `https://clips.example.org/${n}.mp4?sig=clip-sentinel#t=${n}`;
const list = (make: (n: number) => string, count: number) =>
	Array.from({ length: count }, (_, i) => make(i + 1));

let now: number;
let directory: string;
let installation: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: unknown[];
let output: string;
let media: () => Response;
let accept: () => Response;

const fetch: CheckFetch = async (url, init) => {
	if (url.endsWith("/api/user/balance"))
		return Response.json({ code: 200, data: { credits_amount: 10 } });
	if (init.method === "POST") {
		posts.push(JSON.parse(String(init.body)));
		return accept();
	}
	return Response.json({
		code: 200,
		data: {
			task_id: taskId,
			status: "finished",
			credits_amount: 120,
			files: [{ file_type: "video", file_url: output }],
		},
	});
};

async function open(feed: unknown = poyo, removed = false) {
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
		transport: { resolve: async () => "93.184.216.34", request: async () => media() },
	});
	const queue = await createDerivedVideoQueue(
		installation,
		createVideoAccess(installation, store),
		jobs.dispatchVideo,
		{
			now: () => now,
			rows: removed ? { row: () => undefined, schemas: () => undefined } : undefined,
			feeds: async () => ({ poyo: decodePoyoPricingFeed(feed), poyoBasis }),
		},
	);
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		autoSave,
		queue,
		gallery: createGallery(installation),
		async close() {
			jobs.close();
			await autoSave.close();
		},
	};
}

beforeEach(async () => {
	now = Date.parse(poyo.confirmedAt);
	posts = [];
	output = resultUrl;
	accept = () => Response.json({ code: 200, data: { task_id: taskId } });
	media = () => new Response(h264Aac(), { headers: { "content-type": "video/mp4" } });
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("poyo", "fixture-omni-key", now, false, 0);
	runtime = await open();
});
afterEach(async () => {
	await runtime?.close();
	runtime = undefined;
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

const live = () => {
	if (!runtime) throw new Error("No runtime.");
	return runtime;
};
const request = (model: string, draft: Record<string, unknown> = {}) => ({
	operationKey: {
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation: "reference-to-video",
	},
	draft: {
		model,
		operation: "reference-to-video",
		prompt,
		options: { aspect_ratio: "16:9", duration: 8, resolution: "720p" },
		references: [image(1)],
		referenceVideos: [clip(1)],
		...draft,
	},
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
async function review(value: ReturnType<typeof request>) {
	const parsed = parseDerivedVideoRequest(value, "review");
	return parsed ? live().queue.review("owner", parsed) : ({ error: "unparsed" } as const);
}
async function reviewed(value: ReturnType<typeof request>) {
	const made = await review(value);
	if (!("token" in made)) throw new Error(JSON.stringify(made));
	return made;
}
function tap(value: ReturnType<typeof request>, token: string, extra = {}) {
	const click = parseDerivedVideoRequest(
		{ ...value, token, acknowledgeD4: true, ...extra },
		"submit",
	);
	if (!click) throw new Error("The click does not parse.");
	return click;
}
async function queued(value: ReturnType<typeof request>) {
	const click = tap(value, (await reviewed(value)).token);
	const claim = await live().queue.submit("owner", click);
	if (!("jobId" in claim)) throw new Error(JSON.stringify(claim));
	return { id: claim.jobId, click };
}
const summary = async (id: string) => (await live().jobs.list()).find((job) => job.id === id);
async function finish(id: string) {
	now += 10_000;
	await live().jobs.refresh(id);
	await Bun.sleep(5);
	await live().autoSave.idle();
	return summary(id);
}

describe("Gemini Omni clips send the documented body", () => {
	test("1.1 sends one clip with an image and leaves out the duration it ignores", async () => {
		await queued(request(flash11, { references: [` ${image(1)} `] }));
		expect(JSON.stringify(posts)).toBe(
			JSON.stringify([
				{
					model: flash11,
					input: {
						prompt,
						aspect_ratio: "16:9",
						resolution: "720p",
						reference_image_urls: [image(1)],
						reference_video_urls: [clip(1)],
					},
				},
			]),
		);
	});

	test("1.2 sends its duration, ten images and three clips in order", async () => {
		await queued(request(flash12, { references: list(image, 10), referenceVideos: list(clip, 3) }));
		expect(JSON.stringify(posts)).toBe(
			JSON.stringify([
				{
					model: flash12,
					input: {
						prompt,
						aspect_ratio: "16:9",
						duration: 8,
						resolution: "720p",
						reference_image_urls: list(image, 10),
						reference_video_urls: list(clip, 3),
					},
				},
			]),
		);
	});

	test.each([flash11, flash12])("%s sends a clip alone without an image field", async (model) => {
		await queued(request(model, { references: [] }));
		expect(posts).toHaveLength(1);
		expect(posts[0]).toMatchObject({ input: { reference_video_urls: [clip(1)] } });
		expect(posts[0]).not.toHaveProperty("input.reference_image_urls");
	});

	test.each([
		[flash11, { references: list(image, 6) }],
		[flash11, { referenceVideos: list(clip, 2) }],
		[flash12, { references: list(image, 11) }],
		[flash12, { referenceVideos: list(clip, 4) }],
		...[flash11, flash12].flatMap((model): [string, Record<string, unknown>][] => [
			[model, { referenceVideos: [] }],
			[model, { referenceVideos: [""] }],
			[model, { referenceVideos: clip(1) }],
			[model, { referenceVideos: ["https://user@clips.example.org/1.mp4"] }],
			[model, { referenceVideos: ["http://localhost/1.mp4"] }],
			[model, { referenceVideos: [{ kind: "file", stage: "x" }] }],
			[model, { references: [""] }],
			[model, { referenceVideo: clip(1) }],
			[model, { frames: [image(1)] }],
			[model, { options: { aspect_ratio: "16:9", duration: 8, resolution: "4k" } }],
			[
				model,
				{ options: { aspect_ratio: "16:9", duration: 8, resolution: "720p", video_url: clip(1) } },
			],
		]),
	])("%s refuses %j before a claim", async (model, draft) => {
		expect(await review(request(model, draft))).toHaveProperty("error");
		expect(posts).toEqual([]);
	});

	test("the composer's own checks name the extra image and the bad clip, and parsing caps clips", () => {
		const { operationKey, draft } = request(flash11, { references: list(image, 6) });
		const row = videoQueueRowFor(operationKey as never);
		if (!row) throw new Error("No composer row.");
		expect(validateDerivedVideoDraft(row, draft)).toEqual({
			ok: false,
			errors: { references: "Add 0 to 5 reference images." },
		});
		const bad = request(flash11, { referenceVideos: ["https://user@clips.example.org/1.mp4"] });
		expect(validateDerivedVideoDraft(row, bad.draft)).toEqual({
			ok: false,
			errors: {
				"reference-2": "Enter a public HTTP or HTTPS video URL without credentials.",
			},
		});
		for (const [model, count] of [
			[flash11, 2],
			[flash12, 4],
		] as const)
			expect(
				parseDerivedVideoRequest(request(model, { referenceVideos: list(clip, count) })),
			).toBeNull();
	});

	test("a clip link over the parser's length is refused on its own slot", () => {
		const long = (length: number) => clip(1).padEnd(length, "a");
		const value = (length: number) =>
			request(flash12, { referenceVideos: [clip(2), long(length)] });
		const row = videoQueueRowFor(value(1).operationKey as never);
		if (!row) throw new Error("No composer row.");
		expect(validateDerivedVideoDraft(row, value(8192).draft)).toMatchObject({ ok: true });
		expect(parseDerivedVideoRequest(value(8192))).not.toBeNull();
		expect(validateDerivedVideoDraft(row, value(8193).draft)).toEqual({
			ok: false,
			errors: { "reference-3": expect.stringContaining("8,192 characters") },
		});
		expect(parseDerivedVideoRequest(value(8193))).toBeNull();
	});

	test("images alone still need one image", async () => {
		for (const model of [flash11, flash12]) {
			const { referenceVideos: _, ...draft } = request(model, { references: [] }).draft;
			expect(await review({ ...request(model), draft } as never)).toHaveProperty("error");
		}
	});

	test("no other reference key takes the list", async () => {
		for (const model of ["h3-max", "kling-4.0", "seedance-2", "wan3.0-reference-to-video"])
			expect(await review(request(model))).toHaveProperty("error");
	});
});

describe("Review and price", () => {
	test("1.1 quotes the flat clip price at every duration, and images keep theirs", async () => {
		for (const [resolution, duration] of [
			["360p", 4],
			["720p", 8],
			["1080p", 10],
		]) {
			const options = { aspect_ratio: "9:16", duration, resolution };
			expect((await reviewed(request(flash11, { options }))).quote).toMatchObject({
				status: "known",
				perRequest: "120",
			});
		}
		const { referenceVideos: _, ...draft } = request(flash11).draft;
		expect((await reviewed({ ...request(flash11), draft } as never)).quote).toMatchObject({
			status: "known",
			perRequest: "75",
		});
	});

	test("1.2 bills the requested duration with clips as without", async () => {
		expect((await reviewed(request(flash12))).quote).toMatchObject({
			status: "known",
			perRequest: "131.04",
		});
	});

	test("1.1 without the clip rate asks for consent and never shows the image price", async () => {
		await runtime?.close();
		const { "gemini-omni-1.1-flash:video-reference-to-video": rate, ...rates } =
			poyo.rates as Record<string, unknown>;
		expect(rate).toEqual({
			kind: "per-request-table",
			table: { "360p": "120", "720p": "120", "1080p": "120", "4k": "180" },
		});
		runtime = await open({ ...poyo, rates });
		const made = await reviewed(request(flash11));
		expect(made).toMatchObject({ quote: { status: "unknown" }, requiresConsent: true });
		expect(await live().queue.submit("owner", tap(request(flash11), made.token))).toEqual({
			error: "invalid",
		});
		expect(posts).toEqual([]);
	});

	test("Review counts both kinds, states the limits and hides every link", async () => {
		const one = await reviewed(request(flash11));
		expect(one.references).toEqual([
			"Reference image 1 · images.example.com",
			"Reference video 1 · clips.example.org",
		]);
		expect(one.preview).toMatchObject({
			input: {
				reference_image_urls: ["[Reference image 1 URL hidden]"],
				reference_video_urls: ["[Reference video 1 URL hidden]"],
			},
		});
		const text = one.wording.references?.join(" ") ?? "";
		expect(text).toStartWith("720p · 16:9 · 1 reference image · 1 reference video");
		expect(text).toContain("3–10 seconds");
		expect(text).toContain("Poyo.ai chooses the length, from 4 to 10 seconds");
		expect(one.wording.save).toContain("up to 10 seconds");
		const three = await reviewed(request(flash12, { referenceVideos: list(clip, 3) }));
		expect(three.references?.slice(1)).toEqual(
			list((n) => `Reference video ${n} · clips.example.org`, 3),
		);
		expect(three.wording.references?.join(" ")).toContain("up to 15 seconds");
		expect(three.wording.references?.join(" ")).not.toContain("Poyo.ai chooses the length");
		expect(three.wording.save).toContain("up to 15 seconds");
		for (const made of [one, three]) {
			expect(made.wording.references?.join(" ")).toContain("does not list");
			expect(JSON.stringify(made)).not.toContain("sentinel");
		}
	});
});

describe("Claims and Save", () => {
	test("changed links cannot use a Review, and the claim replays after the row is gone", async () => {
		const value = request(flash12, {
			references: list(image, 10),
			referenceVideos: list(clip, 3),
		});
		const { token } = await reviewed(value);
		for (const draft of [
			{ referenceVideos: [clip(2), clip(1), clip(3)] },
			{ referenceVideos: [clip(1)] },
			{ references: list(image, 9) },
		])
			expect(
				await live().queue.submit(
					"owner",
					tap({ ...value, draft: { ...value.draft, ...draft } }, token),
				),
			).toEqual({ error: "invalid" });
		const { id, click } = await queued(value);
		await runtime?.close();
		await installation.close();
		installation = await openRuntimeInstallation(directory);
		runtime = await open(poyo, true);
		expect(await live().queue.submit("owner", click)).toEqual({ jobId: id });
		expect(posts).toHaveLength(1);
		expect((await summary(id))?.references).toEqual([
			...list((n) => `Reference image ${n}`, 10),
			...list((n) => `Reference video ${n}`, 3),
		]);
		const stored = await installation.use((db) =>
			db.get<{ contract: string; video_terms: string }>(
				sql`SELECT contract,video_terms FROM image_job WHERE id=${id}`,
			),
		);
		expect(JSON.parse(stored?.contract ?? "{}")).toMatchObject({
			references: 10,
			referenceVideos: 3,
		});
		expect(JSON.stringify(stored)).not.toContain("sentinel");
		expect(await finish(id)).toMatchObject({ library: "saved" });
	});

	test("a changed evidence pin stales a Review with a clip and leaves image Reviews alone", async () => {
		const value = request(flash11);
		const { referenceVideos: _, ...draft } = value.draft;
		const images = { ...value, draft } as never;
		const clipToken = (await reviewed(value)).token;
		const imageToken = (await reviewed(images)).token;
		const pin = omniClipPins[flash11];
		const original = { ...pin };
		try {
			for (const field of ["openapi", "output", "guide"] as const) {
				pin[field] = "0".repeat(64);
				expect(await live().queue.submit("owner", tap(value, clipToken))).toMatchObject({
					error: "stale",
				});
				pin[field] = original[field];
			}
			pin.guide = "0".repeat(64);
			expect(await live().queue.submit("owner", tap(images, imageToken))).toHaveProperty("jobId");
		} finally {
			Object.assign(pin, original);
		}
	});

	test.each(["lowered", "withdrawn"])(
		"a claimed job replays and saves after its limits are %s, and new claims follow them",
		async (change) => {
			const value = request(flash12, {
				references: list(image, 10),
				referenceVideos: list(clip, 3),
			});
			const unused = tap(value, (await reviewed(value)).token);
			const { id, click } = await queued(value);
			const offers: Partial<Record<string, ReferenceLimits>> = omniClipLimits;
			const issued = offers[flash12];
			try {
				if (change === "lowered") offers[flash12] = { max: 2, images: 4 };
				else delete offers[flash12];
				await runtime?.close();
				await installation.close();
				installation = await openRuntimeInstallation(directory);
				runtime = await open();
				// The same click, read from the wire again.
				const wire = tap(value, String(click.token));
				expect(await live().queue.submit("owner", wire)).toEqual({ jobId: id });
				expect((await summary(id))?.references).toHaveLength(13);
				expect(await live().queue.submit("owner", unused)).toEqual({ error: "stale" });
				expect(await review(value)).toHaveProperty("error");
				if (change === "lowered") {
					expect(await review(request(flash12, { referenceVideos: list(clip, 3) }))).toHaveProperty(
						"error",
					);
					expect(await review(request(flash12, { referenceVideos: list(clip, 2) }))).toHaveProperty(
						"token",
					);
				}
				expect(posts).toHaveLength(1);
				expect(await finish(id)).toMatchObject({ library: "saved" });
			} finally {
				offers[flash12] = issued;
			}
		},
	);

	test.each([flash11, flash12])(
		"%s names its links and clip length when Poyo.ai refuses a reference",
		async (model) => {
			accept = () => Response.json({ code: 400, error: { type: "file_format_error" } });
			for (const references of [[image(1)], []]) {
				const { id } = await queued(request(model, { references }));
				const job = await summary(id);
				expect(job?.state).toBe("rejected");
				expect(job?.message).toContain(
					"Poyo.ai could not use a reference and created no task. Check that each link is public and each clip fits the length shown in Review.",
				);
			}
			expect(posts).toHaveLength(2);
		},
	);

	test("clip counts come only from a current Poyo.ai video contract", async () => {
		const { id } = await queued(request(flash12, { referenceVideos: list(clip, 3) }));
		const stored = await installation.use((db) =>
			db.get<{ contract: string }>(sql`SELECT contract FROM image_job WHERE id=${id}`),
		);
		const contract = JSON.parse(stored?.contract ?? "{}");
		expect(contractClips(JSON.stringify(contract))).toBe(3);
		for (const patch of [{ v: 2 }, { adapter: "other" }, { referenceVideos: 4 }])
			expect(contractClips(JSON.stringify({ ...contract, ...patch }))).toBeUndefined();
	});

	test("the last clip echoed as a result is withheld and billing stays", async () => {
		const { id } = await queued(
			request(flash12, { references: list(image, 10), referenceVideos: list(clip, 3) }),
		);
		output = clip(3).split("#")[0];
		const job = await finish(id);
		expect(job?.billing).toMatchObject({ status: "reported", credits: "120" });
		expect(job?.library).toBe("unsupported");
		expect(await live().gallery.get(id)).toBeNull();
	});

	test("a clip-only job names its clip", async () => {
		const { id } = await queued(request(flash11, { references: [] }));
		expect((await summary(id))?.references).toEqual(["Reference video 1"]);
	});

	// The two-second fixture lasts num / den × 2 seconds.
	test.each([
		[flash11, 11, 2, "saved"],
		[flash11, 11_001, 2_000, "unsupported"],
		[flash12, 8, 1, "saved"],
		[flash12, 16_001, 2_000, "unsupported"],
	])("%s with a clip lasting twice %i/%i seconds is %s", async (model, num, den, library) => {
		media = () => new Response(retimeClip(h264Aac(), num, den));
		const { id } = await queued(request(model));
		expect((await finish(id))?.library).toBe(library as never);
	});
});
