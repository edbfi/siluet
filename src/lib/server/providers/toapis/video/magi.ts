import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import {
	type QueueKey,
	type RecordedVideoField,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../../shared/media-catalog/queue-row";
import { magiComposers } from "../../../../shared/media-catalog/toapis/video/magi";
import type { DerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import { errorGuide } from "../error-guide";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";

// Independent of the current drift pins. Catalog 202, errors 55–59 and 70.
// https://docs.toapis.com/docs/en/api-reference/videos/magi-2/generation.md
const reviewed = "2026-12-14";
const catalog = "943039cf7ec7a37211bf6dfc71f4e5b2a38ce6219d4529abfd68cede60f7d318";
const generation = "28e6d67afe16661511ff714f1ef85beb2a4c4a84513d94a248c05cbd1612c8a3";
const errors = "73bdf2e2257cdfcbf1bad06ed16c5b53f17e95a9fe70c7c10bcec239b5c80e1a";
const statusGuide = "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63";

const recorded: readonly RecordedVideoField[] = [
	{
		wire: "image_urls",
		type: "string[]",
		maxItems: 1,
		reason: "another operation's media",
		line: 105,
		quote: "exactly `1` image URL used as the first frame",
	},
	{
		wire: "last_frame_url",
		type: "string",
		reason: "another operation's media",
		line: 112,
		quote: "specifying the ending frame",
	},
	{
		wire: "video_urls",
		type: "string[]",
		maxItems: 5,
		reason: "another operation's media",
		line: 118,
		quote: "Reference video public HTTP(S) URLs (MP4 / MOV)",
	},
	{
		wire: "audio_urls",
		type: "string[]",
		maxItems: 5,
		reason: "another operation's media",
		line: 125,
		quote: "Reference audio public HTTP(S) URLs (MP3 / WAV)",
	},
	{
		wire: "client_business_id",
		type: "string",
		reason: "business identifier",
		line: 132,
		quote: "can be used to look up the task through the same status endpoint",
	},
	{
		wire: "webhook",
		type: "string",
		reason: "callback",
		line: 136,
		quote: "Optional ToAPIs task-completion callback URL",
	},
	{
		wire: "callback_url",
		type: "string",
		reason: "alias",
		line: 136,
		quote: "`callback_url` is also accepted",
	},
];

const digest = (descriptor: unknown) =>
	createHash("sha256").update(canonicalJson(descriptor)).digest("hex");
// Rule 1 was reviewed separately for each operation. Generation 143 forbids n.
// Status 395–397 gives an array, 501 reads the first item. Require exactly one.
const notes = (
	["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"] as const
).map((operation) => {
	const key = {
		provider: "toapis",
		model: "magi-2",
		route: "POST /v1/videos/generations",
		operation,
	} as const;
	return {
		key,
		countNote: { key, page: generation, reviewed, statusGuide },
		...(operation !== "text-to-video" && {
			ratioNote: { key, page: generation, reviewed, lines: [25, 26, 72, 80] as const },
		}),
	};
});

export const magiCandidates = magiComposers.map(({ frames, ...composer }) => {
	const { key } = composer;
	const slots = frames?.map(({ role }) =>
		role === "start"
			? {
					role,
					wire: "image_urls",
					index: 0,
					quote: "exactly `1` image URL used as the first frame",
				}
			: { role, wire: "last_frame_url", quote: "specifying the ending frame" },
	);
	const descriptor = {
		...notes.find((note) => sameQueueKey(key, note.key)),
		...composer,
		catalog,
		errors,
		page: { sha256: generation, accessed: reviewed },
		count: null,
		fixed: {
			resolution: "1080p",
			video_generation_mode: frames ? "first_frame_image_to_video" : "text_to_video",
		},
		recorded: recorded.filter(({ wire }) => !slots?.some((slot) => slot.wire === wire)),
		...(slots && { frames: slots }),
		save: { seconds: 30, basis: "provider", quote: "any whole number from `4` to `30`" },
		d4: { d4: "closed-absent", closedBy: "api" },
		formats: ["mp4"],
		rateKey: frames ? `${key.model}:${key.operation}` : key.model,
		basis: generation,
	} as const;
	return Object.freeze({ ...descriptor, contract: digest(descriptor) });
}) satisfies readonly VideoQueueRow[];

export function magiDescriptorFor(key: QueueKey) {
	return magiCandidates.find((item) => sameQueueKey(item.key, key));
}

export function magiEvidenceProblem(
	row: VideoQueueRow,
	currentStatus: string = videoStatusGuide.sha256,
) {
	const { contract, ...descriptor } = row;
	const candidate = magiDescriptorFor(row.key);
	const current = inventory.text.find((entry) => entry.model === row.key.model);
	const pending = (source: string) =>
		`Queue is blocked for MAGI-2 until Siluet reviews the ToAPIs ${source}.`;
	if (current?.disposition !== "covered" || current.sha256 !== generation)
		return pending("generation page");
	if (sources.pages.catalog.sha256 !== catalog) return pending("model catalog");
	if (currentStatus !== statusGuide) return pending("video status guide");
	if (errorGuide.sha256 !== errors) return pending("errors guide");
	if (
		!candidate?.countNote?.key ||
		!sameQueueKey(candidate.countNote.key, row.key) ||
		(candidate.frames &&
			(!candidate.ratioNote?.key ||
				!sameQueueKey(candidate.ratioNote.key, row.key) ||
				candidate.ratioNote.page !== generation)) ||
		row.countNote?.statusGuide !== statusGuide ||
		row.countNote.page !== generation ||
		contract !== candidate.contract ||
		digest(descriptor) !== contract
	)
		return "MAGI-2 requires current evidence for this operation.";
	return null;
}

// Compare the serialized body with the validated draft, independently of the
// shared emitter. Only the adapter may add the reserved business ID.
export function magiBodyProblem(
	row: VideoQueueRow,
	body: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	const { aspect_ratio, duration, generate_audio, seed } = draft.options;
	const [start, end] = draft.frames ?? [];
	return !isDeepStrictEqual(JSON.parse(JSON.stringify(body)), {
		model: "magi-2",
		video_generation_mode: row.frames ? "first_frame_image_to_video" : "text_to_video",
		prompt: draft.prompt,
		resolution: "1080p",
		aspect_ratio,
		duration,
		generate_audio,
		// JSON writes both signs of zero as 0. Keep every other value and type exact.
		...(seed !== undefined && { seed: seed === 0 ? 0 : seed }),
		...(row.frames && { image_urls: [start] }),
		...(row.frames?.length === 2 && { last_frame_url: end }),
	});
}
