import type { generationV1 } from "./happywan-generation-v1";
import { generationV7 } from "./happywan-generation-v7";

// 23 December. Only the ToAPIs catalog hash changed. Keep v7's Poyo.ai pins.
export const generationV8: typeof generationV1 = {
	...generationV7,
	rows: {
		poyo: generationV7.rows.poyo,
		toapis: {
			happywan: {
				"text-to-video": "be301e1dae3a67278dd3490acd4b8ddca2be4dcc16439acdac6468d57acb5535",
				"first-frame-to-video": "dd4cce316b2956921181d1c1e57dd56fa9bbec8fb05e2778b7de064f1bddc7f7",
				"first-and-last-frame-to-video":
					"c51590747710945988ca08f82772fc500dd0e48f9ff18e2c6e6363c38fb91f7d",
				"multimodal-reference-to-video":
					"3f7fbeb1cf3a991f3265ac1d9779c03c94dd0e82d6122b3986952ebc25c4f302",
			},
			"happywan-prime": {
				"text-to-video": "471592957ebe9586a00219aa7ac0e84606e62577d889f90b884d5dd5407b324f",
				"first-frame-to-video": "727ce47e380420bd27b1745724715499b8d5d499121766303eac2ba5f560a948",
				"first-and-last-frame-to-video":
					"80957cb8698b98e21eaf45b1119c4ffc9dc0a51ddaf1a593163a6fe0c4a9dcd4",
				"multimodal-reference-to-video":
					"8441f2f31b28e36ccf5e8189958c3afa3da040340f5e658c99dc9de929159584",
			},
		},
	},
};
