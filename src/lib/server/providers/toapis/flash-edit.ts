import { flashEditOperation } from "../../../shared/media-catalog/registry";
import { countNoteBlocker } from "./count-notes";
import inventory from "./video-rows-inventory.json";
import { videoStatusGuide } from "./video-status-guide";

const generation = inventory.text.find(({ model }) => model === flashEditOperation.key.model);

// Line 11 gives the source-duration and 10% buffer terms. The Flash generation page's
// duration field (54–58) gives the 30-second auto maximum for this exact model.
export const seedancePricingGuide = {
	url: "https://docs.toapis.com/docs/en/api-reference/videos/seedance/pricing.md",
	accessed: "2026-12-11",
	sha256: "aff1c62af52aa049a6e1f5bab6c605069e0cb3786dab7074fea74ae65ea3b630",
} as const;

// G11d only. Read generation.md lines 48–106 and 143–190 with video-status.md lines
// 337–419 and 501. No count parameter or multi-video promise; check the raw array.
// Re-pinning any of these sources leaves the edit terms stale until they are reviewed again.
export const flashEditReviewEvidence = {
	page: "d75d19fe902677157f00e018592504a3b0842204d18e3d2473d900a09d534f09",
	statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	pricingGuide: "aff1c62af52aa049a6e1f5bab6c605069e0cb3786dab7074fea74ae65ea3b630",
} as const;

export const flashPricingReference = {
	url: seedancePricingGuide.url,
	date: seedancePricingGuide.accessed,
	title: "ToAPIs Seedance pricing reference",
};

export const flashEditProvenance = generation?.sha256
	? `Same request path as the verified Seedance 2.5 source edit on ToAPIs. Options from ToAPIs' API reference read ${generation.accessed} (${generation.sha256.slice(0, 7)}). This Flash edit was not individually live-tested.`
	: null;

export type FlashEditAdmission = {
	readonly qualified: boolean;
	readonly page: string | undefined;
	readonly statusGuide: string;
	readonly pricingGuide: string;
};

export const flashEditAdmission: FlashEditAdmission = {
	// The revised G11d terms await council. Only the offline fixture build enables Queue.
	qualified: false,
	page: generation?.sha256,
	statusGuide: videoStatusGuide.sha256,
	pricingGuide: seedancePricingGuide.sha256,
};

export function flashEditEvidenceProblem({ page, statusGuide, pricingGuide }: FlashEditAdmission) {
	if (page !== flashEditReviewEvidence.page || statusGuide !== flashEditReviewEvidence.statusGuide)
		return countNoteBlocker;
	return pricingGuide === flashEditReviewEvidence.pricingGuide
		? null
		: "Review needs the current ToAPIs Seedance pricing evidence.";
}

export function flashEditBlocker(admission: FlashEditAdmission) {
	return (
		flashEditEvidenceProblem(admission) ??
		(admission.qualified
			? null
			: "Queue requires current reviewed Flash edit evidence and offline qualification.")
	);
}
