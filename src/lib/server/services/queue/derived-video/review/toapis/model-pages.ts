import { grouped } from "../../../../../../shared/text";
import {
	flashAdaptiveLimits,
	seedance2AdaptiveLimits,
} from "../../../../../providers/toapis/video/seedance-2-text";
import { toapisVideoPage, uncorrelatedDisclosure } from "./disclosures";

const nestedSettingsRepresentative =
	"MiniMax-Hailuo-02 is the offline representative for nested settings.";

// Generation 166–205. The December 9 request omitted metadata.
export const h3MaxExpansionDisclosure = `${nestedSettingsRepresentative} This option was not tested individually with ToAPIs. Siluet infers a nested extra object from the guide’s field path. Siluet sends disable_nsfw as false. ToAPIs disables expansion if disable_nsfw is true or omitted. Account or region restrictions can still apply, and their effect on expansion is unknown. Input review always applies. Expanded prompts undergo a second review and can be refused. Siluet never changes expansion or filtering after refusal.`;
export const viduMetadataDisclosure = `${nestedSettingsRepresentative} These options were not tested individually with ToAPIs.`;
const hailuoChecks =
	"The earlier checks on toapis.com sent all three defaults explicitly and omitted disable_nsfw. The charges do not establish a rate. Those checks did not test other settings.";
const samplingNote =
	"Siluet sends the prompt without media or a task override. The model infers the mode from the prompt and any input media. Siluet omits the previous interaction ID because ToAPIs does not explain where to get one or when it applies. MiniMax-Hailuo-02 is the offline representative for nested JSON objects. gemini-omni-flash-preview-official is the offline representative for the sampling settings Temperature and Top P. The paid check did not test these settings.";
const adherenceNote =
	"kling-v3 is the offline representative for Prompt adherence. The paid check did not test this setting.";
const coveredNote =
	"These settings are contract-covered and were not tested individually on this model.";
const ownCheck = "Siluet tested this model only with one paid check of its file format.";
/** A legacy Kling ID's own check settled its reply as well as its file format (rule 6). */
const ownReplyCheck =
	"Siluet tested this model only with one paid check of its reply and file format.";
/** What Kling's `mode` values make, as each legacy Kling page states them. */
export const klingModeNote = "Kling's std mode makes 720p video and pro mode 1080p.";
/**
 * Kling 3.0 Turbo's page rejects `audio` (17), and Kling 4.0's and 4.0 Flash's refuse it (92, 91),
 * yet each paid check's clip carried an AAC track, so Review promises no silent clip.
 */
export const klingTurboAudioNote =
	"ToAPIs offers no audio setting for this model, and its clip can still include sound.";

/**
 * Grok Video 1.5's 15 s is the page's ceiling, not every account's: "Supported range is `1`–`15`
 * seconds; the available maximum depends on the selected mode and account tier." (78). Review
 * states it beside the Save limit, which stays 15 s.
 */
export const grokDurationNote =
	"ToAPIs says the available maximum depends on the selected mode and account tier, so an account may be limited below 15 seconds.";

export function seedanceAdaptiveFraming(
	version: "2.0" | "2.5",
	input?: Readonly<Record<string, unknown>>,
) {
	if (input?.aspect_ratio !== "adaptive") return;
	const tier = input.resolution;
	if (tier !== "480p" && tier !== "720p") return;
	const { edge, area } = (version === "2.0" ? seedance2AdaptiveLimits : flashAdaptiveLimits)[tier];
	const source = version === "2.0" ? "BytePlus’s 2.0 table" : "BytePlus";
	const caveat =
		version === "2.0"
			? "ToAPIs guarantees neither framing nor dimensions."
			: "ToAPIs guarantees neither.";
	return `Adaptive. Siluet infers from ${source} that the model chooses the framing from your prompt. At ${tier}, Siluet estimates a maximum edge of ${grouped(edge)} px and a maximum area of ${grouped(area)} pixels from the same guide. ${caveat}`;
}

/**
 * The admitted ToAPIs text rows: each page, and the representative its path follows. A
 * representative names what it is verified for.
 */
