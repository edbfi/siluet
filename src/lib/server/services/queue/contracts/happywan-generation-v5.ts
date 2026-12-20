import type { generationV1 } from "./happywan-generation-v1";
import { generationV4 } from "./happywan-generation-v4";

// 19 December. Both catalogs changed. The guides and delivery limits are unchanged.
export const generationV5: typeof generationV1 = {
	...generationV4,
	poyoRevision: "695a32515d1b52cfe63fbdee6c81f557e9e06205",
	rows: {
		poyo: {
			happywan: {
				"text-to-video": "d9ce6117c9b0630b798270dc88149ea7a0d9e2298c069f1550b266b0aa1c7613",
				"first-frame-to-video": "c7244f1cedf518c3926b4cd9677e28014ffe5419460598fb3f516019475c8b60",
				"first-and-last-frame-to-video":
					"04e0345cb31c37b7e5efad4f8ca475aea00cbc6ce08ef6b207271d4432fcb7c9",
				"reference-to-video": "ec9800fb2d6f37f12c8ff594b9f1e14c4cb219e13449bcc405f57a397aee7c53",
			},
			"happywan-prime": {
				"text-to-video": "3272832332eb29cab19c56a9b81df80499e8241c541c2e4d4f40d66f14692d7e",
				"first-frame-to-video": "72929773698d39633e16b65a8d76166123d1b58c95d51a1e31daead236e06d6e",
				"first-and-last-frame-to-video":
					"0f7497a0f5867e1f4bca5e99a6eee762d32939e49e1f08761c221a5d868a628c",
				"reference-to-video": "ad629bbb9269d08683f57306dade3e4798d08a604e808e807d756a7600421400",
			},
		},
		toapis: {
			happywan: {
				"text-to-video": "480052c037709447560088a4f6ba9ba2b2d993748009a61ad9f201b5a27d7fe1",
				"first-frame-to-video": "6e40befc78b387ec9c6f2ac7761587a2e45f75b313f27f57b13d453a9efd4056",
				"first-and-last-frame-to-video":
					"539e9977e93530979dba072237fab425a4366c310dd4b3f3d80ecaad6a84ac74",
				"multimodal-reference-to-video":
					"463818b91c4825467600eb0c91a652593e339e96231863e256c4891ba61bc356",
			},
			"happywan-prime": {
				"text-to-video": "a41e07a0a3423c58be7a2ff24e93087871b398a0d381a63582f32b0368e4a75c",
				"first-frame-to-video": "4972a9b2b64dd9343bc4f6378e9e55c2b72e7d038e47b7341aa191d6208a532f",
				"first-and-last-frame-to-video":
					"2c71a094820f7b6cd619d3f7d0e3dacbbb51d5c88fe67eae44cf783b51e26a0a",
				"multimodal-reference-to-video":
					"07d16ae44714f66a8394976670d631a10a3e42c74205969636a7d208d7c71f55",
			},
		},
	},
};
