import type { ReviewedRule } from "../../../../../shared/media-catalog/schema";
import { validSubjectInput } from "../../../../../shared/video-studio/kling-subjects";
import { kling30Manual } from "./kling30-pair";
import { flf, kling30, sources } from "./schemas";

// Named subjects on Kling 3.0 Standard pairs. Poyo.ai's manual (147–151, 219–258) gives the wire
// and file limits. Kling's own pages give the three elements (133), the example with both frames
// (210–233), the 100-character description (51), the video guidance (66–69) and its model limit (75). Its
// element guide says that subjects must appear in the frames. A changed pin
// withdraws subjects alone, except the manual's, which already holds the whole pair.
export const klingSubjectPins = {
	schema: kling30,
	spec: "/api-manual/video-series/kling-3-0.json",
	document: "b1b8a4087dcd7107d90af6fc6ab21274b3e8e3045a11f7996c21fa3cd84be20a",
	manual: kling30Manual.sha256,
	pages: {
		"https://kling.ai/document-api/api/video/3-0-omni/image-to-video/create-image-to-video.md":
			"805430c9bd87d489092ceff14df62d7fa9e1b18491126bf7d4266d738958945a",
		"https://kling.ai/document-api/api/video/3-0-omni/elements/create-element.md":
			"f746033cb5334b6df35c025e4597df087ec8c0a4381fbc882f2cfe603781f329",
	},
	/** The guide's answer on elements per request, read as text between two fixed sentences. */
	guide: {
		url: "https://kling.ai/quickstart/klingai-element-library-3-user-guide",
		section: "4ae1de99cb0ec7f73060392f5070223a683dff51e6c66743c2dd6b54b5e5dc74",
	},
} as const;

export const klingSubjectRules: readonly ReviewedRule[] = sources.map((source) => ({
	id: `kling-3.0-standard-subjects-${source}`,
	model: "kling-3.0/standard",
	operations: [flf],
	source,
	schemaSha256: kling30,
	field: "kling_elements",
	constructs: ["nested object"],
	quote: "Elements can be defined using images (2-4 images) or a single video.",
	check: (value, body) =>
		validSubjectInput(value, body.image_urls) ? null : "needs named subjects of one medium each",
}));
