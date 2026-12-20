import { isDeepStrictEqual } from "node:util";
import { isH3Frame } from "../../../../shared/media-catalog/h3-frames";
import {
	type QueueKey,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../../shared/media-catalog/queue-row";
import { h3FrameComposers } from "../../../../shared/media-catalog/toapis/video/h3-frames";
import type { DerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import { statedShape } from "../../../../shared/video-studio/frame-shape";
import { containerNoteProblem } from "../container-notes";
import { countNoteProblem, countNotes } from "../count-notes";
import inventory from "../video-rows-inventory.json";
import { admitted, media } from "./contract";
import {
	contractDigest,
	frameCatalog,
	frameErrors,
	frameEvidenceChanged,
	frameStatus,
	reference,
} from "./frame-evidence";

/**
 * The MiniMax H3 family (rule 3): one page for four IDs, each with `client_business_id` lookup on
 * the status route (158–160) and a `generation.task` acknowledgement (306–312, 328). Each ID's own
 * paid check settled MP4. `disable_nsfw` is declared with eligibility wording (186–197). Max alone
 * takes `metadata.extra.prompt_expansion_mode` (172–180) and refuses `seed` (156).
 */
// https://docs.toapis.com/docs/en/api-reference/videos/minimax-h3/generation
const h3Contract = (model: string, minSeconds: number) => {
	const max = model === "MiniMax-H3-Max";
	return admitted(
		model,
		"82b777cdef26df159938ce3fa9f602e21faf26f5341872701fdc8f0cb0e688e3",
		{
			seconds: 15,
			quote: max
				? "`MiniMax-H3-Max` and `MiniMax-H3-Max-Turbo` accept integer values from `5` through `15`."
				: "`MiniMax-H3`, `MiniMax-H3-Highspeed`, and `MiniMax-H3-Lite` accept `4` through `15`",
		},
		{
			fixed: { disable_nsfw: false },
			d4: { d4: "declared" },
			accountRegion: true,
			containerChecked: true,
			recorded: [
				{
					wire: "seconds",
					type: "integer",
					default: 5,
					range: { min: minSeconds, max: 15 },
					reason: "alias",
					line: 52,
					quote: "Compatible `seconds` string/integer alias is also accepted.",
				},
				media("image_urls", "string[]", 83, "Image URL array for compatibility."),
				media("image_with_roles", "array", 95, "Images with explicit roles."),
				media(
					"video_with_roles",
					"array",
					114,
					"Reference videos for multimodal reference mode, up to `3` videos.",
					3,
				),
				media(
					"audio_with_roles",
					"array",
					132,
					"Reference audio for multimodal reference mode, up to `3` audio files.",
					3,
				),
				...(max
					? [
							{
								wire: "seed",
								type: "integer",
								reason: "not this model",
								line: 156,
								quote:
									"Optional random seed for reproducible generation (supported on `MiniMax-H3`, `MiniMax-H3-Highspeed`, and `MiniMax-H3-Lite`; also accepted under `metadata.seed`).",
							} as const,
						]
					: []),
				// The page documents no trace ID.
				{
					wire: "client_business_id",
					type: "string",
					reason: "business identifier",
					line: 160,
					quote: "Your business identifier, such as an order or transaction ID.",
				},
				{
					wire: "callback_url",
					type: "string",
					reason: "callback",
					line: 164,
					quote: "ToAPIs task-completion callback URL.",
				},
				...(max
					? []
					: [
							{
								wire: "metadata",
								type: "object",
								reason: "not this model",
								line: 180,
								quote:
									"Do not send it with `MiniMax-H3`, `MiniMax-H3-Highspeed`, or `MiniMax-H3-Lite`, which do not accept `extra`.",
							} as const,
						]),
			],
		},
	);
};

export const h3Contracts = {
	"MiniMax-H3": h3Contract("MiniMax-H3", 4),
	"MiniMax-H3-Highspeed": h3Contract("MiniMax-H3-Highspeed", 4),
	"MiniMax-H3-Lite": h3Contract("MiniMax-H3-Lite", 4),
	"MiniMax-H3-Max": h3Contract("MiniMax-H3-Max", 5),
};

// G11b, reviewed independently from the H3 text keys. Catalog 203–206, errors 59.
// https://docs.toapis.com/docs/en/api-reference/videos/minimax-h3/generation.md
// Generation 74, 101 and 204–205 bind both frame modes to the input shape. The shared response reads
// the first item (328, status 395–411 and 501) without promising a count.
// Rule 4 carries only MP4 from each exact ID's checked December 9 record.
const reviewed = "2026-12-14";
const framePage = "82b777cdef26df159938ce3fa9f602e21faf26f5341872701fdc8f0cb0e688e3";
const frameRecords = {
	"MiniMax-H3": "0e315fa249d2b98dde69f49279a7485ede18eecbc69e96fbade330a028ae2fb0",
	"MiniMax-H3-Highspeed": "c68e6418ed8847ba3db7a7e04e2be297583782da942ef3e3f4811ed6e6b29a96",
	"MiniMax-H3-Lite": "e548ffb6a82cb3447cbfc55702d5f83bb6345b9030fce354c69bb85b5fa27c1e",
	"MiniMax-H3-Max": "b1c4413553c94021cd1e0ede4122cfacc76aae9a649a9e37b1dcdd03cf9f5563",
};
// Independent pins for the reviewed descriptors. Never renew these as part of projection generation.
const frameContracts = {
	"MiniMax-H3": {
		"first-frame-to-video": "3d39ed7bc5d95c3ea56e6d39d41ec0205adf092804165e3327ec2521bfe1360a",
		"first-and-last-frame-to-video":
			"f0bb3903136b720ba00738ac764354254897b73e29681da8f9e31d116514c962",
	},
	"MiniMax-H3-Highspeed": {
		"first-frame-to-video": "f2041b8db5a1c15b3eacebcc05147e7c2d1ba342de70180792705166bd43b46f",
		"first-and-last-frame-to-video":
			"279e8d2407d95d1afb3f2765e579f233bb9b76ff00a5f265ffe39769a97c3255",
	},
	"MiniMax-H3-Lite": {
		"first-frame-to-video": "4931b73af2ee3311ea6e011559d3ef2836ec4f8170f1c382911cf8844d49b7e2",
		"first-and-last-frame-to-video":
			"83705038a40972e001583a3cd270a9167b105d53cfebb5d8ff92b94615ba8f9b",
	},
	"MiniMax-H3-Max": {
		"first-frame-to-video": "bf003358a4d74126b5632233bd408dfeb883da6a702a754bfca7a6cc84549050",
		"first-and-last-frame-to-video":
			"52e5b26214ee0fd3e2a8bf7fae198411382e3c4fe1a7807a1232af0af3bd6e41",
	},
} as const;

export const h3FrameCandidates = h3FrameComposers.map((composer) => {
	const { key } = composer;
	const base = h3Contract(key.model, composer.fields[0].min);
	const descriptor = {
		...base,
		...composer,
		catalog: frameCatalog,
		errors: frameErrors,
		page: { ...base.page, accessed: reviewed },
		countNote: { key, reviewed, page: framePage, statusGuide: frameStatus },
		followingNote: { key, reviewed, page: framePage, lines: [74, 101, 204, 205] },
		frames: composer.frames.map(({ role }, index) => ({
			role,
			index,
			wire: "image_with_roles",
			quote:
				role === "start"
					? "`first_frame`: first frame, at most 1 image"
					: "`last_frame`: last frame, at most 1 image",
		})),
		recorded: base.recorded?.filter(({ wire }) => wire !== "image_with_roles"),
		rateKey: `${key.model}:${key.operation}`,
	} as const;
	return Object.freeze({ ...descriptor, contract: contractDigest(descriptor) });
}) satisfies readonly VideoQueueRow[];

export function h3FrameDescriptorFor(key: QueueKey) {
	return h3FrameCandidates.find((item) => sameQueueKey(item.key, key));
}

export function h3FrameEvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	const candidate = h3FrameDescriptorFor(row.key);
	if (
		!candidate ||
		frameEvidenceChanged(
			row,
			{ source: generationSource, page: framePage, record: frameRecords[candidate.key.model] },
			frameContracts[candidate.key.model][candidate.key.operation],
			statusGuide,
		) ||
		(row.key.model === max && maxNotesChanged()) ||
		// G8 bounds are an eligibility check only. They predict no output pixels.
		candidate.cells.offered.some(({ resolution }) => (statedShape(resolution)?.ratio ?? 0) < 2.5)
	)
		return "MiniMax H3 frame requests require current evidence for this operation.";
	return null;
}

// Generation 166–180 gives a dotted field under metadata but no JSON example.
// The nested extra object is inferred. Lines 184–197 require the explicit D4
// setting for expansion. Lines 203–205 cover these three modes only here.
// Bind the full text descriptor separately from each frame descriptor.
const maxTextContract = "f8216a05438373b9fa1eff79fadff89a7188cdad0471b09d469d1061654b179d";
const max = "MiniMax-H3-Max";
const expansion = "metadata.extra.prompt_expansion_mode";
const generationSource = `${reference}/videos/minimax-h3/generation`;
const blocker = "Queue waits for a review of the H3 Max prompt expansion evidence.";

function maxNotesChanged() {
	const counts = countNotes.filter((note) => note.model === max);
	return (
		counts.length !== 1 ||
		counts[0].page !== framePage ||
		counts[0].statusGuide !== frameStatus ||
		inventory.text.find((entry) => entry.model === max)?.accessed !== "2026-12-09"
	);
}

// These descriptors bind both count and container notes in frameEvidenceChanged.
export function usesH3Evidence(key: QueueKey) {
	return isH3Frame(key) || (key.provider === "toapis" && key.model === max);
}

export function h3EvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	if (isH3Frame(row.key)) return h3FrameEvidenceProblem(row, statusGuide);
	if (row.key.model !== max)
		return row.fields.some(({ wire }) => wire === expansion) ? blocker : null;
	if (
		row.key.operation !== "text-to-video" ||
		maxNotesChanged() ||
		frameEvidenceChanged(
			row,
			{ source: generationSource, page: framePage, record: frameRecords[max] },
			maxTextContract,
			statusGuide,
		)
	)
		return countNoteProblem(row, statusGuide) ?? containerNoteProblem(row, statusGuide) ?? blocker;
	return null;
}

