import { delivery, matchesGeneration, providerEvidence } from "./happywan-generation-v1";
import type { sharedVideoReview } from "./shared-video-review";

// Frozen first production reader. A re-pin adds a version and switches
// issuance to it. Never update the pins for an already issued contract.
const rows: Record<
	"poyo" | "toapis",
	Record<"happywan" | "happywan-prime", Readonly<Record<string, string>>>
> = {
	poyo: {
		happywan: {
			"text-to-video": "dc498def3b3dcaf0c8e58d74bc74d673c6b01cf4791fae0c044d2580f2a81afa",
			"first-frame-to-video": "157317a80da0f48ee657fbce42fa7da97718d42831e904a29b52d66d92555bf3",
			"first-and-last-frame-to-video":
				"ede1351c5de20e1c7b4fe33e201f76c074637baf6efc2a75b846fafd137ac132",
			"reference-to-video": "4f56a5c37738e665aaebe3c9b4767f069626ffad0e9fea7c63cbdabf14fece0d",
		},
		"happywan-prime": {
			"text-to-video": "cd987522e8e08356cdc36621cd3edfff272c6d4a990d7b5e826558bc8b6f577a",
			"first-frame-to-video": "e74de020f213ef2f61e3e1dc4baf0f7cf27e72bf3bc81c823f0069e42429a7c4",
			"first-and-last-frame-to-video":
				"ff8b391d5c24b35c326cecb6216be90c4d5eff3147f3cef99b6a73f22e394063",
			"reference-to-video": "36b892e94e3dddd34e2b350865c02b4a7367da642cdcb6f74f47ff68582c180a",
		},
	},
	toapis: {
		happywan: {
			"text-to-video": "dc77d92199c6d550ef3093dd04be9a282351c66bd1dd66396d726fa26f87ab06",
			"first-frame-to-video": "6d70f966997b4d65edad546fdfd01ec5e32e1a371024dc017f071def2ebf0208",
			"first-and-last-frame-to-video":
				"0fddb47ddee9ac4ff286ea403e54c4aa92f9ca4a3467890a57d2d971b12198ba",
			"multimodal-reference-to-video":
				"cbee27c437a848ed00cf67a2db27533ad2a241d72c90fa24863fc889fcf58c08",
		},
		"happywan-prime": {
			"text-to-video": "8162cddc6d086805901c0c22c6bf04702ae305ef81551b7ebc4d783b71deb237",
			"first-frame-to-video": "c7f4322ed05ec1ae8e47c4714a78f779f30a4a4e8f4bf76e6a2414f0ba0528db",
			"first-and-last-frame-to-video":
				"927fdc3eea9fa2905f6b3714c0a745e925ffba7b7df3caba386772d580b41e51",
			"multimodal-reference-to-video":
				"d3d79ebd59ffea969e1e7840670c560a376a1b7db0327ed392b760ba20d81c29",
		},
	},
};

export const generationV2 = { rows, delivery, providerEvidence, primeReferences: 10 };

export function issuedHappyWanGeneration(
	profile: NonNullable<ReturnType<typeof sharedVideoReview>>,
	job: { provider: string; model: string; operation: string | null },
) {
	return matchesGeneration(profile, job, generationV2);
}
