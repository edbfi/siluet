import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import {
	type QueueKey,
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
				: { ...composer, ...miniContract };
	return {
		...descriptor,
		...(localFrames && { localFrames }),
		contract: createHash("sha256").update(canonicalJson(descriptor)).digest("hex"),
	};
});

export function toapisVideoQueueRowFor(key: QueueKey): VideoQueueRow | undefined {
	return rows.find((row) => sameQueueKey(key, row.key));
}
