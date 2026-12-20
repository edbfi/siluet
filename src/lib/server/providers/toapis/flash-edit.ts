import { flashEditOperation } from "../../../shared/media-catalog/registry";
import { countNoteBlocker } from "./count-notes";
import inventory from "./video-rows-inventory.json";
import { videoStatusGuide } from "./video-status-guide";

const generation = inventory.text.find(({ model }) => model === flashEditOperation.key.model);

// The 2026-12-19 revision drops only the Seedance 1.0 Fast section.
// Line 11 gives the source-duration and 10% buffer terms. The Flash generation page's
// duration field (54–58) gives the 30-second auto maximum for this exact model.
export const seedancePricingGuide = {
	url: "https://docs.toapis.com/docs/en/api-reference/videos/seedance/pricing.md",
	accessed: "2026-12-19",
	sha256: "cda43173850fc52508115592aef3f716e2a74e49676d0cbc09ee18319691e5cf",
} as const;

// Lines 33–77 document the multipart file, 50 MB limit and receipt fields.
export const videoUploadGuide = {
	url: "https://docs.toapis.com/docs/en/api-reference/uploads/videos.md",
	accessed: "2026-12-11",
	sha256: "979b4fdb7814d6fa15be35f57ba7338aafd433b6b48994304e5f8dd5beb400ff",
} as const;

// G11d only. Read generation.md lines 48–106 and 143–190 with video-status.md lines
// 337–419 and 501. No count parameter or multi-video promise; check the raw array.
// Re-pinning any of these sources leaves the edit terms stale until they are reviewed again.
export const flashEditReviewEvidence = {
	page: "d75d19fe902677157f00e018592504a3b0842204d18e3d2473d900a09d534f09",
	statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	pricingGuide: "cda43173850fc52508115592aef3f716e2a74e49676d0cbc09ee18319691e5cf",
} as const;

export const flashPricingReference = {
	url: seedancePricingGuide.url,
	date: seedancePricingGuide.accessed,
	title: "ToAPIs Seedance pricing reference",
};

export const flashEditProvenance = generation?.sha256
	? `Same request path as the verified Seedance 2.5 source edit on ToAPIs. Options from ToAPIs' API reference read ${generation.accessed} (${generation.sha256.slice(0, 7)}). This Flash edit was not individually live-tested.`
	: null;

type FlashEditEvidence = {
	page: string | undefined;
	statusGuide: string;
	pricingGuide: string;
};

export type FlashEditAdmission = Readonly<FlashEditEvidence & { qualified: boolean }>;
type MeasuredFlashEvidence = FlashEditEvidence & { uploadGuide: string };

export const flashEditAdmission: FlashEditAdmission = {
	// Public links stay held. G11d qualifies measured local uploads separately.
	qualified: false,
	page: generation?.sha256,
	statusGuide: videoStatusGuide.sha256,
	pricingGuide: seedancePricingGuide.sha256,
};

export function flashEditEvidenceProblem({ page, statusGuide, pricingGuide }: FlashEditEvidence) {
	if (page !== flashEditReviewEvidence.page || statusGuide !== flashEditReviewEvidence.statusGuide)
		return countNoteBlocker;
	return pricingGuide === flashEditReviewEvidence.pricingGuide
		? null
		: "Review needs the current ToAPIs Seedance pricing evidence.";
}

// Only measured edits depend on the upload guide. Bind all four watched digests
// independently of the held public URL fixture.
export function measuredFlashEvidence(): MeasuredFlashEvidence {
	return {
		page: generation?.sha256,
		statusGuide: videoStatusGuide.sha256,
		pricingGuide: seedancePricingGuide.sha256,
		uploadGuide: videoUploadGuide.sha256,
	};
}

export const measuredFlashReviewEvidence = {
	...flashEditReviewEvidence,
	uploadGuide: "979b4fdb7814d6fa15be35f57ba7338aafd433b6b48994304e5f8dd5beb400ff",
} as const;
export function measuredFlashEvidenceProblem(evidence: MeasuredFlashEvidence) {
	const problem = flashEditEvidenceProblem(evidence);
	if (problem) return problem;

	return evidence.uploadGuide === measuredFlashReviewEvidence.uploadGuide
		? null
		: "Review needs the current ToAPIs video upload evidence.";
}

export function flashEditBlocker(admission: FlashEditAdmission) {
	return (
		flashEditEvidenceProblem(admission) ??
		(admission.qualified
			? null
			: "Queue requires current reviewed Flash edit evidence and offline qualification.")
	);
}
