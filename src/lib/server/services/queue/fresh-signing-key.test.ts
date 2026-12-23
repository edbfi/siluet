// A claim seals its inputs so that Siluet can later tell a result from them. A seal made with a key
// that was lost or replaced can never be checked. All provider replies are fixtures.
import { describe, expect, test } from "bun:test";
import type { DerivedVideoDraft } from "../../../shared/video-studio/derived-video";
import { signingKeyChanges } from "../../db/review-signature.fixture";
import { guardedJob, type VideoKey } from "../gallery/excluded-links.fixture";
import { signingKeyRefusals } from "./contracts/sealed-input";
import { queueResponse } from "./draft-http";

const toapis = (model: string, ...operations: string[]) =>
	operations.map(
		(operation) =>
			({ provider: "toapis", model, route: "POST /v1/videos/generations", operation }) as VideoKey,
	);
const poyo = (model: string, operation: string) =>
	({ provider: "poyo", model, route: "POST /api/generate/submit", operation }) as VideoKey;
const start = "first-frame-to-video";
const images = "image-reference-to-video";

/** Representatives of each family whose claim seals something, not every such operation. */
const sealed = [
	...toapis("wan2.6", start, "text-to-video"),
	...toapis("seedance-2-ext", images),
	...toapis("seedance-2.5-ext", images),
	...toapis("grok-video-1.5", start, "first-and-last-frame-to-video", images),
	...toapis("kling-4.0", images),
	...toapis("kling-4.0-flash", start, images),
	...toapis("kling-v3-omni", start, "first-and-last-frame-to-video", images),
	...toapis("gemini-omni-flash-preview-official", start),
	...toapis("gemini-omni-1.1-flash-preview-official", start),
	...toapis("seedance-2-mini", "video-reference-to-video"),
	"ToAPIs edit" as const,
	...toapis("happywan", start, "text-to-video"),
	poyo("happywan", start),
	poyo("h3-max", "reference-to-video"),
	poyo("seedance-2.5", "text-to-video"),
];

type Case = [name: string, key: (typeof sealed)[number], extra?: Partial<DerivedVideoDraft>];
const named: Case[] = [
	...sealed.map(
		(key): Case => [
			typeof key === "string" ? key : `${key.provider} ${key.model} ${key.operation}`,
			key,
		],
	),
	[
		"poyo kling-3.0/standard pair with named subjects",
		poyo("kling-3.0/standard", "first-and-last-frame-to-video"),
		{
			prompt: "@element_1 hands a parcel to @element_2",
			namedSubjects: [
				{
					name: "element_1",
					description: "a courier",
					views: ["front", "side"].map((view) => `https://cast.example.org/${view}.png?sig=1`),
				},
				{ name: "element_2", clip: "https://cast.example.org/walk.mp4?sig=1" },
			],
		},
	],
];

describe.each(named)("%s", (_, key, extra) => {
	test.each(signingKeyChanges)(
		"a signing key %s since Review refuses the claim before anything is sent",
		async (_, beforeClaim, refusal) => {
			await expect(guardedJob(key, [0, 0], { beforeClaim }, extra)).rejects.toThrow(
				JSON.stringify({ ...signingKeyRefusals[refusal], posts: 0, jobs: 0 }),
			);
		},
	);

	test.each(signingKeyChanges)(
		"a signing key %s after the claim ends the job before its request is sent",
		async (_, beforeSend) => {
			await using job = await guardedJob(key, [0, 0], { beforeSend }, extra);
			expect(job.posts).toEqual([]);
			expect(await job.row()).toMatchObject({
				state: "rejected",
				skipped: "interrupted",
				task_id: null,
			});
		},
	);

	// HappyWan seals the task as well, so it cannot accept one without the key.
	const accepts = typeof key === "string" || key.model !== "happywan";
	test(`a signing key lost while the request is sent ${accepts ? "keeps the task" : "leaves the job uncertain"}`, async () => {
		await using job = await guardedJob(key, [0, 0], { duringSend: signingKeyChanges[0][1] }, extra);
		expect(job.posts).toHaveLength(1);
		expect(await job.row()).toMatchObject(
			accepts ? { state: "waiting", task_id: job.taskId } : { state: "unknown", task_id: null },
		);
	});

	test("an unchanged key sends the request once", async () => {
		await using job = await guardedJob(key, [0, 0], {}, extra);
		expect(job.posts).toHaveLength(1);
		expect(JSON.stringify(job.posts)).toContain(extra?.namedSubjects ? "kling_elements" : "model");
		expect(await job.replay()).toEqual({ jobId: job.id });
	});
});

test.each([
	[
		"replaced",
		"Nothing was sent. Siluet’s signing key changed. Restart Siluet, then review the request again.",
	],
	[
		"unreadable",
		"Nothing was sent. Siluet’s signing key cannot be read. Restore the installation backup before you restart Siluet.",
	],
] as const)(
	"a %s key reaches the page with its sentence, as a temporary failure",
	async (why, refused) => {
		const response = queueResponse(signingKeyRefusals[why]);
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: "signing-key", refused });
	},
);
