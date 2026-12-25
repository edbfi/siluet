import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { MediaSource } from "../../src/lib/server/media/media";
import type { PageSources } from "../../src/lib/server/pages";
import { fixtureDriver } from "../fixtures/driver";
import { changeStudio, type FixtureStudio, fixtureFiles, studioFile } from "./fixture-studio";

const folder = process.env.SILUET_TEST_FIXTURES ?? "";
const read = async (): Promise<FixtureStudio> =>
	JSON.parse(await readFile(join(folder, studioFile), "utf8"));

/** One page of a list, with its end as the cursor of the next. */
function cut<Item>(items: Item[], after = "0", size = 24) {
	const end = Number(after) + size;
	return {
		items: items.slice(Number(after), end),
		...(end < items.length && { next: String(end) }),
	};
}

export const drivers = [fixtureDriver];
export const media: MediaSource = {
	list: async () => fixtureFiles,
	async open(id) {
		const file = fixtureFiles.find((known) => known.id === id);
		if (!file) return null;
		const handle = await open(join(folder, id));
		return { ...file, size: (await handle.stat()).size, handle };
	},
};
export const pages: PageSources = {
	jobs: {
		list: async (after) => cut((await read()).jobs, after),
		detail: async (id) => (await read()).jobs.find(({ job }) => job === id) ?? null,
	},
	gallery: {
		list: async (after) => cut((await read()).gallery, after),
		remove: (id) =>
			changeStudio(folder, ({ gallery }) => ({
				gallery: gallery.filter((item) => item.id !== id),
			})),
	},
	catalog: { models: async () => (await read()).catalog },
};
