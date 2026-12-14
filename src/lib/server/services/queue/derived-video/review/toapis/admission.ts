import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { statedShape } from "../../../../../../shared/video-studio/frame-shape";
import { saveDisclosure } from "../../../../../../shared/video-studio/save-profile";
import { toapisWanFrame } from "../../../../../../shared/video-studio/wan-frames";
import {
	checkedContainerDisclosure,
	scalarWording,
	uncorrelatedDisclosure,
	unstatedCountDisclosure,
	videoLimits,
} from "./disclosures";
import { admittedText } from "./model-pages";

// Wan 3.0 generation lines 65–69 and 219–243. The only frame example uses adaptive.
// The ranges are Siluet's own shape bounds, independent of Seedance Mini's media terms.
function wanFrameStatement(input?: Readonly<Record<string, unknown>>) {
	const tier = String(input?.resolution);
	const shape = statedShape(tier);
	return [
		"ToAPIs receives the full links, including signed queries, and may review the images. Siluet never opens these links. ToAPIs states no Wan image dimensions, file formats or byte limit.",
		"The only frame example in the Wan 3.0 guide uses adaptive, which the guide links to reference assets. ToAPIs does not say whether the selected ratio or the starting frame sets the result.",
		shape &&
			`At ${tier}, Siluet expects a starting frame between ${shape.label} to fit Gallery’s limits.`,
		"A larger billable clip stays with ToAPIs.",
	]
		.filter(Boolean)
		.join(" ");
}

/** Text operations with reviewed API pages and Wan frame variants. */
export function admittedVideoWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
) {
	const admitted = admittedText[row.key.model];
	const wanFrames = row.frames && toapisWanFrame(row.key);
	if (!admitted || (!wanFrames && row.key.operation !== "text-to-video") || !row.page) return {};
	const read =
		`Options from ToAPIs’ API reference read ${row.page.accessed} (${row.page.sha256}).` +
		(row.containerNote
			? " Siluet ran its check on toapis.com. New requests go to api.toapis.com."
			: "");
	const scalarOptions = scalarWording(row, input);
	const framing = wanFrames ? wanFrameStatement(input) : admitted.framing?.(input);
	const framePath =
		wanFrames &&
		`wan3.0-video is the ToAPIs representative for ${row.key.operation} in offline fixtures. ${read} Siluet checked the file format with a paid text request on this model.`;
	return {
		samePath: framePath
			? admitted.representative
				? `Same request path as Standard. ${framePath} This mode was not individually tested on Prime.`
				: framePath
			: admitted.representative
				? `${admitted.shares ? `Same ${admitted.shares} as` : "Same request path as"} verified ${admitted.representative} on ToAPIs. ${read} ${admitted.ownCheck ?? "This model was not tested individually."}`
				: `${row.key.model} is the verified ToAPIs representative for ${admitted.verifiedFor ?? "text-to-video with seconds, a ratio in size and a fixed 720p"}. ${read}`,
		save: [saveDisclosure({ save: row.save ?? null }), admitted.durationNote, videoLimits]
			.filter(Boolean)
			.join(" "),
		...((row.countNote !== undefined || row.containerNote !== undefined) && {
			output: [
				// A page that states one output keeps the family's sentence.
				row.countNote !== undefined ? unstatedCountDisclosure : "ToAPIs returns one video.",
				...(row.containerNote !== undefined ? [checkedContainerDisclosure] : []),
				...(admitted.outputNote ? [admitted.outputNote] : []),
			].join(" "),
		}),
		// Wan's page documents no fallback; its Review states the missing lookup instead.
		...(row.recovery === "uncorrelated" && { routing: uncorrelatedDisclosure }),
		...(admitted.routing !== undefined && { routing: admitted.routing ?? undefined }),
		...(framing && { framing }),
		...(scalarOptions.length && { scalarOptions }),
		evidence: { url: admitted.page, date: row.page.accessed, title: admitted.title },
	};
}
