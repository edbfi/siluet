import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import { sameQueueKey, type VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import { happyHorseReferences } from "../../../../shared/media-catalog/toapis-video-rows";
import { containerNoteProblem } from "../container-notes";
import { errorGuide } from "../error-guide";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";
import { admitted, media } from "./contract";

/**
 * HappyHorse 1.1 (rule 3): no `client_business_id`, so recovery is uncorrelated (decision 2); the
 * acknowledgement's `object` is `video` (222, example 256), with `generation.task` on polling, and
 * the page names the status route (242–248). Its own paid check settled MP4. The page documents no
 * D4 field, so the row is open-absent and sends `disable_nsfw: false` with ToAPIs' disclosure.
 */
// https://docs.toapis.com/docs/en/api-reference/videos/happyhorse/generation
const happyhorseContract = admitted(
	"happyhorse-1.1",
	"6d7f96c2c8f3f757532594ec194f149438f6e24a2e3db157c99f5346bb14a093",
	{ seconds: 15, quote: "Video duration in seconds. Valid range: `3` to `15`." },
	{
		// The mode is set explicitly: omitted, the server detects it from the media (13, 37–47).
		fixed: { action: "text-to-video", disable_nsfw: false },
		d4: { d4: "open-absent" },
		containerChecked: true,
		recovery: "uncorrelated",
		submitObjects: ["video"],
		recorded: [
			media("image_urls", "string[]", 57, "First-frame image URL for image-to-video."),
			media("reference_images", "string[]", 69, "Reference image URLs.", 9, [
				71,
				"Required for `reference-to-video`, with `1` to `9` images.",
			]),
			media("url", "string", 77, "Public HTTP(S) input video URL for video editing"),
			{
				wire: "audio_setting",
				type: "string",
				default: "auto",
				values: ["auto", "origin"],
				reason: "another operation's option",
				line: 85,
				quote: "Audio control for video editing. Only applies when `action=video-edit`.",
			},
			{
				wire: "seconds",
				type: "integer",
				default: 5,
				range: { min: 3, max: 15 },
				reason: "alias",
				line: 95,
				quote:
					"Video duration in seconds. Valid range: `3` to `15`. Compatible fields `seconds` and `metadata.duration` are also accepted.",
			},
			{
				wire: "size",
				type: "string",
				default: "16:9",
				reason: "alias",
				line: 124,
				quote:
					"Compatible fields `size`, `metadata.aspect_ratio`, and `metadata.size` are also accepted.",
			},
			{
				wire: "metadata",
				type: "object",
				reason: "alias",
				line: 128,
				quote:
					"Random seed for reproducible generation, integer `0` to `2147483647` (use `metadata.seed` if passing `0` explicitly).",
			},
		],
	},
);

export const happyhorseContracts = {
	"happyhorse-1.1": happyhorseContract,
};

// G11c reviewed this exact key independently of later renewals of the text evidence.
// Generation 35–53, 67–73, 111 and 214–261. Status 337–411 and 501. Catalog 194.
const referencePage = "6d7f96c2c8f3f757532594ec194f149438f6e24a2e3db157c99f5346bb14a093";
const referenceStatus: string = "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63";
const referenceCatalog = "f8da21172cbde7c3a1edbaccaa8068a2553c25f8722ec09bed25dd24ca06e486";
const referenceRecord = "a0ee85c6dd0441bd1d06a4f7996aa8ff24bf4fff2731d70ee61d792016320ba6";
const referenceErrors = "73bdf2e2257cdfcbf1bad06ed16c5b53f17e95a9fe70c7c10bcec239b5c80e1a";
const referenceContract = "cb66b67b2f23d77ecad1f351f9898c0ee4ce0cca004d6d587c6777b6e3347594";
const referenceEvidence = {
	key: happyHorseReferences.key,
	reviewed: "2026-12-14",
	page: referencePage,
	statusGuide: referenceStatus,
} as const;
const horseDescriptor = {
	...happyHorseReferences,
	...happyhorseContract,
	catalog: referenceCatalog,
	errorGuide: referenceErrors,
	// Rules 1 and 2 apply separately to this action. Only the MP4 note carries over from text.
	countNote: { ...referenceEvidence },
	recoveryNote: { ...referenceEvidence },
	recovery: "uncorrelated",
	submitObjects: ["video"],
	page: { sha256: referencePage, accessed: referenceEvidence.reviewed },
	fixed: { action: "reference-to-video", disable_nsfw: false },
	recorded: happyhorseContract.recorded?.filter(({ wire }) => wire !== "reference_images"),
	references: {
		...happyHorseReferences.references,
		wire: "reference_images",
		documentedMax: happyHorseReferences.references.max,
		localMax: 0,
	},
	rateKey: "happyhorse-1.1:image-reference-to-video",
} as const;
const contractDigest = (descriptor: unknown) =>
	createHash("sha256").update(canonicalJson(descriptor)).digest("hex");
export const happyHorseCandidate = Object.freeze({
	...horseDescriptor,
	contract: contractDigest(horseDescriptor),
}) satisfies VideoQueueRow;

const horseHold = (source: string) =>
	`HappyHorse image references are on hold until Siluet reviews the ${source}.`;

export function happyHorseEvidenceProblem(row: VideoQueueRow) {
	const { contract, ...descriptor } = row;
	const current = inventory.text.find((entry) => entry.model === happyHorseReferences.key.model);
	if (
		!("catalog" in row) ||
		row.catalog !== referenceCatalog ||
		sources.pages.catalog.sha256 !== referenceCatalog
	)
		return horseHold("ToAPIs catalog");
	if (
		current?.disposition !== "covered" ||
		current.sha256 !== referencePage ||
		row.page?.sha256 !== referencePage ||
		row.basis !== referencePage
	)
		return horseHold("generation guide");
	// Check the guide first. A re-pin invalidates both notes at once.
	if (videoStatusGuide.sha256 !== referenceStatus) return horseHold("status guide");
	if (
		errorGuide.sha256 !== referenceErrors ||
		!("errorGuide" in row) ||
		row.errorGuide !== referenceErrors
	)
		return horseHold("error guide");
	if (!isDeepStrictEqual(row.countNote, referenceEvidence)) return horseHold("output count note");
	if (
		row.recovery !== "uncorrelated" ||
		!("recoveryNote" in row) ||
		!isDeepStrictEqual(row.recoveryNote, referenceEvidence)
	)
		return horseHold("recovery note");
	const note = row.containerNote;
	if (
		!note ||
		note.page !== referencePage ||
		note.statusGuide !== referenceStatus ||
		note.rule7 ||
		note.recordRanUnder
	)
		return horseHold("container note");
	if (note.record !== referenceRecord || containerNoteProblem(row))
		return horseHold("MP4 check record");
	if (
		!sameQueueKey(row.key, happyHorseReferences.key) ||
		contract !== referenceContract ||
		contractDigest(descriptor) !== contract
	)
		return horseHold("operation contract");
	return null;
}