export const admittedText: Readonly<
	Record<
		string,
		{
			page: string;
			title: string;
			representative: string | null;
			verifiedFor?: string;
			/** What was tested on this model itself, in place of "not tested individually". */
			ownCheck?: string;
			/** What it shares with its representative, where the request wire differs. */
			shares?: string;
			/**
			 * The model's own routing note, or null where its page documents neither a fallback nor
			 * a missing lookup. Absent, the row keeps the family's.
			 */
			routing?: string | null;
			/** A request limit the page sets below its documented maximum, apart from the Save limit. */
			durationNote?: string;
			/** What the model's own clip may hold beyond the family's output sentence. */
			outputNote?: string;
			framing?: (input?: Readonly<Record<string, unknown>>) => string | undefined;
		}
	>
> = {
	"seedance-2-5-flash": {
		page: `${toapisVideoPage}/seedance-2-5-flash/generation`,
		title: "Seedance 2.5 flash API reference",
		framing: (input) => seedanceAdaptiveFraming("2.5", input),
		representative: "Seedance 2 Mini",
	},
	// The Ext wire's verified representative.
	"seedance-2-ext": {
		page: `${toapisVideoPage}/seedance-2-ext/generation`,
		title: "seedance-2-ext API reference",
		representative: null,
	},
	"seedance-2.5-ext": {
		page: `${toapisVideoPage}/seedance-2-5-ext/generation`,
		title: "seedance-2.5-ext API reference",
		representative: "seedance-2-ext",
	},
	"MiniMax-Hailuo-02": {
		page: `${toapisVideoPage}/minimax-hailuo/generation`,
		title: "MiniMax Hailuo 02 API reference",
		representative: null,
		verifiedFor:
			"text-to-video with duration and resolution tiers, including optional metadata, in offline fixtures",
		outputNote: hailuoChecks,
	},
	"MiniMax-Hailuo-2.3": {
		page: `${toapisVideoPage}/minimax-hailuo-2.3/generation`,
		title: "MiniMax Hailuo 2.3 API reference",
		representative: "MiniMax-Hailuo-02",
		ownCheck: "Siluet tested this model only with one paid check of its file format (MP4).",
		outputNote: `${hailuoChecks} ${coveredNote}`,
	},
	"wan2.6": {
		page: `${toapisVideoPage}/wan2.6/generation`,
		title: "Wan 2.6 API reference",
		framing: (input) =>
			typeof input?.size === "string"
				? `ToAPIs specifies ${input.size.replace("*", " × ")} output pixels for this size. Gallery checks the delivered clip against its Save limits.`
				: undefined,
		representative: null,
		verifiedFor:
			"text-to-video with explicit pixel dimensions and task-ID tracking in offline fixtures",
	},
	// The `ratio` wire and uncorrelated recovery's verified representative (G11a Wan 3.0 amendment).
	"wan3.0-video": {
		page: `${toapisVideoPage}/wan3.0/generation`,
		title: "Wan 3.0 API reference",
		representative: null,
		verifiedFor:
			"text-to-video with a ratio, prompt rewriting, an optional negative prompt and no request lookup, reading the clip by its task ID",
	},
	"wan3.0-video-prime": {
		page: `${toapisVideoPage}/wan3.0/generation`,
		title: "Wan 3.0 API reference",
		representative: "wan3.0-video",
		ownCheck:
			"Siluet checked Prime’s file format in one paid request. The negative prompt was not individually tested on Prime.",
	},
	// The explicit generation mode with uncorrelated recovery's verified representative (rule 3).
	"grok-video-1.5": {
		page: `${toapisVideoPage}/grok-video-1.5/generation`,
		title: "Grok Video 1.5 API reference",
		representative: null,
		verifiedFor:
			"text-to-video with an explicit generation mode and no request lookup, reading the clip by its task ID",
		durationNote: grokDurationNote,
	},
	// The `action` wire, a `video` acknowledgement and uncorrelated recovery's verified
	// representative (rule 3).
	"happyhorse-1.1": {
		page: `${toapisVideoPage}/happyhorse/generation`,
		title: "HappyHorse 1.1 API reference",
		representative: null,
		verifiedFor:
			"text-to-video with an action, a video acknowledgement and no request lookup, reading the clip by its task ID",
	},
	// HappyHorse's acknowledgement and recovery on a plain tier and ratio wire (rule 3); each page
	// states one output.
	"gemini-omni-flash-preview-official": {
		page: `${toapisVideoPage}/gemini-omni-flash-preview-official/generation`,
		title: "Gemini Omni Flash API reference",
		outputNote: samplingNote,
		representative: "happyhorse-1.1",
		shares: "acknowledgement and recovery",
		ownCheck: "Siluet checked the file format with a paid text request on this model.",
	},
	"gemini-omni-1.1-flash-preview-official": {
		page: `${toapisVideoPage}/gemini-omni-1.1-flash-preview-official/generation`,
		title: "Gemini Omni 1.1 API reference",
		outputNote: `${samplingNote} ${coveredNote}`,
		representative: "happyhorse-1.1",
		shares: "acknowledgement and recovery",
		ownCheck: "Siluet checked the file format with a paid text request on this model.",
	},
	// Wan 3.0's hedged acknowledgement and recovery, with an audio switch, on a tier and ratio wire
	// (rule 5, batch 2).
	...Object.fromEntries(
		["viduq3-pro", "viduq3-turbo"].map((model) => [
			model,
			{
				page: `${toapisVideoPage}/viduq3/generation`,
				title: "Vidu Q3 API reference",
				routing: `${uncorrelatedDisclosure} Vidu Q3 Pro is the offline representative for these text settings.${model === "viduq3-turbo" ? " Turbo is contract-covered." : ""} ${viduMetadataDisclosure}`,
				representative: "wan3.0-video",
				ownCheck,
			},
		]),
	),
	// The legacy Kling acknowledgement on the `mode` wire with business-ID lookup (rule 6, batch 2);
	// no Kling page documents a fallback.
	"kling-v3": {
		page: `${toapisVideoPage}/kling-v3/generation`,
		title: "Kling v3 API reference",
		outputNote: adherenceNote,
		representative: null,
		verifiedFor:
			"text-to-video with a Kling mode, the legacy Kling reply and request lookup, recovering the clip by Siluet's request ID",
		routing: klingModeNote,
	},
	"kling-v2-6": {
		page: `${toapisVideoPage}/kling-2-6/generation`,
		title: "Kling v2.6 API reference",
		outputNote: `${adherenceNote} ${coveredNote}`,
		representative: "kling-v3",
		ownCheck: "Siluet checked the reply and file format with a paid text request on this model.",
		routing: klingModeNote,
	},
	"kling-3.0-turbo": {
		page: `${toapisVideoPage}/kling-3.0-turbo/generation`,
		title: "Kling 3.0 Turbo API reference",
		representative: "kling-v3",
		// Its `resolution` wire differs from kling-v3's `mode`; only the reply and lookup are shared.
		shares: "legacy Kling reply and request lookup",
		ownCheck: ownReplyCheck,
		routing: null,
		outputNote: klingTurboAudioNote,
	},
	// Kling v3's wire, with the hedged acknowledgement of rule 5.
	"kling-v3-omni": {
		page: `${toapisVideoPage}/kling-v3-omni/generation`,
		title: "Kling v3 Omni API reference",
		representative: "kling-v3",
		ownCheck,
		routing: klingModeNote,
	},
	// Kling's request lookup on a `resolution` wire with SDR sent, and rule 7's reply: each page
	// states `generation.task`, and each ID's own check was acknowledged with `video`.
	...Object.fromEntries(
		[
			["kling-4.0", "Kling 4.0"],
			["kling-4.0-flash", "Kling 4.0 Flash"],
		].map(([model, name]) => [
			model,
			{
				page: `${toapisVideoPage}/${model}/generation`,
				title: `${name} API reference`,
				representative: "kling-v3",
				shares: "request lookup",
				ownCheck: ownReplyCheck,
				routing: null,
				outputNote: klingTurboAudioNote,
			},
		]),
	),
	// The Seedance wire with business-ID lookup; the page documents no fallback (rule 3).
	...Object.fromEntries(
		["MiniMax-H3", "MiniMax-H3-Highspeed", "MiniMax-H3-Lite", "MiniMax-H3-Max"].map((model) => [
			model,
			{
				page: `${toapisVideoPage}/minimax-h3/generation`,
				title: "MiniMax Hailuo H3 API reference",
				representative: "Seedance 2 Mini",
				ownCheck,
				routing: model === "MiniMax-H3-Max" ? h3MaxExpansionDisclosure : null,
			},
		]),
	),
};
