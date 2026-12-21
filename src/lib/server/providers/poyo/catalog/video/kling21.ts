// Reviewed 2026-12-21. The field rules override the mixed Standard example.
// Kie.ai supplies only the framing and tier, never Poyo.ai request or pricing rules.
export const kling21Input = "82119d2525581cc169f1f42706c599bd265cd40d8db492f5fcd3315b107473c3";
export const kling21Page = {
	url: "https://poyo.ai/models/kling-2-1/llms.txt",
	sha256: "4600ae4a367334b29b230a78689595228accc4603fb1a6be371e35b12d80ce99",
	quotes: ["Required first frame image URL", "Only supported by kling-2.1/pro"],
};
export const kling21Manual = {
	url: "https://docs.poyo.ai/api-manual/video-series/kling-2-1.md",
	sha256: "3605033726e4e12665f111a2328d216c6dc53ea557add47b6c3157d1cb006165",
	quotes: ["`kling-2.1/standard` does not support `end_image_url`"],
};
