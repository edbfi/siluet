// https://docs.toapis.com/docs/en/api-reference/videos/seedance-2-5/generation (2026-12-06):
// an edit takes one reference_video, duration -1 and adaptive framing, and lasts as long as the
// source. The submitted video_with_roles field documents 2–15 seconds per clip.
// https://ai.byteplus.com/ark/region:ap-southeast-1/docs/seedance-2-5: upstream edit input is 4–30 s.
// https://docs.toapis.com/docs/en/api-reference/videos/seedance/pricing (2026-12-07):
// submission preauthorizes an estimated token deposit and settles on usage.total_tokens.
// https://toapis.com/data-retention: API call logs are kept 90 days by default.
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
	"Queue sends your prompt and the complete source-clip URL, including any signed query, to ToAPIs and possibly its upstream processors. They can retrieve and keep the clip with its soundtrack and metadata; their access, fetch timing and copy retention are unknown, fetched copies can outlive a signed link, and ToAPIs keeps API call logs for 90 days by default. The link must work without cookies or extra headers. Use a new URL when the clip changes.",
	"Asset review can keep the task queued for up to 20 minutes per round by default. Siluet checks for the first 10 minutes, then for 5 minutes after each 5-minute pause, until ToAPIs' 30-day retention ends. Refresh status in Jobs can check sooner unless ToAPIs asks Siluet to wait. ToAPIs documents no video generation fee for a failed asset review, and Jobs shows a refund only when billing confirms it.",
	`ToAPIs' video_with_roles field caps each file at an official 50 MB; its platform media-preparation ceiling is 100 MiB. ${routeDuration}. Upstream, BytePlus lists MP4 or MOV (H.264 or HEVC), 4–30 seconds for an edit, 300–6,000 px per edge, a width-to-height ratio of 0.4–2.5, 24–60 fps and 200 MB. It refuses direct videos with real human faces. This route's ${routeEnforcement}; Siluet does not check them.`,
	`The edit follows the source duration. ${routeDuration}; ${modelDuration}; ${upstreamDuration}; ${routeEnforcement}. Siluet does not measure a public URL. ${sourceSave}. ${mediaHandled}. ${containerAllowance}.`,
	"Actual usage and charges are unknown. ToAPIs pre-authorizes an estimated token deposit using the 30-second auto maximum, applicable input duration and a 10% buffer, then settles on usage.total_tokens. Exact edit charge, rounding and soundtrack behavior are unknown. Fallback availability and price are unknown.",
];

export const editAcceptance = `I accept the unknown charge, sending the complete source-clip URL to ToAPIs and its processors under their access and retention terms, and Gallery Save limitations, including that ${sourceSave[0].toLowerCase()}${sourceSave.slice(1)}, that ${acceptanceMedia}, and the returned clip's one-second container allowance.`;
