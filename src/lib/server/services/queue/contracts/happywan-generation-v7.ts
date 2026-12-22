import type { generationV1 } from "./happywan-generation-v1";
import { generationV5 } from "./happywan-generation-v5";

// 22 December. Only the Poyo.ai catalog hash changed. ToAPIs keeps its v5 pins.
// Version 6 belongs to Seedance 1.0 Pro.
export const generationV7: typeof generationV1 = {
	...generationV5,
	poyoRevision: "51e1b3557cb54ff486c8781af96f687e151aa3b3",
	rows: {
		poyo: {
			happywan: {
				"text-to-video": "256f077b72ddce80da56b8f4b218f349d0faceb5f9e5c1f9fb57a554e1a4a3ab",
				"first-frame-to-video": "63dacd56dcb9b291e8ca4facb02bbd4d73f59747f98f1f8a76b56f79af5c534d",
				"first-and-last-frame-to-video":
					"d4f9a071365d2f33d275d1b3f481d28bbcd585d2811d3472f566360687e12b83",
				"reference-to-video": "4c740e91c90555ee149bc8ff3255d3e26887aca306b53e47a0863d7c6f007631",
			},
			"happywan-prime": {
				"text-to-video": "370a32663f286221cd3ae1a9a5b3118ab4a0e825acc4a15647bad47cb15c2cd3",
				"first-frame-to-video": "1b28aa9843e2de2adbf93b7f3187f34c4bac57a1cc92a969a7c0e5f47ad967e4",
				"first-and-last-frame-to-video":
					"fcbd5bbc87c9537f673c15d3a33ede70370e7893134b8ce7f5091e398b76595f",
				"reference-to-video": "cbbf4e03d84b7e8f8259ab75358ff9a07a8cd29ad1a03c806f8cbc7a55c768e6",
			},
		},
		toapis: generationV5.rows.toapis,
	},
};
