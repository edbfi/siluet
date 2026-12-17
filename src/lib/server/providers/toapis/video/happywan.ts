// G11a–c admission for HappyWan text, frames and references.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { videoVerifiedOperations } from "../../../../shared/media-catalog/derived-verified";
import { happyWanComposers } from "../../../../shared/media-catalog/happywan";
import { isToapisHappyWanReference } from "../../../../shared/media-catalog/happywan-reference";
import {
	type QueueKey,
	type RecordedVideoField,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../../shared/media-catalog/queue-row";
import { manyReferencesClass } from "../../../../shared/media-catalog/review-evidence";
import type { DerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import { countNoteProblem } from "../count-notes";
import { errorGuide } from "../error-guide";
import inventory from "../video-rows-inventory.json";

// https://docs.toapis.com/docs/en/api-reference/videos/happywan/generation.md
// Lines 41–177. The composer, fixed values and ordered slots type the fields sent.
// Omit the business ID, other media, aliases and metadata.
const recorded: readonly RecordedVideoField[] = [
	{
		wire: "video_operation",
		type: "string",
		values: ["generate", "edit", "extend"],
		reason: "alias",
		line: 67,
		quote: "Also accepts the unified platform field `video_operation`",
	},
	{
		wire: "aspect_ratio",
		type: "string",
		values: ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"],
		default: "adaptive",
		reason: "alias",
		line: 84,
		quote: "alias `aspect_ratio` is also accepted",
	},
	{
		wire: "generate_audio",
		type: "boolean",
		default: true,
		reason: "alias",
		line: 101,
		quote: "alias `generate_audio` accepted",
	},
	{
		wire: "image_with_roles",
		type: "object[]",
		reason: "another operation's media",
		maxItems: 50,
		line: 128,
		quote: "Up to 50 `reference_image` items",
	},
	{
		wire: "reference_images",
		type: "string[]",
		reason: "another operation's media",
		maxItems: 50,
		line: 132,
		quote: "Up to `50` images, max `30 MB` each.",
	},
	{
		wire: "video_with_roles",
		type: "object[]",
		reason: "another operation's media",
		maxItems: 10,
		line: 136,
		quote: "Up to `10` clips",
	},
	{
		wire: "video_list",
		type: "object[]",
		reason: "alias",
		maxItems: 10,
		line: 136,
		quote: 'also compatible with `video_list` items `{ "video_url": "..." }`). Up to `10` clips',
	},
	{
		wire: "audio_with_roles",
		type: "object[]",
		reason: "another operation's media",
		maxItems: 10,
		line: 145,
		quote: "Reference audio array. Up to `10` clips",
	},
	{
		wire: "metadata",
		type: "object",
		reason: "held",
		line: 154,
		quote: "Optional extension object.",
	},
	{
		wire: "metadata.media",
		type: "object[]",
		reason: "held",
		line: 154,
		quote: "pass `metadata.media` as an ordered array",
	},
	{
		wire: "client_business_id",
		type: "string",
		reason: "business identifier",
		line: 158,
		quote:
			"Caller-supplied business ID (such as an order ID) that can also be used to query task status.",
	},
	{
		wire: "callback_url",
		type: "string",
		reason: "callback",
		line: 162,
		quote: "ToAPIs task completion webhook URL.",
	},
	{
		wire: "trace_id",
		type: "string",
		reason: "trace",
		line: 166,
		quote: "Optional caller-defined trace ID for reconciliation.",
	},
];

const digest = (descriptor: unknown) =>
	createHash("sha256").update(canonicalJson(descriptor)).digest("hex");

// Generation 20, 158, 201–229 and 331–341 specify generation.task, model and ID.
// Status 5, 22 and 51–53 do not establish which route accepts the business ID.
// Rule 2 uses only an acknowledged task ID. Never look up an uncertain submission.
// Public model catalog (models.md), lines 195–196, lists both exact IDs.
const accessDate = (operation: string) =>
	operation === "multimodal-reference-to-video" ? "2026-12-15" : "2026-12-13";
const catalog = "f8da21172cbde7c3a1edbaccaa8068a2553c25f8722ec09bed25dd24ca06e486";
const generation = "7b67eb41dad8ac196ef5518977b68f75c4ee2d6147a73f5e0795283f9b599c5c";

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
		const reviewed = accessDate(operation);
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
				page: "7b67eb41dad8ac196ef5518977b68f75c4ee2d6147a73f5e0795283f9b599c5c",
				statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
			},
			// Rule 2: generation 20, 158 and 213 with status 5, 22 and 51–53.
			recoveryNote: {
				key,
				reviewed,
				page: "7b67eb41dad8ac196ef5518977b68f75c4ee2d6147a73f5e0795283f9b599c5c",
				statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
			},
			// Generation permits either subset on both editions. The worked example also includes video.
			...(operation === "multimodal-reference-to-video" && {
				mediaNote: {
					key,
					reviewed,
					page: "7b67eb41dad8ac196ef5518977b68f75c4ee2d6147a73f5e0795283f9b599c5c",
					statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
					errors: "73bdf2e2257cdfcbf1bad06ed16c5b53f17e95a9fe70c7c10bcec239b5c80e1a",
					errorLine: 59,
					lines: [16, 24, 52, 54, 63, 101, 132, 145, 148, 154, 189],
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
			// The example (251–265) only shows adaptive. Test fixed ratios offline.
			...(operation !== "text-to-video" && {
				ratioNote: {
					key,
					reviewed,
					page: "7b67eb41dad8ac196ef5518977b68f75c4ee2d6147a73f5e0795283f9b599c5c",
					...(operation === "multimodal-reference-to-video"
						? {
								lines: [63, 84, 95, 189, 199] as const,
								statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
							}
						: { lines: [84, 89, 188, 199] as const }),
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
		page: { sha256: generation, accessed: accessDate(key.operation) },
		count: null,
		recovery: "uncorrelated",
		submitObjects: ["generation.task"],
		fixed: {
			reference_task_type: references ? "reference" : "auto",
			disable_nsfw: false,
			output_format: "mp4",
			return_last_frame: false,
		},
		recorded: recorded.filter(({ wire }) =>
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
	const current = inventory.text.find((entry) => entry.model === row.key.model);
	const pending = (source: string) =>
		`Queue is blocked for HappyWan until Siluet reviews the ToAPIs ${source}.`;
	if (current?.disposition !== "covered" || current.sha256 !== generation)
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
		const representative = videoVerifiedOperations.find(
			({ key }) => key.model === "happywan" && isToapisHappyWanReference(key),
		);
		if (!representative?.classes.includes(manyReferencesClass))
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
