import type { MediaSource } from "./media/media";
import type { PageSources } from "./pages";

/** The providers this studio can use. */
export { drivers } from "../providers";

/** The files this studio has saved. */
export const media: MediaSource = { list: async () => [], open: async () => null };

/** The jobs, saved files and models this studio shows. */
export const pages: PageSources = {
	jobs: { list: async () => ({ items: [] }), detail: async () => null },
	gallery: { list: async () => ({ items: [] }), remove: async () => {} },
	catalog: {
		models: async () => ({ models: [], builtAt: new Date(0).toISOString(), needsUpdate: false }),
	},
};
