import { open } from "node:fs/promises";
import { join } from "node:path";
import type { MediaSource } from "../../src/lib/server/media/media";
import { fixtureDriver } from "../fixtures/driver";

const folder = process.env.SILUET_TEST_FIXTURES ?? "";
const files = [
	{ id: "tide.webp", name: "Tide study.webp", type: "image/webp" },
	{ id: "tide.webm", name: "Tide loop.webm", type: "video/webm" },
];

export const drivers = [fixtureDriver];
export const media: MediaSource = {
	list: async () => files,
	async open(id) {
		const file = files.find((known) => known.id === id);
		if (!file) return null;
		const handle = await open(join(folder, id));
		return { ...file, size: (await handle.stat()).size, handle };
	},
};
