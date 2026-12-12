// G8e. Both OpenAPI files name reference_video_urls and limit source plus output to 30 s.
// Each model page's single output is reviewed in bind-pages.ts. The maker's result and usage
// paragraphs are watched in drift.ts. Only the server binds these pins to a guidance Review.
import { wanGuidanceModel, wanPrimeGuidanceModel } from "../../../shared/video-studio/wan-guidance";

const standardSchemaDigest = "4819184cec86e7051f30fa3a3f45e7a4ac392284aafcc4cf05e01c4c7575e4f3";
const primeSchemaDigest = "c84a990d22769bb437dfee217ab28799edc709e10cc4571056477609d340ca8c";

export const wanGuidancePins = {
	[wanGuidanceModel]: {
		spec: "/api-manual/video-series/wan-3-0-video.json",
		openapi: standardSchemaDigest,
		page: "https://poyo.ai/models/wan-3-0/llms.txt",
		output: "9549a87f00787dd8c5ac05bd0d370c8b5ed81346e4b66ce2c1859a7a55fd2e7b",
	},
	[wanPrimeGuidanceModel]: {
		spec: "/api-manual/video-series/wan-3-0-video-prime.json",
		openapi: primeSchemaDigest,
		page: "https://poyo.ai/models/wan-3-0-video-prime/llms.txt",
		output: "fb3d992f73051fd0ad9ad2aab5c50ef8fccf14a341d4ba18698ca0659d4ca4ce",
	},
};

// The maker sections watched in catalog:drift that support both exact keys. A revised
// section changes the signed Review even if the request body stays unchanged.
export const wanGuidanceMaker = {
	capabilities: "6119d0c2bfac23efd11cb5dd63c8cf38a4c4238f428963fcf15e0aef966468b7",
	guidance: "2f637592aa25dfacc6f82100cb31bab4b899e482b5d069040fbb13a95c2eaa36",
	media: "0af6616aed0ac8e8ca0cc0ec8d472167ffb5f01a3f02dae4cc9996152355dc1e",
	intent: "2319c6a3a3c7db15ed31cd06b7f56108e1cc3742edd548e6fc3583c3d3cb6b8a",
	roles: "450fc0ed84566156e752b619b3e8490ec3451db71347b70e614d1e80ada72969",
	resolution: "4493643e1cfb188cfee906722d51e317a8ccb30493d73f2db2bc2aa87085ee7f",
	example: "a2579161fcc057b68f7f29fa4da368b1d2a5fb76e681ec1143f0eead84a97fea",
	result: "ae7464b76e93032473651ca883ade5f119a0e36b0e058b36495b4aa496351679",
};
