import type { VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import { seedanceMediaWires } from "../../../../shared/media-catalog/toapis-mini";
import type { toapisBaseVideoRows } from "../../../../shared/media-catalog/toapis-video-rows";
import { rectangular } from "../../../../shared/video-studio/cells";
import {
	seedanceReferenceKind,
	seedanceSlotMedium,
} from "../../../../shared/video-studio/seedance-references";

// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation
const model = "seedance-2-mini";
const page = {
	accessed: "2026-12-09",
	sha256: "8159090d1eb1c2edf73506cc587f07d01f020eb92e625ab928a6c98d8b916950",
};

export const seedance2Generation = (rateKey: string) =>
	({
		page,
		accountRegion: true,
		save: { seconds: 15, basis: "provider", quote: "4-15 seconds" },
		count: null,
		// The page explicitly documents the platform flag and the last-frame default.
		fixed: { disable_nsfw: false, return_last_frame: false },
		d4: { d4: "declared" },
		formats: ["mp4"],
		rateKey,
		basis: page.sha256,
	}) as const;

const miniContract = seedance2Generation(model);
export const miniContracts = { [model]: miniContract };

// Each image role is explicit on the pinned page. The shared rows hold their order and choices.
const roleQuotes = {
	start: "`first_frame` for first-frame image-to-video",
	end: "`first_frame` + `last_frame` for first-last-frame video generation",
} as const;

// Mini permits both tiers at all six fixed ratios, including image and audio together.
const cellsOf = (fields: readonly { wire: string; values?: readonly unknown[] }[]) => {
	const values = (wire: string) =>
		(fields.find((field) => field.wire === wire)?.values ?? []) as readonly string[];
	return rectangular({ aspect_ratio: values("aspect_ratio"), resolution: values("resolution") });
};

/** Common to the three editions on the Seedance 2 page. Count evidence is edition-specific. */
export function seedance2FrameFields(
	composer: Pick<VideoQueueRow, "fields"> & {
		frames: readonly { role: keyof typeof roleQuotes }[];
	},
) {
	return {
		cells: cellsOf(composer.fields),
		following: true,
		frames: composer.frames.map(({ role }, index) => ({
			role,
			wire: "image_with_roles",
			index,
			quote: roleQuotes[role],
		})),
	} as const;
}

type MediaComposer = Extract<
	(typeof toapisBaseVideoRows)[number],
	{ frames: unknown } | { references: unknown }
>;

export function miniMediaDescriptor(
	composer: MediaComposer,
): Omit<VideoQueueRow, "contract"> | undefined {
	if (composer.key.model !== model) return;
	if ("frames" in composer)
		return { ...composer, ...miniContract, ...seedance2FrameFields(composer) };

	const cells = cellsOf(composer.fields);
	// A mixed row names its first medium's wire. Each medium keeps its own array.
	const kind = seedanceReferenceKind(composer.key);
	if (!kind) return;
	const medium = seedanceSlotMedium(kind, 1);
	const { wire, documentedMax } = seedanceMediaWires[medium === "video" ? "video" : "image"];
	return {
		...composer,
		...miniContract,
		cells,
		references: { ...composer.references, wire, documentedMax, order: { caveat: true } },
	};
}
