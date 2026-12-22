// Gemini Omni clips. catalog:derive stops when any of these sources changes, and Review signs them
// into each request with a clip. Limits, wire and prices are quoted in the catalog engine spec.
const flash11Digest = "27422776b05e0e082ebb4e65aa51e53efd471dcb756712920b869ca02501f150";
const flash12Digest = "ad7caf32507da66a48e601456408ed3971f230a3fd61f596cbc6944a42618cca";
const guide11Digest = "28547c77d183b9d1121586cfbcecea54f9bb056e3a9dbbad6643508519aff78e";
const guide12Digest = "4c08e0e576a3e32372972c5b9933181e44070e891cc9ddaa3d3d82f902ca7687";

export const omniClipPins = {
	"gemini-omni-1.1-flash": {
		spec: "/api-manual/video-series/gemini-omni-1.1-flash.json",
		catalog: "d6766e29ca57916585da8b7cb453339087258d31287b16718d04bfb2be9c017e",
		rest: "cfd55ec1a364f53c50f254007b598c8fd42752bd69263ac7ebb0230d936aa171",
		openapi: flash11Digest,
		manual: "https://docs.poyo.ai/api-manual/video-series/gemini-omni-1.1-flash.md",
		guide: guide11Digest,
		page: "https://poyo.ai/models/gemini-omni-1-1-flash/llms.txt",
		output: "91b7de5954e73afc562d8cb4f4eefa9b3129898919ae3b7cd83ac0520fa49a1e",
	},
	"gemini-omni-1.2-flash": {
		spec: "/api-manual/video-series/gemini-omni-1.2-flash.json",
		catalog: "ec6dba75339d50f46a6866a147b4125f41c0286d2ab5434e93f7fa317193c897",
		rest: "2ba54285b21efbfc23ce5128584e03f227851d7888c4f795440307e7f7d567ba",
		openapi: flash12Digest,
		manual: "https://docs.poyo.ai/api-manual/video-series/gemini-omni-1.2-flash.md",
		guide: guide12Digest,
		page: "https://poyo.ai/models/gemini-omni-1-2-flash/llms.txt",
		output: "4e9f73223c69c794341625fb4af1d14bc5f8740091dc01b9bc93978066182cae",
	},
};
