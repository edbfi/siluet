// A claimed job keeps the reference limit it was issued under. Each case claims the most
// references its operation takes, lowers today's limit, restarts and follows the same job to its
// result. All provider replies are fixtures.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { rm } from "node:fs/promises";
import poyo from "../../../../../pricing/v1/poyo.json";
import poyoBasis from "../../../../../pricing/v1/poyo-basis.json";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import * as happyWan from "../../../shared/media-catalog/happywan-reference";
import * as poyoHappyWan from "../../../shared/media-catalog/poyo-happywan";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";
import * as ext from "../../../shared/media-catalog/seedance-ext";
import * as grok from "../../../shared/media-catalog/toapis-grok-frames";
import { toapisImageLinks } from "../../../shared/media-catalog/toapis-image-links";
import * as klingOmni from "../../../shared/media-catalog/toapis-kling-omni";
import * as kling4 from "../../../shared/media-catalog/toapis-kling4";
import {
	miniVideoReferenceLimits,
	seedanceMediaWires,
} from "../../../shared/media-catalog/toapis-mini";
import { videoComposerRows } from "../../../shared/media-catalog/video-queue";
import { decodePoyoPricingFeed } from "../../../shared/pricing/poyo-feed";
import { createDerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import {
	h3ReferenceLimit,
	isH3LocalReference,
} from "../../../shared/video-studio/h3-local-references";
import { klingLimits } from "../../../shared/video-studio/kling-references";
import { seedanceReferenceKind } from "../../../shared/video-studio/seedance-references";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { parseMiniMp4 } from "../file-edit/mini-mp4";
import { parseMiniWav } from "../file-edit/mini-wav";
import { createAutoSave } from "../gallery/auto-save";
import { trial } from "../gallery/original-delivery.fixture";
import { createJobTracking } from "../jobs/tracking";
import { createVideoAccess } from "../providers/video-access";
import {
	issuedExtMixed,
	issuedKlingLimits,
	issuedMini,
	issuedReferenceLimit,
} from "./contracts/issued-references";
import {
	createDerivedVideoQueue,
	derivedVideoRows,
	parseDerivedVideoRequest,
} from "./derived-video";
import { seedVideoAccess } from "./toapis-video.fixture";

const media = "../../../shared/media-catalog";
const image = (n: number) => `https://images.example.com/${n}.png?sig=${n}`;
const audio = (n: number) => `https://sound.example.org/${n}.wav?sig=${n}`;
const list = (make: (n: number) => string, count: number) =>
	Array.from({ length: count }, (_, i) => make(i + 1));
const names = (count: number) => list((n) => `Reference image ${n}`, count);

/** Set a limit object's fields, and return how to put them back. */
function set<T extends object>(target: T, change: Partial<Record<keyof T, unknown>>) {
	const before = { ...target };
	Object.assign(target, change);
	return () => void Object.assign(target, before);
}
/** Replace a limit constant in every importer, and return how to put it back. */
function replace(path: string, original: object, change: object) {
	const exports = { ...original };
	mock.module(path, () => ({ ...exports, ...change }));
	return () => void mock.module(path, () => exports);
}

type Case = {
	key: QueueKey;
	draft: Record<string, unknown>;
	/** Lower today's limit to two images, or one clip or sound. */
	lower: () => () => void;
	labels: string[];
};
const toapis = (model: string, operation = "image-reference-to-video") =>
	({ provider: "toapis", model, route: "POST /v1/videos/generations", operation }) as QueueKey;
const poyoKey = (model: string) =>
	({
		provider: "poyo",
		model,
		route: "POST /api/generate/submit",
		operation: "reference-to-video",
	}) as QueueKey;
const lowerImages = () => set(toapisImageLinks, { max: 2 });
const lowerExt = () => replace(`${media}/seedance-ext`, ext, { extReferenceLimit: () => 2 });
const lowerKling4 = () => replace(`${media}/toapis-kling4`, kling4, { kling4ReferenceLimit: 2 });

const cases: Record<string, Case> = {
	"Poyo.ai HappyWan": {
		key: poyoKey("happywan"),
		draft: { references: list(image, 50), referenceAudio: audio(1) },
		lower: () => replace(`${media}/poyo-happywan`, poyoHappyWan, { happyWanImageLimit: 2 }),
		labels: [...names(50), "Reference audio 1"],
	},
	"ToAPIs HappyWan": {
		key: toapis("happywan", "multimodal-reference-to-video"),
		draft: { references: list(image, 50), referenceAudio: audio(1) },
		lower: () => replace(`${media}/happywan-reference`, happyWan, { happyWanReferenceLimit: 2 }),
		labels: [...names(50), "Reference audio 1"],
	},
	"Mini images": {
		key: toapis("seedance-2-mini"),
		draft: { references: list(image, 9) },
		lower: lowerImages,
		labels: names(9),
	},
	"Mini clips": {
		key: toapis("seedance-2-mini", "video-reference-to-video"),
		draft: { references: list(image, 3) },
		lower: () => set(miniVideoReferenceLimits, { max: 1 }),
		labels: list((n) => `Video reference ${n}`, 3),
	},
	"Mini images with audio": {
		key: toapis("seedance-2-mini", "multimodal-reference-to-video"),
		draft: { references: list(image, 9), referenceAudioUrls: list(audio, 3) },
		lower: () => {
			const undo = [
				lowerImages(),
				set(seedanceMediaWires.image, { documentedMax: 2 }),
				set(seedanceMediaWires.audio, { documentedMax: 1 }),
			];
			return () => {
				for (const restore of undo) restore();
			};
		},
		labels: [...names(9), ...list((n) => `Audio reference ${n}`, 3)],
	},
	"Kling 4.0 combined": {
		key: poyoKey("kling-4.0"),
		draft: {
			references: [image(1)],
			startImage: image(2),
			subjects: [list((n) => image(n + 10), 4), list((n) => image(n + 20), 4)],
		},
		lower: () => set(klingLimits, { links: 2 }),
		labels: ["Reference image 1", "@Element1 · 4 views", "@Element2 · 4 views"],
	},
	"ToAPIs Kling 4.0": {
		key: toapis("kling-4.0"),
		draft: { references: list(image, 10) },
		lower: lowerKling4,
		labels: names(10),
	},
	"ToAPIs Kling 4.0 Flash": {
		key: toapis("kling-4.0-flash"),
		draft: { references: list(image, 10) },
		lower: lowerKling4,
		labels: names(10),
	},
	"Kling v3 Omni": {
		key: toapis("kling-v3-omni"),
		draft: {
			references: list(image, 7),
			prompt: list((n) => `<<<image_${n}>>>`, 7).join(" "),
		},
		lower: () => replace(`${media}/toapis-kling-omni`, klingOmni, { klingOmniReferenceLimit: 2 }),
		labels: names(7),
	},
	Grok: {
		key: toapis("grok-video-1.5"),
		draft: { references: list(image, 7) },
		lower: () => replace(`${media}/toapis-grok-frames`, grok, { grokReferenceLimit: 2 }),
		labels: names(7),
	},
	HappyHorse: {
		key: toapis("happyhorse-1.1"),
		draft: { references: list(image, 9) },
		lower: lowerImages,
		labels: names(9),
	},
	"Seedance 2 Ext": {
		key: toapis("seedance-2-ext"),
		draft: { references: list(image, 9) },
		lower: lowerExt,
		labels: names(9),
	},
	"Seedance 2.5 Ext": {
		key: toapis("seedance-2.5-ext"),
		draft: { references: list(image, 30) },
		lower: lowerExt,
		labels: names(30),
	},
};

let now: number;
let directory: string;
let installation: RuntimeInstallation;
let runtime: Awaited<ReturnType<typeof open>> | undefined;
let posts: Record<string, unknown>[];
let undo: (() => void) | undefined;
const result = "https://cdn.example.net/result.mp4?sig=result";

async function open(rows = derivedVideoRows) {
	const store = providerStore(installation);
	const jobs = createJobTracking(installation, store, {
		now: () => now,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async (url, init) => {
			if (url.endsWith("/api/user/balance"))
				return Response.json({ code: 200, data: { credits_amount: 10 } });
			const post = init.method === "POST";
			if (post) posts.push(JSON.parse(String(init.body)));
			if (url.includes("poyo"))
				return Response.json({
					code: 200,
					data: post
						? { task_id: "task-1" }
						: {
								task_id: "task-1",
								status: "finished",
								credits_amount: 5,
								files: [{ file_type: "video", file_url: result }],
							},
				});
			const { model, client_business_id } = posts[0];
			return Response.json({
				id: "task-1",
				object: post && model === "happyhorse-1.1" ? "video" : "generation.task",
				model,
				...(client_business_id !== undefined && { client_business_id }),
				status: post ? "queued" : "completed",
				...(!post && {
					expires_at: Math.floor(now / 1000) + 3600,
					billing: { status: "settled", credits: "5", cost_usd: "0.025" },
					result: { type: "video", data: [{ url: result, format: "mp4" }] },
				}),
			});
		},
		onDelivery: (id, delivery) => autoSave.deliver(id, delivery),
	});
	const autoSave = createAutoSave(installation, {
		readForSave: jobs.readForSave,
		readability: store.jobReadability,
		now: () => now,
		captureLimits: trial,
		transport: {
			resolve: async () => "93.184.216.34",
			request: async () => new Response(h264Aac(), { headers: { "content-type": "video/mp4" } }),
		},
	});
	const queue = await createDerivedVideoQueue(
		installation,
		createVideoAccess(installation, store),
		jobs.dispatchVideo,
		{ rows, now: () => now, feeds: async () => ({ poyo: decodePoyoPricingFeed(poyo), poyoBasis }) },
	);
	await jobs.resume();
	autoSave.start();
	return {
		jobs,
		autoSave,
		queue,
		async close() {
			await jobs.close();
			await autoSave.close();
		},
	};
}

beforeEach(async () => {
	now = Date.parse(poyo.confirmedAt);
	posts = [];
	directory = await createOwnerDirectory();
	installation = await openRuntimeInstallation(directory);
	await providerStore(installation).save("poyo", "fixture-key", now, false, 0);
	await seedVideoAccess(
		installation,
		"fixture-key",
		now,
		Object.values(cases).map(({ key }) => key.model),
	);
	runtime = await open();
});
afterEach(async () => {
	undo?.();
	undo = undefined;
	await runtime?.close();
	runtime = undefined;
	await installation.close();
	await rm(directory, { recursive: true, force: true });
});

const live = () => {
	if (!runtime) throw new Error("No runtime.");
	return runtime;
};
const request = ({ key, draft }: Case) => {
	const row = derivedVideoRows.row(key);
	if (!row) throw new Error("Missing row.");
	const { references: _, ...base } = createDerivedVideoDraft(row, "A calm sea");
	return {
		operationKey: key,
		draft: { ...base, ...draft },
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
};
async function review(value: ReturnType<typeof request>) {
	const input = parseDerivedVideoRequest(value);
	return input && live().queue.review("owner", input);
}
/** The Queue click for a Review, as its own page would send it, read from the wire again. */
async function click(value: ReturnType<typeof request>) {
	const reviewed = await review(value);
	if (!reviewed || !("token" in reviewed)) throw new Error(JSON.stringify(reviewed));
	expect(reviewed.blockers).toEqual([]);
	const wire = {
		...value,
		token: reviewed.token,
		acceptUnknown: reviewed.requiresConsent,
		...("requiresTerms" in reviewed && { acceptTerms: true }),
		...(reviewed.requiresAcknowledgement && { acknowledgeD4: true }),
	};
	return async () => {
		const input = parseDerivedVideoRequest(wire, "submit");
		return input ? live().queue.submit("owner", input) : "refused by the parser";
	};
}

for (const [name, entry] of Object.entries(cases))
	test.each(["unchanged", "lowered"])(
		`${name}: a claimed job survives when its limit is %s`,
		async (limit) => {
			const lowered = limit === "lowered";
			const value = request(entry);
			const unused = await click(value);
			const queue = await click(value);
			const claim = await queue();
			if (typeof claim === "string" || !("jobId" in claim)) throw new Error(JSON.stringify(claim));
			const id = claim.jobId;

			if (lowered) undo = entry.lower();
			await runtime?.close();
			await installation.close();
			installation = await openRuntimeInstallation(directory);
			// A lower limit reaches new claims through the row.
			const { row, ...rows } = derivedVideoRows;
			runtime = await open({
				...rows,
				row: (key) => {
					const found = row(key);
					return lowered && found?.references
						? { ...found, references: { ...found.references, max: 2 } }
						: found;
				},
			});

			const seen: Record<string, unknown> = { replay: await queue() };
			seen.labels = (await live().jobs.list())[0]?.references;
			now += 15_000;
			await live().jobs.refresh(id);
			await Bun.sleep(5);
			await live().autoSave.idle();
			const job = (await live().jobs.list())[0];
			Object.assign(seen, {
				state: job?.state,
				billing: job?.billing?.status,
				library: job?.library,
			});
			expect(seen).toEqual({
				replay: { jobId: id },
				labels: entry.labels,
				state: "completed",
				billing: expect.stringMatching(/reported|settled/),
				library: "saved",
			});
			expect(posts).toHaveLength(1);
			if (lowered) {
				expect(await unused()).toEqual({ error: "stale" });
				expect(await review(value)).toEqual({ error: "invalid" });
				expect(posts).toHaveLength(1);
			}
		},
	);

test("no operation offers more than its issued limit", () => {
	const rows = videoComposerRows.filter((row) => row.references);
	expect(rows.length).toBeGreaterThan(30);
	expect(rows.filter(({ key }) => ext.isExtReference(key)).length).toBeGreaterThan(1);
	expect(rows.filter(({ key }) => isH3LocalReference(key))).toHaveLength(1);
	for (const { key, references } of rows) {
		if (ext.isExtMixed(key)) {
			expect(references?.max).toBe(ext.extMixedLimits.image);
			for (const medium of ["image", "video", "audio"] as const)
				expect(issuedExtMixed[medium]).toBeGreaterThanOrEqual(ext.extMixedLimits[medium]);
			continue;
		}
		const mixed = seedanceReferenceKind(key) === "image-audio";
		expect(issuedReferenceLimit(key) + (mixed ? issuedMini.audio : 0)).toBeGreaterThanOrEqual(
			references?.max ?? Infinity,
		);
		if (ext.isExtReference(key))
			expect([key.model, ext.issuedExtLimit(key.model, references?.max)]).toEqual([
				key.model,
				true,
			]);
		if (isH3LocalReference(key))
			expect(h3ReferenceLimit).toBeGreaterThanOrEqual(references?.max ?? Infinity);
	}
	for (const medium of ["image", "video", "audio"] as const)
		expect(issuedMini[medium]).toBeGreaterThanOrEqual(seedanceMediaWires[medium].documentedMax);
	for (const limit of ["images", "subjects", "views", "assets", "links"] as const)
		expect(issuedKlingLimits[limit]).toBeGreaterThanOrEqual(klingLimits[limit]);
});

test("a claimed click with local Mini files is still read after its limits are lowered", () => {
	const stage = {
		draft: crypto.randomUUID(),
		handle: crypto.randomUUID(),
		digest: "a".repeat(64),
		size: 1000,
		transform: "none",
		generation: 1,
		deadline: 500,
	};
	const file = (stage: object) => ({ kind: "file", stage });
	const clips = request(cases["Mini clips"]);
	const mixed = request(cases["Mini images with audio"]);
	const { referenceAudioUrls: _, ...draft } = mixed.draft as Record<string, unknown>;
	const read = () => [
		parseMiniMp4(
			{
				...clips,
				draft: { ...clips.draft, references: Array(3).fill(file({ ...stage, mime: "video/mp4" })) },
			},
			"submit",
		),
		parseMiniWav(
			{
				...mixed,
				draft: { ...draft, references: [...list(image, 9), file({ ...stage, mime: "audio/wav" })] },
			},
			"submit",
		),
	];
	const before = read();
	expect(before.map((live) => live?.slots.length)).toEqual([3, 10]);
	undo = cases["Mini images with audio"].lower();
	const video = cases["Mini clips"].lower();
	try {
		expect(read()).toEqual(before);
	} finally {
		video();
	}
});