// Compare the final wire to the reviewed values independently of the shared emitter.
// Only the adapter may add the reserved business ID.
export function h3BodyProblem(
	row: VideoQueueRow,
	body: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	const { duration, resolution, watermark, seed, aspect_ratio, [expansion]: mode } = draft.options;
	const text = row.key.operation === "text-to-video";
	if (
		mode !== undefined &&
		(row.key.model !== max || (mode !== "disabled" && mode !== "balanced" && mode !== "quality"))
	)
		return true;
	const [first, last] = draft.frames ?? [];
	return !isDeepStrictEqual(JSON.parse(JSON.stringify(body)), {
		model: row.key.model,
		prompt: draft.prompt,
		duration,
		resolution,
		watermark,
		// JSON serializes -0 as 0, but strict comparison distinguishes them.
		...(seed !== undefined && { seed: seed === 0 ? 0 : seed }),
		disable_nsfw: false,
		...(mode !== undefined && { metadata: { extra: { prompt_expansion_mode: mode } } }),
		...(text
			? { aspect_ratio }
			: {
					image_with_roles: [
						{ url: first, role: "first_frame" },
						...(row.key.operation === "first-and-last-frame-to-video"
							? [{ url: last, role: "last_frame" }]
							: []),
					],
				}),
	});
}
