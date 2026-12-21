import { seedance25Page } from "../../../../shared/media-catalog/toapis/seedance-2-5";
import { seedancePricingGuide } from "../flash-edit";
import { videoStatusGuide } from "../video-status-guide";

// Rechecked 2026-12-21. Generation 118–122 limits the singleton to text.
// Pricing 11 gives no search rate. Status 444–457 makes usage optional.
export function seedance25TextEvidence() {
	const { url, markdownSha256 } = seedance25Page;
	const reference = "https://docs.toapis.com/docs/en/api-reference";
	if (
		url !== `${reference}/videos/seedance-2-5/generation` ||
		markdownSha256 !== "93674d2be4334d7e899bb08970e8937b7ac562f9ab42bf4a1d39449fd2715a47" ||
		seedancePricingGuide.url !== `${reference}/videos/seedance/pricing.md` ||
		seedancePricingGuide.sha256 !==
			"cda43173850fc52508115592aef3f716e2a74e49676d0cbc09ee18319691e5cf" ||
		videoStatusGuide.url !== `${reference}/tasks/video-status.md` ||
		videoStatusGuide.sha256 !== "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63"
	)
		return null;
	return {
		url,
		markdownSha256,
		pricing: seedancePricingGuide.sha256,
		status: videoStatusGuide.sha256,
	};
}
