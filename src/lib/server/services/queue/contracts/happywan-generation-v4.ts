import type { generationV1 } from "./happywan-generation-v1";
import { generationV3 } from "./happywan-generation-v3";

// 18 December. The updated Alibaba evidence changes only the Poyo.ai row digests. ToAPIs changed
// its model catalog and generation guide. Keep the 21 sizes and delivery limits.
export const generationV4: typeof generationV1 = {
	...generationV3,
	providerEvidence: {
		poyo: generationV3.providerEvidence.poyo,
		toapis: {
			...generationV3.providerEvidence.toapis,
			guide: "ba08391f4efbaf40d0764da658b373a081f4a41084c0b73ed9a1fdf522dc6a56",
		},
	},
	rows: {
		poyo: {
			happywan: {
				"text-to-video": "86724f546cc2cf494193520561d6c0db633df1cd1504d7d77af1c1d8f681f273",
				"first-frame-to-video": "ef5e6f9ebee586f942dcb2facf56696a769300146ee7e5a8eea5589508e6bed8",
				"first-and-last-frame-to-video":
					"f57f0427425e58fedb42d0253b01c2439034142a4533efdb6e3bf3eb0abbaff0",
				"reference-to-video": "c5ff886ec9392f5c08377042268e93701095abeee78acb20f91c88283a03deef",
			},
			"happywan-prime": {
				"text-to-video": "f779db9064f21636961fb5a7aee604f9ea0da9142927b50b1e217a8dd1c4b5ec",
				"first-frame-to-video": "a49da9c2a8474ef072e4884d3a036f9dcaf0660dd442a7b13ed77c064dafb8df",
				"first-and-last-frame-to-video":
					"95a03440139ca9d6da11b5ce849337d877de477e4f21bef456197c4fb7eb008e",
				"reference-to-video": "51fb208f88cb065cebdf9ed88133eaec892a4c53a7f99d142a5f29081628b2f9",
			},
		},
		toapis: {
			happywan: {
				"text-to-video": "69e61e221621a2a166b48e2828939f6e72a014c6033666d465c47333ea44ceac",
				"first-frame-to-video": "ac458c9b5d7bb47cc546504c2e6ed03e74e5f5fbf10f69b3b0f528aec4411c1e",
				"first-and-last-frame-to-video":
					"8905cbf034cd9ca98c7002cd2d2a0f767a5d4b192fe586a080731a9f3f6f9180",
				"multimodal-reference-to-video":
					"035cb6807d2b0961b5d89490e9effc5fceb157eae2a8b5ea2dcbb22b25c3d1fb",
			},
			"happywan-prime": {
				"text-to-video": "2b5ebe55155be147f42aff71f97390d949cbcf4aef126daba5a4c283f30785f8",
				"first-frame-to-video": "76d49b17c23465b682fd53533c2e0ab174961820ab54d57c278c1ca978a53cf7",
				"first-and-last-frame-to-video":
					"0b298ffa31e3ddc678439db2e8b3e3729a9b4d34d0bb0efb79f192194d0877de",
				"multimodal-reference-to-video":
					"ce90b01c9a1e99327bacab14da490002d45d281c413071c466a65fc8a18b3262",
			},
		},
	},
};
