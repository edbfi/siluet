import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import {
	type QueueKey,
	type RecordedVideoField,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../shared/media-catalog/queue-row";
import { toapisVideoRows } from "../../../shared/media-catalog/toapis-video-rows";
import { rectangular } from "../../../shared/video-studio/cells";
import {
	seedanceMediaWires,
	seedanceReferenceKind,
	seedanceSlotMedium,
} from "../../../shared/video-studio/seedance-references";
import { countNotes } from "./count-notes";

// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation
const page = {
	accessed: "2026-12-06",
	sha256: "e7b6367ad6160c40da12209ff64bbfe8966defd653b04507e5e8938857a19c54",
};

const miniContract = {
	page,
	accountRegion: true,
	save: { seconds: 15, basis: "provider", quote: "4-15 seconds" },
	count: null,
	// The page explicitly documents the platform flag and the last-frame default.
	fixed: { disable_nsfw: false, return_last_frame: false },
	d4: { d4: "declared" },
	formats: ["mp4"],
	rateKey: "seedance-2-mini",
	basis: page.sha256,
} as const;

// Each image role is explicit on the pinned page. The shared rows hold their order and choices.
const roleQuotes = {
	start: "`first_frame` for first-frame image-to-video",
	end: "`first_frame` + `last_frame` for first-last-frame video generation",
} as const;

// Every offered ratio works at both tiers. The composer needs only its two enum lists;
// coverage and the signed contract enumerate their cells here.
const miniFields = toapisVideoRows[0].fields;
const miniFrameCells = rectangular({
	aspect_ratio: miniFields[2].values,
	resolution: miniFields[1].values,
});
function referenceWire(key: Readonly<Record<string, unknown>>) {
	const medium = seedanceSlotMedium(seedanceReferenceKind(key) ?? "image", 1);
	const { wire, documentedMax } = seedanceMediaWires[medium === "video" ? "video" : "image"];
	return { wire, documentedMax } as const;
}
// A reference row offers its own tiers and ratios; image-and-audio narrows them to one cell.
const cellsOf = (fields: readonly { wire: string; values?: readonly unknown[] }[]) => {
	const values = (wire: string) =>
		(fields.find((field) => field.wire === wire)?.values ?? []) as readonly string[];
	return rectangular({ aspect_ratio: values("aspect_ratio"), resolution: values("resolution") });
};

/**
 * The G11a admission review's three text-to-video pages, read 2026-12-08. Each sends
 * `disable_nsfw: false`: 2.5 flash documents it with the eligibility condition (132–141); the Ext
 * pages document no D4 field, so their rows are open-absent with ToAPIs' disclosure. None states a
 * count, so each binds its reviewed one-output note.
 */
const admitted = (
	model: string,
	sha256: string,
	save: { seconds: number; quote: string },
	contract: Pick<VideoQueueRow, "fixed" | "d4" | "recorded"> & { accountRegion?: true },
) => {
	const note = countNotes.find((candidate) => candidate.model === model);
	return {
		page: { accessed: "2026-12-08", sha256 },
		...(contract.accountRegion && { accountRegion: true as const }),
		save: { ...save, basis: "provider" as const },
		count: null,
		// The page states no count: without its reviewed note the row is held for count.
		countNote: note ? { page: note.page, statusGuide: note.statusGuide } : null,
		fixed: contract.fixed,
		recorded: contract.recorded,
		d4: contract.d4,
		formats: ["mp4"],
		rateKey: model,
		basis: sha256,
	} satisfies Omit<VideoQueueRow, "key" | "prompt" | "fields" | "combinations" | "contract">;
};

// Platform fields every admitted page documents. The body builder leaves all three out; the provider
// adapter then adds Siluet's own business ID at dispatch.
const platform = [
	{ wire: "callback_url", type: "string", reason: "callback" },
	{ wire: "trace_id", type: "string", reason: "trace" },
	{ wire: "client_business_id", type: "string", reason: "business identifier" },
] as const satisfies readonly RecordedVideoField[];
// The Ext pages' compatible names for `seconds` and `size` (40, 46 or 50), never sent beside them.
const extAliases = [
	{ wire: "duration", type: "integer", reason: "alias" },
	{ wire: "aspect_ratio", type: "string", reason: "alias" },
] as const satisfies readonly RecordedVideoField[];
const media = (wires: readonly string[], type: RecordedVideoField["type"]) =>
	wires.map((wire) => ({ wire, type, reason: "another operation's media" }) as const);

const admittedContracts: Readonly<Record<string, ReturnType<typeof admitted>>> = {
	// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5-flash/generation
	"seedance-2-5-flash": admitted(
		"seedance-2-5-flash",
		"e881f4f04c776f969409a667ff0df8c3d0c428e061a7a1b54b6513f93b07a88b",
		{ seconds: 30, quote: "The official range is `4`–`30`" },
		{
			// MP4 is the documented default (92–94), sent explicitly; the last frame stays off.
			fixed: { output_format: "mp4", return_last_frame: false, disable_nsfw: false },
			d4: { d4: "declared" },
			accountRegion: true,
			recorded: [
				// Text-to-video is the documented default operation (46).
				{
					wire: "video_operation",
					type: "string",
					default: "generate",
					reason: "operation default",
				},
				...media(["image_urls"], "string[]"),
				...media(["image_with_roles", "video_with_roles", "audio_with_roles"], "object[]"),
				// `[{ "type": "web_search" }]` (120) is a nested object the family has not qualified.
				{ wire: "tools", type: "array", reason: "held" },
				...platform,
			],
		},
	),
	// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-ext/generation
	"seedance-2-ext": admitted(
		"seedance-2-ext",
		"acdf08afbdca03af750cc44d684573be80dcc7b3404a3ef82458d665cc639eb6",
		{ seconds: 15, quote: "from `4` to `15`" },
		// "Fixed to `720p` (`24 fps`, `mp4`). Other resolutions are rejected." (52)
		{
			fixed: { resolution: "720p", disable_nsfw: false },
			d4: { d4: "open-absent" },
			recorded: [
				...extAliases,
				...media(["reference_image"], "string"),
				...media(["reference_images"], "string[]"),
				// The documented alternative with `role: "reference_image"` (60).
				...media(["image_with_roles"], "object[]"),
				...platform,
			],
		},
	),
	// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5-ext/generation
	"seedance-2.5-ext": admitted(
		"seedance-2.5-ext",
		"308e43454876fb9bdba7b3c605779d5b501c8c5d07c90d394f121060a2538396",
		{ seconds: 30, quote: "from `4` to `30`" },
		// The same fixed 720p (56).
		{
			fixed: { resolution: "720p", disable_nsfw: false },
			d4: { d4: "open-absent" },
			recorded: [
				...extAliases,
				...media(["reference_image"], "string"),
				...media(["reference_images"], "string[]"),
				...media(["image_with_roles", "video_with_roles", "audio_with_roles"], "object[]"),
				...platform,
			],
		},
	),
};

const rows: readonly VideoQueueRow[] = toapisVideoRows.map((option) => {
	// Local admission has separate signed terms. Keep the existing public-link digest.
	const { localFrames, ...composer } = { localFrames: undefined, ...option };
	const descriptor: Omit<VideoQueueRow, "contract"> =
		"frames" in composer
			? {
					...composer,
					...miniContract,
					cells: miniFrameCells,
					following: true,
					frames: composer.frames.map(({ role }, index) => ({
						role,
						wire: "image_with_roles",
						index,
						quote: roleQuotes[role],
					})),
				}
			: "references" in composer
				? {
						...composer,
						...miniContract,
						cells: cellsOf(composer.fields),
						references: {
							...composer.references,
							// A mixed row names its first medium's wire; each medium keeps its own array.
							...referenceWire(composer.key),
							order: { caveat: true },
						},
					}
				: { ...composer, ...(admittedContracts[composer.key.model] ?? miniContract) };
	return {
		...descriptor,
		...(localFrames && { localFrames }),
		contract: createHash("sha256").update(canonicalJson(descriptor)).digest("hex"),
	};
});

export function toapisVideoQueueRowFor(key: QueueKey): VideoQueueRow | undefined {
	return rows.find((row) => sameQueueKey(key, row.key));
}
