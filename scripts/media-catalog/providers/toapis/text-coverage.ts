import { videoPromptBytes } from "../../../../src/lib/shared/video-studio/prompt-limit";
import type { DerivedOption, DerivedRow, Domain } from "../../derive";
import { imageTextEnvelope } from "../../toapis-derive";
import type { Offered } from "../../verified";

// A local ceiling never establishes a provider limit. Until the composer actually offers
// the field on this operation, the omission still belongs to question 6.
export function toapisTextLimit(
	row: DerivedRow,
	option: DerivedOption,
	domain: Domain,
	choice: Offered | undefined,
) {
	if (option.kind !== "free-text" || option.field === "prompt" || domain.maxLength !== undefined)
		return;
	const silent =
		(row.media === "image" && !option.gap) || (row.media === "video" && option.gap?.question === 6);
	if (!silent) return;
	const available =
		choice &&
		(row.media === "image"
			? "maxCodePoints" in choice && choice.maxCodePoints >= imageTextEnvelope
			: "maxBytes" in choice && choice.maxBytes >= videoPromptBytes);
	return {
		reason: available ? "character limit not documented" : "free text: question 6",
		question: available ? 10 : 6,
	};
}
