import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { museCombinedMiB } from "../../../../shared/media-catalog/muse";
import {
	type QueueKey,
	type RecordedVideoField,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../../shared/media-catalog/queue-row";
import { museComposers, museRatios } from "../../../../shared/media-catalog/toapis/video/muse";
import { rectangular } from "../../../../shared/video-studio/cells";
import {
	buildToapisDerivedVideoBody,
	validateDerivedVideoDraft,
} from "../../../../shared/video-studio/derived-video";
import { errorGuide } from "../error-guide";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";

// Reviewed independently of the drift pins on 2026-12-13. Public models.md:212
// lists muse-video under openai-video. The generation guide links video-status.md
// at 164. The latter covers result delivery, expiry and settlement at 335–475.
const catalog = "f8da21172cbde7c3a1edbaccaa8068a2553c25f8722ec09bed25dd24ca06e486";
const generation = "bf1cf11749188eb566c02dfc4914a2d2c8cc23b2b5935abf0487c9975189201e";
const statusGuide = "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63";

// errors.md:59 documents invalid_private_assets for a media reference.
const errors = "73bdf2e2257cdfcbf1bad06ed16c5b53f17e95a9fe70c7c10bcec239b5c80e1a";

// https://docs.toapis.com/docs/en/api-reference/videos/muse-video/generation.md
// Lines 33–105. Compatible names inherit the canonical field's domain. Never
// accept one as an input. Only the adapter may add the reserved business ID.
const recorded: readonly RecordedVideoField[] = [
	...["seconds", "duration_seconds"].map(
		(wire) =>
			({
				wire,
				type: "integer",
				default: 10,
				range: { min: 2, max: 10 },
				reason: "alias",
				line: 47,
				quote: "`seconds` and `duration_seconds` aliases are also accepted",
			}) as const,
	),
	{
		wire: "size",
		type: "string",
		values: museRatios,
		default: "16:9",
		reason: "alias",
		line: 61,
		quote: "the compatible `size` field is also accepted",
	},
	{
		wire: "image_urls",
		type: "string[]",
		maxItems: 9,
		reason: "another operation's media",
		line: 67,
		quote: "Public HTTP(S) reference image URLs, up to `9` images",
	},
	...["images", "image", "input_reference", "reference_images"].map(
		(wire) =>
			({
				wire,
				type: "string[]",
				maxItems: 9,
				reason: "alias",
				line: 67,
				quote:
					"Compatible fields `images`, `image`, `input_reference`, and `reference_images` are also accepted.",
			}) as const,
	),
	{
		wire: "client_business_id",
		type: "string",
		reason: "business identifier",
		line: 80,
		quote: "You can query the task using this value through the same status endpoint.",
	},
	{
		wire: "callback_url",
		type: "string",
		reason: "callback",
		line: 84,
		quote: "ToAPIs task-completion callback URL.",
	},
	{
		wire: "metadata",
		type: "object",
		reason: "held",
		line: 88,
		quote: "Model-specific extended options (optional).",
	},
	{
		wire: "metadata.nsfw_check",
		type: "boolean",
		reason: "held",
		line: 94,
		quote: "Runs content moderation on the request before generation.",
	},
	{
		wire: "metadata.language",
		type: "string",
		reason: "held",
		line: 98,
		quote: "Language for error messages.",
	},
];

const digest = (descriptor: unknown) =>
	createHash("sha256").update(canonicalJson(descriptor)).digest("hex");

export const museCandidates = museComposers.map(({ references, ...composer }) => {
	const { key } = composer;
	const descriptor = {
		...composer,
		catalog,
		page: { sha256: generation, accessed: "2026-12-13" },
		statusGuide,
		errorGuide: errors,
		count: 1,
		fixed: { resolution: "720p", n: 1, disable_nsfw: false },
		cells: rectangular({ aspect_ratio: museRatios }),
		recorded: recorded.filter(({ wire }) => !references || wire !== "image_urls"),
		...(references && {
			references: {
				...references,
				wire: "image_urls" as const,
				documentedMax: 9,
				localMax: 0,
				combinedBytes: museCombinedMiB * 1024 * 1024,
			},
		}),
		d4: { d4: "open-absent" },
		formats: ["mp4"],
		save: {
			seconds: 10,
			basis: "provider",
			quote: "Output is one MP4 video with sound at `720p`, `2-10` seconds long, billed per second",
		},
		rateKey: references ? `${key.model}:${key.operation}` : key.model,
		basis: generation,
	} as const;
	return Object.freeze({ ...descriptor, contract: digest(descriptor) });
}) satisfies readonly VideoQueueRow[];

// Review still needs the descriptor to explain a hold when a source changes.
export function museDescriptorFor(key: QueueKey) {
	return museCandidates.find((item) => sameQueueKey(item.key, key));
}

export function museEvidenceProblem(
	row: VideoQueueRow,
	currentStatus: string = videoStatusGuide.sha256,
) {
	const { contract, ...descriptor } = row;
	const candidate = museDescriptorFor(row.key);
	const current = inventory.text.find((entry) => entry.model === row.key.model);
	const pending = (source: string) =>
		`Queue is blocked for Muse Video until Siluet reviews the ToAPIs ${source}.`;
	if (current?.disposition !== "covered" || current.sha256 !== generation)
		return pending("generation page");
	if (sources.pages.catalog.sha256 !== catalog) return pending("model catalog");
	if (currentStatus !== statusGuide) return pending("video status guide");
	if (errorGuide.sha256 !== errors) return pending("error guide");
	if (!candidate || contract !== candidate.contract || digest(descriptor) !== contract)
		return "Muse Video requires current evidence for this operation.";
	return null;
}

// Reconstruct the draft from the materialized JSON, then compare the entire
// rebuilt request. This rejects aliases, text image_urls: [], and untrimmed links.
export function museBodyProblem(
	row: VideoQueueRow,
	body: unknown,
	purpose: "review" | "submit" = "submit",
) {
	// Review reports stale evidence as a blocker but must still reject a malformed body.
	if (purpose === "submit") {
		const problem = museEvidenceProblem(row);
		if (problem) return problem;
	}
	const invalid = "The request does not match the reviewed Muse Video operation.";
	if (!body || typeof body !== "object" || Array.isArray(body)) return invalid;
	const { model, prompt, duration, aspect_ratio, image_urls } = body as Record<string, unknown>;
	const result = validateDerivedVideoDraft(row, {
		model,
		operation: row.key.operation,
		prompt,
		options: { duration, aspect_ratio },
		...(row.references && { references: image_urls }),
	});
	return result.ok && isDeepStrictEqual(body, buildToapisDerivedVideoBody(row, result.draft))
		? null
		: invalid;
}
