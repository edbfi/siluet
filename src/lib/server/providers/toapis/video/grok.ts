import { admitted, media } from "./contract";

/**
 * Grok Video 1.5 (rule 3): no `client_business_id`, so recovery is uncorrelated (decision 2); the
 * acknowledgement's `object` is `generation.task` (193) and the page links the status guide (232).
 * Its own paid check settled MP4. `disable_nsfw` is declared with eligibility wording (92–101).
 */
// https://docs.toapis.com/docs/en/api-reference/videos/grok-video-1.5/generation
const grokContract = admitted(
	"grok-video-1.5",
	"d1d173d17c0b03925b2498f3cac7d50c0520965dddfeda8d16ce20873e573089",
	{
		seconds: 15,
		quote:
			"Supported range is `1`–`15` seconds; the available maximum depends on the selected mode and account tier.",
	},
	{
		// Text mode is set explicitly, as the page asks of new requests (25, 50–52).
		fixed: { video_generation_mode: "text_to_video", disable_nsfw: false },
		d4: { d4: "declared" },
		accountRegion: true,
		containerChecked: true,
		recovery: "uncorrelated",
		submitObjects: ["generation.task"],
		recorded: [
			media("image", "string", 56, "One first-frame URL."),
			media("input_reference", "string", 62, "String alias for the first-frame URL."),
			media("last_frame", "string", 66, "Last-frame URL."),
			media("reference_images", "array", 70, "1-7 reference URLs", 7),
		],
	},
);

export const grokContracts = {
	"grok-video-1.5": grokContract,
};
