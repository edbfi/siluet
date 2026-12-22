import type { ReviewedRule } from "../../../../shared/media-catalog/schema";
import { flareImageRules } from "./image/flare";
import { flux1Rules } from "./image/flux-1";
import { fluxKleinRules } from "./image/flux-klein";
import { gptImage2Rules } from "./image/gpt-image-2";
import { ideogramImageRules } from "./image/ideogram";
import { klingImageRules } from "./image/kling";
import { klingNamedRules } from "./image/kling-named";
import { maiImageRules } from "./image/mai";
import { minimaxRules } from "./image/minimax";
import { nanoBanana3Rules } from "./image/nano-banana-3";
import { recraftRules } from "./image/recraft";
import { seedreamRules } from "./image/seedream";
import { translationRules } from "./image/translator";
import { wanImageRules } from "./image/wan";
import { videoRules } from "./video/rules";

// Reviewed rules and overrides, each bound to the SHA-256 of the canonical schema it was checked
// against. A changed schema makes it stale: the construct it replaced is uncovered again, and
// the override no longer narrows the row. Overrides may only narrow.

/**
 * The models each image rule binds on its hash. A rule binds its own model alone unless it names
 * the sibling that shares the hash (G7).
 */
const hashSiblings: Readonly<Record<string, readonly string[]>> = {
	"seedream-4.5": ["seedream-4.5", "seedream-4.5-edit"],
	"seedream-5.0-lite": ["seedream-5.0-lite", "seedream-5.0-lite-edit"],
	// A seedream-4 text-to-image body sends no image_urls, so the check never fires there.
	"seedream-4-edit": ["seedream-4-edit", "seedream-4"],
	"gpt-image-2": ["gpt-image-2", "gpt-image-2-edit"],
	"gpt-image-2.5-flare": ["gpt-image-2.5-flare", "gpt-image-2.5-sunburst"],
	"gpt-image-2.6-flare": ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"],
	"mai-image-2.6": ["mai-image-2.6", "mai-image-2.6-flash"],
	"mai-image-2.7": ["mai-image-2.7", "mai-image-2.7-flash"],
};
const named = (rule: ReviewedRule): ReviewedRule =>
	!rule.models && Object.hasOwn(hashSiblings, rule.model)
		? { ...rule, models: hashSiblings[rule.model] }
		: rule;

const imageRules: readonly ReviewedRule[] = [
	...translationRules,
	...wanImageRules,
	...recraftRules,
	...flux1Rules,
	...fluxKleinRules,
	...seedreamRules,
	...gptImage2Rules,
	...flareImageRules,
	...ideogramImageRules,
	...klingImageRules,
	...klingNamedRules,
	...maiImageRules,
	...minimaxRules,
	...nanoBanana3Rules,
];

export const reviewedRules: readonly ReviewedRule[] = [...imageRules.map(named), ...videoRules];
