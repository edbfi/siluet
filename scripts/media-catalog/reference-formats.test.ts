import { expect, test } from "bun:test";
import { renderInventory } from "./coverage";
import { committedBaseline } from "./drift";

test("the format inventory separates local and public references with exact operation evidence", () => {
	const inventory = renderInventory(
		"<!-- catalog:coverage reference-formats -->\n\n<!-- /catalog:coverage -->",
	);
	const lines = inventory.split("\n");
	const bria = lines.filter((line) => line.includes("`bria-rmbg-3.0`"));
	expect(bria).toHaveLength(4);
	expect(bria).toContainEqual(expect.stringMatching(/WebP \| Public URL \| Offered unchecked/));
	expect(bria).toContainEqual(expect.stringMatching(/GIF \| Public URL \| Offered unchecked/));
	expect(lines.filter((line) => line.includes("GIF | Local file | Offered"))).toEqual([
		expect.stringMatching(
			/^\| poyo \| `bria-rmbg-3\.0` \| `POST \/api\/generate\/submit` \| `image-background-removal` \| `image_urls` \| GIF \| Local file \| Offered for single-frame GIF \|/,
		),
	]);
	const poyoFrame = lines.filter(
		(line) =>
			line.includes("| poyo | `seedance-2-fast`") && line.includes("`first-frame-to-video`"),
	);
	expect(poyoFrame).toContainEqual(expect.stringMatching(/GIF \| Public URL \| Offered unchecked/));
	expect(poyoFrame).toContainEqual(expect.stringMatching(/GIF \| Local file \| Held/));
	expect(bria).toContainEqual(
		expect.stringMatching(/WebP \| Local file \| Offered for still SDR WebP/),
	);
	expect(
		lines.some(
			(line) => line.includes("`mai-image-2.7`") && line.includes("WebP | Local file | Held"),
		),
	).toBe(true);
	// The extension takes supplementary images, distinct from its source clip.
	const muse = lines.filter(
		(line) => line.includes("`muse-video-2`") && line.includes("`video-extension`"),
	);
	expect(muse).toHaveLength(2);
	for (const transport of ["Local file", "Public URL"]) {
		expect(
			muse.find((line) => line.includes(`\`reference_image_urls\` | WebP | ${transport} | Held`)),
		).toContain("d63a349c");
	}
	const qwen = lines.filter((line) => line.includes("`qwen-image-3.0`"));
	expect(qwen).toHaveLength(4);
	expect(qwen).toContainEqual(expect.stringMatching(/WebP \| Public URL \| Offered unchecked/));
	expect(qwen).toContainEqual(
		expect.stringMatching(
			/reference-image-edit` \| `image_urls` \| WebP \| Local file \| Offered for still SDR WebP/,
		),
	);
	expect(qwen).toContainEqual(expect.stringMatching(/GIF \| Local file \| Provider unsupported/));
	const qwenPro = lines.filter((line) => line.includes("`qwen-image-3.0-pro`"));
	expect(qwenPro).toContainEqual(expect.stringMatching(/WebP \| Local file \| Held/));
	expect(qwenPro).toContainEqual(
		expect.stringMatching(/GIF \| Local file \| Provider unsupported/),
	);
	expect(lines.filter((line) => line.includes("WebP | Local file | Offered"))).toHaveLength(2);
	expect(lines.some((line) => line.includes("`text-to-image`"))).toBe(false);
	expect(
		lines.some(
			(line) =>
				line.includes("`seedance-2`") && line.includes("`reference-to-video` | `image_urls`"),
		),
	).toBe(false);
	expect(
		lines.some((line) => line.includes("`wan2.6-video-to-video`") && line.includes("`image_urls`")),
	).toBe(false);
	expect(renderInventory(inventory)).toBe(inventory);
});

test("ToAPIs WebP slots follow operation and transport eligibility on their own pinned pages", () => {
	const inventory = renderInventory(
		"<!-- catalog:coverage reference-formats -->\n\n<!-- /catalog:coverage -->",
	);
	const pages = committedBaseline().pages;
	const seedreamSlots = [
		["reference-image-edit", "image_urls"],
		["sequential-image-set", "image_urls"],
	] as const;
	const lite = "doubao-seedream-5-0-lite";
	const priorGuide = "d18e46bb8782f56e10e99a7bcff4c22a4b8c0d4213e20c3d606b64a8ebb99b07";
	for (const [model, path, slots] of [
		["doubao-seedream-5-0", "images/seedream-5.0", seedreamSlots],
		[lite, "images/seedream-5.0", seedreamSlots],
		[
			"doubao-seedream-5-0-pro-global",
			"images/seedream-5.0-pro",
			[
				["reference-image-edit", "image_urls"],
				["image-layer-decomposition", "image_urls"],
			],
		],
		[
			"muse-video-2",
			"videos/muse-video-2",
			[
				["first-frame-to-video", "first_frame_image"],
				["first-and-last-frame-to-video", "first_frame_image"],
				["first-and-last-frame-to-video", "last_frame_image"],
				["multimodal-reference-to-video", "image_urls"],
			],
		],
		...["seedance-2-6", "seedance-2-6-flash"].map(
			(id) =>
				[
					id,
					`videos/${id}`,
					[
						["first-frame-to-video", "image_with_roles"],
						["first-and-last-frame-to-video", "image_with_roles"],
						["multimodal-reference-to-video", "image_with_roles"],
						["video-edit", "image_with_roles"],
					],
				] as const,
		),
		[
			"magi-2",
			"videos/magi-2",
			[
				["first-frame-to-video", "image_urls"],
				["first-and-last-frame-to-video", "image_urls"],
				["first-and-last-frame-to-video", "last_frame_url"],
				["multimodal-reference-to-video", "image_urls"],
			],
		],
	] as const) {
		const digest = pages.find(({ url }) => url.endsWith(`/${path}/generation.md`))?.sha256;
		expect(digest).toBeDefined();
		if (model === lite) expect(digest).not.toBe(priorGuide);
		const lines = inventory
			.split("\n")
			.filter((line) => line.startsWith(`| toapis | \`${model}\` |`));
		expect(lines).toHaveLength(slots.length * 2);
		for (const [operation, slot] of slots) {
			for (const transport of ["Public URL", "Local file"]) {
				const state =
					operation === "image-layer-decomposition"
						? "Provider unsupported"
						: ((model.startsWith("doubao-seedream-") && model !== lite) ||
									(model === "magi-2" && operation !== "multimodal-reference-to-video")) &&
								transport === "Public URL"
							? "Offered unchecked"
							: "Held";
				const record = lines.find((line) =>
					line.includes(`\`${operation}\` | \`${slot}\` | WebP | ${transport} | ${state}`),
				);
				expect(record).toContain(model === lite ? priorGuide : String(digest));
				if (model === lite && transport === "Public URL")
					expect(record).toContain("availability is unconfirmed");
			}
		}
	}
});
