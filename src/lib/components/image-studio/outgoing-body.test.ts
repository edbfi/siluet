import { expect, test } from "bun:test";
import { hostedPreview } from "./outgoing-body";

// Review's preview body after createImageReview's redaction: local slots read "[local image]",
// public URLs "[remote URL hidden]".
const redacted = {
	model: "ideogram-v4.6-edit",
	input: {
		prompt: "Restyle the room",
		image_urls: ["[local image]"],
		reference_image_urls: ["[local image]", "[remote URL hidden]", "[local image]"],
	},
};
const sources = { references: 1, guides: 3 };

test("before staging, each guide slot keeps its local or remote placeholder", () => {
	expect(hostedPreview(redacted, null, sources)).toEqual(redacted);
});

test("a mask link stays hidden with or without hosted slots", () => {
	const mask_url = "https://mask.example.test/m.png?sig=mask-secret";
	const body = {
		model: redacted.model,
		input: {
			image_urls: ["[remote URL hidden]"],
			mask_url,
			reference_image_urls: ["[local image]"],
		},
	};
	expect(hostedPreview(body, new Set([3]))?.input).toEqual({
		image_urls: ["[remote URL hidden]"],
		mask_url: "[remote URL hidden]",
		reference_image_urls: ["[hosted upload URL]"],
	});
	expect(hostedPreview(body, null)?.input.mask_url).toBe("[remote URL hidden]");
	expect(body.input.mask_url).toBe(mask_url);
});

test("after staging, each hosted slot names its role", () => {
	expect(hostedPreview(redacted, new Set([1, 2, 4]), sources)).toEqual({
		...redacted,
		input: {
			...redacted.input,
			image_urls: ["[hosted upload URL for the source image]"],
			reference_image_urls: [
				"[hosted upload URL for reference image 1]",
				"[remote URL hidden]",
				"[hosted upload URL for reference image 3]",
			],
		},
	});
	// One hosted guide alone still names its role.
	const single = {
		model: "ideogram-v4.6-edit",
		input: { image_urls: ["[remote URL hidden]"], reference_image_urls: ["[local image]"] },
	};
	expect(hostedPreview(single, new Set([2]), { references: 1, guides: 1 })?.input).toEqual({
		image_urls: ["[remote URL hidden]"],
		reference_image_urls: ["[hosted upload URL for reference image 1]"],
	});
});

test("without roles, one hosted file reads as before, and several name their positions", () => {
	const seedream = {
		model: "seedream-5.5",
		input: { image_urls: ["[remote URL hidden]", "[local image]", "[local image]"] },
	};
	expect(hostedPreview(seedream, new Set([2]))?.input?.image_urls).toEqual([
		"[remote URL hidden]",
		"[hosted upload URL]",
		"[local image]",
	]);
	expect(hostedPreview(seedream, new Set([2, 3]))?.input?.image_urls).toEqual([
		"[remote URL hidden]",
		"[hosted upload URL for reference 2]",
		"[hosted upload URL for reference 3]",
	]);
	// A ToAPIs body keeps its top-level image_urls.
	const toapis = { model: "doubao-seedream-5-5", image_urls: ["[local image]"] };
	expect(hostedPreview(toapis, new Set([1]))).toEqual({
		...toapis,
		image_urls: ["[hosted upload URL]"],
	});
	expect(hostedPreview(undefined, new Set([1]))).toBeUndefined();
});

test("the Nano preview labels the local parent between links and metadata", () => {
	const body = {
		model: "gemini-nano-banana-2.1-official",
		image_urls: ["[remote URL hidden]"],
		metadata: { resolution: "2K" },
	};
	const parent = "c9422ff4-4f15-4222-816a-20b492244e4a";
	expect(JSON.stringify(hostedPreview(body, null, undefined, parent))).toBe(
		JSON.stringify({
			model: body.model,
			image_urls: body.image_urls,
			previous_task_id: `[job ${parent}]`,
			metadata: body.metadata,
		}),
	);
	expect(hostedPreview(body, null)).not.toHaveProperty("previous_task_id");
});
