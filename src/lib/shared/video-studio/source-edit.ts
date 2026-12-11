import { assetReviewDisclosure } from "./seedance-review";

// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5/generation (2026-12-06):
// an edit takes one reference_video, duration -1 and adaptive framing, and lasts as long as the
// source. The submitted video_with_roles field documents 2–15 seconds per clip.
// https://ai.byteplus.com/ark/region:ap-southeast-1/docs/seedance-2-5: upstream edit input is 4–30 s.
// https://docs.toapis.com/docs/en/api-reference/videos/seedance/pricing (2026-12-07):
// submission preauthorizes an estimated token deposit and settles on usage.total_tokens.
const routeDuration = "ToAPIs documents 2–15 seconds per video_with_roles clip";
const modelDuration = "ToAPIs' model guide says editing reaches 30 seconds";
const upstreamDuration = "BytePlus documents 4–30 seconds for an edit upstream";
const routeEnforcement = "enforcement is unverified";
const sourceSave =
	"A source longer than 15 seconds can be charged for an edit Gallery may not save";
const mediaHandled =
	"A 15-second source plus its matching 15-second output accounts for 30 seconds of media handled";
const acceptanceMedia =
	"a 15-second source plus its matching output accounts for 30 seconds of media handled";
const containerAllowance =
	"Gallery allows the returned clip up to 1 second over its limit for container rounding";

export const sourceClipHint = `Public HTTP or HTTPS video URL, up to 2,048 UTF-8 bytes. Siluet does not open, check or clean it before sending it to ToAPIs. ${routeDuration} and ${upstreamDuration}; ${routeEnforcement}. Siluet recommends a 4–15-second source for a measured local file, but does not measure a public URL. ${sourceSave}; ${mediaHandled[0].toLowerCase()}${mediaHandled.slice(1)}. ${containerAllowance}.`;

export const editDisclosures = [
	"Queue sends your prompt and the complete source-clip URL, including any signed query, to ToAPIs. The link must work without cookies or extra headers. Use a new URL when the clip changes.",
	assetReviewDisclosure,
	`ToAPIs' video_with_roles field caps each file at an official 50 MB; its platform media-preparation ceiling is 100 MiB. ${routeDuration}. Upstream, BytePlus lists MP4 or MOV (H.264 or HEVC), 4–30 seconds for an edit, 300–6,000 px per edge, a width-to-height ratio of 0.4–2.5, 24–60 fps and 200 MB. It refuses direct videos with real human faces. This route's ${routeEnforcement}; Siluet does not check them.`,
	`The edit follows the source duration. ${routeDuration}; ${modelDuration}; ${upstreamDuration}; ${routeEnforcement}. Siluet does not measure a public URL. ${sourceSave}. ${mediaHandled}. ${containerAllowance}.`,
	"Actual usage and charges are unknown. ToAPIs pre-authorizes an estimated token deposit using the 30-second auto maximum, applicable input duration and a 10% buffer, then settles on usage.total_tokens. Exact edit charge, rounding and soundtrack behavior are unknown. Fallback availability and price are unknown.",
];

export const editAcceptance = `I agree to send the complete source-clip URL to ToAPIs. I accept the unknown charge and Gallery Save limitations, including that ${sourceSave[0].toLowerCase()}${sourceSave.slice(1)}, that ${acceptanceMedia}, and the returned clip's one-second container allowance.`;

// G11d’s source attestation binds the format and duration to the complete reviewed URL.
export const flashSourceHint =
	"Public MP4 or MOV link (HTTP or HTTPS), 2–15 seconds, up to 2,048 UTF-8 bytes. Siluet does not open or measure it.";
export const flashSourceAcceptance =
	"I confirm this URL points to a public MP4 or MOV clip 2–15 seconds long. I agree to send the complete URL to ToAPIs and accept adaptive framing, the unstated result count and the risk of a charge for a result Gallery cannot save.";
export const flashTotalAcceptance = "I accept that the total charge is unknown.";
export const flashEditDisclosures = [
	"Queue sends your prompt and the complete source-clip URL, including its query and fragment, to ToAPIs. The link must work without cookies or extra headers. Use a new URL when the clip changes.",
	assetReviewDisclosure,
	"ToAPIs documents 2–30 seconds per MP4 or MOV clip and 30 seconds total. Its official per-file limit is 50 MB, with a separate 100 MiB preparation ceiling. Siluet supports one 2–15-second public clip. Siluet does not open or measure the clip.",
	"The edit follows the actual source duration. A 15-second source and its matching edit account for 30 seconds of media. If the source is longer than you attest, ToAPIs may charge for an edit Gallery cannot save. Source dimensions, frame rate, exact codecs, enforcement, rounding and soundtrack behavior are unverified.",
	"ToAPIs chooses the framing for this edit and leaves the result count unstated. Gallery checks the result’s dimensions and saves only a result with exactly one clip. ToAPIs may charge even if Gallery cannot save the result.",
	"ToAPIs pre-authorizes an estimated deposit using the 30-second auto maximum, applicable source duration and a 10% buffer. Siluet cannot estimate the deposit or total from the link. ToAPIs settles on actual token usage.",
	"ToAPIs documents disable_nsfw: false for eligible accounts and regions. Filtering stays enabled where the account or region is restricted.",
];
