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
// Pin Omni text here too. It shares the negative prompt but has no cfg_scale.
// Kling frames have separate pins in kling-frames.ts and kling-omni-frames.ts.
const textPins = new Map([
	[
		"gemini-omni-flash-preview-official",
		"f26a17859eff72231f81c0c4f730144b29a2c31c6296d697d1058e5a8045591c",
	],
	[
		"gemini-omni-1.1-flash-preview-official",
		"67f604df5bfbbc28528d5d0a68585b20f64056106838b4908054e81d2870e9dd",
	],
	["kling-v2-6", "dc3c31006ff35750f93f8f05143ba26b1633fb382287910cc81ab9ca2a599123"],
	["kling-v3", "f1baaae0255e91dfc46e62b9dae9ca70adaa44f2d10f34e99d43529b4e28ce2c"],
	["kling-v3-omni", "c5bd58531817d5d7089771b3ddea636fd55de53c9234c82bef8f157996ef1046"],
]);

const framePins = new Map<string, string>([
	[
		"gemini-omni-flash-preview-official",
		"355e9ea570a58739ea57760964899cf5b3c2307f213acb21755f75be8a69b8fd",
	],
	[
		"gemini-omni-1.1-flash-preview-official",
		"40ccb9cdf2f4b75a312181d04277307830bb2766a56a54d108f81c7bf1c96841",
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
