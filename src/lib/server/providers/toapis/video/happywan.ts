// G11a–c admission for HappyWan text, frames and references.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { toapisManyVideoReferencesQualified } from "../../../../shared/media-catalog/derived-verified";
import { happyWanComposers } from "../../../../shared/media-catalog/happywan";
import { isToapisHappyWanReference } from "../../../../shared/media-catalog/happywan-reference";
import {
	type QueueKey,
	type RecordedVideoField,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../../shared/media-catalog/queue-row";
import type { DerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import { countNoteProblem } from "../count-notes";
import { errorGuide } from "../error-guide";
import inventory from "../video-rows-inventory.json";

// https://docs.toapis.com/docs/en/api-reference/videos/happywan/generation.md
// Lines 45–196. The composer, fixed values and ordered slots type the fields sent.
// Omit the business ID, other media, aliases and metadata.
// Prime adds UHD/DCI for 4K text and references only (92). HDR needs Prime 4K (105–114).
// Keep those options out of the composer and use the default SDR without sending a field.
const recorded = (prime: boolean, frames: boolean): readonly RecordedVideoField[] => [
	{
		wire: "video_operation",
		type: "string",
		values: ["generate", "edit", "extend"],
		reason: "alias",
		line: 71,
		quote: "Also accepts the unified platform field `video_operation`",
	},
	{
		wire: "aspect_ratio",
		type: "string",
		values: [
			"adaptive",
			"21:9",
			"16:9",
			"4:3",
			"1:1",
			"3:4",
			"9:16",
			...(prime && !frames ? ["UHD", "DCI"] : []),
		],
		default: "adaptive",
		reason: "alias",
		line: 88,
		quote: "alias `aspect_ratio` is also accepted",
	},
	{
		wire: "dynamic_range",
		type: "string",
		values: prime ? ["sdr", "hdr"] : ["sdr"],
		default: "sdr",
		reason: "held",
		line: 113,
		quote: "`sdr` (default): Standard dynamic range",
	},
	{
		wire: "generate_audio",
		type: "boolean",
		default: true,
		reason: "alias",
		line: 120,
		quote: "alias `generate_audio` accepted",
	},
	{
		wire: "image_with_roles",
		type: "object[]",
		reason: "another operation's media",
		maxItems: 50,
		line: 147,
		quote: "Up to 50 `reference_image` items",
	},
	{
		wire: "reference_images",
		type: "string[]",
		reason: "another operation's media",
		maxItems: 50,
		line: 151,
		quote: "Up to `50` images, max `30 MB` each.",
	},
	{
		wire: "video_with_roles",
		type: "object[]",
		reason: "another operation's media",
		maxItems: 10,
		line: 155,
		quote: "Up to `10` clips",
	},
	{
		wire: "video_list",
		type: "object[]",
		reason: "alias",
		maxItems: 10,
		line: 155,
		quote: 'also compatible with `video_list` items `{ "video_url": "..." }`). Up to `10` clips',
	},
	{
		wire: "audio_with_roles",
		type: "object[]",
		reason: "another operation's media",
		maxItems: 10,
		line: 164,
		quote: "Reference audio array. Up to `10` clips",
	},
	{
		wire: "metadata",
		type: "object",
		reason: "held",
		line: 173,
		quote: "Optional extension object.",
	},
	{
		wire: "metadata.media",
		type: "object[]",
		reason: "held",
		line: 173,
		quote: "pass `metadata.media` as an ordered array",
	},
	{
		wire: "client_business_id",
		type: "string",
		reason: "business identifier",
		line: 177,
		quote:
			"Caller-supplied business ID (such as an order ID) that can also be used to query task status.",
	},
	{
		wire: "callback_url",
		type: "string",
		reason: "callback",
		line: 181,
		quote: "ToAPIs task completion webhook URL.",
	},
	{
		wire: "trace_id",
		type: "string",
		reason: "trace",
		line: 185,
		quote: "Optional caller-defined trace ID for reconciliation.",
	},
];

const digest = (descriptor: unknown) =>
	createHash("sha256").update(canonicalJson(descriptor)).digest("hex");

// Generation 24, 177, 224–252 and 366–376 specify generation.task, model and ID.
// Status 5, 22 and 51–53 do not establish which route accepts the business ID.
// Rule 2 uses only an acknowledged task ID. Never look up an uncertain submission.
// Public model catalog (models.md), lines 193–194, lists both exact IDs.
const reviewed = "2026-12-18";
const catalog = "943039cf7ec7a37211bf6dfc71f4e5b2a38ce6219d4529abfd68cede60f7d318";
const generation = "ba08391f4efbaf40d0764da658b373a081f4a41084c0b73ed9a1fdf522dc6a56";

// Keep the reviewed keys and hashes independent of the composers and drift pins.
// Rule 1: no count field or multi-clip promise. JPEG export is off. Status 397
// names an array and 501 reads item zero. Require a single raw item before Save.
const notes = (["happywan", "happywan-prime"] as const).flatMap((model) =>
	(
		[
			"text-to-video",
			"first-frame-to-video",
			"first-and-last-frame-to-video",
			"multimodal-reference-to-video",
		] as const
	).map((operation) => {
		const key = {
			provider: "toapis",
			model,
			route: "POST /v1/videos/generations",
			operation,
		} as const;
		return {
			key,
			countNote: {
				key,
				reviewed,
				page: "ba08391f4efbaf40d0764da658b373a081f4a41084c0b73ed9a1fdf522dc6a56",
				statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
			},
			// Rule 2: generation 24, 177 and 236 with status 5, 22 and 51–53.
			recoveryNote: {
				key,
				reviewed,
				page: "ba08391f4efbaf40d0764da658b373a081f4a41084c0b73ed9a1fdf522dc6a56",
				statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
			},
			// Generation permits either subset on both editions. The worked example also includes video.
			...(operation === "multimodal-reference-to-video" && {
				mediaNote: {
					key,
					reviewed,
					page: "ba08391f4efbaf40d0764da658b373a081f4a41084c0b73ed9a1fdf522dc6a56",
					statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
					errors: "73bdf2e2257cdfcbf1bad06ed16c5b53f17e95a9fe70c7c10bcec239b5c80e1a",
					errorLine: 59,
					lines: [20, 28, 56, 58, 67, 120, 151, 164, 167, 173, 208],
					order: "reference inputs by array order per modality",
					images: {
						wire: "reference_images",
						type: "string[]",
						maxItems: 50,
						quote: "Array of public reference image URLs.",
					},
					audio: {
						wire: "audio_with_roles",
						type: "object[]",
						url: "string",
						role: "reference_audio",
						maxItems: 10,
						offered: 1,
						quote: "Reference audio array. Up to `10` clips",
					},
				},
			}),
			// Adaptive is recommended for frames and required for edits/extensions.
			// The example (286–300) only shows adaptive. Test fixed ratios offline.
			...(operation !== "text-to-video" && {
				ratioNote: {
					key,
					reviewed,
					page: "ba08391f4efbaf40d0764da658b373a081f4a41084c0b73ed9a1fdf522dc6a56",
					...(operation === "multimodal-reference-to-video"
						? {
								lines: [67, 88, 100, 208, 218] as const,
								statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
							}
						: { lines: [88, 94, 207, 218] as const }),
				},
			}),
		};
	}),
);

export const happyWanCandidates = happyWanComposers.map(({ frames, references, ...composer }) => {
	const { key } = composer;
	// A missing or misbound note holds this operation without hiding its descriptor from Review.
	const descriptor = {
		...notes.find((note) => sameQueueKey(note.key, key)),
		...composer,
		catalog,
		page: { sha256: generation, accessed: reviewed },
		count: null,
		recovery: "uncorrelated",
		submitObjects: ["generation.task"],
		fixed: {
			reference_task_type: references ? "reference" : "auto",
			disable_nsfw: false,
			output_format: "mp4",
			return_last_frame: false,
		},
		recorded: recorded(key.model === "happywan-prime", !!frames).filter(({ wire }) =>
			references
				? wire !== "reference_images" && wire !== "audio_with_roles"
				: !frames || wire !== "image_with_roles",
		),
		...(references && {
			references: { ...references, wire: "reference_images" as const, documentedMax: 50 },
		}),
		...(frames && {
			frames: frames.map(({ role }, index) => ({
				role,
				index,
				wire: "image_with_roles",
				quote: "Up to 1 `first_frame` and 1 `last_frame`",
			})),
		}),
		save: {
			seconds: 45,
			basis: "provider",
			quote:
				"Output video duration in seconds: integer in `[2, 45]`, or `-1` for smart auto duration.",
		},
		accountRegion: true,
		d4: { d4: "declared" },
		formats: ["mp4"],
		rateKey: key.operation === "text-to-video" ? key.model : `${key.model}:${key.operation}`,
		basis: generation,
	} as const;
	return { ...descriptor, contract: digest(descriptor) };
}) satisfies readonly VideoQueueRow[];

export function happyWanDescriptorFor(key: QueueKey) {
	return happyWanCandidates.find((item) => sameQueueKey(item.key, key));
}

export function happyWanEvidenceProblem(row: VideoQueueRow) {
	const { contract, ...descriptor } = row;
	const candidate = happyWanDescriptorFor(row.key);
	const entries = inventory.text.filter((entry) => entry.model === row.key.model);
	const current = entries[0];
	const pending = (source: string) =>
		`Queue is blocked for HappyWan until Siluet reviews the ToAPIs ${source}.`;
	if (
		entries.length !== 1 ||
		current?.disposition !== "covered" ||
		current.source !== "https://docs.toapis.com/docs/en/api-reference/videos/happywan/generation" ||
		current.redirect !== undefined ||
		current.accessed !== reviewed ||
		current.sha256 !== generation
	)
		return pending("generation page");
	if (sources.pages.catalog.sha256 !== catalog) return pending("model catalog");
	if (
		!candidate?.countNote?.key ||
		!sameQueueKey(candidate.countNote.key, row.key) ||
		!row.countNote ||
		!isDeepStrictEqual(row.countNote, candidate.countNote)
	)
		return pending("output count");
	if (row.page?.sha256 !== generation || row.countNote.page !== generation)
		return pending("generation page");
	if (countNoteProblem(row)) return pending("video status guide");
	if (
		!candidate.recoveryNote?.key ||
		!sameQueueKey(candidate.recoveryNote.key, row.key) ||
		candidate.recoveryNote.page !== generation ||
		candidate.recoveryNote.statusGuide !== candidate.countNote.statusGuide ||
		!("recoveryNote" in row) ||
		!isDeepStrictEqual(row.recoveryNote, candidate.recoveryNote)
	)
		return pending("task recovery rules");
	if (
		(candidate.frames || candidate.references) &&
		(!candidate.ratioNote?.key ||
			!sameQueueKey(candidate.ratioNote.key, row.key) ||
			candidate.ratioNote.page !== generation ||
			!("ratioNote" in row) ||
			!isDeepStrictEqual(row.ratioNote, candidate.ratioNote))
	)
		return pending(candidate.frames ? "frame ratio requirements" : "reference ratio requirements");
	if (isToapisHappyWanReference(row.key)) {
		if (!toapisManyVideoReferencesQualified())
			return pending("qualification for more than 10 references");
		const note = candidate.mediaNote;
		if (
			!candidate.references ||
			!note?.key ||
			!sameQueueKey(note.key, row.key) ||
			note.page !== generation ||
			note.statusGuide !== candidate.countNote.statusGuide ||
			!candidate.ratioNote ||
			!("statusGuide" in candidate.ratioNote) ||
			candidate.ratioNote.statusGuide !== candidate.countNote.statusGuide ||
			!("mediaNote" in row) ||
			!isDeepStrictEqual(row.mediaNote, note)
		)
			return pending("reference media rules");
		if (
			candidate.references.wire !== note.images?.wire ||
			candidate.references.max !== note.images?.maxItems ||
			note.audio?.wire !== "audio_with_roles" ||
			note.audio.role !== "reference_audio" ||
			note.audio.offered !== 1 ||
			candidate.references.min !== 1 ||
			!candidate.references.httpsOnly ||
			candidate.fixed.reference_task_type !== "reference"
		)
			return pending("reference input limits");
		if (note.errors !== errorGuide.sha256) return pending("error guide");
	}
	if (contract !== candidate.contract || contract !== digest(descriptor))
		return "HappyWan requires current evidence for this model and operation.";
	return null;
}

export function happyWanCandidateFor(key: QueueKey) {
	const row = happyWanDescriptorFor(key);
	return row && !happyWanEvidenceProblem(row) ? row : undefined;
}

// Validate the serialized subset for each edition independently of the shared body builder.
export function happyWanReferenceBodyProblem(
	row: VideoQueueRow,
	body: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	if (!isToapisHappyWanReference(row.key)) return false;
	const { duration, resolution, ratio, audio, watermark } = draft.options;
	return !isDeepStrictEqual(JSON.parse(JSON.stringify(body)), {
		model: row.key.model,
		reference_task_type: "reference",
		resolution,
		ratio,
		duration,
		audio,
		watermark,
		disable_nsfw: false,
		output_format: "mp4",
		return_last_frame: false,
		...(draft.prompt && { prompt: draft.prompt }),
		reference_images: draft.references,
		...(draft.referenceAudio && {
			audio_with_roles: [{ url: draft.referenceAudio, role: "reference_audio" }],
		}),
	});
}
