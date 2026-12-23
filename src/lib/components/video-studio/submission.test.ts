import { describe, expect, test } from "bun:test";
import {
	type DerivedVideoRequest,
	parseDerivedVideoRequest,
} from "#lib/server/services/queue/derived-video/request.ts";
import {
	derivedVideoRows,
	resolveQueueVideo,
} from "#lib/server/services/queue/derived-video/rows.ts";
import { videoQueueRowFor } from "#lib/shared/media-catalog/video-queue.ts";
import {
	checkVideoFields,
	createDerivedVideoDraft,
} from "#lib/shared/video-studio/derived-video.ts";
import { referenceHints } from "#lib/shared/video-studio/reference-hints.ts";
import { splitReferences, videoBody } from "./submission.ts";

const key = {
	provider: "toapis",
	model: "seedance-2.5-ext",
	route: "POST /v1/videos/generations",
	operation: "multimodal-reference-to-video",
} as const;
const image = (n: number) => `https://images.example.com/${n}.png`;
const clip = (n: number) => `http://clips.example.org/${n}.mp4?sig=${n}#t=${n}`;
const sound = (n: number) => `https://sounds.example.net/${n}.mp3`;
const list = (make: (n: number) => string, count: number) =>
	Array.from({ length: count }, (_, i) => make(i + 1));

/** What the composer shows, sends and the server then builds from one page state. */
function compose(
	images: string[],
	clips: string[],
	sounds: string[],
	seconds = 4,
	prompt = "Follow video 1.",
) {
	const row = videoQueueRowFor(key);
	const rules = referenceHints.lists[`${key.model} ${key.operation}`];
	if (!row || !rules) throw new Error("The composer has no such operation.");
	const values = [...images, ...clips, ...sounds];
	const draft = createDerivedVideoDraft(row, prompt);
	const options = { ...draft.options, seconds };
	const { errors } = checkVideoFields(
		row,
		{ ...draft, options, ...splitReferences(values, clips.length, sounds.length) },
		rules,
	);
	const sent = JSON.parse(
		videoBody(
			{
				queue: false,
				editor: undefined,
				reviewed: null,
				accepted: { acceptUploadCost: false, acceptUnknown: false },
			},
			{ at: () => null },
			{
				row,
				prompt: draft.prompt,
				options,
				frames: {},
				frameFiles: [],
				references: values,
				referenceFiles: [],
				localVideo: false,
				clipCount: clips.length,
				soundCount: sounds.length,
			},
		),
	);
	const parsed = parseDerivedVideoRequest(sent, "review") as DerivedVideoRequest | null;
	const resolved = parsed && resolveQueueVideo(parsed, derivedVideoRows, "review");
	return { errors, draft: sent.draft, body: resolved?.body as Record<string, unknown> | undefined };
}

describe("Seedance 2.5 Ext images, videos and audio in the composer", () => {
	test("starts at 4 seconds and 16:9 with no links", () => {
		const row = videoQueueRowFor(key);
		if (!row) throw new Error("No row.");
		expect(createDerivedVideoDraft(row)).toMatchObject({
			options: { seconds: 4, size: "16:9" },
			references: [],
		});
	});

	test.each([
		["a clip alone", 0, 1, 0],
		["a sound with an image", 1, 0, 1],
		["a sound with a clip", 0, 1, 1],
		["every kind at its limit", 30, 10, 10],
	])("%s passes the composer and reaches the wire by role", (_, images, clips, sounds) => {
		const made = compose(list(image, images), list(clip, clips), list(sound, sounds));
		expect(made.errors).toEqual({});
		expect(Object.keys(made.draft)).toEqual([
			"model",
			"operation",
			"prompt",
			"options",
			"references",
			...(clips ? ["referenceVideos"] : []),
			...(sounds ? ["referenceAudioUrls"] : []),
		]);
		expect(made.body).toEqual({
			seconds: 4,
			size: "16:9",
			resolution: "720p",
			disable_nsfw: false,
			model: key.model,
			prompt: "Follow video 1.",
			...(images && { reference_images: list(image, images) }),
			...(clips && {
				video_with_roles: list(clip, clips).map((url) => ({ url, role: "reference_video" })),
			}),
			...(sounds && {
				audio_with_roles: list(sound, sounds).map((url) => ({ url, role: "reference_audio" })),
			}),
		});
	});

	const count = "Use up to 30 images, 10 videos and 10 audio files.";
	const media = "Add a reference video or audio.";
	const alone = "Add an image or a video beside the audio.";
	const fifteen = "15 seconds is unavailable with videos or audio. Choose another duration.";
	const unicode = "Enter valid Unicode text.";
	const repeated = "Use a different link for each kind of reference.";
	test.each([
		["nothing", [], [], [], 4, { references: "Add a reference video or audio." }],
		["images alone", [image(1)], [], [], 4, { references: "Add a reference video or audio." }],
		[
			"a sound alone",
			[],
			[],
			[sound(1)],
			4,
			{ references: "Add an image or a video beside the audio." },
		],
		["31 images", list(image, 31), [clip(1)], [], 4, { references: count }],
		["11 clips", [], list(clip, 11), [], 4, { references: count }],
		["11 sounds", [image(1)], [], list(sound, 11), 4, { references: count }],
		["15 seconds", [], [clip(1)], [], 15, { seconds: fifteen }],
		["15 seconds with empty lists", [], [], [], 15, { seconds: fifteen, references: media }],
		[
			"15 seconds with a sound alone",
			[],
			[],
			[sound(1)],
			15,
			{ seconds: fifteen, references: alone },
		],
		[
			"an image reused as a sound",
			[image(1)],
			[clip(1)],
			[image(1)],
			4,
			{ "reference-3": repeated },
		],
		[
			"half a character in an image",
			[`${image(1)}\ud800`],
			[clip(1)],
			[],
			4,
			{ "reference-1": unicode },
		],
		[
			"half a character in a clip",
			[image(1)],
			[`${clip(1)}\ud800`],
			[],
			4,
			{ "reference-2": unicode },
		],
		[
			"half a character in a sound",
			[],
			[clip(1)],
			[`${sound(1)}\udc00`],
			4,
			{ "reference-2": unicode },
		],
		["an image reused as a clip", [image(1)], [image(1)], [], 4, { "reference-2": repeated }],
		["a clip reused as a sound", [image(1)], [clip(1)], [clip(1)], 4, { "reference-3": repeated }],
		[
			"an HTTP image",
			["http://images.example.com/1.png"],
			[clip(1)],
			[],
			4,
			{ "reference-1": expect.stringContaining("public HTTPS URL") },
		],
		[
			"an empty clip",
			[image(1)],
			[""],
			[],
			4,
			{ "reference-2": expect.stringContaining("video URL") },
		],
		[
			"an empty sound",
			[image(1)],
			[],
			[""],
			4,
			{ "reference-2": expect.stringContaining("audio URL") },
		],
	] as [string, string[], string[], string[], number, Record<string, unknown>][])(
		"%s is explained beside its field and refused by the server",
		(_, images, clips, sounds, seconds, errors) => {
			const made = compose(images, clips, sounds, seconds);
			expect(made.errors as Record<string, unknown>).toEqual(errors);
			expect(made.body).toBeUndefined();
			// Every link and the duration stay as entered.
			expect(made.draft.references).toEqual(images);
			expect(made.draft.options.seconds).toBe(seconds);
		},
	);

	test("half a character in the prompt is explained and refused", () => {
		const made = compose([], [clip(1)], [], 4, "Follow \ud800 video 1.");
		expect(made.errors).toEqual({ prompt: unicode });
		expect(made.body).toBeUndefined();
	});
});
