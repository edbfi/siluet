// Offline G11a/b qualification only. The production resolver never selects these rows.
import { createHash } from "node:crypto";
import sources from "../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { happyWanComposers } from "../../../shared/media-catalog/happywan";
import {
	type QueueKey,
	type RecordedVideoField,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../shared/media-catalog/queue-row";
import { countNoteProblem } from "./count-notes";
import inventory from "./video-rows-inventory.json";

// https://docs.toapis.com/docs/en/api-reference/videos/happywan/generation.md
// Lines 41–177. The composer, fixed values and ordered slots type the fields sent.
// The adapter supplies the business ID. Other media, aliases and metadata stay out.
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
// Only the offline probe exercises that inference. No production recovery approval.
// Public model catalog (models.md), lines 195–196, lists both exact IDs.
const reviewed = "2026-12-13";
const catalog = "f8da21172cbde7c3a1edbaccaa8068a2553c25f8722ec09bed25dd24ca06e486";
const generation = "7b67eb41dad8ac196ef5518977b68f75c4ee2d6147a73f5e0795283f9b599c5c";

// Keep the reviewed keys and hashes independent of the composers and drift pins.
// Rule 1: no count field or multi-clip promise. JPEG export is off. Status 397
// names an array and 501 reads item zero. Require a single raw item before Save.
const notes = (["happywan", "happywan-prime"] as const).flatMap((model) =>
	(["text-to-video", "first-frame-to-video", "first-and-last-frame-to-video"] as const).map(
		(operation) => {
			const key = {
				provider: "toapis",
				model,
				route: "POST /v1/videos/generations",
				operation,
			} as const;
			return {
				countNote: {
					key,
					reviewed,
					page: "7b67eb41dad8ac196ef5518977b68f75c4ee2d6147a73f5e0795283f9b599c5c",
					statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
				},
				// Adaptive is recommended for frames and required for edits/extensions.
				// The example (251–265) only shows adaptive. Test fixed ratios offline.
				...(operation !== "text-to-video" && {
					ratioNote: {
						key,
						reviewed,
						page: "7b67eb41dad8ac196ef5518977b68f75c4ee2d6147a73f5e0795283f9b599c5c",
						lines: [84, 89, 188, 199] as const,
					},
				}),
			};
		},
	),
);

export const happyWanCandidates = happyWanComposers.map(({ frames, ...composer }) => {
	const { key } = composer;
	const evidence = notes.find(({ countNote }) => sameQueueKey(countNote.key, key));
	if (!evidence) throw new Error("Missing offline HappyWan review.");
	const descriptor = {
		...composer,
		...evidence,
		catalog,
		page: { sha256: generation, accessed: reviewed },
		count: null,
		fixed: {
			reference_task_type: "auto",
			disable_nsfw: false,
			output_format: "mp4",
			return_last_frame: false,
		},
		recorded: recorded.filter(({ wire }) => !frames || wire !== "image_with_roles"),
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
			quote: "Output video duration in seconds: integer in `[2, 45]`",
		},
		accountRegion: true,
		d4: { d4: "declared" },
		formats: ["mp4"],
		rateKey: key.operation === "text-to-video" ? key.model : `${key.model}:${key.operation}`,
		basis: generation,
	} as const;
	return { ...descriptor, contract: digest(descriptor) };
}) satisfies readonly VideoQueueRow[];

export function happyWanEvidenceProblem(row: VideoQueueRow) {
	const { contract, ...descriptor } = row;
	const candidate = happyWanCandidates.find((item) => sameQueueKey(item.key, row.key));
	const current = inventory.text.find((entry) => entry.model === row.key.model);
	if (
		!candidate ||
		(candidate.frames && candidate.ratioNote?.page !== generation) ||
		!current ||
		current.sha256 !== generation ||
		sources.pages.catalog.sha256 !== catalog ||
		!row.countNote ||
		countNoteProblem(row) ||
		contract !== candidate.contract ||
		contract !== digest(descriptor)
	)
		return "HappyWan requires current evidence for this model and operation.";
	return null;
}

export function happyWanCandidateFor(key: QueueKey) {
	const row = happyWanCandidates.find((item) => sameQueueKey(item.key, key));
	return row && !happyWanEvidenceProblem(row) ? row : undefined;
}
