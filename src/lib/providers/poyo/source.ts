import type { SourceFile } from "../../../../pipeline/source";

/** Where CI reads Poyo.ai's models. The app does not use this file. */
export const source: SourceFile = {
	provider: "poyo",
	hosts: ["api.poyo.ai"],
	format: "json-catalog",
	url: "https://api.poyo.ai/v1/catalog/models",
	operation: "generate",
	categories: {
		image: "image",
		image_tools: "image",
		img2img: "image",
		text2img: "image",
		translate: "image",
		img2vid: "video",
		text2vid: "video",
		video: "video",
		video2video: "video",
	},
	license: "LICENSE.poyo",
};
