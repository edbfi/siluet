import { isKlingSet } from "../../../../src/lib/shared/gallery/kling-image-set";
import {
	isHappyWanReference,
	isPoyoHappyWanPair,
} from "../../../../src/lib/shared/media-catalog/poyo-happywan";
import { klingReferences } from "../../../../src/lib/shared/video-studio/kling-references";
import { omniClips } from "../../../../src/lib/shared/video-studio/omni-clips";
import { referenceOperations } from "../../../../src/lib/shared/video-studio/poyo-references";
import { wanGuidance } from "../../../../src/lib/shared/video-studio/wan-guidance";
import { type Key, p3, q } from "../../assignment";
import { type CoverageItem, manyVideoReferences, mediaReferences } from "../../coverage/items";
import { byCodeUnit, keyReasons } from "../../coverage/keys";
import { type DerivedRow, excludedOn } from "../../derive";
import { seedance26 } from "./seedance26";

const fileReferences = q("file and webpage references (accepted types, who fetches)");

/**
 * Reference modes that also document a start frame beside their references (G8b), each
 * with the words of its catalog `image_urls` description. The bounded Kling 4.0 offer keeps a pending tail.
 */
export const framesWithReferences: Readonly<Record<string, string>> = {
	"kling-4.0": "Reference generation allows only one first frame",
	"kling-4.0-flash": "Start frame for image-to-video or reference generation.",
	...Object.fromEntries(
		["kling-o3/4K", "kling-o3/pro", "kling-o3/standard"].map((model) => [
			model,
			"In `reference-to-video`, `image_urls[0]` and `image_urls[1]` are used as optional `start_image_url` and `end_image_url` anchors",
		]),
	),
};

/**
 * The image series (S9) and video reference inputs (G8b): one count item on its reference wire, its
 * whole range while the key is pending and only its tail once covered; video and audio references
 * (Phase 3); Omni Flash's source video (Phase 3); Wan 3.0's file and webpage references (question);
 * and a start frame documented beside references (Phase 3).
 */
