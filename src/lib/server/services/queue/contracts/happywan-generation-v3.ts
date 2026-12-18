import type { generationV1 } from "./happywan-generation-v1";
import { generationV2 } from "./happywan-generation-v2";

// 0460d4a changes only the catalog hash in the Poyo.ai generation evidence.
// Both providers issued v3 with the eight ToAPIs pins and delivery limits from v2.
export const generationV3: typeof generationV1 = {
	...generationV2,
	poyoRevision: "0460d4a05d59ca95e0b82b8c4d84cbfe0c76c41e",
	rows: {
		poyo: {
			happywan: {
				"text-to-video": "dd61231d970352f8294af83fa59d036f6810112e91ae63e3159aa4c0190de292",
				"first-frame-to-video": "362851344f8def0d4820303ca793b101b831b6eb5c0dfde9f6e69e13d1923359",
				"first-and-last-frame-to-video":
					"42af010e986dfdb2c9f0b7d9abe16f39d694d3b4e1933fba71c7943a9c0915a0",
				"reference-to-video": "d327efcc19318d1356ab639df143cf2d8189b0b20c2eb81bf1db7180e37a8c48",
			},
			"happywan-prime": {
				"text-to-video": "7a389c9b097bf6065b698b62ce66408782bf70b6f02e84972a9da38e64c9e6e3",
				"first-frame-to-video": "524fd1883a23f39c353a3f1384ef431b7e2fed3f796d1bcf856b793fc5febc86",
				"first-and-last-frame-to-video":
					"5be70a534096271dd00de224074d5b0ed0b62f2de0b6f5793b5973f0cc52991e",
				"reference-to-video": "8e9189c3e9f1cc022d9b1b18291abdc284c69c97149b3d7914297623c3ce293c",
			},
		},
		toapis: generationV2.rows.toapis,
	},
};
