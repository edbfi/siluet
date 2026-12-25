/** Where CI reads ToAPIs' models. The app does not use this file. */
export const source = {
	provider: "toapis",
	hosts: ["docs.toapis.com", "toapis.com", "api.toapis.com"],
	format: "doc-pages",
	index: "https://docs.toapis.com/docs/en/llms.txt",
	pages: ["/api-reference/images/", "/api-reference/videos/"],
	models: {
		url: "https://docs.toapis.com/docs/en/api-reference/models.md",
		headings: { image: "Image models", video: "Video models" },
	},
	operations: {
		"image.generate": { route: "POST /v1/images/generations", output: "image" },
		"video.generate": { route: "POST /v1/videos/generations", output: "video" },
		"video.create": { route: "POST /v1/videos", output: "video" },
		"video.extend": { route: "POST /v1/videos/{video_id}/extend", output: "video" },
		"video.extend-url": { route: "POST /v1/videos/extend", output: "video" },
		"video.remix": { route: "POST /v1/videos/{video_id}/remix", output: "video" },
		"midjourney.{action}": { route: "POST /v1/midjourney/generations/{action}", output: "image" },
	},
	referenceField: "client_business_id",
	prices: {
		account: "https://api.toapis.com/api/v1/pricing",
		public: "https://toapis.com/api/pricing",
	},
} as const;
