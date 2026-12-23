// Seedance 2.5 Ext images, clips and audio on ToAPIs. Expected bodies follow the guide's combined
// example, written here by hand. All provider replies are fixtures.
// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5-ext/generation
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import {
	h264Aac,
	payload,
	retimeClip,
	setField,
} from "../../../../../tests/fixtures/video/mp4-boxes";
import { isExtMixed } from "../../../shared/media-catalog/seedance-ext";
import { videoQueueRowFor } from "../../../shared/media-catalog/video-queue";
import { estimateDerivedPrice } from "../../../shared/pricing/derived-estimate";
import {
	buildToapisDerivedVideoBody,
	validateDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import { type ImageJob, imageJobStore } from "../../db/image-job-store";
import { redirectExclusions, resultLinkStore } from "../../db/job-result-links";
import { providerStore } from "../../db/provider-store";
import { signingKeyChanges } from "../../db/review-signature.fixture";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { seedancePricingGuide } from "../../providers/toapis/flash-edit";
import { extMixedRow } from "../../providers/toapis/video/seedance-ext";
import { toapisVideoQueueRowFor, videoEvidenceProblem } from "../../providers/toapis/video-rows";
import { createAutoSave } from "../gallery/auto-save";
import { submitVideo } from "../jobs/providers/adapters";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import { contractReader } from "./contract";
import { frameInputProof } from "./contracts/frame-input";
import {
	createDerivedVideoQueue,
	type DerivedVideoRows,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import { reviewSigner } from "./review-signature";
import { seedVideoAccess } from "./toapis-video.fixture";

const model = "seedance-2.5-ext";
const operation = "multimodal-reference-to-video";
const key = { provider: "toapis", model, route: "POST /v1/videos/generations", operation } as const;
const endpoint = "https://api.toapis.com/v1/videos/generations";
const taskId = "tsk_vid_ext_mixed";
const credential = "fixture-ext-key";
const image = (n: number) => `https://images.example.com/${n}.png?sig=image-sentinel`;
const clip = (n: number) => `http://clips.example.org/${n}.mp4?sig=clip-sentinel#t=${n}`;
const sound = (n: number) => `https://sounds.example.net/${n}.mp3?sig=sound-sentinel`;
const list = (make: (n: number) => string, count: number) =>
	Array.from({ length: count }, (_, i) => make(i + 1));
const resultUrl = "https://cdn.example.edu/result.mp4?sig=result";
const echoMessage =
	"The returned link matches a video or audio file you submitted, so Siluet didn’t save it. Check provider history.";
const settled = { status: "settled", credits: "250", cost_usd: "1.25" };

type Draft = Record<string, unknown>;
type Item = Record<string, unknown>;
const request = (draft: Draft = {}) => ({
	operationKey: key as Record<string, string>,
	draft: {
		model,
		operation,
		prompt: "  Follow the motion of video 1.  ",
		options: { seconds: 14, size: "16:9" },
		references: [],
		referenceVideos: [clip(1)],
		...draft,
	} as Draft,
	count: 1,
	retryLimit: 0,
	acceptUnknown: false,
});
const clipOnly = request();
const soundWithImage = request({
	references: [image(1)],
	referenceVideos: undefined,
	referenceAudioUrls: [sound(1)],
});
delete soundWithImage.draft.referenceVideos;
const full = () =>
	request({
		references: list(image, 30),
		referenceVideos: list(clip, 10),
		referenceAudioUrls: list(sound, 10),
	});

const withdrawn: DerivedVideoRows = {
	...derivedVideoRows,
	row: (value) => (isExtMixed(value) ? undefined : derivedVideoRows.row(value)),
};

let now: number;
let directory: string;
let installation: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: Record<string, unknown>[];
let reads: string[];
let resolved: string[];
let transfers: string[];
let submit: () => Response | Promise<Response>;
let items: Item[];
let extra: Record<string, unknown>;
let media: (url: string) => Response | Promise<Response>;
let paused: boolean;

const mp4 = (bytes = h264Aac()) =>
	new Response(bytes, { headers: { "content-type": "video/mp4" } });
const envelope = () => ({
	id: taskId,
	object: "generation.task",
	model,
	client_business_id: posts[0]?.client_business_id,
});

async function open(source: DerivedVideoRows = derivedVideoRows) {
	const store = providerStore(installation);
	const jobs = createJobTracking(installation, store, {
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async (url, init) => {
			if (init.method === "POST") {
				expect(url).toBe(endpoint);
				posts.push(JSON.parse(String(init.body)));
				return submit();
			}
			reads.push(url.slice(endpoint.length + 1));
			return Response.json({
				...envelope(),
				status: "completed",
				expires_at: Math.floor(now / 1000) + 3600,
				billing: settled,
				result: { type: "video", data: items, ...extra },
			});
		},
		onDelivery: (id, delivery) => autoSave.deliver(id, delivery),
	});
	const autoSave = createAutoSave(installation, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		backoff: paused ? [60_000, 60_000] : [0, 0],
		transport: {
			resolve: async (host) => {
				resolved.push(host);
				return "93.184.216.34";
			},
			request: async (url, init) => {
				const link = `https://${new Headers(init.headers).get("host")}${url.pathname}${url.search}`;
				transfers.push(link);
				return media(link);
			},
		},
	});
	const queue = await createDerivedVideoQueue(
		installation,
		createVideoAccess(installation, store),
		jobs.dispatchVideo,
		{ rows: source, now: () => now, feeds: async () => ({}) },
	);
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

beforeEach(async () => {
	now = Date.parse("2026-12-22T12:00:00Z");
	posts = [];
	reads = [];
	resolved = [];
	transfers = [];
	items = [{ url: resultUrl, format: "mp4" }];
	extra = {};
	paused = false;
	submit = () => Response.json({ ...envelope(), status: "queued" });
	media = () => mp4();
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await seedVideoAccess(installation, credential, now, [model]);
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
async function restart(source?: DerivedVideoRows) {
	await runtime?.close();
	runtime = undefined;
	await installation.close();
	installation = await openRuntimeInstallation(directory);
	runtime = await open(source);
}
async function review(value: ReturnType<typeof request>) {
	const parsed = parseDerivedVideoRequest(value, "review");
	return parsed ? live().queue.review("owner", parsed) : ({ error: "unparsed" } as const);
}
/** Review, then the Queue click as the page sends it, both through the production parser. */
async function click(value: ReturnType<typeof request>) {
	const made = await review(value);
	if (!("token" in made)) throw new Error(JSON.stringify(made));
	expect(made.blockers).toEqual([]);
	const parsed = parseDerivedVideoRequest(
		{ ...value, token: made.token, acceptUnknown: true, acceptTerms: true },
		"submit",
	);
	if (!parsed) throw new Error("The click does not parse.");
	return parsed;
}
async function queued(value: ReturnType<typeof request>) {
	const claim = await live().queue.submit("owner", await click(value));
	if (!("jobId" in claim)) throw new Error(JSON.stringify(claim));
	return claim.jobId;
}
const row = async (id: string) => {
	const job = await installation.use((db) =>
		db.get<{
			state: string;
			save_hold: string | null;
			save_outcome: string | null;
			save_seconds: number;
			task_id: string | null;
			contract: string;
		}>(sql`SELECT * FROM image_job WHERE id=${id}`),
	);
	if (!job) throw new Error("No job.");
	return job;
};
const summary = async (id: string) => {
	const job = (await live().jobs.list()).find((entry) => entry.id === id);
	if (!job) throw new Error("No summary.");
	return job;
};
async function refresh(id: string, read: "refresh" | "lookup" = "refresh") {
	now += 10_000;
	await live().jobs[read](id);
	await Bun.sleep(5);
	await live().autoSave.idle();
	return summary(id);
}
/** Let every immediate try of this Save finish. */
async function idle() {
	for (let i = 0; i < 6; i++) {
		await Bun.sleep(5);
		await live().autoSave.idle();
	}
}
const shown = (id: string) =>
	installation.use((db) =>
		db.transaction((tx) =>
			resultLinkStore(installation, () => now).disclose(tx, id, { position: 1, role: "primary" }),
		),
	);
const saved = (id: string) =>
	installation.use((db) => db.get(sql`SELECT state FROM gallery_image WHERE job_id=${id}`));
/** The same file, signed again by its store. */
const renew = (link: string) => {
	const url = new URL(link);
	url.protocol = "https:";
	url.search = "?sig=renewed&expires=9";
	url.hash = "";
	return url.href;
};
const roles = (urls: string[], role: string) => urls.map((url) => ({ url, role }));

describe("the Ext operation", () => {
	test("production offers this exact key alone", async () => {
		const row = toapisVideoQueueRowFor(key);
		if (!row) throw new Error("No production row.");
		expect(row).toEqual(extMixedRow() as typeof row);
		expect(videoQueueRowFor(key)).toMatchObject({ key, references: { min: 0, max: 30 } });
		for (const other of ["seedance-2-ext", "seedance-2.5-ext-global", "seedance-2-5-flash"]) {
			expect(toapisVideoQueueRowFor({ ...key, model: other })).toBeUndefined();
			const value = request({ model: other });
			value.operationKey = { ...key, model: other };
			expect(await review(value)).toHaveProperty("error");
		}
		expect(posts).toEqual([]);
	});

	test("Review stays closed while the row is withdrawn", async () => {
		await restart(withdrawn);
		expect(await review(clipOnly)).toHaveProperty("error");
	});

	test("sends images, clips and sounds in the guide's order", async () => {
		await queued(full());
		expect(posts).toHaveLength(1);
		expect(JSON.stringify(posts[0])).toBe(
			JSON.stringify({
				seconds: 14,
				size: "16:9",
				resolution: "720p",
				disable_nsfw: false,
				model,
				prompt: "Follow the motion of video 1.",
				reference_images: list(image, 30),
				video_with_roles: roles(list(clip, 10), "reference_video"),
				audio_with_roles: roles(list(sound, 10), "reference_audio"),
				client_business_id: posts[0].client_business_id,
			}),
		);
	});

	test.each([
		["31 images", { references: list(image, 31) }],
		["11 clips", { referenceVideos: list(clip, 11) }],
		["11 sounds", { referenceAudioUrls: list(sound, 11) }],
		["an empty clip list", { referenceVideos: [] }],
		["an empty sound list", { referenceAudioUrls: [] }],
		["a blank clip", { referenceVideos: [""] }],
		["a plain HTTP image", { references: ["http://images.example.com/1.png"] }],
		["a private clip", { referenceVideos: ["http://localhost/1.mp4"] }],
		["a signed-in sound", { referenceAudioUrls: ["https://me@sounds.example.net/1.mp3"] }],
		["a clip over 2,048 bytes", { referenceVideos: [`https://a.example/${"x".repeat(2048)}`] }],
		["a staged clip", { referenceVideos: [{ kind: "file", stage: "x" }] }],
		["a clip also used as a sound", { referenceAudioUrls: [clip(1)] }],
		["an image also used as a clip", { references: [image(1)], referenceVideos: [image(1)] }],
		["15 seconds", { options: { seconds: 15, size: "16:9" } }],
		["3 seconds", { options: { seconds: 3, size: "16:9" } }],
		["31 seconds", { options: { seconds: 31, size: "16:9" } }],
		["21:9", { options: { seconds: 14, size: "21:9" } }],
		["the duration alias", { options: { seconds: 14, size: "16:9", duration: 14 } }],
		["a single sound field", { referenceAudio: sound(1) }],
		["frames", { frames: [image(1)] }],
	] as [string, Draft][])("refuses %s before a claim", async (_, draft) => {
		expect(await review(request(draft))).toHaveProperty("error");
		expect(posts).toEqual([]);
	});

	test("needs a clip or sound, and an image or clip beside a sound", async () => {
		for (const draft of [
			{ references: [image(1)] },
			{ references: [], referenceAudioUrls: [sound(1)] },
		]) {
			const value = request(draft);
			delete value.draft.referenceVideos;
			expect(await review(value)).toHaveProperty("error");
		}
		for (const seconds of [4, 16, 30])
			expect(await review(request({ options: { seconds, size: "1:1" } }))).toHaveProperty("token");
	});

	test("empty lists are left out of the body, as the composer may keep them", () => {
		const row = extMixedRow();
		if (!row) throw new Error("No row.");
		const draft = {
			...clipOnly.draft,
			references: [],
			referenceVideos: [clip(1)],
			referenceAudioUrls: [],
		};
		const checked = validateDerivedVideoDraft(row, draft);
		if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
		expect(checked.draft).not.toHaveProperty("referenceAudioUrls");
		const body = buildToapisDerivedVideoBody(row, checked.draft);
		expect(body).not.toHaveProperty("audio_with_roles");
		expect(body).not.toHaveProperty("reference_images");
		expect(validateDerivedVideoDraft(row, { ...draft, referenceVideos: [] })).toMatchObject({
			ok: false,
		});
	});

	test("only this operation and its own rate key reach its price", () => {
		const row = extMixedRow();
		if (!row) throw new Error("No row.");
		const checked = validateDerivedVideoDraft(row, clipOnly.draft);
		if (!checked.ok) throw new Error("Invalid draft.");
		const body = buildToapisDerivedVideoBody(row, checked.draft);
		const { video_with_roles: _, ...plain } = body;
		const quote = (priced: object, input: object = body) =>
			estimateDerivedPrice({} as never, { ...row, ...priced } as never, input as never, now);
		expect(quote({})).toMatchObject({ reason: "unsupported-model" });
		for (const [priced, input] of [
			[{ rateKey: model }],
			[{ rateKey: `${model}:image-reference-to-video` }],
			[{ key: { ...row.key, operation: "text-to-video" } }, plain],
			[{ key: { ...row.key, operation: "text-to-video" }, rateKey: model }],
			[{ key: { ...row.key, operation: "image-reference-to-video" } }],
			[{ key: { ...row.key, provider: "poyo" } }],
			[{ key: { ...row.key, provider: "poyo" } }, plain],
			[{ key: { ...row.key, model: "seedance-2-ext" } }, plain],
			[{}, plain],
		] as const)
			expect([priced, quote(priced, input)]).toMatchObject([
				priced,
				{ status: "unknown", reason: "unsupported-input" },
			]);
	});

	test("Review names each input without its link, states the limits and leaves the price unknown", async () => {
		const made = await review(
			request({ references: [image(1)], referenceAudioUrls: [sound(1), sound(1)] }),
		);
		if (!("token" in made)) throw new Error(JSON.stringify(made));
		expect(made.references).toEqual([
			"Reference image 1 · images.example.com",
			"Reference video 1 · clips.example.org",
			"Reference audio 1 · sounds.example.net",
			"Reference audio 2 · sounds.example.net",
		]);
		expect(made.preview).toMatchObject({
			prompt: "[Prompt hidden]",
			reference_images: ["[Reference image 1 URL hidden]"],
			video_with_roles: [{ role: "reference_video", url: "[Reference video 1 URL hidden]" }],
			audio_with_roles: [
				{ role: "reference_audio", url: "[Reference audio 1 URL hidden]" },
				{ role: "reference_audio", url: "[Reference audio 2 URL hidden]" },
			],
		});
		expect(made.quote).toMatchObject({ status: "unknown", reason: "unsupported-model" });
		expect(made.requiresConsent).toBe(true);
		const text = JSON.stringify(made.wording);
		expect(text).toContain("1 image, 1 video, 2 audio files");
		expect(text).toContain("no length, size or format for videos and audio");
		expect(text).toContain(
			"from a new address, Siluet cannot tell it from a result and may save it as the result.",
		);
		expect(text).toContain("Videos and audio use the same request");
		// “Clips” means results in this Review.
		expect(text).not.toMatch(/sounds?\b|a clip or/i);
		expect(JSON.stringify(made)).not.toContain("sentinel");
	});

	test("claims only with both acceptances and current evidence", async () => {
		const made = await click(clipOnly);
		for (const change of [{ acceptUnknown: false }, { acceptTerms: false }])
			expect(await live().queue.submit("owner", { ...made, ...change })).toEqual({
				error: "invalid",
			});
		const changed = extMixedRow();
		if (!changed) throw new Error("No row.");
		await restart({ ...derivedVideoRows, row: () => ({ ...changed, countNote: undefined }) });
		expect(await live().queue.submit("owner", made)).toEqual({ error: "stale" });
		expect(posts).toEqual([]);
	});
});

test("a changed guide, pricing page or HappyWan review holds new requests", () => {
	const row = extMixedRow();
	if (!row) throw new Error("No row.");
	expect(videoEvidenceProblem(row)).toBeNull();
	for (const change of [
		{ countNote: undefined },
		{ page: { ...row.page, sha256: "0".repeat(64) } },
		{ manyEvidence: "0".repeat(64) },
		{ mediaLimits: { image: 30, video: 11, audio: 10 } },
	])
		expect(videoEvidenceProblem({ ...row, ...change })).toContain("on hold");
	const { sha256 } = seedancePricingGuide;
	try {
		Object.assign(seedancePricingGuide, { sha256: "0".repeat(64) });
		expect(videoEvidenceProblem(row)).toContain("on hold");
	} finally {
		Object.assign(seedancePricingGuide, { sha256 });
	}
});

test("dispatch sends each Ext body only for its own operation", async () => {
	const sent: unknown[] = [];
	const adapters = {
		toapis: {
			video: {
				submit: async (_: string, body: unknown) => {
					sent.push(body);
					return { kind: "accepted", taskId };
				},
			},
		},
	} as unknown as Parameters<typeof submitVideo>[0];
	const images = { ...key, operation: "image-reference-to-video" } as const;
	const clips = { model, video_with_roles: roles([clip(1)], "reference_video") };
	const pictures = { model, reference_images: [image(1)] };
	const send = (body: { model: string }, referenceKey?: typeof key | typeof images) =>
		submitVideo(adapters, credential, {
			provider: "toapis",
			body,
			business: "siluet-1",
			objects: ["generation.task"],
			referenceKey,
		} as Parameters<typeof submitVideo>[2]);
	const refused = { kind: "rejected", reason: "validation" } as const;
	expect(await send(clips, images)).toEqual(refused);
	expect(await send(clips)).toEqual(refused);
	expect(await send({ ...clips, ...pictures }, images)).toEqual(refused);
	expect(await send(pictures, key)).toEqual(refused);
	expect(sent).toEqual([]);
	expect(await send(clips, key)).toMatchObject({ kind: "accepted" });
	expect(await send(pictures, images)).toMatchObject({ kind: "accepted" });
});

test("a job without its stored contract stays closed", () => {
	const job = { model, operation };
	expect(contractReader(null, "video", "toapis", job)).toBe("held");
	expect(contractReader("{}", "video", "toapis", job)).toBe("held");
});

describe("a lost reply", () => {
	test.each([
		["a clip alone", clipOnly, ["Reference video 1"]],
		["a sound with an image", soundWithImage, ["Reference image 1", "Reference audio 1"]],
	])("%s is found by its business ID, saved and never sent again", async (_, value, labels) => {
		submit = () => Promise.reject(new Error("socket closed"));
		const id = await queued(value);
		expect((await row(id)).state).toBe("unknown");
		await restart();
		const job = await refresh(id, "lookup");
		expect(reads).toEqual([`siluet-${id}`]);
		expect(posts).toHaveLength(1);
		expect(job).toMatchObject({ taskId, library: "saved", references: labels });
		expect(job.billing).toMatchObject({ status: "settled", credits: "250" });
		expect(transfers).toEqual([resultUrl]);
		expect((await shown(id))?.url).toBe(resultUrl);
		expect((await row(id)).save_seconds).toBe(30);
		// The stored job keeps counts, never links.
		const stored = JSON.stringify([await row(id), job]);
		for (const secret of ["sentinel", "example.org", "example.net", "images.example.com"])
			expect(stored).not.toContain(secret);
	});

	test("a reply for another request attaches nothing", async () => {
		submit = () => Promise.reject(new Error("socket closed"));
		const id = await queued(clipOnly);
		posts[0] = { ...posts[0], client_business_id: "siluet-other" };
		await refresh(id, "lookup");
		expect(reads).toEqual([`siluet-${id}`]);
		expect(await row(id)).toMatchObject({ state: "unknown", task_id: null });
	});

	test("a claimed click replays after the row is withdrawn", async () => {
		const made = await click(clipOnly);
		const claim = await live().queue.submit("owner", made);
		await restart(withdrawn);
		expect(await live().queue.submit("owner", made)).toEqual(claim);
		expect(posts).toHaveLength(1);
	});
});

describe("an input returned as the result", () => {
	const inputs = [
		["clip", clip(1)],
		["sound", sound(1)],
	] as const;
	const both = () => request({ references: [image(1)], referenceAudioUrls: [sound(1)] });

	test.each(inputs)("a %s signed again is refused when recorded", async (_, link) => {
		items = [{ url: renew(link), format: "mp4" }];
		const id = await queued(both());
		for (const again of [false, true]) {
			if (again) await restart();
			const job = again ? await summary(id) : await refresh(id);
			expect(job).toMatchObject({ taskId, library: "unsupported", message: echoMessage });
			expect(job.billing).toMatchObject({ status: "settled", credits: "250" });
			expect(await shown(id)).toBeNull();
		}
		expect(resolved).toEqual([]);
		expect(await saved(id)).toBeUndefined();
		// The explanation outlasts the link.
		now += 7_200_000;
		expect((await summary(id)).message).toBe(echoMessage);
	});

	test.each(inputs)("a redirect to a %s signed again stops before connecting", async (_, link) => {
		media = () => Response.redirect(renew(link), 302);
		const id = await queued(both());
		const job = await refresh(id);
		expect(transfers).toEqual([resultUrl]);
		expect(resolved).toEqual(["cdn.example.edu"]);
		expect(job).toMatchObject({ taskId, library: "unsupported", message: echoMessage });
		expect(job.billing).toMatchObject({ status: "settled", credits: "250" });
		expect(await shown(id)).toBeNull();

		// A new signature on the same redirector stays excluded, also after a restart.
		await restart();
		items = [{ url: `${resultUrl}-renewed`, format: "mp4" }];
		const later = await refresh(id);
		expect(later).toMatchObject({ taskId, message: echoMessage });
		expect(later.billing).toMatchObject({ status: "settled", credits: "250" });
		expect(await shown(id)).toBeNull();
		expect(transfers).toEqual([resultUrl]);
		expect(posts).toHaveLength(1);
	});

	test("a later read that returns the clip keeps the saved result and its link", async () => {
		const id = await queued(both());
		await refresh(id);
		expect((await shown(id))?.url).toBe(resultUrl);
		items = [{ url: renew(clip(1)), format: "mp4" }];
		await refresh(id);
		// The saved result stays, and the clip never replaces its link.
		expect((await shown(id))?.url).toBe(resultUrl);
		expect(await saved(id)).toEqual({ state: "saved" });
	});

	test.each(inputs)("a stored link to a %s signed again is never shown", async (kind, link) => {
		// The link is recorded under proof for other files, then the job's own proof returns.
		const id = await queued(both());
		const own = (await row(id)).contract;
		const contract = JSON.parse(own);
		const other = ["https://a.example/1", "https://b.example/2", "https://c.example/3"];
		contract.imageInput = frameInputProof(
			await reviewSigner(installation),
			id,
			key,
			other,
			contract,
		);
		const store = (value: string) =>
			installation.use((db) => db.run(sql`UPDATE image_job SET contract=${value} WHERE id=${id}`));
		await store(JSON.stringify(contract));
		items = [{ url: renew(link), format: "mp4" }];
		media = () => new Response(null, { status: 404 });
		await refresh(id);
		expect((await shown(id))?.url).toBe(renew(link));
		await store(own);
		expect([kind, await shown(id)]).toEqual([kind, null]);
		await restart();
		expect(await shown(id)).toBeNull();
	});

	test("an echoed backup link is dropped while the result is kept", async () => {
		items = [{ url: resultUrl, fallback_url: renew(sound(1)), format: "mp4" }];
		media = () => new Response(null, { status: 404 });
		const id = await queued(both());
		await refresh(id);
		expect(new Set(transfers)).toEqual(new Set([resultUrl]));
		expect((await shown(id))?.url).toBe(resultUrl);
	});

	test("other spellings of a clip's address are the clip, returned directly or as a redirector", async () => {
		const own = "http://clips.example.org:443/caf%E9//clip.mp4?sig=1";
		const spelled = (path: string) => `https://clips.example.org${path}?sig=2`;
		for (const path of ["/caf%e9/clip.mp4", "/%63af%E9/clip.mp4/", "/caf%E9%2Fclip.mp4"]) {
			posts = [];
			items = [{ url: spelled(path), format: "mp4" }];
			const id = await queued(request({ referenceVideos: [own] }));
			expect(await refresh(id)).toMatchObject({ library: "unsupported", message: echoMessage });
			expect(await shown(id)).toBeNull();
			now += 60_000;
		}
		posts = [];
		items = [{ url: "https://cdn.example.edu/r%E9/get?sig=1", format: "mp4" }];
		media = () => Response.redirect(spelled("/caf%e9/clip.mp4"), 302);
		const id = await queued(request({ referenceVideos: [own] }));
		expect(await refresh(id)).toMatchObject({ library: "unsupported", message: echoMessage });
		items = [{ url: "https://cdn.example.edu//r%e9/%67et/?sig=2", format: "mp4" }];
		await refresh(id);
		expect(await shown(id)).toBeNull();
	});

	/** Retry download, with every try it leads to. */
	async function retry(id: string) {
		now += 60_000;
		const accepted = await live().autoSave.retry(id);
		await idle();
		return accepted;
	}

	test("Retry download never follows an excluded redirector, also after a restart", async () => {
		// The backup leads to the clip and the primary is down, so Save fails and can be retried.
		const backup = "https://backup.example.edu/get?sig=1";
		items = [{ url: resultUrl, fallback_url: backup, format: "mp4" }];
		media = (link) =>
			link === resultUrl
				? new Response(null, { status: 404 })
				: Response.redirect(renew(clip(1)), 302);
		const id = await queued(both());
		await refresh(id);
		await idle();
		expect(transfers.filter((link) => link === backup)).toHaveLength(1);
		expect(transfers.filter((link) => link === resultUrl)).toHaveLength(3);
		expect(await summary(id)).toMatchObject({
			library: "failed",
			retryable: true,
			message: echoMessage,
		});
		expect((await summary(id)).billing).toMatchObject({ status: "settled", credits: "250" });

		// The provider now offers the same redirector as the result, signed again, and it serves a file.
		await restart();
		transfers = [];
		resolved = [];
		media = () => mp4();
		items = [{ url: "https://backup.example.edu/get?sig=2", format: "mp4" }];
		expect(await retry(id)).toBe(true);
		expect(await summary(id)).toMatchObject({ library: "unsupported", message: echoMessage });
		expect([transfers, resolved]).toEqual([[], []]);
		// Jobs keeps the earlier distinct link and never offers the redirector.
		expect((await shown(id))?.url).toBe(resultUrl);
		expect(await saved(id)).toBeUndefined();
	});

	test("an excluded address in the middle of a new chain stops it", async () => {
		const backup = "https://backup.example.edu/get?sig=1";
		items = [{ url: resultUrl, fallback_url: backup, format: "mp4" }];
		media = (link) =>
			link === resultUrl
				? new Response(null, { status: 404 })
				: Response.redirect(renew(sound(1)), 302);
		const id = await queued(both());
		await refresh(id);
		await idle();
		await restart();
		transfers = [];
		media = (link) =>
			link === resultUrl ? Response.redirect("https://backup.example.edu/get?sig=3", 302) : mp4();
		expect(await retry(id)).toBe(true);
		expect(transfers).toEqual([resultUrl]);
		expect(await summary(id)).toMatchObject({ library: "unsupported", message: echoMessage });
		expect(await shown(id)).toBeNull();
	});

	test("a primary that recovers is saved without the backup", async () => {
		const backup = "https://backup.example.edu/get?sig=1";
		items = [{ url: resultUrl, fallback_url: backup, format: "mp4" }];
		let down = 1;
		media = (link) =>
			link === backup
				? Response.redirect(renew(clip(1)), 302)
				: down-- > 0
					? new Response(null, { status: 404 })
					: mp4();
		const id = await queued(both());
		await refresh(id);
		await idle();
		expect(await summary(id)).toMatchObject({ library: "saved" });
		expect((await summary(id)).message).not.toBe(echoMessage);
		expect(transfers).toEqual([resultUrl, backup, resultUrl]);
	});

	test("a backup that is itself a submitted sound explains a failed Save", async () => {
		items = [{ url: resultUrl, fallback_url: renew(sound(1)), format: "mp4" }];
		media = () => new Response(null, { status: 404 });
		const id = await queued(both());
		await refresh(id);
		await idle();
		expect(await summary(id)).toMatchObject({ library: "failed", message: echoMessage });
		expect(new Set(transfers)).toEqual(new Set([resultUrl]));
	});

	test("each excluded address keeps its own reason", async () => {
		const toClip = "https://a.example.edu/get?sig=1";
		const toImage = "https://b.example.edu/get?sig=1";
		const leads = (link: string) =>
			link === toClip ? renew(clip(1)) : link === toImage ? image(1) : null;
		media = (link) => {
			const target = leads(link);
			return target ? Response.redirect(target, 302) : new Response(null, { status: 404 });
		};
		const id = await queued(both());
		// Two backups in turn, so the job stays open to Retry download.
		for (const backup of [toClip, toImage]) {
			items = [{ url: resultUrl, fallback_url: backup, format: "mp4" }];
			if (backup === toClip) await refresh(id);
			else await retry(id);
			await idle();
		}
		const general =
			"The provider did not return a video result Gallery can save. Check provider history.";
		media = () => mp4();
		transfers = [];
		items = [{ url: toImage, format: "mp4" }];
		await retry(id);
		expect(await summary(id)).toMatchObject({ library: "unsupported", message: general });
		await installation.use((db) =>
			db.run(sql`UPDATE image_job SET save_hold='failed', save_outcome=NULL WHERE id=${id}`),
		);
		items = [{ url: toClip, format: "mp4" }];
		await retry(id);
		expect(await summary(id)).toMatchObject({ library: "unsupported", message: echoMessage });
		expect(transfers).toEqual([]);
	});

	test("a dropped backup still explains the failure after a restart without it", async () => {
		paused = true;
		await restart();
		items = [{ url: resultUrl, fallback_url: renew(clip(1)), format: "mp4" }];
		media = () => new Response(null, { status: 404 });
		const id = await queued(both());
		await refresh(id);
		expect((await row(id)).save_hold).toBeNull();
		// The same primary, signed again.
		items = [{ url: `${resultUrl}-renewed`, format: "mp4" }];
		paused = false;
		now += 120_000;
		await restart();
		await idle();
		expect(await summary(id)).toMatchObject({ library: "failed", message: echoMessage });
	});

	test.each([
		["in the same session", false],
		["after a restart", true],
	])("Save tries again %s when the exclusion cannot be stored", async (_, reopened) => {
		// One minute between tries.
		paused = true;
		await restart();
		const run = (statement: string) => installation.use((db) => db.run(sql.raw(statement)));
		const refusals = {
			refuse_window: "BEFORE UPDATE ON job_result_window",
			refuse_cutoff: "BEFORE INSERT ON job_result_cutoff",
			refuse_job: "BEFORE UPDATE OF link_expires_at ON image_job",
		};
		// The result is recorded. Then nothing about its redirect can be.
		media = async () => {
			for (const [name, when] of Object.entries(refusals))
				await run(`CREATE TRIGGER ${name} ${when} BEGIN SELECT RAISE(ABORT,'refused'); END`);
			return Response.redirect(renew(clip(1)), 302);
		};
		const id = await queued(both());
		await refresh(id);
		expect(await row(id)).toMatchObject({ save_hold: null, save_outcome: null });
		expect(await shown(id)).toBeNull();
		for (const name of Object.keys(refusals)) await run(`DROP TRIGGER ${name}`);
		// The next try lands on the clip again and stores what the first could not.
		media = () => Response.redirect(renew(clip(1)), 302);
		now += 60_000;
		if (reopened) await restart();
		else await live().jobs.refresh(id);
		await idle();
		expect(await summary(id)).toMatchObject({ library: "unsupported", message: echoMessage });
		await restart();
		items = [{ url: `${resultUrl}-renewed`, format: "mp4" }];
		await refresh(id);
		expect(await shown(id)).toBeNull();
		expect(await saved(id)).toBeUndefined();
	});

	test("an exclusion that only this session knows still ends Save", async () => {
		paused = true;
		await restart();
		media = async () => {
			await installation.use(async (db) => {
				for (const [name, when] of [
					["refuse_window", "BEFORE UPDATE ON job_result_window"],
					["refuse_cutoff", "BEFORE INSERT ON job_result_cutoff"],
					["refuse_job", "BEFORE UPDATE OF link_expires_at ON image_job"],
				])
					await db.run(
						sql.raw(`CREATE TRIGGER ${name} ${when} BEGIN SELECT RAISE(ABORT,'refused'); END`),
					);
			});
			return Response.redirect(renew(clip(1)), 302);
		};
		const id = await queued(both());
		await refresh(id);
		expect(await shown(id)).toBeNull();
		// The same address would now serve another file. Nobody presses Refresh.
		media = () => mp4();
		now += 61_000;
		live().autoSave.recheck();
		await idle();
		expect(await summary(id)).toMatchObject({ library: "unsupported", message: echoMessage });
		expect(await saved(id)).toBeUndefined();
		expect(transfers).toEqual([resultUrl]);
	});

	test("Retry download is refused once the stored exclusions were swept", async () => {
		const backup = "https://backup.example.edu/get?sig=1";
		items = [{ url: resultUrl, fallback_url: backup, format: "mp4" }];
		media = (link) =>
			link === resultUrl
				? new Response(null, { status: 404 })
				: Response.redirect(renew(clip(1)), 302);
		const id = await queued(both());
		await refresh(id);
		await idle();
		expect(await summary(id)).toMatchObject({ library: "failed", retryable: true });
		// The links expire, and cleanup removes the window that held the exclusion.
		now += 3_700_000;
		await resultLinkStore(installation, () => now).sweep();
		await restart();
		transfers = [];
		media = () => mp4();
		items = [{ url: "https://backup.example.edu/get?sig=2", format: "mp4" }];
		await refresh(id);
		expect(await retry(id)).toBe(false);
		expect(await summary(id)).toMatchObject({
			library: "failed",
			retryable: false,
			message:
				"Siluet can no longer check this job’s links against your inputs, so it can’t save this video. Check provider history.",
		});
		expect(await saved(id)).toBeUndefined();
		expect(transfers).toEqual([]);
	});

	test("Save still works when the first link window could not be stored", async () => {
		await installation.use((db) =>
			db.run(
				sql.raw(
					"CREATE TRIGGER refuse_window BEFORE INSERT ON job_result_window BEGIN SELECT RAISE(ABORT,'refused'); END",
				),
			),
		);
		const id = await queued(both());
		await refresh(id);
		expect(await shown(id)).toBeNull();
		expect(await saved(id)).toEqual({ state: "saved" });
	});

	test("a damaged exclusion history withholds Save", async () => {
		paused = true;
		await restart();
		media = () => new Response(null, { status: 404 });
		const id = await queued(both());
		await refresh(id);
		const known = async () =>
			redirectExclusions(installation, (await imageJobStore(installation).get(id)) as ImageJob);
		expect((await known())?.excludes(resultUrl)).toBe(false);
		await installation.use((db) =>
			db.run(sql`UPDATE job_result_window SET history='{"entries":[]}' WHERE job_id=${id}`),
		);
		expect(await known()).toBeUndefined();
		media = () => mp4();
		now += 60_000;
		await restart();
		await idle();
		expect(await summary(id)).toMatchObject({ library: "unsupported" });
		expect(await saved(id)).toBeUndefined();
		expect(transfers).toEqual([resultUrl]);
	});

	test("a confirmed match ends Save, while a later link still appears in Jobs", async () => {
		items = [{ url: renew(clip(1)), format: "mp4" }];
		const id = await queued(both());
		await refresh(id);
		items = [{ url: resultUrl, format: "mp4" }];
		expect(await refresh(id)).toMatchObject({ library: "unsupported", retryable: false });
		expect((await shown(id))?.url).toBe(resultUrl);
		expect(await retry(id)).toBe(false);
		expect(transfers).toEqual([]);
	});

	test("a redirect to an image ends Save with the general message", async () => {
		media = () => Response.redirect(image(1), 302);
		const id = await queued(both());
		await refresh(id);
		await idle();
		const job = await summary(id);
		expect(job.library).toBe("unsupported");
		expect(job.message).not.toBe(echoMessage);
		expect(transfers).toEqual([resultUrl]);
	});

	test("an image keeps the exact comparison and the general message", async () => {
		items = [{ url: image(1), format: "mp4" }];
		const id = await queued(both());
		const job = await refresh(id);
		expect(job.library).toBe("unsupported");
		expect(job.message).not.toBe(echoMessage);
		expect(await shown(id)).toBeNull();
	});

	test.each(["last_frame_url", "fallback_last_frame_url"])(
		"an unsolicited %s withholds the links and Save",
		async (field) => {
			extra = { [field]: "https://cdn.example.edu/last.jpg" };
			const id = await queued(clipOnly);
			const job = await refresh(id);
			expect(job).toMatchObject({ taskId, library: "unsupported" });
			expect(job.message).not.toBe(echoMessage);
			expect(job.billing).toMatchObject({ status: "settled", credits: "250" });
			expect(await shown(id)).toBeNull();
			expect(transfers).toEqual([]);
		},
	);
});

test("the image operation still tells signatures apart, in echoes and in redirects", async () => {
	const images = {
		...request(),
		operationKey: { ...key, operation: "image-reference-to-video" },
		draft: {
			model,
			operation: "image-reference-to-video",
			prompt: "Follow image 1.",
			options: { seconds: 14, size: "16:9" },
			references: [image(1)],
		},
	};
	media = () => Response.redirect(image(1), 302);
	const id = await queued(images);
	await refresh(id);
	expect(await shown(id)).toBeNull();
	expect((await summary(id)).message).not.toBe(echoMessage);
	items = [{ url: `${resultUrl}-renewed`, format: "mp4" }];
	media = () => new Response(null, { status: 404 });
	await refresh(id);
	expect((await shown(id))?.url).toBe(`${resultUrl}-renewed`);
	items = [{ url: renew(image(1)), format: "mp4" }];
	await refresh(id);
	expect((await shown(id))?.url).toBe(renew(image(1)));
});

describe("the stored proof", () => {
	const edits: [string, (contract: Record<string, unknown>) => void][] = [
		["another digest", (c) => (c.rowDigest = "0".repeat(64))],
		["another revision", (c) => (c.revision = "0".repeat(64))],
		["a clip counted as a sound", (c) => (c.mediaCounts = { v: 1, image: 1, video: 0, audio: 2 })],
		["an image counted as a clip", (c) => (c.mediaCounts = { v: 1, image: 0, video: 2, audio: 1 })],
		["a missing count", (c) => (c.mediaCounts = { v: 1, image: 1, video: 1 })],
		["no counts", (c) => delete c.mediaCounts],
		["no proof", (c) => delete c.imageInput],
	];
	test.each(edits)("%s withholds media and keeps the charge", async (_, edit) => {
		const id = await queued(request({ references: [image(1)], referenceAudioUrls: [sound(1)] }));
		const contract = JSON.parse((await row(id)).contract);
		edit(contract);
		await installation.use((db) =>
			db.run(sql`UPDATE image_job SET contract=${JSON.stringify(contract)} WHERE id=${id}`),
		);
		const job = await refresh(id);
		expect(job).toMatchObject({ taskId, inputUnverified: true });
		expect(job.billing).toMatchObject({ status: "settled", credits: "250" });
		expect(await shown(id)).toBeNull();
		expect(transfers).toEqual([]);
		expect(await saved(id)).toBeUndefined();
	});
});

// The sample lasts two seconds. One tick more lengthens its edit list alone.
const limit = retimeClip(h264Aac(), 31, 2);
const edit = "moov/trak#0/edts/elst";
const over = setField(limit, edit, 8, payload(limit, edit).readUInt32BE(8) + 1);
test.each([
	["accepts 31 seconds", limit, "saved"],
	["refuses one tick more and keeps the link", over, "unsupported"],
] as const)("Save %s", async (_, bytes, library) => {
	media = () => mp4(bytes);
	const id = await queued(clipOnly);
	const job = await refresh(id);
	expect(job.library).toBe(library);
	expect(job.message).not.toBe(echoMessage);
	expect((await shown(id))?.url).toBe(resultUrl);
});

test("a refused reference names no single link and keeps the claim unsent", async () => {
	submit = () =>
		Response.json({ error: { code: "invalid_private_assets", message: clip(1) } }, { status: 400 });
	const id = await queued(clipOnly);
	const job = await summary(id);
	expect(job).toMatchObject({ state: "rejected", taskId: null });
	expect(job.message).toContain("Check that each link is public");
	expect(JSON.stringify(job)).not.toContain("sentinel");
});

test.each(signingKeyChanges)(
	"a signing key %s since Review refuses the claim before anything is sent",
	async (_, change) => {
		const accepted = await click(request());
		await installation.use((db) => db.run(sql.raw(change)));
		expect(await live().queue.submit("owner", accepted)).toMatchObject({ error: "signing-key" });
		expect(posts).toEqual([]);
		expect(await live().jobs.list()).toEqual([]);
	},
);

test("a stale Review still says so when the signing key is lost as well", async () => {
	const accepted = await click(request());
	await installation.use((db) => db.run(sql.raw("DELETE FROM image_review_key")));
	await providerStore(installation).remove("toapis");
	expect(await live().queue.submit("owner", accepted)).toMatchObject({ error: "stale" });
	expect(posts).toEqual([]);
});
