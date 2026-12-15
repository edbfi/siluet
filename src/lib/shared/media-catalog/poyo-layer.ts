import { poyoLayerKey, poyoLayerRate, qualifiedLayerMembers } from "../gallery/positioned-layers";
import type { ImageQueueRow } from "./queue-row";

// M7 keeps this reviewed composer beside the generated image rows. The server binds its
// exact catalog and OpenAPI schemas, pricing basis and status evidence at claim.
export const poyoLayerRow = {
	key: poyoLayerKey,
	prompt: { min: 0, max: 2_000, documented: true, optional: true },
	count: null,
	fields: [
		{ wire: "resolution", kind: "enum", values: ["1K", "1.5K", "2K", "auto"], preselect: "2K" },
		{ wire: "max_images", kind: "integer", min: 2, max: qualifiedLayerMembers, preselect: 2 },
		{ wire: "output_format", kind: "enum", values: ["png", "jpeg"], preselect: "png" },
		{ wire: "text_recognition", kind: "boolean", preselect: false },
	],
	combinations: [],
	references: {
		wire: "image_urls",
		min: 1,
		max: 1,
		documentedMax: 1,
		localMax: 1,
		file: { maxBytes: 10_000_000, minSide: 512, maxSide: 6_000, maxAspect: 16 },
		order: { promised: true },
	},
	d4: { d4: "declared" },
	rateKey: poyoLayerRate,
	basis: "5d6c409b65fcd55cf5b11f3c7d239e4129efa24ea12789fbe4fd1d7aa9e8277f",
	price: { dims: ["resolution"], references: ["image_urls"], count: { refunded: true } },
} as const satisfies ImageQueueRow;
