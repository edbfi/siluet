import type { QueueKey } from "../../../../../shared/media-catalog/queue-row";

export const text = ["text-to-video"] as const;
export const ff = "first-frame-to-video";
export const flf = "first-and-last-frame-to-video";
/** G8's frame operations. */
export const frames = [ff, flf] as const;
/** G8b's reference mode. */
export const r2v = "reference-to-video";
export const veo = "e3883faddd946ea13e450bed81f2f8a02a0f870c897c05f5867ca26a172cbd86";
export const veoOfficial = "0637c6a9e37f88c8f3c50c25b19bf27799c4e82942861b5fe3086d6442f7b841";
export const flux3 = "aed6ace1167e8e0ca5b9b7d6ef919d925c7bc992e64dc8bbccbe963dde13a95c";
export const magi2 = "8a3a835b0cd91613fbe07ab517339c62aea00a1c5521c7b95b3061e9289566b1";
export const wan27 = "46fae0dfb47db7ac30c168e6619786b4ff3e1361cbb9ae00d9c038c631741919";
export const seedance2 = "ee91018138682f3b7193d282ab79ef0365024e94ab4483473a9fedc550119ae0";
export const seedance2Mini = "7613c4abce786c08d7b404df7609ca797ef0ec84c1c9a8acd9db9cadbb7ed390";
export const hailuo02 = "fdc2e5aebec6f3cfc3b7ea0ca3719c9281a422def88ba4699cb0250f139e6fc1";
export const happyHorse = {
	catalog: "b6d466e548eaafbec500c17b2738bb26ed913feec0afc91282fa03d3afc65c00",
	rest: "5e4ec9bee817c62f3eb50c812edadcf85ceab937e7f9b19976de126a24613c54",
};
export const happyHorse11 = "997dc360e2a13661ec4cfd9810b28465e96ab91cf2d60104f5782256009151f1";
export const ltxFast = "d8a0f9f840792c62ea25dafd0e34d1ca930519b5aafed8df479d8e6de751a7b5";
export const veoImageModels = ["veo3.1-fast-official", "veo3.1-quality-official"];
export const veoOfficialModels = [...veoImageModels, "veo3.1-lite-official"];
export const veoPairPage =
	"https://docs.cloud.google.com/gemini/platform/models/video/generate-videos-from-first-and-last-frames";
export function isVeoImage({ model, operation, provider, route }: QueueKey) {
	return (
		provider === "poyo" &&
		route === "POST /api/generate/submit" &&
		(operation === flf || operation === r2v) &&
		veoImageModels.includes(model)
	);
}

export const sources = ["catalog", "rest"] as const;
export const museVideo2 = "f0cb1b6c5b9e5dd4f105070ee0c0d428f4180c89c59845fa8e8f0d8deefe9a76";
export const pixverseV7 = "c941754e96372b4907694e4a06960a372617fce91fc0ec87e825696648307a10";
export const pixverse = {
	catalog: "ac75d2b2e83d8ed99ec594cbbbb349d91bd4f19bfb0a5978c5ed0a1b10b577e1",
	rest: "93a175be59c6fd96db1725d7fe354beb394fe7e46423aef2c9396ba8c66496d1",
};
export const klingFlash = {
	catalog: "166d00d3f049e709803836134ac8ff379d845061f88dab5a85c17dd53927f39a",
	rest: "342ad3332db12a8c5c7ad0404480f17e1919dd3d7ea9529b7dcee33a47708397",
};
export const wan30Image = {
	catalog: "7842eed6cc1b7324c459565479bfd9860935754a610580aaf99563e1663ee23b",
	rest: "9997b8bed51e8cc454f1cc9c6f2304bf0f18e607c386f5eba20faaf93984887c",
};
export const gemini12 = {
	catalog: "ec6dba75339d50f46a6866a147b4125f41c0286d2ab5434e93f7fa317193c897",
	rest: "2ba54285b21efbfc23ce5128584e03f227851d7888c4f795440307e7f7d567ba",
};
export const klingO3 = "9964baaeadb18556a7291ad8f3b4340ccbabf2d3eacf85f5d6570faf63c93225";
export const kling30 = "f852ca467199b1b66f484e41a65210bbddae2722ccbe1db856fae81557652a0f";

export const kling45Schemas = {
	catalog: "2228781197a184f657c64a0a5b79eb519df4de38a96f7bb601bb7bd4720b8cc7",
	rest: "11c1bc576aabd6611137a3c4016c4bd8c0b2a94455c5a014a60e308f5afc4328",
};
export const kling4Schemas = {
	catalog: "cc88ed1db96333ec4fe3061f3a4298184dd67bc6c6dc5f4866f23e8d78bbc276",
	rest: "39ca5c0be13ead8075ad2239feae328beabbe66a1157f7acbc8b6acdfa3195d4",
};
export const klingGeneration = [...text, ...frames, r2v] as const;
