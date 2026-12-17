// Server callers bind the catalog choices here. Browser code uses seedream-draft with page data.
import { offeredFormats } from "../media-catalog/formats";
import { poyoOutputFormats } from "../media-catalog/poyo-formats";
import { seedreamRoutes } from "../media-catalog/registry";
import { seedream55Formats, standardPromptSupported } from "../media-catalog/toapis/seedream-5.5";
import * as draft from "./seedream-draft";
import type { SeedreamProvider } from "./seedream-options";

export {
	buildSeedreamRequest,
	type SeedreamDraft,
	type SeedreamOperation,
	type SeedreamReviewInput,
} from "./seedream-draft";

// Each provider's offered formats come from its own row data: Poyo.ai's derived row and the
// formats ToAPIs' page documents.
const formats = {
	poyo: poyoOutputFormats(seedreamRoutes.poyo.model),
	toapis: offeredFormats(seedream55Formats),
};

/** The output formats Seedream offers on a provider, with the one the composer preselects. */
export function seedreamFormats(provider: SeedreamProvider) {
	const offered = formats[provider];
	if (offered.state !== "offered")
		throw new Error(`Seedream on ${provider} offers no output format.`);
	return { values: offered.values, preselected: offered.preselected };
}

// Send both providers’ choices in page data so Image Studio can create its first draft
// before decodeProjection finishes unpacking the catalog.
export const seedreamChoices = {
	formats: { poyo: seedreamFormats("poyo"), toapis: seedreamFormats("toapis") },
	standardPromptSupported,
};
export type SeedreamChoices = typeof seedreamChoices;

export const createSeedreamDraft = draft.createSeedreamDraft.bind(null, seedreamChoices);
export const switchSeedreamDraft = draft.switchSeedreamDraft.bind(null, seedreamChoices);
export const validateSeedreamDraft = draft.validateSeedreamDraft.bind(null, seedreamChoices);
