import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { seedance25Page } from "../../../../shared/media-catalog/toapis/seedance-2-5";
import type { ExtensionModel } from "../../../../shared/video-studio/seedance-extension";
import type { CountNote } from "../count-notes";
import { errorGuide } from "../error-guide";
import { seedancePricingGuide, videoUploadGuide } from "../flash-edit";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";

// The upload and status guides do not establish that receipts and results
// use separate hosts. M8a withholds even a new path on the upload host.
// M8a, read offline 2026-12-23. models.md 213–214 still lists both editions.
// BytePlus, reread 2026-12-22: 7, 33–39, 319–325, 337–345, 494–502, 522–524, 532–545 and 580–586.
// Each input needs 2–30 s, at most 30 s in total. The 4 s minimum applies to
// the selected edit target. Extension requires Adaptive and follows the selected clip’s ratio.
// Applying the maker's omni-reference follow rule on these routes is an inference.
export const extensionFramingGuide = {
	url: "https://docs.byteplus.com/docs/en/modelark/create-video-generation-task-api.md",
	sha256: "ce326d09e8ea55343bd08bdca15bb1ec3f3fc2d66d749921de0cb9ea28df9281",
} as const;

// D2 rule 1, measured extension only. Neither generation page (34–159) has
// a count control or multi-video promise. Status 501 reads the first item,
// while 395–411 gives no maximum. A second item must hold the whole result.
const statusGuide = "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63";
const counts = {
	"seedance-2-5": {
		model: "seedance-2-5",
		reviewed: "2026-12-15",
		page: "93674d2be4334d7e899bb08970e8937b7ac562f9ab42bf4a1d39449fd2715a47",
		statusGuide,
	},
	"seedance-2-5-flash": {
		model: "seedance-2-5-flash",
		reviewed: "2026-12-15",
		page: "d75d19fe902677157f00e018592504a3b0842204d18e3d2473d900a09d534f09",
		statusGuide,
	},
} as const satisfies Record<ExtensionModel, CountNote>;

export function extensionEvidence(model: ExtensionModel) {
	const flash = inventory.text.filter((entry) => entry.model === "seedance-2-5-flash");
	const guide =
		model === "seedance-2-5"
			? { source: seedance25Page.url, sha256: seedance25Page.markdownSha256 }
			: flash.length === 1
				? flash[0]
				: undefined;
	return {
		generation: guide?.source,
		page: guide?.sha256,
		catalog: sources.pages.catalog.sha256,
		statusGuide: videoStatusGuide.sha256,
		errors: errorGuide.sha256,
		pricing: seedancePricingGuide.sha256,
		upload: videoUploadGuide.sha256,
		framing: extensionFramingGuide.sha256,
	};
}

export function extensionCountNote(
	model: ExtensionModel,
	evidence: ReturnType<typeof extensionEvidence>,
) {
	const note = counts[model];
	if (
		!note ||
		!evidence ||
		evidence.generation !==
			`https://docs.toapis.com/docs/en/api-reference/videos/${model}/generation` ||
		evidence.page !== note.page ||
		evidence.statusGuide !== note.statusGuide ||
		evidence.catalog !== "d8d9ce3063377198778c00a60863c0fea6dbfc43d367d4f94ade7b33f7193111" ||
		evidence.errors !== "73bdf2e2257cdfcbf1bad06ed16c5b53f17e95a9fe70c7c10bcec239b5c80e1a" ||
		evidence.pricing !== "cda43173850fc52508115592aef3f716e2a74e49676d0cbc09ee18319691e5cf" ||
		evidence.upload !== "979b4fdb7814d6fa15be35f57ba7338aafd433b6b48994304e5f8dd5beb400ff" ||
		evidence.framing !== "ce326d09e8ea55343bd08bdca15bb1ec3f3fc2d66d749921de0cb9ea28df9281"
	)
		return null;
	return note;
}