export function referenceObligations(
	key: Key & { verified: boolean },
	row: DerivedRow,
	slice: string,
	covered: "verified" | "contract-covered" | null,
): CoverageItem[] {
	const { references } = row;
	if (covered && isPoyoHappyWanPair(key))
		return [
			{
				...key,
				slice,
				option: "last_frame_url",
				state: covered,
				reason: "Send the closing link separately from the starting frame.",
			},
		];
	// A covered series offers its references whole (S9).
	if (isKlingSet(key) && references && !covered)
		return [
			{
				...key,
				slice,
				option: references.wire,
				state: "pending",
				reason: "reference-driven series await qualification",
			},
		];
	if (row.media !== "video") return [];
	const excluded = excludedOn(row, key.operation);
	// Each Muse source mode also allows supplementary images and audio. Only the edit
	// takes reference_video_urls, and only extension takes video_url.
	if (
		key.model === "muse-video-2" &&
		(key.operation === "video-to-video" || key.operation === "video-extension")
	)
		return row.inputs
			.filter((field) => !excluded.has(field))
			.map((option) => ({ ...key, slice, option, state: "pending", reason: slice }));
	if (!referenceOperations.includes(key.operation)) return [];
	const items: CoverageItem[] = [];
	const wire =
		references?.wire ??
		(row.inputs.includes("reference_image_urls") ? "reference_image_urls" : "image_urls");
	const base = { ...key, slice, option: wire };
	if (row.disputedReferenceMax) {
		const { catalog, rest } = row.disputedReferenceMax;
		const first = Math.min(catalog, rest) + 1;
		const last = Math.max(catalog, rest);
		items.push({
			...base,
			values: first === last ? String(last) : `${first}–${last}`,
			state: "unknown",
			reason: "the catalog and the API schema disagree",
			evidence: `catalog: "maxItems": ${catalog}; REST: "maxItems": ${rest}`,
			question: 8,
		});
	}
	if (!references) items.push({ ...base, state: "pending", reason: "reference role not quoted" });
	else if (!covered) {
		const reasons = keyReasons(row, key.operation);
		items.push({
			...base,
			values: `${references.min}–${references.documentedMax ?? "…"}`,
			state: "pending",
			reason: reasons.length ? reasons.join("; ") : slice,
		});
	} else if (references.documentedMax === null)
		items.push({
			...base,
			values: `${references.max + 1}–…`,
			state: "unknown",
			reason: "Poyo.ai does not document how many references this model accepts",
			question: 11,
		});
	else if (references.documentedMax > references.max)
		items.push({
			...base,
			slice: manyVideoReferences,
			values: `${references.max + 1}–${references.documentedMax}`,
			state: "pending",
			reason: manyVideoReferences,
		});
	const clipLimit = seedance26(key.model)?.clips;
	const input = (option: string, at: string, state: "pending" | "unknown") =>
		items.push({
			...key,
			...(clipLimit &&
				key.operation === "reference-to-video" && {
					values:
						option === "reference_video_urls"
							? `1–${clipLimit} clips, up to 30 seconds combined`
							: `1–${clipLimit} audio clips with visual references, up to 30 seconds combined`,
				}),
			...(option === "reference_audio_urls" &&
				key.model === "muse-video-2" &&
				key.operation === "reference-to-video" && {
					values: "1–5 audio clips alone or with 1–20 images",
				}),
			...(option === "reference_video_urls" && covered && wanGuidance(key) && { values: "2–5" }),
			...(option === "reference_audio_urls" &&
				covered &&
				isHappyWanReference(key) && {
					values: "audio alone, 2–10 clips or combinations with video",
				}),
			slice: at,
			option,
			state,
			reason: at,
			...(state === "unknown" && { question: at.slice(4) }),
		});
	for (const option of ["reference_video_urls", "reference_audio_urls"])
		if (
			row.inputs.includes(option) &&
			!excluded.has(option) &&
			// Covered Omni rows offer every documented clip.
			!(covered && option === "reference_video_urls" && omniClips(key))
		)
			input(option, mediaReferences, "pending");
	if (row.inputs.includes("video_urls"))
		input("video_urls", p3("source-video operations on Poyo.ai"), "pending");
	for (const option of ["reference_file_urls", "reference_link_urls"])
		if (row.inputs.includes(option)) input(option, fileReferences, "unknown");
	if (Object.hasOwn(framesWithReferences, row.model) && row.inputs.includes("image_urls")) {
		const slice = p3("frames with image references");
		if (covered === "verified" && klingReferences(key)) {
			items.push(
				{
					...key,
					slice,
					option: "image_urls",
					values: "one start with references, up to ten links including views",
					state: "verified",
					reason: "Kling 4.0 reference fixtures",
				},
				{
					...key,
					slice,
					option: "image_urls",
					values: "start with references above ten links or with video",
					state: "pending",
					reason: slice,
				},
			);
		} else input("image_urls", slice, "pending");
	}
	return items;
}

/** Midjourney modes share one input schema per ID, not one set of creator choices.
 * The catalog pairs iw with image_urls and task_id with index on video. The manual's
 * two input modes each allow end_image_url; only the last-frame keys take it. */
export function poyoActionFields(key: Key, slice: string) {
	if (key.provider !== "poyo" || slice !== p3("Midjourney actions")) return;
	return (field: string) => {
		if (key.model === "midjourney" && key.operation === "text-prompt")
			return field !== "image_urls" && field !== "iw";
		if (key.model === "midjourney-video") {
			if (field === "index" || field === "task_id") return key.operation.startsWith("parent-");
			if (field === "image_urls") return key.operation.startsWith("standalone-");
			if (field === "end_image_url") return key.operation.includes("-and-");
		}
		return true;
	};
}

/** Other admitted Poyo image-reference keys use the G8b all-link request. */
export function poyoLinkOnlyVideoReferences(items: readonly CoverageItem[]) {
	return items
		.filter(
			(item) =>
				item.provider === "poyo" &&
				item.model !== "h3-max" &&
				item.operation === "reference-to-video" &&
				item.option === undefined &&
				(item.state === "contract-covered" || item.state === "verified"),
		)
		.map(({ model }) => model)
		.sort(byCodeUnit);
}
