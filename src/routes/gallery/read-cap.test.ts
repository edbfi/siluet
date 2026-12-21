import { expect, test } from "bun:test";
import { compile } from "svelte/compiler";
import { render } from "svelte/server";
import { readCap } from "#lib/components/media/private-media.ts";

// Both Gallery pages carry the tab's read cap on their root as `data-read-cap`, so a browser
// journey reads the cap from the built page instead of importing the constant (D5).

// Bun has no Svelte loader; compile each component for the server as Bun imports it.
Bun.plugin({
	name: "svelte-server",
	setup(build) {
		build.onLoad({ filter: /\.svelte$/ }, async ({ path }) => ({
			contents: compile(await Bun.file(path).text(), { filename: path, generate: "server" }).js
				.code,
			loader: "js",
		}));
	},
});

const root = (body: string) => body.match(/<section\b[^>]*>/)?.[0] ?? "";

test("the Gallery grid's root renders the read cap", async () => {
	const { default: Gallery } = await import("./+page.svelte");
	const { body } = render(Gallery, { props: { data: { images: [] } } as never });
	// 594 MiB: two 8K images and one standard image (G13b).
	expect(root(body)).toContain(`data-read-cap="${594 * 1024 * 1024}"`);
	expect(root(body)).toContain(`data-read-cap="${readCap}"`);
});

test("a saved item's root renders the read cap", async () => {
	const { default: Item } = await import("./[jobId]/+page.svelte");
	const image = {
		jobId: "6b0e3f4a-3c2d-4e5f-8a9b-0c1d2e3f4a5b",
		mime: "image/png",
		width: 5000,
		height: 4000,
		size: 1,
		savedAt: 0,
		available: false,
	};
	const { body } = render(Item, { props: { data: { image } } as never });
	expect(root(body)).toContain(`data-read-cap="${readCap}"`);
});

test("the grid interleaves verified pair tiles without giving disputed IDs a link", async () => {
	const { load } = await import("./+page.server");
	const { default: Gallery } = await import("./+page.svelte");
	const request = new Request("https://studio.test/gallery");
	const image = {
		jobId: "ordinary",
		savedAt: 2,
		mime: "image/png",
		width: 1,
		height: 1,
		size: 8,
		available: true,
	};
	const list = async () => [image, { ...image, jobId: "conflict", savedAt: 1 }];
	const pair = (jobId: string, savedAt: number, ...positions: number[]) => ({
		jobId,
		savedAt,
		kind: "video-and-last-frame",
		positions,
	});
	const pairTiles = async (signal: AbortSignal) => {
		expect(signal).toBe(request.signal);
		return [
			pair("conflict", 4, 1),
			pair("both", 3, 1, 2),
			{ ...pair("Z-frame", 2, 2), frameRevision: "a".repeat(32) },
			pair("clip", 1, 1),
		];
	};
	const data = await load({
		locals: { studio: { gallery: { list, pairTiles, pendingPairRemoval: async () => true } } },
		request,
		url: new URL(request.url),
	} as never);
	const { body } = render(Gallery, { props: { data } as never });
	expect(body.match(/href="\/gallery\/[^"]+"/g)).toEqual([
		'href="/gallery/both"',
		'href="/gallery/Z-frame"',
		'href="/gallery/ordinary"',
		'href="/gallery/ordinary/media?download=1"',
		'href="/gallery/clip"',
	]);
	expect(body).toContain("Video and last frame");
	expect(body).toContain("Last frame");
	expect(body.match(/▶/g)).toHaveLength(2);
	expect(body.match(/<img\b/g)).toHaveLength(2);
	expect(body).toContain("Removal of both files is pending.");
	const forged = new Request("https://studio.test/gallery?removal=pending");
	const disabled = await load({
		locals: {
			studio: {
				gallery: { list, pairTiles: async () => [], pendingPairRemoval: async () => false },
			},
		},
		request: forged,
		url: new URL(forged.url),
	} as never);
	expect(render(Gallery, { props: { data: disabled } as never }).body).not.toContain(
		"Removal of both files is pending.",
	);
});
