import { isGeminiOmniFrame, isGeminiOmniModel } from "../../../../shared/media-catalog/gemini-omni";
import { isLegacyKlingFrame } from "../../../../shared/media-catalog/legacy-kling-frames";
import type { VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import { containerNoteProblem } from "../container-notes";
import { countNoteProblem } from "../count-notes";
import inventory from "../video-rows-inventory.json";
import { contractDigest, frameEvidenceChanged, reference } from "./frame-evidence";

// Text-only pins include the exact page, field names, optionality and ranges.
// Gemini Flash 79–81 and 1.1 80–82 give no defaults. Kling 2.6 132–136
// and v3 170–174 type cfg_scale as a number despite quoting its default.
// Kling frame operations have independent pins in kling-frames.ts.
const textPins = new Map([
	[
		"gemini-omni-flash-preview-official",
		"f26a17859eff72231f81c0c4f730144b29a2c31c6296d697d1058e5a8045591c",
	],
	[
		"gemini-omni-1.1-flash-preview-official",
		"67f604df5bfbbc28528d5d0a68585b20f64056106838b4908054e81d2870e9dd",
	],
	["kling-v2-6", "d48320a70fd9fdb67cd00a6b310d192e7824577bacce18bdf7e31b530a09866c"],
	["kling-v3", "2a3fb0ca2238bcce0a2258683f43f7669f40b0bfd82a1aefd7c3343fa895e988"],
]);

const framePins = new Map<string, string>([
	[
		"gemini-omni-flash-preview-official",
		"36e5f88c040de950ceb8792f946b5ecd9165ea3a104bd632dbb7571e3a738a66",
	],
	[
		"gemini-omni-1.1-flash-preview-official",
		"17f35b35f6ea74248133137732d4fbc629e86155e4333160ab47eef089536120",
	],
]);

export function videoNumberProblem(row: VideoQueueRow) {
	const { key } = row;
	if (isLegacyKlingFrame(key)) return null;
	const pin = isGeminiOmniFrame(key)
		? framePins.get(key.model)
		: key.operation === "text-to-video" &&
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
	// These pins also bind the selector map and omissions. Check the live note
	// and record for uniqueness even when the descriptor predates a re-pin.
	if (isGeminiOmniModel(key.model))
		return pin &&
			row.containerNote &&
			guides[0]?.accessed === row.page?.accessed &&
			!frameEvidenceChanged(
				row,
				{
					source: `${reference}/videos/${key.model}/generation`,
					page: row.containerNote.page,
					record: row.containerNote.record,
				},
				pin,
			)
			? null
			: "Gemini Omni needs current evidence for this operation.";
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
