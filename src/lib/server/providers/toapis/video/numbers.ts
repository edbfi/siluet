import { isLegacyKlingFrame } from "../../../../shared/media-catalog/legacy-kling-frames";
import type { VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import { containerNoteProblem } from "../container-notes";
import { countNoteProblem } from "../count-notes";
import inventory from "../video-rows-inventory.json";
import { contractDigest, reference } from "./frame-evidence";

// Text-only pins include the exact page, field names, optionality and ranges.
// Gemini Flash 79–81 and 1.1 80–82 give no defaults. Kling 2.6 132–136
// and v3 170–174 type cfg_scale as a number despite quoting its default.
// Frame operations have their own independent pins in kling-frames.ts.
const textPins = new Map([
	[
		"gemini-omni-flash-preview-official",
		"3f78d9246c23fe346d5575be67d518860cf2e42acefdcf3d9f1a0406d1587e7d",
	],
	[
		"gemini-omni-1.1-flash-preview-official",
		"f80832e5e6e396b7a6cfd91dba77e77c390c6f462a06159bed6a40a18d8a84e4",
	],
	["kling-v2-6", "d48320a70fd9fdb67cd00a6b310d192e7824577bacce18bdf7e31b530a09866c"],
	["kling-v3", "2a3fb0ca2238bcce0a2258683f43f7669f40b0bfd82a1aefd7c3343fa895e988"],
]);

export function videoNumberProblem(row: VideoQueueRow) {
	const { key } = row;
	if (isLegacyKlingFrame(key)) return null;
	const pin =
		key.operation === "text-to-video" &&
		key.route === "POST /v1/videos/generations" &&
		key.provider === "toapis" &&
		textPins.get(key.model);
	if (
		!pin &&
		!row.fields.some(
			(f) =>
				f.kind === "number" ||
				["metadata.cfg_scale", "metadata.temperature", "metadata.topP"].includes(f.wire),
		)
	)
		return null;
	const { contract, ...descriptor } = row;
	const guides = inventory.text.filter((entry) => entry.model === key.model);
	const slug = key.model === "kling-v2-6" ? "kling-2-6" : key.model;
	return pin &&
		pin === contract &&
		contractDigest(descriptor) === pin &&
		guides.length === 1 &&
		guides[0].disposition === "covered" &&
		guides[0].accessed === row.page?.accessed &&
		guides[0].sha256 === row.page?.sha256 &&
		guides[0].source === `${reference}/videos/${slug}/generation` &&
		!countNoteProblem(row) &&
		!containerNoteProblem(row)
		? null
		: "Video number settings need current evidence for this operation.";
}
