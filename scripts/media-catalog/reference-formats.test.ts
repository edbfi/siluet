import { expect, test } from "bun:test";
import { renderInventory } from "./coverage";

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
