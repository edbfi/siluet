// Authentic Queue requests from the frozen multi-clip Mini build before text scalars.
// Its queue/derived-video.ts SHA-256 begins 5d4b71a29407. The two tokens were signed with the
// fixture key and each accepted with explicit unknown-price consent.
import { decodePricingFeeds } from "../../src/lib/shared/pricing/feeds";
import { toapisFeed, toapisSnapshot } from "./toapis-feed";

export const miniScalarsOwner = "old-mini-scalars-fixture-owner";
export const miniScalarsCredential = "synthetic-mini-video-credential";
export const miniScalarsReviewKey = "3b".repeat(32);
export const miniScalarsNow = Date.parse("2026-12-06T12:00:00Z");
export const miniScalarsModel = "seedance-2-mini";
export const miniScalarsTask = "task_synthetic_mini_scalars_replay";
export const miniScalarsEndpoint = "https://toapis.com/v1/videos/generations";

export const miniScalarsPricing = decodePricingFeeds(
	toapisFeed({
		...toapisSnapshot,
		observedAt: "2026-12-05T12:00:00Z",
		models: {
			...toapisSnapshot.models,
			[miniScalarsModel]: { ...toapisSnapshot.models["seedance-2-5"], source: miniScalarsModel },
		},
		rates: [
			...toapisSnapshot.rates,
			{
				model: miniScalarsModel,
				tier: { resolution: "720p", has_video_input: "false" },
				usd: "1.12345",
			},
			{
				model: miniScalarsModel,
				tier: { resolution: "720p", has_video_input: "true" },
				usd: "8.98765",
			},
		],
	}),
);

const operationKey = {
	provider: "toapis",
	model: miniScalarsModel,
	route: "POST /v1/videos/generations",
	operation: "text-to-video",
};

// The prior build signed the exact Queue input. Preserve the field order.
export const miniScalarsRequest = {
	operationKey,
	draft: {
		model: miniScalarsModel,
		operation: operationKey.operation,
		prompt: "A paper model turns beside a window",
		options: {
			resolution: "720p",
			duration: 10,
			aspect_ratio: "16:9",
			generate_audio: false,
		},
	},
	count: 1,
	retryLimit: 0,
	acceptUnknown: true,
};

// Captured through the pre-scalars Queue and job tracker with a synthetic acknowledgement.
// Each token was accepted in its own old installation under the settings above.
export const priorMiniScalars = {
	claimedToken:
		"7626f98e-8d2c-4905-b2ca-061aa73bcf4f.4c8a6b4660b0ba73ee219eccb9fffd588a1814ae99c878ee89336cbfaec1ffb1.bb173ec96878094de879bfbc2459b1e7c99569cdd17e50af6120989e39c3aadc",
	unclaimedToken:
		"ffcc2143-611d-4a13-b366-b253178bd66c.4c8a6b4660b0ba73ee219eccb9fffd588a1814ae99c878ee89336cbfaec1ffb1.2c3ca4bca44664eb9d3d5d7b6af2febbaa45abf4ccde0ed328d1c0e207cc6987",
	post: '{"duration":10,"resolution":"720p","aspect_ratio":"16:9","generate_audio":false,"disable_nsfw":false,"return_last_frame":false,"model":"seedance-2-mini","prompt":"A paper model turns beside a window","client_business_id":"siluet-7626f98e-8d2c-4905-b2ca-061aa73bcf4f"}',
	quote: {
		status: "unknown",
		reason: "token-usage-unknown",
		maxAttempts: 1,
		advertisedUnitRate: {
			unit: "million-total-tokens",
			usd: "1.12345",
			approximateCredits: "224.69",
			sourceDate: "2026-12-05T12:00:00Z",
			source: {
				url: "https://toapis.com/model-guide/seedance-2-mini",
				scope: "public-advertised",
				region: "global-site",
				tier: null,
				publishedAt: null,
				cacheAgeSeconds: null,
			},
			creditsPerUsd: "200",
			conversionSourceUrl: "https://toapis.com/pricing",
			conversionCacheAgeSeconds: null,
			expiresAt: "2027-01-04T12:00:00.000Z",
		},
	},
	access: {
		state: "listed",
		text: "ToAPIs listed seedance-2-mini for this key at 2026-12-06 12:00:00 UTC.",
	},
	job: {
		id: "7626f98e-8d2c-4905-b2ca-061aa73bcf4f",
		binding: "b4876b86220a3efce5d31e54434e3c3a54ac28b1c414c8a77fa341d2d8686958",
		provider: "toapis",
		revision: 1,
		model: "seedance-2-mini",
		operation: "text-to-video",
		accepted_unknown: 1,
		state: "waiting",
		created_at: 1796558400000,
		poll_deadline: 1796558700000,
		business_id: "siluet-7626f98e-8d2c-4905-b2ca-061aa73bcf4f",
		save_seconds: 15,
		submission_recorded_at: 1796558400000,
		task_id: "task_synthetic_mini_scalars_replay",
		video_poll_deadline: 1796559000000,
		next_read_at: 1796558405000,
		video_terms: [
			"Same request path as verified Seedance 2.5 on ToAPIs. Options from ToAPIs' API reference read 2026-12-06 (e7b6367). This model was not tested individually.",
			"The prompt is sent to ToAPIs for one potentially billable submission. ToAPIs may send it to upstream processors and keeps API call logs for 90 days by default. Generated video results are documented for 30 days, but original links may fail sooner. Fallback availability and price are unknown.",
			"ToAPIs says disable_nsfw: false takes effect only for eligible accounts and regions. Siluet cannot check whether this key is eligible.",
			"Gallery saves complete H.264/AAC MP4 files up to 15 seconds, the provider's documented maximum for this mode, plus 1 second for container rounding, within its size and dimension limits. A completed billable clip outside them stays with the provider.",
			"ToAPIs returns one video. Gallery saves the verified MP4.",
			"ToAPIs listed seedance-2-mini for this key at 2026-12-06 12:00:00 UTC.",
		],
		contract: {
			v: 1,
			operationKey: {
				provider: "toapis",
				model: "seedance-2-mini",
				route: "POST /v1/videos/generations",
				operation: "text-to-video",
			},
			revision: "e7b6367ad6160c40da12209ff64bbfe8966defd653b04507e5e8938857a19c54",
			rowDigest: "c1975527a7611732e3e1515b644928bdbde69dc8903985d01f18ef61a46915f5",
			adapter: "toapis-video-v1",
			statusRoute: "GET /v1/videos/generations/{task_id}",
			result: {
				envelope: "toapis-video-v1",
				responseModel: "seedance-2-mini",
			},
			formats: {
				sent: null,
				expected: "video/mp4",
			},
		},
	},
};
