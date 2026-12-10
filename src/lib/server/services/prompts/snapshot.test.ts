import { expect, test } from "bun:test";
import { createClaimAdmission } from "./claims";
import { bodySnapshot, fieldSnapshot } from "./snapshot";

const key = { provider: "poyo", model: "flux", operation: "reference-image-edit" };

test("a derived row keeps its declared options by wire name, free text apart, and no media", () => {
	const snapshot = fieldSnapshot(
		"image",
		key,
		{ model: "flux", input: { prompt: "  a fan  ", image_urls: ["https://x.example/a.png"] } },
		{
			size: "1024x768",
			aspect_ratio: "3:2",
			n: 3,
			watermark: false,
			negative_prompt: "no blur",
			image_urls: "https://x.example/a.png",
		},
		[
			{ wire: "size", kind: "enum" },
			{ wire: "aspect_ratio", kind: "enum" },
			{ wire: "n", kind: "integer" },
			{ wire: "watermark", kind: "boolean" },
			{ wire: "negative_prompt", kind: "free-text" },
			{ wire: "seed", kind: "integer" },
		],
	);
	expect(snapshot).toEqual({
		studio: "image",
		prompt: "a fan",
		draft: {
			v: 1,
			provider: "poyo",
			model: "flux",
			operation: "reference-image-edit",
			options: { size: "1024x768", aspect_ratio: "3:2", n: 3, watermark: false },
			text: { negative_prompt: "no blur" },
		},
	});
});

test("an operation without a prompt stores NULL", () => {
	expect(
		fieldSnapshot("image", key, { model: "bria", input: { image_urls: [] } }, {}, []).prompt,
	).toBeNull();
});

test("a shipped body keeps its scalars by wire name, leaving out links, media, the filtering flag and the correlation ID", () => {
	const poyo = bodySnapshot("image", key, {
		model: "seedream-5.5",
		input: {
			prompt: "p",
			size: "16:9",
			resolution: "2K",
			enable_safety_checker: false,
			image_urls: ["https://x.example/a.png"],
		},
	});
	expect(poyo.draft.options).toEqual({ size: "16:9", resolution: "2K" });
	const toapis = bodySnapshot(
		"video",
		{ provider: "toapis", model: "seedance", operation: "text-to-video" },
		{
			model: "seedance",
			prompt: "q",
			duration: 5,
			disable_nsfw: false,
			client_business_id: "siluet-1",
			image_with_roles: [{ url: "https://x.example/f.png", role: "first_frame" }],
			poster: "https://x.example/p.png",
			metadata: { watermark: true, output_format: "png" },
		},
	);
	expect(toapis).toEqual({
		studio: "video",
		prompt: "q",
		draft: {
			v: 1,
			provider: "toapis",
			model: "seedance",
			operation: "text-to-video",
			options: { duration: 5, "metadata.watermark": true, "metadata.output_format": "png" },
			text: {},
		},
	});
});

test("closing claim admission refuses new claims and waits for admitted ones", async () => {
	const admission = createClaimAdmission();
	const ticket = admission.enter();
	expect(ticket).not.toBeNull();
	let closed = false;
	const closing = admission.close().then(() => {
		closed = true;
	});
	expect(admission.enter()).toBeNull();
	await Promise.resolve();
	expect(closed).toBe(false);
	ticket?.leave();
	await closing;
	expect(closed).toBe(true);
});
