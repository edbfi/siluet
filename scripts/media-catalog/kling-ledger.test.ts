import { expect, test } from "bun:test";
import ledger from "../../docs/media-catalog.v1.json";
import { assignment } from "./assignment";

const route = "POST /v1/videos/generations";
const ordinaryOperations = [
	"text-to-video",
	"first-frame-to-video",
	"first-and-last-frame-to-video",
	"frame-and-image-reference-to-video",
];
const rows = ledger.providers.toapis.rows;

test.each([
	["kling-v2-6", ordinaryOperations],
	[
		"kling-v3",
		[...ordinaryOperations, "image-and-motion-video-to-video", "multi-shot-video-generation"],
	],
] as const)("%s has exactly its reviewed video operations in the ledger", (model, operations) => {
	expect(rows.filter((row) => row.ids.includes(model))).toMatchObject([
		{ ids: [model], media: "video", route, contract: "documented", operations },
	]);
});

test.each([
	["image-and-motion-video-to-video", "P3 · video or audio references"],
	["multi-shot-video-generation", "P3 · multi-shot"],
] as const)("assigns the Kling v3 %s key to Phase 3", (operation, slice) => {
	expect(assignment({ provider: "toapis", model: "kling-v3", route, operation })).toBe(slice);
});

test("Kling v3 describes its automatic and customized shot controls", () => {
	const variant = rows.find((row) => row.ids.includes("kling-v3"))?.variant;
	expect(variant).toContain("multi_shot=true enables automatic shots");
	expect(variant).toContain("shot_type=customize selects custom shots");
});
