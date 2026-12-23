// Named subjects on Poyo.ai Kling 3.0 Standard pairs (catalog engine spec, "Kling 3.0 Standard pair
// subjects on Poyo.ai"). The pair qualifies this shape itself. All provider replies are fixtures.
import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import poyo from "../../../../../pricing/v1/poyo.json";
import poyoBasis from "../../../../../pricing/v1/poyo-basis.json";
import { slotPlaceholder } from "../../../shared/image-studio/file-edit";
import type { VideoQueueRow } from "../../../shared/media-catalog/video-queue";
import { estimateDerivedPrice } from "../../../shared/pricing/derived-estimate";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import {
	createDerivedVideoDraft,
	type DerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import { kling30Pair } from "../../../shared/video-studio/kling30-pair";
import { klingSubjectPins } from "../../providers/poyo/catalog/video/kling30-subjects";
import { createPoyoVideo } from "../../providers/poyo/video";
import { videoQueueRowFor } from "../../providers/poyo/video-queue";
import { guardedJob, mp4, redirect } from "../gallery/excluded-links.fixture";
import { contractReader } from "./contract";
import { parseDerivedVideoRequest } from "./derived-video/request";
import { derivedVideoRows, resolveDerivedVideo, resolveQueueVideo } from "./derived-video/rows";

const row = videoQueueRowFor(kling30Pair) as VideoQueueRow;
const cast = (name: string) => `https://cast.example.org/${name}?sig=private-view`;
const clip = cast("walk.mp4");
const frames = ["https://frames.example.org/start.png", "https://frames.example.org/end.png"];
/** What is left after a first and a third subject were removed. */
const subjects = [
	{
		name: "element_2",
		description: " a private courier ",
		views: ["front", "left", "back"].map(cast),
	},
	{ name: "element_4", views: undefined, clip },
].map(({ views, ...subject }) => ({ ...subject, ...(views && { views }) }));
const prompt = "@element_2 hands a parcel to @element_4";
const pair = "Poyo.ai Kling 3.0 pair";
const media = { prompt, frames, namedSubjects: subjects } as Partial<DerivedVideoDraft>;
const request = (extra: object = {}, key: object = kling30Pair) => ({
	operationKey: key,
	draft: { ...createDerivedVideoDraft(row, prompt, frames), ...extra },
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
const resolve = (extra: object, rows = derivedVideoRows) => {
	const live = parseDerivedVideoRequest(request(extra));
	return live && resolveQueueVideo(live, rows, "review");
};
const wire = [
	{
		name: "element_2",
		description: "a private courier",
		element_input_urls: ["front", "left", "back"].map(cast),
	},
	{ name: "element_4", element_input_video_urls: [clip] },
];

describe("the request", () => {
	test("sends the subjects after the frames, and a pair without them is unchanged", () => {
		const plain = resolve({});
		const named = resolve({ namedSubjects: subjects });
		expect(JSON.stringify(plain?.input)).toBe(
			JSON.stringify({
				prompt,
				duration: 3,
				sound: true,
				image_urls: frames,
				multi_shots: false,
				enable_safety_checker: false,
			}),
		);
		expect(JSON.stringify(named?.input)).toBe(
			JSON.stringify({
				prompt,
				duration: 3,
				sound: true,
				image_urls: frames,
				kling_elements: wire,
				multi_shots: false,
				enable_safety_checker: false,
			}),
		);
		expect(named?.row.contract).toBe(plain?.row.contract as string);
	});

	test("a frame link that passes without subjects passes with them, exactly as entered", () => {
		const written = [frames[0].replace("https", "HTTPS"), frames[1].replace("https", "Http")];
		for (const extra of [{}, { namedSubjects: subjects }])
			expect(resolve({ frames: written, ...extra })?.input).toMatchObject({ image_urls: written });
	});

	test("refuses every other shape, key and local frame", () => {
		const [courier, walker] = subjects;
		for (const namedSubjects of [
			[],
			null,
			[{ ...courier, name: "robot" }],
			[{ ...courier, clip }],
			[{ name: "element_1" }],
			[{ ...courier, voice: "x" }],
			[courier, { ...walker, name: "element_2" }],
			[courier, { ...walker, name: "element_21" }],
			["1", "2", "3", "4"].map((n) => ({ name: `element_${n}`, clip: cast(n) })),
			[{ ...courier, views: courier.views?.slice(1, 2) }],
			[{ ...courier, views: ["a", "b", "c", "d", "e"].map(cast) }],
			[{ ...courier, views: [cast("a"), "http://user:pass@cast.example.org/b"] }],
			[{ ...courier, views: [cast("a"), cast("a")] }],
			[{ ...courier, views: [cast("a"), frames[0]] }],
			[{ ...courier, description: "x".repeat(101) }],
			[{ ...walker, clip: "" }],
			[{ ...walker, clip: cast("\ud800") }],
			[{ ...courier, views: [cast("a"), cast("\udc00")] }],
			[{ ...walker, clip: slotPlaceholder(1) }],
		])
			expect([namedSubjects, resolve({ namedSubjects })]).toEqual([namedSubjects, null]);
		for (const model of ["kling-o3/standard", "kling-3.0/pro", "kling-4.0"]) {
			const other = request({ model, namedSubjects: subjects }, { ...kling30Pair, model });
			expect([model, parseDerivedVideoRequest(other)]).toEqual([model, null]);
		}
		// An uploaded frame has no public link when the request is Reviewed.
		const local = { ...kling30Pair, frames: [slotPlaceholder(1), frames[1]] };
		for (const [namedSubjects, allowed] of [
			[undefined, true],
			[subjects, false],
		] as const) {
			const { draft } = request({
				frames: local.frames,
				...(namedSubjects && { namedSubjects }),
			});
			const live = { ...request(), key: kling30Pair, draft, derivedVideo: true };
			expect(!!resolveDerivedVideo(live as never)).toBe(allowed);
		}
	});

	test("a withdrawn source removes subjects alone", () => {
		const { subjects: offered, ...withdrawn } = row;
		expect(offered).toBeTrue();
		const rows = { ...derivedVideoRows, row: () => withdrawn };
		expect(resolve({ namedSubjects: subjects }, rows)).toBeNull();
		expect(resolve({}, rows)?.row.contract).toBe(row.contract);
	});

	test("the adapter sends subjects only under the pair's own key", async () => {
		const sent: unknown[] = [];
		const adapter = createPoyoVideo(async (_, init) => {
			sent.push(init.body);
			return Response.json({ code: 200, data: { task_id: "task-1" } });
		});
		const resolved = resolve({ namedSubjects: subjects });
		if (resolved?.provider !== "poyo") throw new Error("Missing request.");
		const { body } = resolved;
		const refused = { kind: "rejected", reason: "validation" } as const;
		expect(await adapter.submit("key", body)).toEqual(refused);
		for (const key of [
			{ ...kling30Pair, model: "kling-3.0/pro" },
			{ ...kling30Pair, operation: "first-frame-to-video" },
		])
			expect(await adapter.submit("key", body, key as never)).toEqual(refused);
		for (const patch of [
			{ kling_elements: [{ ...wire[0], name: "robot" }] },
			{ kling_elements: [{ element_input_urls: wire[0].element_input_urls }] },
			{ image_urls: frames.slice(1) },
			{ multi_shots: true },
		])
			expect(
				await adapter.submit(
					"key",
					{ ...body, input: { ...body.input, ...patch } } as never,
					kling30Pair,
				),
			).toEqual(refused);
		expect(sent).toEqual([]);
		expect(await adapter.submit("key", body, kling30Pair)).toEqual({
			kind: "accepted",
			taskId: "task-1",
		});
	});

	test("image subjects keep the price, and a video subject shows the rate alone", () => {
		const feeds = { poyo: decodePoyoPricingFeed(poyo), poyoBasis };
		const at = Date.parse(poyo.confirmedAt);
		for (const [sound, rate, total] of [
			[false, "27", "81"],
			[true, "39", "117"],
		] as const) {
			const quote = (namedSubjects?: object[]) => {
				const resolved = resolve({
					options: { duration: 3, sound },
					...(namedSubjects && { namedSubjects }),
				});
				return estimateDerivedPrice(feeds, row, resolved?.input ?? {}, at);
			};
			expect(quote()).toMatchObject({ status: "known", perRequest: total });
			expect(quote(subjects.slice(0, 1))).toEqual(quote());
			expect(quote(subjects)).toMatchObject({
				status: "unknown",
				reason: "billed-seconds-unknown",
				advertisedSecondRate: { credits: rate },
			});
		}
	});
});

describe("the job", () => {
	test("Review masks links and descriptions, and nothing Siluet keeps has them", async () => {
		await using job = await guardedJob(pair, [0, 0], undefined, media);
		const { review } = job.reviewed;
		expect(review.preview).toMatchObject({
			input: {
				kling_elements: [
					{
						name: "element_2",
						description: "[Description hidden]",
						element_input_urls: [1, 2, 3].map((n) => `[@element_2 · view ${n} URL hidden]`),
					},
					{ name: "element_4", element_input_video_urls: ["[@element_4 · video URL hidden]"] },
				],
			},
		});
		expect(review.references).toEqual([
			"@element_2 · view 1 · cast.example.org",
			"@element_2 · view 2 · cast.example.org",
			"@element_2 · view 3 · cast.example.org",
			"@element_4 · video · cast.example.org",
		]);
		expect(review.requiresConsent).toBeTrue();
		expect(review.wording.routing).toContain("Queue sends each subject’s complete links");
		for (const part of [
			"Poyo.ai confirms none of this.",
			"subjects must appear in the starting or ending frame",
			"limits video subjects to kling-video-o3 and later models",
		])
			expect(review.wording.routing).toContain(part);
		expect(review.wording.samePath).toContain("named subjects");
		expect(review.wording.price).toContain("subject’s video may affect the charge");
		expect(JSON.stringify(review)).not.toMatch(/private-view|courier/);
		expect(job.posts).toEqual([
			{ model: kling30Pair.model, input: expect.objectContaining({ kling_elements: wire }) },
		]);
		const { directory } = job.installation;
		for (const name of await readdir(directory, { recursive: true })) {
			const bytes = await readFile(join(directory, name)).catch(() => Buffer.alloc(0));
			for (const marker of ["private courier", "private-view", "cast.example.org"])
				expect([name, marker, bytes.includes(marker)]).toEqual([name, marker, false]);
		}
	});

	test("a pair without subjects reads as before", async () => {
		await using job = await guardedJob(pair);
		expect(job.reviewed.review.wording.samePath).toContain(
			"This model was not tested individually.",
		);
		expect(job.reviewed.review.wording).not.toHaveProperty("routing");
		expect(job.reviewed.review).not.toHaveProperty("references");
		expect(job.reviewed.review.requiresConsent).toBeFalse();
		expect(String((await job.row())?.contract)).not.toContain("namedSubjects");
		expect(await job.job()).not.toHaveProperty("references");
	});

	test("replay and recovery keep the names after a removal", async () => {
		await using job = await guardedJob(pair, [0, 0], undefined, media);
		const contract = String((await job.row())?.contract);
		expect(JSON.parse(contract)).toMatchObject({
			frames: ["start", "end"],
			namedSubjects: [
				[2, 3],
				[4, 1],
			],
		});
		const names = ["@element_2 · 3 views", "@element_4 · video"];
		expect((await job.job())?.references).toEqual(names);
		await job.restart();
		expect(await job.replay(true)).toEqual({ jobId: job.id });
		expect((await job.job())?.references).toEqual(names);
		expect(job.posts).toHaveLength(1);
		for (const patch of [
			{ namedSubjects: [[2, 5]] },
			{
				namedSubjects: [
					[2, 3],
					[2, 1],
				],
			},
			{ namedSubjects: [] },
			{ frames: ["start"] },
			{ references: 1 },
			{ operationKey: { ...kling30Pair, model: "kling-o3/standard" } },
		]) {
			const bad = JSON.stringify({ ...JSON.parse(contract), ...patch });
			expect([patch, contractReader(bad, "video", "poyo", kling30Pair)]).toEqual([patch, "held"]);
		}
	});

	test("a changed Kling source makes an open Review stale", async () => {
		const pages = klingSubjectPins.pages as Record<string, string>;
		const [source] = Object.keys(pages);
		const digest = pages[source];
		await using job = await guardedJob(pair, [0, 0], undefined, media);
		try {
			pages[source] = "0".repeat(64);
			// The claimed job still replays. A new claim would need a fresh Review.
			expect(await job.replay(true)).toEqual({ jobId: job.id });
			expect(await job.reviewed.reviewAgain()).not.toBe(job.reviewed.review.token.split(".")[1]);
		} finally {
			pages[source] = digest;
		}
		expect(await job.reviewed.reviewAgain()).toBe(job.reviewed.review.token.split(".")[1]);
	});
});

describe("Save", () => {
	const full = [1, 2, 3].map((n) => ({
		name: `element_${n}`,
		views: [1, 2, 3, 4].map((view) => `https://cast.example.org/${n}-${view}.png?sig=${n}`),
	}));

	test("a request with 14 links saves a distinct result and refuses each input back", async () => {
		await using job = await guardedJob(pair, [0, 0], undefined, { ...media, namedSubjects: full });
		const inputs = [...frames, ...full.flatMap(({ views }) => views)];
		expect(inputs).toHaveLength(14);
		for (const url of inputs) {
			job.serve({ url }, mp4);
			await job.refresh("status");
			expect([url, await job.shown(), job.transfers]).toEqual([url, null, []]);
		}
		expect(await job.saved()).toBeFalse();
	});

	test("the same request saves a distinct result after a restart", async () => {
		await using job = await guardedJob(pair, [0, 0], undefined, { ...media, namedSubjects: full });
		await job.restart();
		const url = "https://cdn.example.net/result.mp4?sig=1";
		job.serve({ url }, mp4);
		await job.refresh();
		expect(await job.shown()).toBe(url);
		expect((await job.state()).library).toBe("saved");
		expect(job.posts).toHaveLength(1);
	});

	const returned = {
		library: "unsupported",
		retryable: false,
		message:
			"The returned link matches a video or audio file you submitted, so Siluet didn’t save it. Check provider history.",
	};

	test("a submitted clip returned under another query is never saved", async () => {
		await using job = await guardedJob(pair, [0, 0], undefined, media);
		job.serve({ url: clip.replace("private-view", "signed-again") }, mp4);
		await job.refresh();
		expect(await job.state()).toMatchObject(returned);
		expect(job.transfers).toEqual([]);
		expect(await job.shown()).toBeNull();
		await job.restart();
		await job.refresh("status");
		expect(await job.retry()).toBeFalse();
		expect(await job.saved()).toBeFalse();
	});

	test("a redirect to the clip ends Save, and its address stays closed whatever its query", async () => {
		await using job = await guardedJob(pair, [0, 0], undefined, media);
		const first = "https://cdn.example.net/r.mp4?sig=1";
		job.serve({ url: first }, (url) =>
			url === first ? redirect(clip.replace("private-view", "signed-again")) : mp4(),
		);
		await job.refresh();
		expect(job.transfers).toEqual([first]);
		expect(await job.state()).toMatchObject(returned);
		job.serve({ url: first.replace("sig=1", "sig=2") }, mp4);
		await job.refresh("status");
		expect(await job.shown()).toBeNull();
		expect(await job.saved()).toBeFalse();
	});

	test("Download again after Remove never saves the clip under another query", async () => {
		await using job = await guardedJob(pair, [0, 0], undefined, media);
		job.serve({ url: "https://cdn.example.net/result.mp4?sig=1" }, mp4);
		await job.refresh();
		expect((await job.state()).library).toBe("saved");
		await job.remove();
		expect(await job.saved()).toBeFalse();
		job.serve({ url: clip.replace("private-view", "signed-again") }, mp4);
		await job.retry();
		expect(job.transfers).toEqual([]);
		expect(await job.shown()).not.toContain("walk.mp4");
		expect(await job.saved()).toBeFalse();
		await job.restart();
		expect(await job.saved()).toBeFalse();
	});

	test("without a clip, a redirect to an image leaves Retry download", async () => {
		const [courier] = subjects;
		await using job = await guardedJob(pair, [0, 0], undefined, {
			...media,
			namedSubjects: [courier],
		});
		const first = "https://cdn.example.net/r.mp4?sig=1";
		job.serve({ url: first }, () => redirect(cast("front")));
		await job.refresh();
		expect(await job.state()).toMatchObject({ library: "failed", retryable: true });
		job.serve({ url: first.replace("sig=1", "sig=2") }, mp4);
		expect(await job.retry()).toBeTrue();
		expect((await job.state()).library).toBe("saved");
	});
});
