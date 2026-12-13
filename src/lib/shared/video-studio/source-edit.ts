import { assetReviewDisclosure } from "./seedance-review";

// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5/generation.md (2026-12-13):
// Siluet sends one reference_video, duration -1 and adaptive framing for edits.
// The output length matches the source.
// https://ai.byteplus.com/ark/region:ap-southeast-1/docs/seedance-2-5: upstream edit input is 4–30 s.
// https://docs.toapis.com/docs/en/api-reference/videos/seedance/pricing (2026-12-07):
// submission preauthorizes an estimated token deposit and settles on usage.total_tokens.
const routeDuration = "ToAPIs documents 2–30 seconds per clip and 30 seconds total.";
const editDuration = `${routeDuration} BytePlus documents 4–30 seconds for an edit upstream. Enforcement is unverified.`;
const editLimits = `${editDuration} Siluet does not measure a public URL. An edit outside Gallery’s limits can still incur a charge. A 30-second source and its matching edit account for 60 seconds of media. Gallery allows the returned clip up to 1 second over its limit for container rounding.`;

export const sourceClipHint = `Public HTTP or HTTPS video URL, up to 2,048 UTF-8 bytes. Siluet does not open, check or clean it before sending it to ToAPIs. ${editLimits}`;

export const editChargeDisclosure =
	"Actual usage and charges are unknown. ToAPIs pre-authorizes an estimated token deposit using the 30-second auto maximum, applicable input duration and a 10% buffer, then settles on usage.total_tokens. Exact edit charge, rounding and soundtrack behavior are unknown. Fallback availability and price are unknown.";

export const editDisclosures = [
	"Queue sends your prompt and the complete source-clip URL, including any signed query, to ToAPIs. The link must work without cookies or extra headers. Use a new URL when the clip changes.",
	assetReviewDisclosure,
	`ToAPIs' video_with_roles field caps each file at an official 50 MB. Its platform media-preparation ceiling is 100 MiB. ${routeDuration} Upstream, BytePlus lists MP4 or MOV (H.264 or HEVC), 4–30 seconds for an edit, 300–6,000 px per edge, a width-to-height ratio of 0.4–2.5, 24–60 fps and 200 MB. It refuses direct videos with real human faces. This route's enforcement is unverified. Siluet does not check them.`,
	`The edit follows the source duration. ${editLimits}`,
	editChargeDisclosure,
];

export const editAcceptance =
	"I agree to send the complete source-clip URL to ToAPIs. I accept the unknown charge even if Gallery cannot save the edit. I understand the 30-second Save limit, the one-second allowance for container rounding and that a 30-second source and matching edit account for 60 seconds of media.";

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
